import mcp.server.stdio
from mcp.server import Server
from mcp.types import CallToolResult, TextContent, Tool, ToolAnnotations
from sheet_music_mcp_core.annotations import READ_ONLY, SESSION_STATE, WRITES_FILE_DOWNLOADS
from sheet_music_mcp_core.artifacts import MAX_CHUNK_BYTES, FileArtifactStore, chunk_payload
from sheet_music_mcp_core.blocking import run_blocking
from sheet_music_mcp_core.content import error_content, file_link, processing_error_content
from sheet_music_mcp_core.errors import ProcessingError, public_message
from sheet_music_mcp_core.health import HEALTH_OUTPUT_SCHEMA, setup_doctor_resource
from sheet_music_mcp_core.paths import (
    PathPolicyError,
    confine_input_path,
    max_score_bytes,
    open_confined_input,
    read_roots,
)
from sheet_music_mcp_core.references import RETURN_PROPERTY, SCORE_MIME_TYPE, client_roots, deliver_score
from sheet_music_mcp_core.scores import read_score_file, score_summary
from sheet_music_mcp_core.ui import (
    PackageAssetSource,
    UiRegistry,
    UiResource,
    client_supports_ui,
)
from sheet_music_mcp_core.wiring import make_handlers, make_resource_handlers
import asyncio
import json
import logging
import os
import tempfile
import time

from . import __version__
from .health import build_health_report
from .omr_engine import recognize_image, recognize_image_to_file, recognize_images, health_check as _engine_health_check
from .recognition_warnings import build_warnings
from .stale_temp import private_temp_prefix, sweep_stale_temp_folders
from .presenter import (
    JOB_START_OUTPUT_SCHEMA,
    JOB_STATUS_OUTPUT_SCHEMA,
    PREVIEW_OUTPUT_SCHEMA,
    RECOGNITION_OUTPUT_SCHEMA,
    SCORE_OUTPUT_SCHEMA,
    present_preview,
    present_recognition,
    present_score,
)
from .previews import ReviewJobs, write_source_preview
from .recognition_jobs import RecognitionJobs
from .staff_estimate import estimate_staves
from .utils import (
    IMAGE_NOT_FOUND,
    SUPPORTED_IMAGE_FORMATS,
    RefusedInput,
    check_source_suffix,
    copy_to_private_file,
    decode_base64_to_file,
    is_base64_image_data,
    inline_pdf_bytes,
    is_pdf_path,
    pdf_support_available,
    rasterize_pdf,
    rasterize_pdf_bytes,
    require_pdf_support,
)

# Set up logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Sent to the client at initialize (docs/conventions.md, Server Instructions).
INSTRUCTIONS = (
    "Converts photos or scans of printed sheet music (PNG or JPEG) to MusicXML. "
    "For choir (SATB, multi-staff) scores use engine='audiveris' with 300+ DPI images; the default "
    "oemer engine merges the staves into one part. recognize_sheets merges several pages into one score. "
    "Studio clients that need reload-safe progress or cancellation use start_recognition, "
    "get_recognition_job and cancel_recognition. "
    "First use downloads models (oemer ~100 MB, Audiveris ~80 MB) and a page can take minutes. "
    "Large results come back as a musicxml_path (a file) plus a short score_summary instead of the "
    "MusicXML text; pass that path on to other servers' tools as their musicxml_path parameter "
    "rather than copying the score."
)

MUSICXML_MIME_TYPE = SCORE_MIME_TYPE
# File name stem of scores that recognize_sheet / recognize_sheets write in 'path' mode.
RECOGNIZED_STEM = "recognized"

RECOGNITION_REVIEW = UiResource(
    "ui://omr/recognition-review",
    "recognition-review.html",
    "Recognition Review",
    "Shows the photographed page next to the recognised score and warns when a choir score was flattened.",
)

SETUP_DOCTOR = setup_doctor_resource("omr")

# Reads the HTML packaged under omr_mcp/ui/assets/; tests replace ui_registry with in-memory
# assets. Without a UI build the app is hidden and the tools carry no _meta.ui.
DEFAULT_UI_REGISTRY = UiRegistry(
    [RECOGNITION_REVIEW, SETUP_DOCTOR],
    PackageAssetSource("omr_mcp"),
)
ui_registry = DEFAULT_UI_REGISTRY

# Source previews live in the output root and are served by opaque id (never by path).
artifact_store = FileArtifactStore()
review_jobs = ReviewJobs()


