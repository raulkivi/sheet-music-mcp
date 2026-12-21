"""Utility functions for OMR MCP server."""

import base64
import binascii
import os
import re
import shutil
import tempfile
import threading
from pathlib import Path
from typing import BinaryIO, NamedTuple, Optional, Tuple
from PIL import Image
import logging
from sheet_music_mcp_core.errors import ProcessingError

from .stale_temp import private_temp_prefix

# Moved to the shared core in UX Wave 2; re-exported so existing imports keep working.
from sheet_music_mcp_core.paths import confine_output_path  # noqa: F401

logger = logging.getLogger(__name__)

SUPPORTED_IMAGE_FORMATS = {".png", ".jpg", ".jpeg"}
# A PDF is a source, not an image: it is rasterized into page images first (needs the `pdf` extra).
SUPPORTED_SOURCE_FORMATS = SUPPORTED_IMAGE_FORMATS | {".pdf"}
PDF_RASTER_DPI = 300  # Audiveris needs about 300 DPI; an A4 page is then 2480 x 3508 px
# Bounds for untrusted PDFs: a tiny file can declare thousands of pages or a gigantic MediaBox.
MAX_PDF_PAGES = 50
MAX_PAGE_LONG_SIDE_PX = 6000  # an A3 page at 300 DPI is 4961 px
_PDFIUM_LOCK = threading.Lock()  # pdfium is not thread-safe; also bounds peak memory
PDF_EXTRA_HINT = "Install the PDF extra: uv sync --extra pdf (in omr-mcp/)"
MAX_IMAGE_SIZE = 50 * 1024 * 1024  # 50MB

# Audiveris resolution pre-check. Pixel size only: DPI metadata is unreliable
# (phone JPEGs usually claim 72 DPI whatever their real resolution). An A4 page at
# 300 DPI is 2480 x 3508 px, so ~2500 px on the long side is the realistic floor;
# Audiveris rejects images well below that after a slow start-up.
RESOLUTION_MIN_LONG_SIDE_PX = 1500  # below this: fail before running Audiveris
RESOLUTION_RECOMMENDED_LONG_SIDE_PX = 2500  # below this: run, but warn
RESOLUTION_LOW_WARNING = "low resolution; recognition may fail"
RESOLUTION_HINT = (
    "Audiveris needs about 300 DPI: rescan or photograph closer "
    f"(at least {RESOLUTION_RECOMMENDED_LONG_SIDE_PX} px on the long side)"
)
_DATA_URL_PREFIX = re.compile(r"^data:[^,]*;base64,(.*)$", re.IGNORECASE | re.DOTALL)


def _base64_payload(value: str) -> str:
    if value.lower().startswith("data:"):
        match = _DATA_URL_PREFIX.fullmatch(value)
        if match is None:
            raise ValueError("data URL must use the base64 encoding")
        value = match.group(1)
    return "".join(value.split())


def _decode_base64(value: str) -> bytes:
    payload = _base64_payload(value)
    if not payload:
        raise ValueError("base64 data is empty")
    padding = (-len(payload)) % 4
    if padding:
        payload += "=" * padding
    try:
        return base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError("invalid base64 data") from error


# Leading bytes of the image formats Pillow reads (and of a PDF), to tell inline data from a path.
_IMAGE_MAGIC = (
    b"\x89PNG\r\n\x1a\n",
    b"\xff\xd8\xff",
    b"GIF87a",
    b"GIF89a",
    b"BM",
    b"II*\x00",
    b"MM\x00*",
    b"%PDF-",
)
# Pillow format names of the images the engines take.
_ACCEPTED_PILLOW_FORMATS = {"PNG", "JPEG", "MPO"}


def _looks_like_image(data: bytes) -> bool:
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return True
    return data.startswith(_IMAGE_MAGIC)


def is_base64_image_data(value: str) -> bool:
    """Whether ``value`` is inline image data rather than a path (OMR-11).

    A ``data:`` URL always is. Otherwise the text must decode as strict base64 to the bytes of an
    image (or PDF) file: many paths are valid base64 too, so decoding alone does not decide. This
    deliberately checks the decoded bytes rather than length or path separators: base64 images
    commonly contain ``/`` and small fixtures can be shorter than a path heuristic.
    """
    if value.lower().startswith("data:"):
        return True
    try:
        return _looks_like_image(_decode_base64(value))
    except (TypeError, ValueError):
        return False


IMAGE_NOT_FOUND = "Image file not found"
_COPY_CHUNK_BYTES = 1024 * 1024


