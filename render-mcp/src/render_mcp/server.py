import asyncio
import json
import logging
from pathlib import Path

import mcp.server.stdio
from mcp.server import Server
from mcp.types import CallToolResult, TextContent, Tool, ToolAnnotations
from sheet_music_mcp_core.annotations import READ_ONLY, WRITES_FILE
from sheet_music_mcp_core.artifacts import MAX_CHUNK_BYTES, FileArtifactStore, chunk_payload
from sheet_music_mcp_core.blocking import run_blocking
from sheet_music_mcp_core.content import error_content, processing_error_content
from sheet_music_mcp_core.errors import public_message
from sheet_music_mcp_core.health import HEALTH_OUTPUT_SCHEMA, setup_doctor_resource
from sheet_music_mcp_core.measures import MEASURES_PROPERTY
from sheet_music_mcp_core.paths import max_score_bytes, new_output_path
from sheet_music_mcp_core.references import (
    DESCRIBE_SCORE_TOOL,
    describe_score_tool,
    exactly_one,
    load_score,
    score_input_properties,
)
from sheet_music_mcp_core.scores import check_score_text
from sheet_music_mcp_core.ui import (
    PackageAssetSource,
    UiRegistry,
    UiResource,
)
from sheet_music_mcp_core.wiring import make_handlers, make_resource_handlers