async def list_tools():
    return [
        Tool(
            name="recognize_sheet",
            title="Recognize sheet music",
            annotations=ToolAnnotations(**WRITES_FILE_DOWNLOADS),
            description=(
                "Recognize music notation from an image and return MusicXML. Small scores come back "
                "inline as 'musicxml'; large ones (return='auto', the default) are written to a file "
                "and come back as 'musicxml_path' plus a short 'score_summary' (title, parts with IDs "
                "and ranges, measures, key, time, tempo). Pass that path to other tools as "
                "musicxml_path. Use return='inline' to always get the text, return='path' to always "
                "get a file."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "image": {
                        "type": "string",
                        "description": "File path or base64-encoded image data (a one-page PDF path or data:application/pdf;base64 URL also works with the pdf extra). A path must be inside the output folder, the client's roots or a folder in SHEET_MUSIC_INPUT_ROOTS."
                    },
                    "format": {
                        "type": "string",
                        "enum": ["path", "base64"],
                        "description": "Input format hint: 'path' or 'base64' (auto-detected if omitted)"
                    },
                    "engine": {
                        "type": "string",
                        "enum": ["oemer", "audiveris"],
                        "description": (
                            "OMR backend to use. 'oemer' (default) is fast and works well for "
                            "single/two-staff scores. 'audiveris' correctly separates multi-staff "
                            "choir scores (SATB) into simultaneous parts, where oemer either "
                            "flattens them into one part or fails outright — but requires 300+ DPI "
                            "source images and downloads a much larger (~80 MB) engine on first use."
                        )
                    },
                    **RETURN_PROPERTY,
                },
                "required": ["image"]
            },
            output_schema=RECOGNITION_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(RECOGNITION_REVIEW),
        ),
        Tool(
            name="recognize_sheet_to_file",
            title="Recognize sheet music to file",
            annotations=ToolAnnotations(**WRITES_FILE_DOWNLOADS),
            description=(
                "Process sheet music image and save MusicXML result to filesystem. Returns the "
                "output_path (pass it to other tools as musicxml_path) and a short score_summary "
                "of the written score."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "input_path": {
                        "type": "string",
                        "description": "Path to input image. A path must be inside the output folder, the client's roots or a folder in SHEET_MUSIC_INPUT_ROOTS."
                    },
                    "output_path": {
                        "type": "string",
                        "description": "Path for output MusicXML file (auto-generated if omitted)"
                    },
                    "engine": {
                        "type": "string",
                        "enum": ["oemer", "audiveris"],
                        "description": "OMR backend to use — see recognize_sheet's 'engine' parameter."
                    }
                },
                "required": ["input_path"]
            }
        ),
        Tool(
            name="recognize_sheets",
            title="Recognize multi-page sheet music",
            annotations=ToolAnnotations(**WRITES_FILE_DOWNLOADS),
            description=(
                "Process multiple pages of sheet music in order and return a single merged MusicXML. "
                "Like recognize_sheet, a large merged score (return='auto', the default) comes back "
                "as 'musicxml_path' plus a 'score_summary' instead of inline 'musicxml'; pass that "
                "path to other tools as musicxml_path. return='inline' or 'path' forces either form."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "images": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Ordered list of image file paths (or PDF paths when the pdf extra is installed; each PDF page becomes one page, reported in page_sources) or base64-encoded images; an inline PDF is a data:application/pdf;base64 URL, named inline PDF (numbered when there are several) in page_sources. A path must be inside the output folder, the client's roots or a folder in SHEET_MUSIC_INPUT_ROOTS."
                    },
                    "engine": {
                        "type": "string",
                        "enum": ["oemer", "audiveris"],
                        "description": "OMR backend to use — see recognize_sheet's 'engine' parameter."
                    },
                    **RETURN_PROPERTY,
                },
                "required": ["images"]
            },
            output_schema=RECOGNITION_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(RECOGNITION_REVIEW),
        ),
        Tool(
            name="start_recognition",
            title="Start recognition job",
            annotations=ToolAnnotations(**WRITES_FILE_DOWNLOADS),
            description=(
                "Start multi-page recognition in a durable, cancellable server-side job. The "
                "request returns immediately with a job_id; poll get_recognition_job for progress "
                "and use cancel_recognition to stop or reject its result."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "images": {
                        "type": "array",
                        "items": {"type": "string"},
                        "minItems": 1,
                        "description": "Ordered image paths (PNG, JPEG, or PDF when the pdf extra is installed) or base64-encoded images. A path must be inside the output folder, the client's roots or a folder in SHEET_MUSIC_INPUT_ROOTS.",
                    },
                    "engine": {
                        "type": "string",
                        "enum": ["oemer", "audiveris"],
                        "description": "OMR backend; defaults to oemer",
                    },
                },
                "required": ["images"],
                "additionalProperties": False,
            },
            output_schema=JOB_START_OUTPUT_SCHEMA,
        ),
        Tool(
            name="get_recognition_job",
            title="Recognition job status",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "Read durable progress and the terminal recognition summary for a job started "
                "by start_recognition. The score remains behind get_recognized_score."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "job_id": {
                        "type": "string",
                        "description": "Opaque job_id from start_recognition",
                    },
                },
                "required": ["job_id"],
                "additionalProperties": False,
            },
            output_schema=JOB_STATUS_OUTPUT_SCHEMA,
        ),
        Tool(
            name="cancel_recognition",
            title="Cancel recognition job",
            annotations=ToolAnnotations(**SESSION_STATE),
            description=(
                "Cancel a queued or running recognition job. The server terminates Audiveris when "
                "possible and blocks any late in-process result from being published."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "job_id": {
                        "type": "string",
                        "description": "Opaque job_id from start_recognition",
                    },
                },
                "required": ["job_id"],
                "additionalProperties": False,
            },
            output_schema=JOB_STATUS_OUTPUT_SCHEMA,
        ),
        Tool(
            name="get_recognized_score",
            title="Recognised score",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "For the Recognition Review app only: the MusicXML an earlier recognition produced, "
                "so the app can draw it. Takes the job_id from recognize_sheet or recognize_sheets, "
                "never a path."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "job_id": {"type": "string", "description": "job_id from a recognition result"},
                },
                "required": ["job_id"],
                "additionalProperties": False,
            },
            output_schema=SCORE_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(RECOGNITION_REVIEW, app_only=True),
        ),
        Tool(
            name="get_source_preview",
            title="Source page preview",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "For the Recognition Review app only: a downscaled JPEG (at most 1600 px) of an input "
                "page of an earlier recognition, read in base64 chunks. Takes the job_id from "
                "recognize_sheet or recognize_sheets, never a path."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "job_id": {"type": "string", "description": "job_id from a recognition result"},
                    "page": {"type": "integer", "minimum": 1, "default": 1, "description": "1-based page"},
                    "offset": {"type": "integer", "minimum": 0, "default": 0, "description": "First byte to read"},
                    "length": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": MAX_CHUNK_BYTES,
                        "default": MAX_CHUNK_BYTES,
                        "description": "Bytes to read",
                    },
                },
                "required": ["job_id"],
                "additionalProperties": False,
            },
            output_schema=PREVIEW_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(RECOGNITION_REVIEW, app_only=True),
        ),
        Tool(
            name="list_capabilities",
            title="OMR capabilities",
            annotations=ToolAnnotations(**READ_ONLY),
            description="List supported formats and available tools for this OMR server",
            input_schema={
                "type": "object",
                "properties": {},
                "required": []
            }
        ),
        Tool(
            name="list_supported_formats",
            title="OMR formats (deprecated)",
            annotations=ToolAnnotations(**READ_ONLY),
            description="(Deprecated — use list_capabilities) List supported input and output formats",
            input_schema={
                "type": "object",
                "properties": {},
                "required": []
            }
        ),
        Tool(
            name="health_check",
            title="OMR health check",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "Check that all runtime dependencies are available and return a "
                "human-readable status summary. Use this to verify the server is "
                "set up correctly, especially on first run."
            ),
            input_schema={
                "type": "object",
                "properties": {},
                "required": []
            },
            output_schema=HEALTH_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(SETUP_DOCTOR),
        ),
    ]