class RefusedInput(str):
    """A caller's page the server refused before recognition, reported by the engine as that page's
    error (FILE_NOT_FOUND, UNSUPPORTED_FORMAT, FILE_TOO_LARGE), as if it had checked the file.

    The string is a path in a private temporary folder that never exists, so a preview or staff
    count tried on it finds nothing and the caller's name is never opened again.
    """

    error: ProcessingError

    def __new__(cls, placeholder: str, error: ProcessingError) -> "RefusedInput":
        value = super().__new__(cls, placeholder)
        value.error = error
        return value


def check_source_suffix(name: str, supported: Optional[set[str]] = None) -> None:
    """UNSUPPORTED_FORMAT unless ``name`` ends in one of ``supported``.

    Default: PNG or JPEG, or PDF too with the ``pdf`` extra.
    """
    suffix = Path(name).suffix
    if supported is None:
        supported = SUPPORTED_SOURCE_FORMATS if pdf_support_available() else SUPPORTED_IMAGE_FORMATS
    if suffix.lower() not in supported:
        raise ProcessingError(
            f"Unsupported format: {suffix[:16]}. Supported: {', '.join(sorted(supported))}",
            "UNSUPPORTED_FORMAT",
        )


def copy_to_private_file(
    source: BinaryIO, name: str, *, max_bytes: Optional[int] = None, kind: str = "File"
) -> Path:
    """Copy an open input into ``<temp>/omr-src-<random>/<name>`` for an engine that needs a path.

    The folder is new and private (0700) and the file is created exclusively (0600), so nobody
    else can swap it; only the last component of ``name`` is used. The limit is enforced while
    copying, not by ``stat``: past ``max_bytes`` the copy stops, the folder is removed and
    ProcessingError FILE_TOO_LARGE ("<kind> too large: ...") is raised. ``max_bytes`` defaults to
    ``MAX_IMAGE_SIZE``. The caller owns the file and its folder (remove both, as ``owned_paths``
    are).
    """
    if max_bytes is None:
        max_bytes = MAX_IMAGE_SIZE
    folder = Path(tempfile.mkdtemp(prefix=private_temp_prefix("omr-src-")))
    target = folder / (Path(name).name or "input")
    try:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0) | getattr(os, "O_CLOEXEC", 0)
        with os.fdopen(os.open(target, flags, 0o600), "wb") as copy:
            copied = 0
            while chunk := source.read(min(_COPY_CHUNK_BYTES, max_bytes + 1 - copied)):
                copied += len(chunk)
                if copied > max_bytes:
                    raise ProcessingError(
                        f"{kind} too large: {_reported_size(source, max_bytes)} bytes (max: {max_bytes} bytes)",
                        "FILE_TOO_LARGE",
                    )
                copy.write(chunk)
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    return target


def _reported_size(source: BinaryIO, max_bytes: int) -> str:
    """The file's size for the message, or "more than <max>" when stat cannot tell."""
    try:
        size = os.fstat(source.fileno()).st_size
    except (AttributeError, OSError, ValueError):  # io.UnsupportedOperation is both
        size = 0
    return str(size) if size > max_bytes else f"more than {max_bytes}"


def check_image_file(image_path: str) -> None:
    """The FR-5 checks for an image path; raises ProcessingError with the documented code.

    FILE_NOT_FOUND: missing or not a regular file. UNSUPPORTED_FORMAT: a suffix other than PNG or
    JPEG (or PDF with the ``pdf`` extra), or image content of another format. FILE_TOO_LARGE: over
    ``MAX_IMAGE_SIZE``. INVALID_INPUT: Pillow cannot read it. Messages hold no path.
    """
    path = Path(image_path)
    if not path.is_file():
        raise ProcessingError(IMAGE_NOT_FOUND, "FILE_NOT_FOUND")
    check_source_suffix(path.name)
    size = path.stat().st_size
    if size > MAX_IMAGE_SIZE:
        raise ProcessingError(
            f"File too large: {size} bytes (max: {MAX_IMAGE_SIZE} bytes)", "FILE_TOO_LARGE"
        )
    if path.suffix.lower() == ".pdf":
        return  # Pillow cannot open a PDF; rasterize_pdf reports unreadable ones.
    try:
        with Image.open(path) as img:
            fmt = img.format
            img.verify()
    except Exception as e:
        # Pillow's message names the file; keep it in the log and out of the tool result.
        logger.warning("Unreadable image: %s", e)
        raise ProcessingError(
            "Invalid image file: it could not be read as a PNG or JPEG image", "INVALID_INPUT"
        ) from None
    if fmt not in _ACCEPTED_PILLOW_FORMATS:
        raise ProcessingError(
            f"Unsupported image format: {fmt}. Supported: PNG, JPEG", "UNSUPPORTED_FORMAT"
        )


