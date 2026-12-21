"""
Core rendering engine for render-mcp.

No MCP SDK imports here — this module is independently unit-testable.

Pipeline:
    MusicXML string
        → render_to_pdf()    → PDF file at output_path, returns (path, page_count)
        → render_to_image()  → image file at output_path, returns image metadata dict

Both first make sure Verovio can draw every part (``score_check``: timewise scores converted,
unusable ones INVALID_INPUT), then cut the score to an optional ``measures=[start, end]`` with the core's
``select_measures`` and only then dispatch to MuseScore or Verovio, so the backends see the
same cut score and know nothing of ranges. The backends write to a temporary file that the core's
``OutputCommitter`` then publishes at ``output_path``, failing instead of replacing a file or
following a symlink that appeared there in the meantime.

    MusicXML string + page, width, zoom
        → SvgPageRenderer.render() → one page's SVG for the Score Viewer (Verovio only)
"""

import hashlib
import io
import logging
import math
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Callable, Optional, Sequence

from sheet_music_mcp_core.errors import ProcessingError  # re-exported for server.py
from sheet_music_mcp_core.measures import select_measures
from sheet_music_mcp_core.output_commit import OutputCommitter

from .paper import fit_to_paper
from .score_check import renderable_score
from .score_header import with_header_credits
from .smufl_text import to_system_text

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Backend detection (cached at module load)
# ---------------------------------------------------------------------------

# MuseScore command names to try, in order of preference
_MUSESCORE_CMDS = ("mscore4", "musescore4", "musescore")


def _find_musescore_cmd() -> Optional[str]:
    for cmd in _MUSESCORE_CMDS:
        if shutil.which(cmd):
            return cmd
    return None


def _check_verovio() -> bool:
    try:
        import verovio  # noqa: F401
        return True
    except ImportError:
        return False


def _check_cairosvg() -> bool:
    try:
        import cairosvg  # noqa: F401
        return True
    except (ImportError, OSError):
        return False


# Cached at module load time
_MUSESCORE_CMD: Optional[str] = _find_musescore_cmd()
_VEROVIO_AVAILABLE: bool = _check_verovio()
_CAIROSVG_AVAILABLE: bool = _check_cairosvg()


def detect_backend() -> Optional[str]:
    """Return the active rendering backend: 'musescore', 'verovio', or None."""
    if _MUSESCORE_CMD:
        return "musescore"
    if _VEROVIO_AVAILABLE:
        return "verovio"
    return None


def musescore_available() -> bool:
    return _MUSESCORE_CMD is not None


def verovio_available() -> bool:
    return _VEROVIO_AVAILABLE


def cairosvg_available() -> bool:
    return _CAIROSVG_AVAILABLE


def get_health_status() -> dict:
    """Return a status dict describing all runtime dependencies.

    Safe to call at any time; no MCP imports.
    """
    backend = detect_backend()
    return {
        "server": "render-mcp",
        "status": "ok" if backend is not None else "degraded",
        "backend": backend,
        "musescore_available": musescore_available(),
        "verovio_available": verovio_available(),
        "cairosvg_available": cairosvg_available(),
        "notes": (
            []
            if backend is not None
            else [
                "No rendering backend found. "
                "Install MuseScore 4 or run: uv add verovio cairosvg"
            ]
        )
        + (
            [
                "cairosvg or libcairo2 not accessible — PNG/PDF output via Verovio "
                "will fail. Install libcairo2 and run: uv add cairosvg"
            ]
            if verovio_available() and not cairosvg_available()
            else []
        ),
    }


# Every output file goes through it: written to a temporary file, then published without
# replacing anything (core remediation C2).
_COMMITTER = OutputCommitter()

# ---------------------------------------------------------------------------
# Printed page layout (REN-6)
# ---------------------------------------------------------------------------

# Verovio page units are tenths of a millimeter (its default page is A4, 2100 x 2970), so
# 254 units make an inch; PDF points and PNG pixels are derived from that.
VEROVIO_UNITS_PER_INCH = 254
PAGE_SIZES = {"A4": (2100, 2970), "Letter": (2159, 2794)}
DEFAULT_PAGE_SIZE = "A4"