def _detect_input_format(image: str, format_hint: str | None) -> str:
    """Detect if input is a file path or base64 data."""
    if format_hint:
        return format_hint
    if image.lower().startswith("data:") or not os.path.isfile(image):
        if is_base64_image_data(image):
            return "base64"
    return "path"


class _ResolvedImages(list[str]):
    def __init__(self, paths=(), owned_paths=(), originals=None):
        super().__init__(paths)
        self.owned_paths = list(owned_paths)
        # {"file", "page"} per path; filled only when an input was a PDF.
        self.page_sources: list[dict] = []
        # Private copy -> the caller's resolved path, for the result's metadata.source.
        self.originals: dict[str, str] = dict(originals or {})


def _cleanup_owned_paths(paths) -> None:
    import shutil
    from pathlib import Path

    for path in paths:
        try:
            if Path(path).is_dir():  # the folder a PDF was rasterized into
                shutil.rmtree(path)
            else:
                Path(path).unlink(missing_ok=True)
        except OSError as error:
            logger.warning("Could not remove decoded recognition input %s: %s", path, error)


def _confine_image(image: str, roots, param: str) -> str:
    """The caller's image or PDF path resolved inside the read roots (owner decision W2-3).

    The core root check alone: ``check_image_file`` and the PDF rasterizer keep their own type and
    size checks. Raises PathPolicyError INVALID_PARAMETER outside every root.
    """
    return str(confine_input_path(image, roots=read_roots(roots), param=param))


def _private_copy(image: str, roots, param: str, *, pdf_pages: bool = True) -> tuple[str, str]:
    """Read the caller's image or PDF once and return (private copy, resolved original path).

    The core ``open_confined_input`` opens it inside the read roots without following a symlink
    swapped in after the check (outside or swapped: INVALID_PARAMETER; missing: FILE_NOT_FOUND
    "Image file not found"). The suffix is checked first (UNSUPPORTED_FORMAT; a PDF needs the
    ``pdf`` extra, PDF_SUPPORT_MISSING), then the bytes are copied from the open file into a
    private temporary folder, stopping at ``MAX_IMAGE_SIZE`` (FILE_TOO_LARGE). The engines and
    the rasterizer read only the copy, never the caller's name. The caller owns the copy and its
    folder. With ``pdf_pages`` False (``recognize_sheet_to_file``) a PDF is copied as it is, and
    the engine refuses it as before.
    """
    with open_confined_input(
        image, roots=read_roots(roots), param=param, missing_message=IMAGE_NOT_FOUND
    ) as source:
        name = os.path.basename(source.name)
        pdf = is_pdf_path(name)
        if pdf and pdf_pages:
            require_pdf_support()
        elif not pdf:
            check_source_suffix(name, SUPPORTED_IMAGE_FORMATS)
        copy = copy_to_private_file(source, name, kind="PDF" if pdf and pdf_pages else "File")
        return str(copy), source.name


# A page's own errors, reported by the engine for that page as before (recognize_sheets names the
# page, start_recognition keeps the other pages); any other error refuses the whole call.
_PAGE_ERRORS = {"FILE_NOT_FOUND", "UNSUPPORTED_FORMAT", "FILE_TOO_LARGE"}