class ResolutionCheck(NamedTuple):
    """Result of :func:`check_resolution`.

    ``verdict`` is ``"ok"``, ``"low"`` (run, but warn) or ``"too_small"`` (refuse).
    ``message`` is ``None`` for ``"ok"``.
    """

    long_side_px: int
    verdict: str
    message: Optional[str]


def check_resolution(path) -> ResolutionCheck:
    """Classify an image by the pixel length of its longest side.

    Reads only the image header. Raises ``OSError`` (incl. Pillow's
    ``UnidentifiedImageError``) if the file can't be read as an image.
    """
    with Image.open(path) as img:
        long_side = max(img.size)
    if long_side < RESOLUTION_MIN_LONG_SIDE_PX:
        return ResolutionCheck(
            long_side,
            "too_small",
            f"Image is too small for Audiveris: {long_side} px on the long side "
            f"(minimum {RESOLUTION_MIN_LONG_SIDE_PX} px)",
        )
    if long_side < RESOLUTION_RECOMMENDED_LONG_SIDE_PX:
        return ResolutionCheck(long_side, "low", RESOLUTION_LOW_WARNING)
    return ResolutionCheck(long_side, "ok", None)

def _load_pdfium():
    try:
        import pypdfium2
    except ImportError as error:
        raise ProcessingError(
            "PDF input needs the pypdfium2 package, which is not installed",
            "PDF_SUPPORT_MISSING",
            hint=PDF_EXTRA_HINT,
        ) from error
    return pypdfium2


def require_pdf_support() -> None:
    """Raise ProcessingError PDF_SUPPORT_MISSING (with a hint) without the ``pdf`` extra."""
    _load_pdfium()


def pdf_support_available() -> bool:
    """Whether the optional PDF rasterizer (pypdfium2) imports."""
    try:
        _load_pdfium()
    except ProcessingError:
        return False
    return True


def is_pdf_path(path: str) -> bool:
    return Path(path).suffix.lower() == ".pdf"


def rasterize_pdf(path, dpi: int = PDF_RASTER_DPI) -> list[Path]:
    """Render every page of a PDF to a PNG in a fresh temporary folder; paths in page order.

    The caller owns the files and the folder: remove them with :func:`cleanup_pdf_pages`.
    Raises ``ProcessingError`` ``PDF_SUPPORT_MISSING`` without the ``pdf`` extra and
    ``UNSUPPORTED_FORMAT`` for an encrypted, corrupt or empty PDF.
    """
    pdfium = _load_pdfium()
    if Path(path).stat().st_size > MAX_IMAGE_SIZE:
        raise ProcessingError(
            f"PDF too large: {Path(path).stat().st_size} bytes (max: {MAX_IMAGE_SIZE} bytes)",
            "FILE_TOO_LARGE",
        )
    with _PDFIUM_LOCK:
        return _rasterize(pdfium, path, dpi)


def _rasterize(pdfium, path, dpi: int) -> list[Path]:
    unsupported = ProcessingError(
        "The PDF cannot be read: it is encrypted, damaged or has no pages",
        "UNSUPPORTED_FORMAT",
        hint="Remove the password or export the score again as a PDF with at least one page",
    )
    try:
        document = pdfium.PdfDocument(str(path))
    except pdfium.PdfiumError as error:
        raise unsupported from error
    folder = Path(tempfile.mkdtemp(prefix=private_temp_prefix("omr-pdf-")))
    try:
        try:
            if len(document) == 0:
                raise unsupported
            if len(document) > MAX_PDF_PAGES:
                raise ProcessingError(
                    f"The PDF has {len(document)} pages; at most {MAX_PDF_PAGES} are accepted",
                    "INVALID_INPUT",
                    hint="Split the PDF and recognize it in several requests",
                )
            pages: list[Path] = []
            for number in range(len(document)):
                page = document[number]
                try:
                    width, height = page.get_size()  # PDF points
                    scale = min(dpi / 72, MAX_PAGE_LONG_SIDE_PX / max(width, height, 1))
                    image = page.render(scale=scale).to_pil().convert("RGB")
                finally:
                    page.close()
                target = folder / f"page-{number + 1:03d}.png"
                image.save(target)
                pages.append(target)
        finally:
            document.close()
    except pdfium.PdfiumError as error:
        shutil.rmtree(folder, ignore_errors=True)
        raise unsupported from error
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    return pages


_PDF_MIME_PREFIX = re.compile(r"^data:application/pdf[;,]", re.IGNORECASE)
_NO_MIME_PREFIX = re.compile(r"^data:(;|,)", re.IGNORECASE)