from . import __version__
from .health import build_health_report
from .engine import (
    PAGE_SIZES,
    ProcessingError,
    SvgPageRenderer,
    TEXT_FONTS,
    cairosvg_available,
    detect_backend,
    get_health_status,
    prepared_score,
    render_to_image,
    render_to_pdf,
    verovio_available,
)
from .pdf_reuse import ReusedPdfs
from .rendered_scores import RenderedScores
from .presenter import (
    IMAGE_OUTPUT_SCHEMA,
    PAGE_SVG_OUTPUT_SCHEMA,
    PDF_CHUNK_OUTPUT_SCHEMA,
    PDF_HANDLE_OUTPUT_SCHEMA,
    PDF_OUTPUT_SCHEMA,
    SCORE_XML_OUTPUT_SCHEMA,
    present_image,
    present_page_svg,
    present_pdf,
    present_pdf_chunk,
    present_pdf_handle,
    present_score_xml,
    with_score_id,
)
from .utils import (
    BACKGROUNDS,
    DPI_DEFAULT,
    PAGE_DEFAULT,
    generate_image_path,
    generate_pdf_path,
    validate_background,
    validate_dpi,
    validate_image_format,
    validate_page,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


# Sent to the client at initialize (docs/conventions.md, Server Instructions).
INSTRUCTIONS = (
    "Renders a MusicXML score to PDF (render_to_pdf) or one page to PNG or SVG (render_to_image). "
    "Output files are written under SHEET_MUSIC_OUTPUT_ROOT and never overwrite an existing file. "
    "PNG pages are also returned inline when the client shows images. "
    "Pass measures=[start, end] (printed bar numbers) to render only those bars. "
    "Prefer musicxml_path over inline musicxml and pass on the score paths other tools return; "
    "use describe_score to learn a score's part IDs and size cheaply."
)

SCORE_VIEWER = UiResource(
    "ui://render/score-viewer",
    "score-viewer.html",
    "Score Viewer",
    "Pages through and zooms the rendered score inline.",
)

SETUP_DOCTOR = setup_doctor_resource("render")

# Reads the HTML packaged under render_mcp/ui/assets/; tests replace ui_registry with in-memory
# assets. Without a UI build the apps are hidden and the tools carry no _meta.ui.
DEFAULT_UI_REGISTRY = UiRegistry(
    [SCORE_VIEWER, SETUP_DOCTOR],
    PackageAssetSource("render_mcp"),
)
ui_registry = DEFAULT_UI_REGISTRY

# Keeps the last score the viewer paged through parsed (engine.SvgPageRenderer).
page_renderer = SvgPageRenderer()

# Rendering blocks for up to seconds per score, so it runs off the event loop (REN-4, core C6).
# Verovio keeps process-wide font state and one toolkit is not thread-safe, so renders take turns.
_render_lock = asyncio.Lock()


async def _run_render(function, *args, **kwargs):
    """``function(*args, **kwargs)`` on the core's blocking pool, one render at a time."""
    async with _render_lock:
        return await run_blocking(function, *args, **kwargs)

# PDFs the Score Viewer downloads: written inside the output root, read back by id in chunks.
pdf_store = FileArtifactStore()
# The id of each score's PDF, handed out again while it is live, so one score is written once
# (REN-9); checks and renders take turns so two calls for one score render once.
reused_pdfs = ReusedPdfs()
_get_pdf_lock = asyncio.Lock()
# Default-named outputs of render_to_pdf / render_to_image join the core's retention sweep through
# it (REN-9); its ids are never handed out. Caller-chosen paths are never swept.
output_store = FileArtifactStore()
# The score behind each successful render, for the Score Viewer by opaque score_id (APP-1): a
# render may read a path, which the page cannot.
score_book = RenderedScores()


def _score_properties() -> dict:
    """The musicxml / musicxml_path pair; exactly one is required (docs/conventions.md)."""
    properties = score_input_properties("musicxml", "musicxml_path", what="the score to render")
    properties["musicxml"]["description"] = (
        "MusicXML document as a string. Give this or 'musicxml_path', not both."
    )
    return properties


def _page_size_property(what: str) -> dict:
    return {
        "page_size": {
            "type": "string",
            "enum": list(PAGE_SIZES),
            "description": f"Paper size of {what} (default: A4)",
        }
    }


PARTS_PROPERTY = {
    "parts": {
        "type": "array",
        "items": {"type": "string"},
        "minItems": 1,
        "description": (
            "Parts to draw, each a part ID, name or voice (e.g. 'P1', 'Soprano', 'S'). "
            "Default: all parts."
        ),
    }
}


def _layout_arguments(arguments: dict) -> dict:
    """Engine keyword arguments for the options the caller gave (parts, page_size, background)."""
    return {name: arguments[name] for name in ("parts", "page_size", "background") if name in arguments}


def _layout_error(arguments: dict) -> CallToolResult | None:
    page_size = arguments.get("page_size")
    if page_size is not None and page_size not in PAGE_SIZES:
        return _error(
            error_content(
                f"Unsupported page_size {page_size!r}. Valid page sizes: {', '.join(PAGE_SIZES)}",
                "INVALID_PARAMETER",
            )
        )
    background = arguments.get("background")
    if background is not None:
        ok, message = validate_background(background)
        if not ok:
            return _error(error_content(message, "INVALID_PARAMETER"))
    return None


def _measures_argument(arguments: dict) -> dict:
    """``{"measures": ...}`` when the caller passed a range, else ``{}`` (conventions, Measure Ranges).

    The engine cuts the score before backend dispatch; without a range the call is unchanged.
    """
    return {"measures": arguments["measures"]} if arguments.get("measures") is not None else {}


# Called by the Score Viewer only; hidden from the model when the host supports app visibility.
APP_ONLY_TOOLS = ("render_page_svg", "get_pdf", "read_pdf_chunk", "get_score_xml")


async def list_tools():
    return [
        Tool(
            name="render_to_pdf",
            title="Render score to PDF",
            annotations=ToolAnnotations(**WRITES_FILE),
            description="Render a MusicXML score to a PDF file",
            input_schema={
                "type": "object",
                "properties": {
                    **_score_properties(),
                    **MEASURES_PROPERTY,
                    **PARTS_PROPERTY,
                    **_page_size_property("every page"),
                    "output_path": {
                        "type": "string",
                        "description": "Path to write PDF file (auto-generated if omitted)",
                    },
                },
                **exactly_one("musicxml", "musicxml_path"),
            },
            output_schema=PDF_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(SCORE_VIEWER),
        ),
        Tool(
            name="render_to_image",
            title="Render score page to image",
            annotations=ToolAnnotations(**WRITES_FILE),
            description=(
                "Render a single page of a MusicXML score to PNG or SVG"
            ),
            input_schema={
                "type": "object",
                "properties": {
                    **_score_properties(),
                    **MEASURES_PROPERTY,
                    **PARTS_PROPERTY,
                    "page": {
                        "type": "integer",
                        "description": "Page number to render, 1-indexed (default: 1)",
                    },
                    "format": {
                        "type": "string",
                        "enum": ["png", "svg"],
                        "description": "Output format: 'png' or 'svg' (default: 'png')",
                    },
                    "dpi": {
                        "type": "integer",
                        "description": (
                            "Resolution for PNG output in dots per inch "
                            "(default: 150, range: 72–600)"
                        ),
                    },
                    **_page_size_property("the page layout; dpi counts pixels per inch of it"),
                    "background": {
                        "type": "string",
                        "enum": list(BACKGROUNDS),
                        "description": "PNG page background: 'white' (default) or 'transparent'",
                    },
                    "output_path": {
                        "type": "string",
                        "description": "Path to write image file (auto-generated if omitted)",
                    },
                },
                **exactly_one("musicxml", "musicxml_path"),
            },
            output_schema=IMAGE_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(SCORE_VIEWER),
        ),
        Tool(
            name="list_capabilities",
            title="Render capabilities",
            annotations=ToolAnnotations(**READ_ONLY),
            description="List supported formats and available backends for this render server",
            input_schema={
                "type": "object",
                "properties": {},
                "required": [],
            },
        ),
        Tool(
            name="health_check",
            title="Render health check",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "Check whether all runtime dependencies are available and the server "
                "is ready to render scores. Returns a human-readable status summary."
            ),
            input_schema={
                "type": "object",
                "properties": {},
                "required": [],
            },
            output_schema=HEALTH_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(SETUP_DOCTOR),
        ),
        DESCRIBE_SCORE_TOOL,
        Tool(
            name="render_page_svg",
            title="Render score page as SVG",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "For the Score Viewer only: one page of an inline MusicXML score as SVG, laid out "
                "for the viewer's width and zoom. Used when the host blocks client-side rendering. "
                "text_font 'embedded' (default) keeps Verovio's embedded text font; 'system' drops "
                "it and writes tempo-mark notes as Unicode symbols, for hosts whose CSP blocks "
                "data: fonts."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    # Inline only: an app-only tool never reads a path (proposal §7).
                    "musicxml": {"type": "string", "description": "MusicXML document as a string"},
                    "page": {"type": "integer", "minimum": 1, "description": "Page number, 1-indexed"},
                    "width_px": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 10000,
                        "description": "Viewer width in CSS pixels; the page is laid out to fill it",
                    },
                    "zoom": {
                        "type": "number",
                        "minimum": 0.1,
                        "maximum": 10,
                        "description": "Zoom factor, 1 = 100 %",
                    },
                    "text_font": {
                        "type": "string",
                        "enum": list(TEXT_FONTS),
                        "default": "embedded",
                        "description": "Tempo-mark note font: embedded data: font or Unicode symbols in the system font",
                    },
                },
                "required": ["musicxml", "page", "width_px", "zoom"],
                "additionalProperties": False,
            },
            output_schema=PAGE_SVG_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(SCORE_VIEWER, app_only=True),
        ),
        Tool(
            name="get_pdf",
            title="Render score PDF for download",
            annotations=ToolAnnotations(**WRITES_FILE),
            description=(
                "For the Score Viewer only: renders the inline MusicXML score to a PDF and returns "
                "an opaque pdf_id to read with read_pdf_chunk. Takes no path and returns none."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "musicxml": {"type": "string", "description": "MusicXML document as a string"},
                },
                "required": ["musicxml"],
                "additionalProperties": False,
            },
            output_schema=PDF_HANDLE_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(SCORE_VIEWER, app_only=True),
        ),
        Tool(
            name="read_pdf_chunk",
            title="Read PDF chunk",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "For the Score Viewer only: a base64 slice of a PDF, by the pdf_id get_pdf "
                "returned. Takes an id, never a path."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "pdf_id": {"type": "string", "description": "pdf_id from get_pdf"},
                    "offset": {"type": "integer", "minimum": 0, "description": "First byte to read"},
                    "length": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": MAX_CHUNK_BYTES,
                        "description": "Bytes to read (at most 1 MiB)",
                    },
                },
                "required": ["pdf_id", "offset", "length"],
                "additionalProperties": False,
            },
            output_schema=PDF_CHUNK_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(SCORE_VIEWER, app_only=True),
        ),
        Tool(
            name="get_score_xml",
            title="Score of a render",
            annotations=ToolAnnotations(**READ_ONLY),
            description=(
                "For the Score Viewer only: the MusicXML a render_to_pdf or render_to_image call "
                "drew, cut to its measures and parts, by the score_id that call returned. Takes "
                "an id, never a path."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "score_id": {"type": "string", "description": "score_id from a render result"},
                },
                "required": ["score_id"],
                "additionalProperties": False,
            },
            output_schema=SCORE_XML_OUTPUT_SCHEMA,
            meta=ui_registry.meta_for(SCORE_VIEWER, app_only=True),
        ),
    ]