def _page_input(image: str, roots, param: str, *, pdf_pages: bool = True) -> tuple[str, list[str], str | None]:
    """(path for the engine, paths it owns, the caller's resolved path or None) for one path input.

    The private copy from ``_private_copy``; for a page error (missing, wrong type, an image over
    the size limit) a ``RefusedInput`` that the engine reports as that page's error. A PDF over
    the limit, a path outside the roots and a missing PDF extra raise ProcessingError, as before.
    """
    try:
        copy, original = _private_copy(image, roots, param, pdf_pages=pdf_pages)
    except ProcessingError as e:  # PathPolicyError included: outside the roots is not a page error
        pdf_too_large = e.error_code == "FILE_TOO_LARGE" and is_pdf_path(image) and pdf_pages
        if e.error_code not in _PAGE_ERRORS or pdf_too_large:
            raise
        error = e
    else:
        return copy, _owned_copy(copy), original
    folder = tempfile.mkdtemp(prefix=private_temp_prefix("omr-src-"))
    placeholder = os.path.join(folder, os.path.basename(image) or "input")  # never created
    return RefusedInput(placeholder, ProcessingError(str(error), error.error_code, hint=error.hint)), [folder], None


def _owned_copy(copy: str) -> list[str]:
    """A private copy and its folder, in the order ``_cleanup_owned_paths`` removes them."""
    return [copy, os.path.dirname(copy)]


def _with_original_source(result: dict, originals: dict[str, str]) -> dict:
    """``result`` with ``metadata.source`` naming the caller's file again, not its private copy."""
    metadata = result.get("metadata") if isinstance(result, dict) else None
    if isinstance(metadata, dict) and metadata.get("source") in originals:
        return {**result, "metadata": {**metadata, "source": originals[metadata["source"]]}}
    return result


def _resolve_images(
    images,
    format_hint: str | None = None,
    *,
    allow_empty: bool = False,
    roots=(),
    param: str | None = None,
):
    """Paths for the engines: private copies of caller paths read inside the read roots, inline
    data decoded.

    ``roots`` are the client's MCP roots (the output root and ``SHEET_MUSIC_INPUT_ROOTS`` are
    always added); ``param`` names a single input in errors, else ``images[<index>]`` is used.
    Every path is checked before anything is copied, rasterized or decoded, so an outside page
    fails fast and leaves nothing behind. Each path is then read once (``_private_copy``); the
    engines and the rasterizer get the copy, and ``page_sources`` keeps the caller's file name.
    """
    if not isinstance(images, list) or (not allow_empty and not images) or any(
        not isinstance(image, str) or not image for image in images
    ):
        return None, _error(
            error_content(
                "'images' must be a non-empty list of strings",
                "INVALID_PARAMETER",
            )
        )
    confined: dict[int, str] = {}
    for index, image in enumerate(images):
        if _detect_input_format(image, format_hint) == "base64":
            continue
        try:
            confined[index] = _confine_image(image, roots, param or f"images[{index}]")
        except PathPolicyError as e:
            return None, _error(processing_error_content(e))
    paths: list[str] = []
    owned_paths: list[str] = []
    originals: dict[str, str] = {}
    sources: list[dict] = []
    has_pdf = False
    # Inline PDFs are decoded once up front: their label is numbered only when there are several.
    inline_pdfs = {
        index: data
        for index, image in enumerate(images)
        if _detect_input_format(image, format_hint) == "base64"
        and (data := inline_pdf_bytes(image)) is not None
    }
    inline_seen = 0
    for index, image in enumerate(images):
        if index in inline_pdfs:
            inline_seen += 1
            label = f"inline PDF {inline_seen}" if len(inline_pdfs) > 1 else "inline PDF"
            has_pdf = True
            try:
                pages = rasterize_pdf_bytes(inline_pdfs[index])
            except ProcessingError as e:
                _cleanup_owned_paths(owned_paths)
                return None, _error(processing_error_content(e))
            paths.extend(str(page) for page in pages)
            owned_paths.extend(str(page) for page in pages)
            owned_paths.append(str(pages[0].parent))
            sources.extend({"file": label, "page": n} for n in range(1, len(pages) + 1))
            continue
        if index in confined:
            try:
                copy, owned, original = _page_input(image, roots, param or f"images[{index}]")
            except ProcessingError as e:
                _cleanup_owned_paths(owned_paths)
                return None, _error(processing_error_content(e))
            except OSError as e:  # the private copy could not be written (full disk)
                _cleanup_owned_paths(owned_paths)
                message = public_message(e, "Failed to read the image", logger=logger)
                return None, _error(error_content(message, "PROCESSING_FAILED"))
            if original is None or not is_pdf_path(copy):
                paths.append(copy)
                owned_paths.extend(owned)
                if original is not None:
                    originals[copy] = original
                sources.append({"file": os.path.basename(image), "page": 1})
                continue
            has_pdf = True
            try:
                pages = rasterize_pdf(copy)
            except ProcessingError as e:
                _cleanup_owned_paths(owned_paths)
                return None, _error(processing_error_content(e))
            finally:
                _cleanup_owned_paths(_owned_copy(copy))
            # The files first, then their folder, so cleanup removes both.
            paths.extend(str(page) for page in pages)
            owned_paths.extend(str(page) for page in pages)
            owned_paths.append(str(pages[0].parent))
            sources.extend({"file": os.path.basename(image), "page": n} for n in range(1, len(pages) + 1))
            continue
        try:
            decoded = decode_base64_to_file(image)
        except ProcessingError as e:  # its own code: INVALID_INPUT, UNSUPPORTED_FORMAT, ... (OMR-11)
            _cleanup_owned_paths(owned_paths)
            return None, _error(processing_error_content(e))
        paths.append(decoded)
        owned_paths.append(decoded)
        sources.append({"file": "inline image", "page": 1})
    resolved = _ResolvedImages(paths, owned_paths, originals)
    if has_pdf:
        resolved.page_sources = sources
    return resolved, None