def print_options(page_size: str = DEFAULT_PAGE_SIZE) -> dict:
    """Verovio options for printed pages: breaks at the paper size, title and creators in the header.

    Pages are trimmed to their content (``adjustPageHeight``) and then put on the paper by
    ``paper.fit_to_paper``, which also shrinks a system taller than the paper instead of cutting it.
    """
    if page_size not in PAGE_SIZES:
        raise ProcessingError(
            f"Unknown page_size {page_size!r}.",
            "INVALID_PARAMETER",
            hint="Use one of: " + ", ".join(PAGE_SIZES) + ".",
        )
    width, height = PAGE_SIZES[page_size]
    return {
        "pageWidth": width,
        "pageHeight": height,
        "adjustPageHeight": True,
        "adjustPageWidth": False,
        "header": "auto",
        "footer": "none",
    }


def _print_toolkit(musicxml_str: str, page_size: str):
    """A Verovio toolkit with the score laid out on ``page_size`` pages, header credits added."""
    tk = _verovio_toolkit()
    tk.setOptions(print_options(page_size))
    if not tk.loadData(with_header_credits(musicxml_str)):
        raise ProcessingError("Verovio failed to load MusicXML", "INVALID_INPUT")
    return tk

# ---------------------------------------------------------------------------
# render_to_pdf
# ---------------------------------------------------------------------------

def render_to_pdf(
    musicxml_str: str,
    output_path: str,
    measures: Optional[Sequence[int]] = None,
    *,
    page_size: str = DEFAULT_PAGE_SIZE,
    committer: Optional[OutputCommitter] = None,
) -> tuple[str, int]:
    """Render a MusicXML score to a PDF file.

    Args:
        musicxml_str: MusicXML document as a string.
        output_path: Destination path for the PDF file; it must not exist.
        measures: Optional inclusive [start, end] printed measure numbers; only those bars
            are rendered (docs/conventions.md, Measure Ranges).
        page_size: Paper size of every page, a key of ``PAGE_SIZES`` (default A4).
        committer: Publishes the file exclusively; the module default when omitted.

    Returns:
        (output_path, page_count) tuple.

    Raises:
        ProcessingError: if the score cannot be drawn in full (INVALID_INPUT, see
            ``score_check``), no backend is available, the measure range is invalid
            (INVALID_PARAMETER), output_path exists by the time the file is published
            (INVALID_PARAMETER) or rendering fails.
    """
    musicxml_str = select_measures(renderable_score(musicxml_str), measures)
    backend = detect_backend()
    if backend is None:
        raise ProcessingError(
            "No rendering backend available. "
            "Install MuseScore 4 (https://musescore.org) or run: pip install verovio cairosvg",
            "PROCESSING_FAILED",
        )

    render = _render_pdf_musescore if backend == "musescore" else _render_pdf_verovio
    _, page_count = (committer or _COMMITTER).commit(
        output_path, lambda temporary: render(musicxml_str, str(temporary), page_size=page_size)
    )
    return output_path, page_count


def _render_pdf_musescore(musicxml_str: str, output_path: str, page_size: str = DEFAULT_PAGE_SIZE) -> tuple[str, int]:
    """Render via MuseScore CLI."""
    with tempfile.NamedTemporaryFile(suffix=".musicxml", delete=False, mode="w", encoding="utf-8") as f:
        f.write(musicxml_str)
        tmp_input = f.name

    try:
        Path(output_path).parent.mkdir(parents=True, exist_ok=True)
        result = subprocess.run(
            [_MUSESCORE_CMD, "-o", output_path, tmp_input],
            capture_output=True,
            text=True,
            timeout=120,
        )
        if result.returncode != 0:
            raise ProcessingError(
                f"MuseScore rendering failed (exit {result.returncode}): "
                f"{result.stderr.strip()}",
                "PROCESSING_FAILED",
            )
        # The committer's temporary file exists (empty) before MuseScore runs.
        if not Path(output_path).exists() or Path(output_path).stat().st_size == 0:
            raise ProcessingError(
                "MuseScore completed but did not produce a PDF file.",
                "PROCESSING_FAILED",
            )
        page_count = _get_pdf_page_count(output_path)
        return output_path, page_count
    finally:
        Path(tmp_input).unlink(missing_ok=True)