def _error(content: list) -> CallToolResult:
    # isError, so clients skip output_schema validation of the absent structured content.
    return CallToolResult(content=content, is_error=True)


async def _render_pdf(arguments: dict, ctx) -> CallToolResult:
    try:
        musicxml = await load_score(arguments, ctx)
    except ProcessingError as e:
        return _error(processing_error_content(e))
    output_path = arguments.get("output_path")
    failure = _layout_error(arguments)
    if failure:
        return failure

    try:
        resolved_output = generate_pdf_path(output_path)
    except ValueError as e:
        return _error(error_content(str(e), "INVALID_PARAMETER"))

    try:
        pdf_path, page_count = await _run_render(
            render_to_pdf, musicxml, resolved_output, **_measures_argument(arguments), **_layout_arguments(arguments)
        )
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Rendering failed", logger=logger), "PROCESSING_FAILED"))

    if output_path is None:
        _retain(pdf_path, "application/pdf")
    content, structured = with_score_id(*present_pdf(pdf_path, page_count, detect_backend()), _remember(musicxml, arguments))
    return CallToolResult(content=content, structured_content=structured)


async def _render_image(arguments: dict, ctx) -> CallToolResult:
    try:
        musicxml = await load_score(arguments, ctx)
    except ProcessingError as e:
        return _error(processing_error_content(e))
    page = arguments.get("page", PAGE_DEFAULT)
    fmt = arguments.get("format", "png")
    dpi = arguments.get("dpi", DPI_DEFAULT)
    output_path = arguments.get("output_path")

    for ok, err in (validate_page(page), validate_image_format(fmt), validate_dpi(dpi)):
        if not ok:
            return _error(error_content(err, "INVALID_PARAMETER"))
    failure = _layout_error(arguments)
    if failure:
        return failure

    try:
        resolved_output = generate_image_path(output_path, fmt)
    except ValueError as e:
        return _error(error_content(str(e), "INVALID_PARAMETER"))

    try:
        result = await _run_render(
            render_to_image,
            musicxml,
            page,
            fmt,
            dpi,
            resolved_output,
            **_measures_argument(arguments),
            **_layout_arguments(arguments),
        )
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Rendering failed", logger=logger), "PROCESSING_FAILED"))

    if output_path is None:
        _retain(result["image_path"], "image/png" if fmt == "png" else "image/svg+xml")
    content, structured = with_score_id(*present_image(result), _remember(musicxml, arguments))
    return CallToolResult(content=content, structured_content=structured)