def _deliver_recognized(result: dict, mode) -> list:
    """A recognize_sheet(s) result as content: the engine's error dicts as before, successes
    inline or as a musicxml_path + score_summary (docs/conventions.md, Score References).
    Raises ProcessingError for an unknown mode."""
    if "error" in result:
        return [TextContent(type="text", text=json.dumps(result, indent=2))]
    return deliver_score(result, field="musicxml", mode=mode, stem=RECOGNIZED_STEM)


def _written_score_summary(path) -> dict | None:
    """The score_summary of a MusicXML file the engine wrote; None if it can't be read or parsed."""
    if not path:
        return None
    try:
        return score_summary(read_score_file(path, max_bytes=max_score_bytes()))
    except (ProcessingError, OSError):
        return None


async def _run_with_progress(fn, *args, ctx=None, message_prefix: str, interval_seconds: float = 5.0, **kwargs):
    """Run a blocking, long-running engine call off the event loop, emitting periodic MCP
    progress notifications when the client supplied a progress token (PLAN.md Phase 2). oemer
    exposes no internal progress callback, so this is an elapsed-time heartbeat, not a true
    percentage. Also keeps the event loop responsive during the multi-minute oemer run, which a
    direct synchronous call would otherwise block entirely."""
    task = asyncio.create_task(run_blocking(fn, *args, **kwargs))

    # ctx is None when call_tool() is invoked directly, as in unit tests.
    progress_token = (ctx.meta or {}).get("progress_token") if ctx else None
    if progress_token is None:
        return await task

    start = time.monotonic()
    tick = 0
    while True:
        done, _ = await asyncio.wait({task}, timeout=interval_seconds)
        if task in done:
            return task.result()
        tick += 1
        elapsed = int(time.monotonic() - start)
        await ctx.session.send_progress_notification(
            progress_token,
            progress=tick,
            message=f"{message_prefix} ({elapsed}s elapsed)...",
            related_request_id=ctx.request_id,
        )

def _error(content: list) -> CallToolResult:
    # isError, so clients skip output_schema validation of the absent structured content.
    return CallToolResult(content=content, is_error=True)


def _prepare_review(image_paths: list[str]) -> tuple[list, list[int | None]]:
    """Per page image, its stored-preview file (None if unreadable) and staff count. Blocking."""
    previews, estimates = [], []
    for path in image_paths:
        try:
            previews.append(write_source_preview(path))
        except ProcessingError as e:
            logger.warning("No source preview for %s: %s", path, e)
            previews.append(None)
        estimates.append(estimate_staves(path))
    return previews, estimates


def _file_warnings(result: dict, input_path: str) -> list[dict]:
    """Warnings for a score the engine wrote to a file; the file is read back for the bar check."""
    try:
        text = read_score_file(result["output_path"], max_bytes=max_score_bytes())
    except (ProcessingError, OSError):
        text = ""
    return build_warnings(
        text,
        parts=result["metadata"].get("staves_detected", 0),
        staves_per_system=estimate_staves(input_path),
        engine_notes=result.get("warnings", []),
    )


def _estimate_all(image_paths: list[str]) -> list[int | None]:
    return [estimate_staves(path) for path in image_paths]


def _shows_app(ctx) -> bool:
    # ctx is None when call_tool() is invoked directly, as in unit tests: nobody to show an app to.
    return ctx is not None and client_supports_ui(ctx)


async def _present_recognition(
    result: dict, mode, image_paths: list[str], ctx, page_sources: list[dict] | None = None
) -> CallToolResult:
    """content as before plus structuredContent; errors are isError.

    Preview files, the job and the staff count are only prepared for clients that can show the
    Recognition Review.
    """
    if "error" in result:
        return _error(_deliver_recognized(result, mode))
    app = _shows_app(ctx)
    if app:
        previews, estimates = await run_blocking(_prepare_review, image_paths)
    else:
        estimates = await run_blocking(_estimate_all, image_paths)
    counted = [n for n in estimates if n is not None]
    warnings = build_warnings(
        result["musicxml"],
        parts=result["metadata"].get("staves_detected", 0),
        staves_per_system=max(counted) if counted else None,
        engine_notes=result.get("warnings", []),
        structured=result.get("_merge_warnings", []),
    )
    # Internal keys (per-page detail, merge warnings) stay out of the text; warnings[] carries them.
    text_result = {key: value for key, value in result.items() if not key.startswith("_")}
    text_result["warnings"] = warnings
    if page_sources:
        text_result["page_sources"] = page_sources
    content = _deliver_recognized(text_result, mode)
    if not app:
        content, structured = present_recognition(
            result, content, warnings=warnings, page_sources=page_sources
        )
        return CallToolResult(content=content, structured_content=structured)
    job_id = review_jobs.register(artifact_store, result["musicxml"], previews)
    content, structured = present_recognition(
        result,
        content,
        job_id=job_id,
        previews=review_jobs.available_pages(job_id),
        staff_estimates=estimates,
        warnings=warnings,
        page_sources=page_sources,
    )
    return CallToolResult(content=content, structured_content=structured)


