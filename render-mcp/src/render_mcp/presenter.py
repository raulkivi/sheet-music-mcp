"""Engine results to tool results: ``content`` for every client, ``structuredContent`` for apps.

``content`` is exactly what the render tools returned before MCP Apps (a JSON text block, then
the file blocks), so text-only clients see no change. ``structuredContent`` carries the same data
as that JSON text, which the MCP spec asks for and the Score Viewer reads.
"""

from __future__ import annotations

import json
from pathlib import Path

from mcp.types import TextContent
from sheet_music_mcp_core.content import file_link, png_block

IMAGE_MIME_TYPES = {"png": "image/png", "svg": "image/svg+xml"}

PDF_OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "pdf_path": {"type": "string", "description": "Where the PDF was written"},
        "page_count": {"type": "integer", "minimum": 0},
        "backend": {"type": ["string", "null"], "description": "'verovio'"},
    },
    "required": ["pdf_path", "page_count", "backend"],
}

IMAGE_OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "image_path": {"type": "string", "description": "Where the image was written"},
        "format": {"type": "string", "enum": list(IMAGE_MIME_TYPES)},
        "page": {"type": "integer", "minimum": 1},
        "total_pages": {"type": "integer", "minimum": 0},
        "backend": {"type": "string"},
        "width_px": {"type": "integer", "description": "PNG only"},
        "height_px": {"type": "integer", "description": "PNG only"},
    },
    "required": ["image_path", "format", "page"],
}

SCORE_ID_PROPERTY = {
    "score_id": {
        "type": "string",
        "description": "Opaque handle for the Score Viewer: the rendered score, by get_score_xml",
    }
}
PDF_OUTPUT_SCHEMA["properties"].update(SCORE_ID_PROPERTY)
IMAGE_OUTPUT_SCHEMA["properties"].update(SCORE_ID_PROPERTY)

SCORE_XML_OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "score_id": {"type": "string"},
        "musicxml": {"type": "string", "description": "The score as the render drew it"},
    },
    "required": ["score_id", "musicxml"],
}

PAGE_SVG_OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "svg": {"type": "string", "description": "The page as an SVG document"},
        "page": {"type": "integer", "minimum": 1},
        "page_count": {"type": "integer", "minimum": 1, "description": "Pages at this width and zoom"},
    },
    "required": ["svg", "page", "page_count"],
}

PDF_HANDLE_OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "pdf_id": {"type": "string", "description": "Opaque handle; read the PDF with read_pdf_chunk"},
        "byte_length": {"type": "integer", "minimum": 0},
        "page_count": {"type": "integer", "minimum": 0},
        "backend": {"type": ["string", "null"], "description": "'verovio'"},
    },
    "required": ["pdf_id", "byte_length", "page_count", "backend"],
}

PDF_CHUNK_OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "artifact_id": {"type": "string"},
        "offset": {"type": "integer", "minimum": 0},
        "length": {"type": "integer", "minimum": 0, "description": "Bytes returned in this chunk"},
        "byte_length": {"type": "integer", "minimum": 0, "description": "Size of the whole PDF"},
        "eof": {"type": "boolean"},
        "data_b64": {"type": "string", "description": "This chunk, base64-encoded"},
    },
    "required": ["artifact_id", "offset", "length", "byte_length", "eof", "data_b64"],
}


def present_pdf_handle(pdf_id: str, byte_length: int, page_count: int, backend: str | None) -> tuple[list, dict]:
    """``(content, structured_content)`` for ``get_pdf``; no path, only the handle and sizes."""
    text = f"PDF of {page_count} page(s), {max(1, round(byte_length / 1024))} kB, ready for the Score Viewer."
    data = {"pdf_id": pdf_id, "byte_length": byte_length, "page_count": page_count, "backend": backend}
    return [TextContent(type="text", text=text)], data


def present_pdf_chunk(chunk: dict) -> tuple[list, dict]:
    """``(content, structured_content)`` for the app-only PDF chunk read."""
    end = chunk["offset"] + chunk["length"]
    text = f"PDF bytes {chunk['offset']}-{end} of {chunk['byte_length']} sent to the Score Viewer."
    return [TextContent(type="text", text=text)], dict(chunk)


def present_pdf(pdf_path: str, page_count: int, backend: str | None) -> tuple[list, dict]:
    """``(content, structured_content)`` for a rendered PDF."""
    data = {"pdf_path": pdf_path, "page_count": page_count, "backend": backend}
    return _json_then_files(data, pdf_path, "application/pdf"), dict(data)


def present_image(result: dict) -> tuple[list, dict]:
    """``(content, structured_content)`` for the engine's ``render_to_image`` result."""
    mime_type = IMAGE_MIME_TYPES[result["format"]]
    return _json_then_files(result, result["image_path"], mime_type), dict(result)


def _json_then_files(data: dict, path: str, mime_type: str) -> list:
    return [TextContent(type="text", text=json.dumps(data, indent=2)), *_file_blocks(path, mime_type)]


def _file_blocks(path: str, mime_type: str) -> list:
    """Blocks after the JSON text for a written file (conventions, Result Content).

    A PNG of at most 1 MB is also sent inline; SVG and PDF get only the link.
    """
    if not Path(path).is_file():
        return []
    blocks = []
    if mime_type == "image/png":
        image = png_block(path)
        if image is not None:
            blocks.append(image)
    blocks.append(file_link(path, mime_type))
    return blocks


def present_page_svg(page: dict) -> tuple[list, dict]:
    """``(content, structured_content)`` for one viewer page.

    Only the app reads the SVG, so the text block just says what was rendered and keeps the
    markup out of any model context.
    """
    size_kb = max(1, round(len(page["svg"].encode("utf-8")) / 1024))
    text = f"Page {page['page']} of {page['page_count']} rendered as SVG ({size_kb} kB) for the Score Viewer."
    return [TextContent(type="text", text=text)], dict(page)


def with_score_id(content: list, data: dict, score_id: str) -> tuple[list, dict]:
    """A render result with its ``score_id`` in the structured content only.

    ``content`` stays byte-identical for text-only clients (``test_content_golden``); the id is
    only of use to the Score Viewer.
    """
    return content, {**data, "score_id": score_id}


def present_score_xml(score_id: str, musicxml: str) -> tuple[list, dict]:
    """``(content, structured_content)`` for the app-only score fetch; the text keeps the score out."""
    size_kb = max(1, round(len(musicxml.encode("utf-8")) / 1024))
    text = f"Score ({size_kb} kB) fetched for the Score Viewer."
    return [TextContent(type="text", text=text)], {"score_id": score_id, "musicxml": musicxml}
