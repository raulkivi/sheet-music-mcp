"""The results the Score Viewer reads, recorded as JSON fixtures for the UI tests (UIP-2).

Each test runs the real tool in-process and compares the result with
ui/test/fixtures/contracts/render-mcp/. The UI's Vitest suite loads the same files. What varies by
run is replaced: the engraved SVG by a short stand-in (its text changes with every Verovio
release; the page treats it as opaque), file names by their directory and extension, image pixels by a stand-in. After an
intended change to a result: ``UPDATE_UI_CONTRACTS=1 pytest tests/test_ui_contract_fixtures.py``
and commit the fixtures.
"""

import json
import re
from pathlib import Path

import pytest
from sheet_music_mcp_core.testing import check_ui_contract

import render_mcp.server as server
from render_mcp.engine import SvgPageRenderer

from .test_server import VALID_MUSICXML

FIXTURES = Path(__file__).resolve().parents[2] / "ui" / "test" / "fixtures" / "contracts" / "render-mcp"
STAMP = re.compile(r"\d{8}-\d{6}-\d{6}(-\d+)?")
OUTPUT_DIR = re.compile(r"(file://)?/[\w./-]*/(?=[\w-]*<stamp>)")


def _stable(payload):
    structured = payload["structuredContent"]
    if "score_id" in structured:
        structured["score_id"] = "<score-id>"  # random per render
    if isinstance(structured.get("svg"), str):
        structured["svg"] = "<svg>...</svg>"
        for block in payload["content"]:
            block["text"] = re.sub(r"<svg.*", "<svg>...</svg>", block.get("text", ""), flags=re.S)
    for block in payload["content"]:
        if block.get("type") == "image":
            block["data"] = "<base64>"  # the pixels depend on the machine's fonts and rasterizer
        if block.get("type") == "resource_link":
            block["size"] = "<bytes>"  # a PDF's size moves by a byte with its creation time
    text = OUTPUT_DIR.sub("<dir>/", STAMP.sub("<stamp>", json.dumps(payload)))
    return json.loads(text)


def contract(tool: str, result) -> None:
    check_ui_contract(FIXTURES / f"{tool}.json", result, normalize=_stable)


@pytest.fixture(autouse=True)
def fresh_renderer(monkeypatch):
    monkeypatch.setattr(server, "page_renderer", SvgPageRenderer())


async def test_the_viewer_tools(packaged_ui):
    contract("render_page_svg", await server.call_tool_result("render_page_svg", {"musicxml": VALID_MUSICXML, "page": 1, "width_px": 1000, "zoom": 1}))
    contract("render_to_pdf", await server.call_tool_result("render_to_pdf", {"musicxml": VALID_MUSICXML}))
    contract("render_to_image", await server.call_tool_result("render_to_image", {"musicxml": VALID_MUSICXML}))


async def test_the_score_the_render_drew(packaged_ui, tmp_path, monkeypatch):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
    score = tmp_path / "score.musicxml"
    score.write_text(VALID_MUSICXML, encoding="utf-8")
    drawn = await server.call_tool_result("render_to_image", {"musicxml_path": str(score), "format": "svg"})
    contract("get_score_xml", await server.call_tool_result("get_score_xml", {"score_id": drawn.structured_content["score_id"]}))