async def _recognize_sheet(arguments: dict, ctx) -> CallToolResult:
    image = arguments["image"]
    format_hint = arguments.get("format")
    engine = arguments.get("engine", "oemer")
    resolved, error = await run_blocking(
        _resolve_images, [image], format_hint, roots=await client_roots(ctx), param="image"
    )
    if error is not None:
        return error
    assert resolved is not None
    if len(resolved) != 1:
        _cleanup_owned_paths(resolved.owned_paths)
        return _error(
            error_content(
                f"The PDF has {len(resolved)} pages; recognize_sheet takes one page",
                "INVALID_PARAMETER",
                hint="Use recognize_sheets for a multi-page PDF",
            )
        )
    image_path = resolved[0]
    logger.info("Processing sheet music recognition (engine: %s)", engine)
    try:
        result = await _run_with_progress(
            recognize_image, image_path, engine=engine, ctx=ctx, message_prefix="Running OMR recognition"
        )
        result = _with_original_source(result, resolved.originals)
        return await _present_recognition(
            result, arguments.get("return"), [image_path], ctx, resolved.page_sources
        )
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Failed to process image", logger=logger), "PROCESSING_FAILED"))
    finally:
        _cleanup_owned_paths(resolved.owned_paths)


async def _recognize_sheet_to_file(arguments: dict, ctx) -> CallToolResult:
    input_path = arguments["input_path"]
    output_path = arguments.get("output_path")
    engine = arguments.get("engine", "oemer")

    roots = await client_roots(ctx)
    try:
        await run_blocking(_confine_image, input_path, roots, "input_path")
        copy, owned, original = await run_blocking(_page_input, input_path, roots, "input_path", pdf_pages=False)
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except OSError as e:  # the private copy could not be written (full disk)
        return _error(error_content(public_message(e, "Failed to read the image", logger=logger), "PROCESSING_FAILED"))
    try:
        return await _recognize_copy_to_file(copy, original, output_path, engine, ctx)
    finally:
        await run_blocking(_cleanup_owned_paths, owned)


async def _recognize_copy_to_file(input_path: str, original: str | None, output_path, engine: str, ctx) -> CallToolResult:
    """recognize_sheet_to_file on the private copy ``input_path`` of the caller's ``original``."""
    logger.info(f"Processing sheet music to file: {original} (engine: {engine})")

    try:
        result = await _run_with_progress(
            recognize_image_to_file,
            input_path,
            output_path,
            engine=engine,
            ctx=ctx,
            message_prefix="Running OMR recognition",
        )
        if original is not None:
            result = _with_original_source(result, {input_path: original})
        # docs/conventions.md, Result Content. The engine returns (not raises) error dicts.
        failed = "error" in result
        written = None if failed else result.get("output_path")
        if not failed:
            result = {**result, "score_summary": _written_score_summary(written)}
            result["warnings"] = await run_blocking(_file_warnings, result, input_path)
        content = [TextContent(type="text", text=json.dumps(result, indent=2))]
        if written and os.path.isfile(written):
            content.append(file_link(written, MUSICXML_MIME_TYPE))
        return CallToolResult(content=content, is_error=failed)
    except Exception as e:
        return _error(error_content(public_message(e, "Failed to process image", logger=logger), "PROCESSING_FAILED"))


async def _recognize_sheets(arguments: dict, ctx) -> CallToolResult:
    images = arguments.get("images", [])
    engine = arguments.get("engine", "oemer")
    if not isinstance(images, list):
        return _error(error_content("'images' must be a list", "INVALID_PARAMETER"))
    resolved_paths, error = await run_blocking(
        _resolve_images, images, allow_empty=True, roots=await client_roots(ctx)
    )
    if error is not None:
        return error
    assert resolved_paths is not None
    logger.info(f"Processing {len(resolved_paths)} sheet music page(s) (engine: {engine})")
    try:
        result = await _run_with_progress(
            recognize_images,
            resolved_paths,
            engine=engine,
            ctx=ctx,
            message_prefix=f"Running OMR recognition on {len(resolved_paths)} page(s)",
        )
        return await _present_recognition(
            result, arguments.get("return"), resolved_paths, ctx, resolved_paths.page_sources
        )
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Failed to process images", logger=logger), "PROCESSING_FAILED"))
    finally:
        _cleanup_owned_paths(resolved_paths.owned_paths)


def _run_recognition_job(images, engine, cancel_event, progress) -> dict:
    result = recognize_images(
        images,
        engine=engine,
        cancel_event=cancel_event,
        on_progress=progress,
        allow_partial=True,
    )
    if "error" not in result:
        result = {**result, "_image_paths": images}
    return result


def _publish_recognition_job(job_id: str, result: dict) -> dict:
    image_paths = result["_image_paths"]
    previews, estimates = _prepare_review(image_paths)
    counted = [number for number in estimates if number is not None]
    page_errors = result.get("_page_errors", [])
    warnings = build_warnings(
        result["musicxml"],
        parts=result["metadata"].get("staves_detected", 0),
        staves_per_system=max(counted) if counted else None,
        engine_notes=result.get("warnings", []),
        structured=result.get("_merge_warnings", []),
    )
    warnings.extend(
        {
            "code": "PAGE_RECOGNITION_FAILED",
            "severity": "error",
            "message": f"Page {error['index']} could not be recognized.",
        }
        for error in page_errors
    )
    # Kept until the job table drops the job, so a reported job keeps its score (OMR-5).
    review_jobs.register(
        artifact_store,
        result["musicxml"],
        previews,
        job_id=job_id,
        keep=True,
    )
    _, structured = present_recognition(
        result,
        [],
        job_id=job_id,
        previews=review_jobs.available_pages(job_id),
        staff_estimates=estimates,
        warnings=warnings,
    )
    if page_errors:
        structured["_page_errors"] = page_errors
    return structured