def inline_pdf_bytes(value: str) -> Optional[bytes]:
    """The decoded bytes when ``value`` is inline PDF data, else ``None``.

    Inline PDF means a ``data:application/pdf;base64,`` URL, or base64 data (with or without a
    MIME-less ``data:`` prefix) that decodes to bytes starting with ``%PDF-``. Invalid base64
    is not a PDF: the caller reports it as an image error.
    """
    stripped = value.lstrip()
    is_data_url = stripped.lower().startswith("data:")
    declared_pdf = bool(_PDF_MIME_PREFIX.match(stripped))
    if is_data_url and not declared_pdf and not _NO_MIME_PREFIX.match(stripped):
        return None  # another declared type, e.g. image/png
    try:
        data = _decode_base64(value)
    except (TypeError, ValueError):
        return None
    return data if declared_pdf or data.startswith(b"%PDF-") else None


def rasterize_pdf_bytes(data: bytes, dpi: int = PDF_RASTER_DPI) -> list[Path]:
    """:func:`rasterize_pdf` for PDF bytes (an inline PDF); same limits, ownership and errors.

    The bytes go to a temporary ``.pdf`` that is removed before returning.
    """
    _load_pdfium()  # PDF_SUPPORT_MISSING before any work
    if len(data) > MAX_IMAGE_SIZE:  # decoded size, checked before anything is written
        raise ProcessingError(
            f"PDF too large: {len(data)} bytes (max: {MAX_IMAGE_SIZE} bytes)",
            "FILE_TOO_LARGE",
        )
    folder = Path(tempfile.mkdtemp(prefix=private_temp_prefix("omr-pdf-src-")))
    try:
        source = folder / "inline.pdf"
        source.write_bytes(data)
        return rasterize_pdf(source, dpi)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def cleanup_pdf_pages(pages) -> None:
    """Remove rasterized pages and the folder :func:`rasterize_pdf` made for them."""
    folders = {Path(page).parent for page in pages}
    for folder in folders:
        shutil.rmtree(folder, ignore_errors=True)


def validate_image_path(image_path: str) -> Tuple[bool, Optional[str]]:
    """``check_image_file`` as ``(is_valid, error_message)``."""
    try:
        check_image_file(image_path)
    except ProcessingError as e:
        return False, str(e)
    return True, None


def decode_base64_to_file(base64_data: str) -> str:
    """Decode inline image data to an owned temporary file and check it like a path (FR-5).

    Raises ProcessingError: INVALID_INPUT for bad base64 or unreadable bytes, UNSUPPORTED_FORMAT
    for an image that is not PNG or JPEG, FILE_TOO_LARGE past ``MAX_IMAGE_SIZE``. The caller owns
    the returned file; on an error nothing is left behind.
    """
    try:
        image_bytes = _decode_base64(base64_data)
    except ValueError as e:
        raise ProcessingError(f"Failed to decode base64 image: {e}", "INVALID_INPUT") from None
    suffix = ".jpg" if image_bytes.startswith(b"\xff\xd8") else ".png"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as temp_file:
        temp_file.write(image_bytes)
        owned_path = Path(temp_file.name)
    try:
        check_image_file(str(owned_path))
    except BaseException:
        owned_path.unlink(missing_ok=True)
        raise
    return str(owned_path)


def decode_base64_image(base64_data: str, output_path: Optional[str] = None) -> Tuple[bool, str]:
    """
    Decode base64 image data and save to a temporary file.

    Args:
        base64_data: Base64 encoded image data
        output_path: Optional path to save the decoded image

    Returns:
        Tuple of (success, file_path_or_error_message)
    """
    if output_path is None:
        try:
            return True, decode_base64_to_file(base64_data)
        except ProcessingError as e:
            return False, str(e)
    try:
        image_bytes = _decode_base64(base64_data)
        Path(output_path).write_bytes(image_bytes)
        is_valid, error = validate_image_path(output_path)
        if not is_valid:
            return False, error
        return True, output_path
    except Exception as error:
        logger.error("Failed to decode base64 image: %s", error)
        return False, f"Failed to decode base64 image: {error}"


def format_file_size(size_bytes: int) -> str:
    """Format file size in human-readable format."""
    for unit in ["B", "KB", "MB", "GB"]:
        if size_bytes < 1024:
            return f"{size_bytes:.1f} {unit}"
        size_bytes /= 1024
    return f"{size_bytes:.1f} TB"

def get_image_info(image_path: str) -> dict:
    """Get basic information about an image file."""
    try:
        path = Path(image_path)
        with Image.open(path) as img:
            return {
                "width": img.width,
                "height": img.height,
                "format": img.format,
                "mode": img.mode,
                "file_size": path.stat().st_size,
                "file_size_formatted": format_file_size(path.stat().st_size)
            }
    except Exception as e:
        logger.error(f"Failed to get image info for {image_path}: {str(e)}")
        return {"error": str(e)}