async def _render_page_svg(arguments: dict, ctx) -> CallToolResult:
    try:
        musicxml = _checked_inline(arguments["musicxml"])
    except ProcessingError as e:
        return _error(processing_error_content(e))
    try:
        page = await _run_render(
            page_renderer.render,
            musicxml,
            arguments["page"],
            arguments["width_px"],
            arguments["zoom"],
            arguments.get("text_font", "embedded"),
        )
    except ProcessingError as e:
        return _error(processing_error_content(e))
    content, structured = present_page_svg(page)
    return CallToolResult(content=content, structured_content=structured)


def _checked_inline(musicxml: str) -> str:
    """The inline score of an app-only tool as a score file would be read (REN-8, REN-11).

    App-only tools are still callable by any client, so the score gets the checks a score file
    gets: the size limit (FILE_TOO_LARGE) and the core's safe parser (INVALID_INPUT). The text
    comes back without a leading BOM or blank lines, which Verovio cannot read.
    """
    return check_score_text(musicxml, max_bytes=max_score_bytes())


def _remember(musicxml: str, arguments: dict) -> str:
    """A score_id for the score this render read, with the cut it was given (APP-1, APP-9)."""
    return score_book.remember(musicxml, arguments.get("measures"), arguments.get("parts"))


async def _get_score_xml(arguments: dict, ctx) -> CallToolResult:
    score_id = arguments.get("score_id")
    try:
        rendered = score_book.get(score_id)
        musicxml = await asyncio.to_thread(prepared_score, rendered.musicxml, rendered.measures, rendered.parts)
    except ProcessingError as e:
        return _error(processing_error_content(e))
    content, structured = present_score_xml(score_id, musicxml)
    return CallToolResult(content=content, structured_content=structured)