recognition_jobs = RecognitionJobs(
    _run_recognition_job,
    _publish_recognition_job,
    lambda job_id: review_jobs.discard(job_id),
    _cleanup_owned_paths,
)


def _resolve_job_images(arguments: dict, roots=()) -> tuple[list[str] | None, CallToolResult | None]:
    images = arguments.get("images")
    return _resolve_images(images, roots=roots)


async def _start_recognition(arguments: dict, ctx) -> CallToolResult:
    engine = arguments.get("engine", "oemer")
    if engine not in {"oemer", "audiveris"}:
        return _error(error_content(f"Unknown engine: {engine!r}", "INVALID_PARAMETER"))
    images, error = await run_blocking(_resolve_job_images, arguments, await client_roots(ctx))
    if error is not None:
        return error
    assert images is not None
    try:
        job_id = recognition_jobs.start(
            images,
            engine,
            owned_paths=getattr(images, "owned_paths", ()),
            page_sources=getattr(images, "page_sources", ()),
        )
    except ProcessingError as e:  # every job slot is queued or running (OMR-4)
        _cleanup_owned_paths(getattr(images, "owned_paths", ()))
        return _error(processing_error_content(e))
    except Exception:
        _cleanup_owned_paths(getattr(images, "owned_paths", ()))
        raise
    structured = {"job_id": job_id, "state": "queued"}
    return CallToolResult(
        content=[TextContent(type="text", text=json.dumps(structured))],
        structured_content=structured,
    )


async def _get_recognition_job(arguments: dict, ctx) -> CallToolResult:
    try:
        structured = recognition_jobs.status(arguments.get("job_id"))
        return CallToolResult(
            content=[TextContent(type="text", text=json.dumps(structured))],
            structured_content=structured,
        )
    except ProcessingError as e:
        return _error(processing_error_content(e))


async def _cancel_recognition(arguments: dict, ctx) -> CallToolResult:
    job_id = arguments.get("job_id")
    try:
        structured = recognition_jobs.cancel(job_id)
        if structured["state"] == "canceled":
            review_jobs.discard(job_id)
        return CallToolResult(
            content=[TextContent(type="text", text=json.dumps(structured))],
            structured_content=structured,
        )
    except ProcessingError as e:
        return _error(processing_error_content(e))


def _require_published_job(job_id: object) -> None:
    if not recognition_jobs.has(job_id):
        return
    status = recognition_jobs.status(job_id)
    if status["state"] not in {"succeeded", "partial"}:
        raise ProcessingError(
            f"Recognition job is {status['state']}.",
            "PROCESSING_FAILED",
            hint=(
                "Wait for get_recognition_job to report succeeded or partial."
                if status["state"] in {"queued", "running"}
                else "Start a new recognition job."
            ),
        )


async def _get_recognized_score(arguments: dict, ctx) -> CallToolResult:
    job_id = arguments.get("job_id")
    try:
        _require_published_job(job_id)
        content, structured = present_score(job_id, review_jobs.musicxml(job_id))
        return CallToolResult(content=content, structured_content=structured)
    except ProcessingError as e:
        return _error(processing_error_content(e))


async def _get_source_preview(arguments: dict, ctx) -> CallToolResult:
    job_id = arguments.get("job_id")
    page = arguments.get("page", 1)
    try:
        _require_published_job(job_id)
        artifact_id = review_jobs.artifact_id(job_id, page, artifact_store)
        chunk = chunk_payload(
            artifact_store, artifact_id, arguments.get("offset", 0), arguments.get("length", MAX_CHUNK_BYTES)
        )
        content, structured = present_preview(job_id, page, chunk)
        return CallToolResult(content=content, structured_content=structured)
    except ProcessingError as e:
        return _error(processing_error_content(e))


async def _health_check(arguments: dict, ctx) -> CallToolResult:
    """Text content byte-identical to the old plain-text result, plus the standard
    structured report for the Setup Doctor."""
    result = _engine_health_check()
    lines = [f"omr-mcp health status: {result['status'].upper()}", ""]
    for dep, info in result["checks"].items():
        if info["status"] == "ok":
            status_icon = "✓"
        elif info["status"] == "not_installed":
            # Optional dependency (e.g. audiveris) in its expected default state — not an error.
            status_icon = "○"
        else:
            status_icon = "✗"
        line = f"  {status_icon} {dep}: {info['status']}"
        if info.get("version"):
            line += f" (v{info['version']})"
        if info.get("path"):
            line += f"\n      path: {info['path']}"
        if info.get("note"):
            line += f"\n      {info['note']}"
        if info.get("error"):
            line += f"\n      error: {info['error']}"
        if info.get("hint"):
            line += f"\n      hint: {info['hint']}"
        lines.append(line)
    return CallToolResult(
        content=[TextContent(type="text", text="\n".join(lines))],
        structured_content=ui_registry.add_pages_check(build_health_report(result)),
    )