def _render_pdf_verovio(musicxml_str: str, output_path: str, page_size: str = DEFAULT_PAGE_SIZE) -> tuple[str, int]:
    """Render via Verovio → SVG → cairosvg → PDF."""
    import pypdf

    from . import cairo_output

    tk = _print_toolkit(musicxml_str, page_size)

    page_count = tk.getPageCount()
    if page_count == 0:
        raise ProcessingError("Score has no renderable pages", "PROCESSING_FAILED")

    Path(output_path).parent.mkdir(parents=True, exist_ok=True)

    # Render each page SVG → single-page PDF, then merge
    page_pdfs: list[bytes] = []
    for page_num in range(1, page_count + 1):
        svg = _drawn_page(tk, page_num, page_size)
        pdf_page = cairo_output.svg_to_pdf(svg, units_per_inch=VEROVIO_UNITS_PER_INCH)
        page_pdfs.append(pdf_page)

    if len(page_pdfs) == 1:
        Path(output_path).write_bytes(page_pdfs[0])
    else:
        writer = pypdf.PdfWriter()
        for pdf_bytes in page_pdfs:
            reader = pypdf.PdfReader(io.BytesIO(pdf_bytes))
            for page in reader.pages:
                writer.add_page(page)
        with open(output_path, "wb") as f:
            writer.write(f)

    return output_path, page_count


def _drawn_page(tk, page: int, page_size: str) -> str:
    """Page ``page`` as SVG on its paper; a page without a single measure is a failure, not a blank result."""
    svg = tk.renderToSVG(page)
    if 'class="measure"' not in svg:
        raise ProcessingError(
            f"Verovio drew no measure on page {page}.",
            "PROCESSING_FAILED",
            hint="Check the score with describe_score; it may hold no music Verovio can read.",
        )
    return fit_to_paper(svg, *PAGE_SIZES[page_size])


# ---------------------------------------------------------------------------
# render_to_image
# ---------------------------------------------------------------------------

def render_to_image(
    musicxml_str: str,
    page: int,
    fmt: str,
    dpi: int,
    output_path: str,
    measures: Optional[Sequence[int]] = None,
    *,
    background: str = "white",
    page_size: str = DEFAULT_PAGE_SIZE,
    committer: Optional[OutputCommitter] = None,
) -> dict:
    """Render a single page of a MusicXML score to PNG or SVG.

    Args:
        musicxml_str: MusicXML document as a string.
        page: Page number to render (1-indexed).
        fmt: Output format — "png" or "svg".
        dpi: Resolution for PNG output (ignored for SVG).
        output_path: Destination path for the image file; it must not exist.
        measures: Optional inclusive [start, end] printed measure numbers; only those bars
            are rendered, and ``page`` counts pages of the cut score.
        background: PNG page background, ``"white"`` (default) or ``"transparent"``.
        page_size: Paper size of the page layout, as for ``render_to_pdf``; ``dpi`` counts
            pixels per inch of that paper.
        committer: Publishes the file exclusively; the module default when omitted.

    Returns:
        dict with keys: image_path, format, page, total_pages, backend,
                        width_px, height_px (PNG only).

    Raises:
        ProcessingError: on a score that cannot be drawn in full (INVALID_INPUT), backend
            unavailability, invalid measure range or page, an
            output_path that exists by the time the file is published, or render failure.
    """
    musicxml_str = select_measures(renderable_score(musicxml_str), measures)
    backend = detect_backend()
    if backend is None:
        raise ProcessingError(
            "No rendering backend available. "
            "Install MuseScore 4 or run: pip install verovio cairosvg",
            "PROCESSING_FAILED",
        )

    render = _render_image_musescore if backend == "musescore" else _render_image_verovio
    result = (committer or _COMMITTER).commit(
        output_path,
        lambda temporary: render(
            musicxml_str, page, fmt, dpi, str(temporary), background=background, page_size=page_size
        ),
    )
    result["image_path"] = output_path
    return result


