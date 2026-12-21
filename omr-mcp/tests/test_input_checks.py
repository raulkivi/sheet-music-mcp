"""FR-5 input checks on every path and inline image (OMR-11). The engine never runs on bad input."""

from __future__ import annotations

import asyncio
import base64
import io
import json

import pytest
from PIL import Image

import omr_mcp.omr_engine as eng
from omr_mcp.server import call_tool_result
from omr_mcp.utils import MAX_IMAGE_SIZE


@pytest.fixture
def runner(monkeypatch, tmp_path):
    calls: list[str] = []

    def fake(image_path: str) -> str:
        calls.append(image_path)
        out = tmp_path / "out.musicxml"
        out.write_text("<score-partwise><part id='P1'><measure number='1'/></part></score-partwise>")
        return str(out)

    monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", fake)
    return calls


def _image_bytes(fmt: str) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (8, 8), "white").save(buffer, format=fmt)
    return buffer.getvalue()


def _error(tool: str, arguments: dict) -> dict:
    result = asyncio.run(call_tool_result(tool, arguments))
    assert result.is_error, result.content[0].text
    return json.loads(result.content[0].text)


@pytest.fixture
def directory_png(tmp_path):
    path = tmp_path / "x.png"
    path.mkdir()
    return str(path)


@pytest.fixture
def huge_png(tmp_path):
    path = tmp_path / "huge.png"
    with path.open("wb") as handle:
        handle.write(_image_bytes("PNG"))
        handle.truncate(60 * 1024 * 1024)
    assert path.stat().st_size > MAX_IMAGE_SIZE
    return str(path)


@pytest.fixture
def gif_named_png(tmp_path):
    path = tmp_path / "really-a-gif.png"
    path.write_bytes(_image_bytes("GIF"))
    return str(path)


CASES = [
    ("directory_png", "FILE_NOT_FOUND"),
    ("huge_png", "FILE_TOO_LARGE"),
    ("gif_named_png", "UNSUPPORTED_FORMAT"),
]


@pytest.mark.parametrize("fixture, code", CASES)
def test_recognize_sheet_checks_a_path(request, runner, fixture, code):
    path = request.getfixturevalue(fixture)

    assert _error("recognize_sheet", {"image": path})["error_code"] == code
    assert runner == []


@pytest.mark.parametrize("fixture, code", CASES)
def test_recognize_sheet_to_file_checks_a_path(request, runner, fixture, code):
    path = request.getfixturevalue(fixture)

    assert _error("recognize_sheet_to_file", {"input_path": path})["error_code"] == code
    assert runner == []


@pytest.mark.parametrize("fixture, code", CASES)
def test_recognize_sheets_checks_a_path(request, runner, fixture, code):
    path = request.getfixturevalue(fixture)

    assert _error("recognize_sheets", {"images": [path]})["error_code"] == code
    assert runner == []


def test_a_missing_extensionless_path_is_file_not_found(runner, monkeypatch):
    # Every character is in the base64 alphabet, so it also decodes as (non-image) base64.
    missing = "/srv/choir/scans/page1"
    monkeypatch.setenv("SHEET_MUSIC_INPUT_ROOTS", "/srv/choir")

    assert _error("recognize_sheet", {"image": missing})["error_code"] == "FILE_NOT_FOUND"
    assert _error("recognize_sheets", {"images": [missing]})["error_code"] == "FILE_NOT_FOUND"
    assert runner == []


def test_inline_gif_is_unsupported_format(runner):
    gif = base64.b64encode(_image_bytes("GIF")).decode("ascii")

    assert _error("recognize_sheet", {"image": gif})["error_code"] == "UNSUPPORTED_FORMAT"
    assert _error("recognize_sheet", {"image": "data:image/gif;base64," + gif})["error_code"] == "UNSUPPORTED_FORMAT"
    assert _error("start_recognition", {"images": [gif]})["error_code"] == "UNSUPPORTED_FORMAT"
    assert runner == []


def test_inline_png_and_jpeg_still_run(runner):
    for fmt in ("PNG", "JPEG"):
        data = base64.b64encode(_image_bytes(fmt)).decode("ascii")
        result = asyncio.run(call_tool_result("recognize_sheet", {"image": data, "return": "inline"}))
        assert not result.is_error, result.content[0].text
    assert len(runner) == 2