def _retain(path: str, kind: str) -> None:
    """List a default-named output for the retention sweep; a failure only means it is kept."""
    try:
        output_store.put(Path(path), kind)
    except Exception as e:
        logger.warning("Could not list %s for the retention sweep: %s", path, e)


async def _get_pdf(arguments: dict, ctx) -> CallToolResult:
    try:
        musicxml = _checked_inline(arguments["musicxml"])
    except ProcessingError as e:
        return _error(processing_error_content(e))
    try:
        async with _get_pdf_lock:
            reused = reused_pdfs.lookup(pdf_store, musicxml)
            if reused is None:
                path = new_output_path("score", ".pdf", subdir="pdf")
                pdf_path, page_count = await _run_render(render_to_pdf, musicxml, str(path))
                pdf_id = pdf_store.put(Path(pdf_path), "application/pdf")
                reused_pdfs.remember(musicxml, pdf_id, page_count)
            else:
                pdf_id, page_count = reused.pdf_id, reused.page_count
        byte_length = pdf_store.info(pdf_id).byte_length
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Rendering failed", logger=logger), "PROCESSING_FAILED"))
    content, structured = present_pdf_handle(pdf_id, byte_length, page_count, detect_backend())
    return CallToolResult(content=content, structured_content=structured)


async def _read_pdf_chunk(arguments: dict, ctx) -> CallToolResult:
    try:
        chunk = chunk_payload(pdf_store, arguments.get("pdf_id"), arguments.get("offset"), arguments.get("length"))
    except ProcessingError as e:
        return _error(processing_error_content(e))
    except Exception as e:
        return _error(error_content(public_message(e, "Unexpected error", logger=logger), "PROCESSING_FAILED"))
    content, structured = present_pdf_chunk(chunk)
    return CallToolResult(content=content, structured_content=structured)


async def _health_check(arguments: dict, ctx) -> CallToolResult:
    # The text lines are the historical output; the report goes to structured_content.
    status = get_health_status()
    lines = [
        f"render-mcp status: {status['status'].upper()}",
        f"  Backend:   {status['backend'] or 'none'}",
        f"  Verovio:   {'✓' if status['verovio_available'] else '✗'}",
        f"  cairosvg:  {'✓' if status['cairosvg_available'] else '✗'}",
    ]
    if status["notes"]:
        lines.append("")
        lines.append("Warnings:")
        for note in status["notes"]:
            lines.append(f"  - {note}")
    return CallToolResult(
        content=[TextContent(type="text", text="\n".join(lines))],
        structured_content=ui_registry.add_pages_check(build_health_report(status)),
    )