def _render_image_musescore(
    musicxml_str: str, page: int, fmt: str, dpi: int, output_path: str, **options
) -> dict:
    """Render image via MuseScore CLI."""
    if fmt not in ("png", "svg"):
        raise ProcessingError(
            f"Unsupported format {fmt!r}. Use 'png' or 'svg'.", "INVALID_PARAMETER"
        )

    suffix = f".{fmt}"
    with tempfile.NamedTemporaryFile(suffix=".musicxml", delete=False, mode="w", encoding="utf-8") as f:
        f.write(musicxml_str)
        tmp_input = f.name

    # MuseScore writes page images as output-N.ext
    with tempfile.TemporaryDirectory() as tmp_dir:
        stem = "render"
        tmp_out_base = str(Path(tmp_dir) / (stem + suffix))
        try:
            result = subprocess.run(
                [_MUSESCORE_CMD, "-o", tmp_out_base, tmp_input, "-r", str(dpi)],
                capture_output=True,
                text=True,
                timeout=120,
            )
        finally:
            Path(tmp_input).unlink(missing_ok=True)

        if result.returncode != 0:
            raise ProcessingError(
                f"MuseScore rendering failed (exit {result.returncode}): "
                f"{result.stderr.strip()}",
                "PROCESSING_FAILED",
            )

        # Find the generated file — MuseScore may add `-N` suffix for page N
        candidates = [
            Path(tmp_dir) / f"{stem}{suffix}",
            Path(tmp_dir) / f"{stem}-{page}{suffix}",
        ]
        found = next((c for c in candidates if c.exists()), None)
        if found is None:
            # Fallback: look for any file matching the pattern
            matches = list(Path(tmp_dir).glob(f"{stem}*{suffix}"))
            if not matches:
                raise ProcessingError(
                    "MuseScore completed but did not produce an image file.",
                    "PROCESSING_FAILED",
                )
            found = sorted(matches)[page - 1] if page <= len(matches) else matches[0]

        # Count total pages from all generated files
        all_pages = sorted(Path(tmp_dir).glob(f"{stem}*{suffix}"))
        total_pages = len(all_pages)

        Path(output_path).parent.mkdir(parents=True, exist_ok=True)
        import shutil as _shutil
        _shutil.copy2(str(found), output_path)

    result_dict: dict = {
        "image_path": output_path,
        "format": fmt,
        "page": page,
        "total_pages": total_pages,
        "backend": "musescore",
    }
    if fmt == "png":
        w, h = _get_image_dimensions(output_path)
        result_dict["width_px"] = w
        result_dict["height_px"] = h
    return result_dict


def _render_image_verovio(
    musicxml_str: str,
    page: int,
    fmt: str,
    dpi: int,
    output_path: str,
    background: str = "white",
    page_size: str = DEFAULT_PAGE_SIZE,
) -> dict:
    """Render image via Verovio → SVG (→ PNG if requested)."""
    if fmt not in ("png", "svg"):
        raise ProcessingError(
            f"Unsupported format {fmt!r}. Use 'png' or 'svg'.", "INVALID_PARAMETER"
        )

    tk = _print_toolkit(musicxml_str, page_size)

    total_pages = tk.getPageCount()
    if total_pages == 0:
        raise ProcessingError("Score has no renderable pages", "PROCESSING_FAILED")

    if page < 1 or page > total_pages:
        raise ProcessingError(
            f"Page {page} is out of range. Score has {total_pages} page(s).",
            "INVALID_PARAMETER",
        )

    svg = _drawn_page(tk, page, page_size)
    Path(output_path).parent.mkdir(parents=True, exist_ok=True)

    result_dict: dict = {
        "image_path": output_path,
        "format": fmt,
        "page": page,
        "total_pages": total_pages,
        "backend": "verovio",
    }

    if fmt == "svg":
        Path(output_path).write_text(svg, encoding="utf-8")
    else:
        from . import cairo_output

        # The SVG is sized in Verovio units (254 per inch); scale them to dpi pixels per inch.
        png_bytes = cairo_output.svg_to_png(svg, scale=dpi / VEROVIO_UNITS_PER_INCH, background=background)
        Path(output_path).write_bytes(png_bytes)
        w, h = _get_image_dimensions(output_path)
        result_dict["width_px"] = w
        result_dict["height_px"] = h

    return result_dict


# ---------------------------------------------------------------------------
# Page SVG for the Score Viewer (render_page_svg)
# ---------------------------------------------------------------------------

# Mirrors ui/packages/kit/src/score/paging.ts so a server-rendered page looks like one the
# viewer renders with Verovio WASM; both are checked against ui/.../layout-cases.json.
_BASE_SCALE = 40
_MIN_LAYOUT_WIDTH = 1500
_PAGE_ASPECT = 1.414
_MIN_SCALE = 1
_MAX_SCALE = 1000


def _js_round(value: float) -> int:
    """JavaScript's Math.round: halves go up (Python's round() goes to even)."""
    return math.floor(value + 0.5)


def _fit_width_scale(container_width: float, page_width: float) -> int:
    if not container_width > 0 or not page_width > 0:
        return 100
    return min(_MAX_SCALE, max(_MIN_SCALE, _js_round(container_width / page_width * 100)))


def page_layout(container_width: float, zoom: float) -> dict:
    """Verovio ``scale``, ``pageWidth`` and ``pageHeight`` for a viewer width and zoom (paging.ts layoutFor)."""
    scale = _js_round(zoom * _BASE_SCALE)
    wanted = _js_round((container_width * 100) / scale)
    if wanted >= _MIN_LAYOUT_WIDTH:
        page_width = wanted
    else:
        scale = min(scale, _fit_width_scale(container_width, _MIN_LAYOUT_WIDTH))
        page_width = _MIN_LAYOUT_WIDTH
    return {"scale": scale, "pageWidth": page_width, "pageHeight": _js_round(page_width * _PAGE_ASPECT)}