_RESULT_TOOLS = {
    "recognize_sheet": _recognize_sheet,
    "recognize_sheet_to_file": _recognize_sheet_to_file,
    "recognize_sheets": _recognize_sheets,
    "start_recognition": _start_recognition,
    "get_recognition_job": _get_recognition_job,
    "cancel_recognition": _cancel_recognition,
    "get_recognized_score": _get_recognized_score,
    "get_source_preview": _get_source_preview,
    "health_check": _health_check,
}


async def call_tool(name: str, arguments: dict, ctx=None) -> list:
    """The tool's content blocks: what every client sees, structured content aside."""
    return (await call_tool_result(name, arguments, ctx)).content


async def call_tool_result(name: str, arguments: dict, ctx=None) -> CallToolResult:
    """The full result the server sends, ``structuredContent`` and ``isError`` included."""
    if name in _RESULT_TOOLS:
        return await _RESULT_TOOLS[name](arguments, ctx)
    return CallToolResult(content=await _plain_tool(name, arguments, ctx))


async def _plain_tool(name: str, arguments: dict, ctx=None) -> list:
    if name in ("list_capabilities", "list_supported_formats"):
        try:
            from importlib.metadata import version as pkg_version
            backend_version = pkg_version("oemer")
        except Exception:
            backend_version = "unknown"

        checks = _engine_health_check()["checks"]
        _engine_status = checks.get("audiveris", {})
        # The real import status, not an assumption (OMR-14).
        oemer_ok = checks.get("oemer", {}).get("status") == "ok"

        result = {
            "server": "omr-mcp",
            "version": __version__,
            "input_formats": [
                *(ext.lstrip(".") for ext in SUPPORTED_IMAGE_FORMATS),
                *(["pdf"] if pdf_support_available() else []),
            ],
            "output_formats": ["musicxml"],
            "tools": [
                "recognize_sheet",
                "recognize_sheet_to_file",
                "recognize_sheets",
                "start_recognition",
                "get_recognition_job",
                "cancel_recognition",
                "get_recognized_score",
                "get_source_preview",
                "list_capabilities",
                "health_check",
            ],
            "backend": "oemer",
            "backend_version": backend_version,
            "engines": {
                "oemer": {
                    "status": "ok" if oemer_ok else "not_installed",
                    "note": "Default engine. Fast; flattens multi-staff (SATB) scores into one part."
                    + ("" if oemer_ok else " It cannot be imported: run health_check for details."),
                },
                "audiveris": {
                    "status": _engine_status.get("status", "not_installed"),
                    "note": (
                        "Opt-in via engine=\"audiveris\". Correctly separates SATB scores into "
                        "simultaneous parts. Requires 300+ DPI input; downloads ~80 MB on first use."
                    ),
                },
            },
        }
        return [TextContent(type="text", text=json.dumps(result, indent=2))]

    raise ValueError(f"Unknown tool: {name}")

class _CurrentUiRegistry:
    """Serves whichever registry ``ui_registry`` holds at request time, so tests can swap it."""

    def list_resources(self):
        return ui_registry.list_resources()

    def read(self, uri: str):
        return ui_registry.read(uri)


_on_list_tools, _on_call_tool = make_handlers(list_tools, call_tool_result, pass_context=True, logger=logger)
_on_list_resources, _on_read_resource = make_resource_handlers(_CurrentUiRegistry(), logger=logger)

app = Server(
    "omr-mcp",
    instructions=INSTRUCTIONS,
    on_list_tools=_on_list_tools,
    on_call_tool=_on_call_tool,
    on_list_resources=_on_list_resources,
    on_read_resource=_on_read_resource,
)


def main():
    """Main entry point for the OMR MCP server."""
    # Pages are built from ui/ and packaged; a source or git install has none (UIP-9).
    ui_registry.log_missing(logger)
    import asyncio

    # Startup banner — visible in the LLM client's server log
    logger.info("omr-mcp: starting OMR MCP server (sheet music → MusicXML)")

    # Private input copies and engine folders of a server that was stopped mid-job (once, before
    # the event loop starts; it never raises).
    sweep_stale_temp_folders()

    # Quick dependency probe so users see warnings before the first tool call
    from .omr_engine import health_check as _hc
    _status = _hc()
    if _status["status"] == "ok":
        logger.info("omr-mcp: all dependencies OK — ready to accept connections")
    else:
        for dep, info in _status["checks"].items():
            if info["status"] == "not_installed":
                # Optional dependency (audiveris) in its expected default state — not a
                # degraded-state cause, so not worth a startup warning.
                continue
            if info["status"] != "ok":
                if dep == "model_cache":
                    logger.warning(
                        "omr-mcp: oemer model cache not found — on first use, "
                        "oemer will download ~100 MB of model checkpoints "
                        "(this may take 5–10 minutes; subsequent runs are fast)"
                    )
                else:
                    logger.warning(
                        "omr-mcp: dependency '%s' is not available: %s",
                        dep,
                        info.get("error", "unknown error"),
                    )
        logger.info("omr-mcp: server starting in degraded state — some tools may fail")

    async def _run():
        async with mcp.server.stdio.stdio_server() as (read_stream, write_stream):
            await app.run(read_stream, write_stream, app.create_initialization_options())

    asyncio.run(_run())

if __name__ == "__main__":
    main()