_RESULT_TOOLS = {
    "render_to_pdf": _render_pdf,
    "render_to_image": _render_image,
    "render_page_svg": _render_page_svg,
    "get_pdf": _get_pdf,
    "read_pdf_chunk": _read_pdf_chunk,
    "get_score_xml": _get_score_xml,
    "health_check": _health_check,
}


async def call_tool(name: str, arguments: dict, ctx=None) -> list:
    """The tool's content blocks: what every client sees, structured content aside."""
    return (await call_tool_result(name, arguments, ctx)).content


async def call_tool_result(name: str, arguments: dict, ctx=None) -> CallToolResult:
    """The full result the server sends, ``structuredContent`` included."""
    if name in _RESULT_TOOLS:
        return await _RESULT_TOOLS[name](arguments, ctx)
    return CallToolResult(content=await _plain_tool(name, arguments, ctx))


async def _plain_tool(name: str, arguments: dict, ctx) -> list:
    if name == "list_capabilities":
        backend = detect_backend()
        vr_available = verovio_available()

        backend_version = "unknown"
        if vr_available:
            try:
                import importlib.metadata
                backend_version = importlib.metadata.version("verovio")
            except Exception:
                pass

        return [
            TextContent(
                type="text",
                text=json.dumps(
                    {
                        "server": "render-mcp",
                        "version": __version__,
                        "input_formats": ["musicxml", "mxl"],
                        "input_parameters": [
                            "musicxml", "musicxml_path", "measures", "parts", "page_size",
                            "background",
                        ],
                        "page_sizes": list(PAGE_SIZES),
                        "output_formats": ["pdf", "png", "svg"],
                        "tools": [tool.name for tool in await list_tools()],
                        "app_only_tools": list(APP_ONLY_TOOLS),
                        "backend": backend,
                        "backend_version": backend_version,
                        "verovio_available": vr_available,
                    },
                    indent=2,
                ),
            )
        ]

    elif name == "describe_score":
        try:
            return await describe_score_tool(arguments, ctx)
        except ProcessingError as e:
            return processing_error_content(e)

    raise ValueError(f"Unknown tool: {name}")


class _CurrentUiRegistry:
    """Serves whichever registry ``ui_registry`` holds at request time, so tests can swap it."""

    def list_resources(self):
        return ui_registry.list_resources()

    def read(self, uri: str):
        return ui_registry.read(uri)


_on_list_tools, _on_call_tool = make_handlers(
    list_tools, call_tool_result, pass_context=True, logger=logger
)
_on_list_resources, _on_read_resource = make_resource_handlers(_CurrentUiRegistry(), logger=logger)

app = Server(
    "render-mcp",
    instructions=INSTRUCTIONS,
    on_list_tools=_on_list_tools,
    on_call_tool=_on_call_tool,
    on_list_resources=_on_list_resources,
    on_read_resource=_on_read_resource,
)


def main():
    """Entry point for render-mcp."""
    # Pages are built from ui/ and packaged; a source or git install has none (UIP-9).
    ui_registry.log_missing(logger)
    logger.info("render-mcp starting…")

    backend = detect_backend()
    if backend is None:
        logger.warning("No rendering backend available. Run: uv add verovio cairosvg")
    else:
        logger.info("Active backend: %s", backend)

    if not cairosvg_available():
        logger.warning(
            "cairosvg could not be imported (libcairo2 may be missing). "
            "PNG and PDF output via Verovio will fail. "
            "Install libcairo2 and run: uv add cairosvg"
        )
    else:
        logger.info("cairosvg: available")

    logger.info("render-mcp ready — use the health_check tool to verify setup")

    async def _run():
        async with mcp.server.stdio.stdio_server() as (read_stream, write_stream):
            await app.run(read_stream, write_stream, app.create_initialization_options())

    asyncio.run(_run())


if __name__ == "__main__":
    main()