def _viewer_options(layout: dict) -> dict:
    # Same as ScoreView.applyLayout(); smuflTextFont stays Verovio's "embedded" default (see
    # docs/architecture.md: no mode shows tempo note glyphs under the spec's default CSP).
    return {**layout, "adjustPageHeight": True, "breaks": "auto", "footer": "none"}


def _verovio_toolkit():
    from importlib.resources import files

    import verovio

    # verovio sets its default resource path per thread, on the importing thread only; a toolkit
    # made on a worker thread would otherwise look for fonts at the wheel's build-time path (and
    # print font errors on construction, hence no fonts until the path is set).
    toolkit = verovio.toolkit(False)
    toolkit.setResourcePath(str(files("verovio") / "data"))
    return toolkit


TEXT_FONTS = ("embedded", "system")


class SvgPageRenderer:
    """Renders single pages of the last score it was given, re-parsing only a new score.

    The viewer pages and zooms through one score with a call per page, so the parsed score is
    kept by content hash and a new width or zoom only re-flows it. One score at a time keeps
    memory flat; a second viewer showing another score just reloads.
    """

    def __init__(self, toolkit_factory: Callable[[], object] = _verovio_toolkit):
        self._toolkit_factory = toolkit_factory
        self._toolkit = None
        self._score_hash: str | None = None
        self._layout: dict | None = None

    def render(
        self, musicxml: str, page: int, width_px: int, zoom: float, text_font: str = "embedded"
    ) -> dict:
        """``{"svg", "page", "page_count"}`` for ``page`` laid out at ``width_px`` and ``zoom``.

        ``text_font`` is ``embedded`` (Verovio's own ``data:`` text font) or ``system`` (tempo
        notes as Unicode symbols, for hosts whose CSP blocks that font).

        Raises:
            ProcessingError: INVALID_INPUT if Verovio cannot read or fully draw the score
                (``score_check``), INVALID_PARAMETER
                (hint: the page range) if ``page`` is past the last page of this layout or
                ``text_font`` is not a known mode.
        """
        if text_font not in TEXT_FONTS:
            raise ProcessingError(
                "Unknown text_font.",
                "INVALID_PARAMETER",
                hint="Use one of: " + ", ".join(TEXT_FONTS) + ".",
            )
        layout = page_layout(width_px, zoom)
        toolkit = self._toolkit_for(musicxml, layout)
        page_count = toolkit.getPageCount()
        if page_count < 1:
            raise ProcessingError("Score has no renderable pages", "PROCESSING_FAILED")
        if not 1 <= page <= page_count:
            raise ProcessingError(
                f"Page {page} is out of range.",
                "INVALID_PARAMETER",
                hint=f"This score has pages 1–{page_count} at this width and zoom.",
            )
        svg = toolkit.renderToSVG(page)
        if text_font == "system":
            svg = to_system_text(svg)
        return {"svg": svg, "page": page, "page_count": page_count}

    def _toolkit_for(self, musicxml: str, layout: dict):
        score_hash = hashlib.sha256(musicxml.encode("utf-8")).hexdigest()
        if score_hash != self._score_hash:
            # Forget the old score first, so a failed load never leaves a stale one cached.
            self._toolkit = self._score_hash = None
            toolkit = self._toolkit_factory()
            toolkit.setOptions(_viewer_options(layout))
            if not toolkit.loadData(renderable_score(musicxml)):
                raise ProcessingError("Verovio failed to load MusicXML", "INVALID_INPUT")
            self._toolkit, self._score_hash, self._layout = toolkit, score_hash, layout
        elif layout != self._layout:
            self._toolkit.setOptions(_viewer_options(layout))
            self._toolkit.redoLayout()
            self._layout = layout
        return self._toolkit


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _get_pdf_page_count(pdf_path: str) -> int:
    """Return the page count of a PDF file."""
    try:
        import pypdf
        with open(pdf_path, "rb") as f:
            reader = pypdf.PdfReader(f)
            return len(reader.pages)
    except Exception:
        return 0


def _get_image_dimensions(image_path: str) -> tuple[int, int]:
    """Return (width, height) in pixels for a PNG/image file."""
    from PIL import Image
    with Image.open(image_path) as img:
        return img.size
