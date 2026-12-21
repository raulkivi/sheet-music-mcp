"""recognize_sheets carries each page's own error code, never a path (OMR-7)."""

from __future__ import annotations

import asyncio
import json

import pytest

import omr_mcp.omr_engine as eng
from omr_mcp.omr_engine import recognize_images
from omr_mcp.server import call_tool_result

from .conftest import TINY_PNG


@pytest.fixture
def runner(monkeypatch, tmp_path):
    calls: list[str] = []

    def fake(image_path: str) -> str:
        calls.append(image_path)
        out = tmp_path / f"out-{len(calls)}.musicxml"
        out.write_text("<score-partwise><part id='P1'><measure number='1'/></part></score-partwise>")
        return str(out)

    monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", fake)
    return calls


def _sheets(images, **arguments):
    result = asyncio.run(call_tool_result("recognize_sheets", {"images": images, **arguments}))
    assert result.is_error
    return json.loads(result.content[0].text)


def test_unknown_engine_is_invalid_parameter_before_any_page(runner, tmp_path):
    page = tmp_path / "p1.png"
    page.write_bytes(TINY_PNG)

    payload = _sheets([str(page), str(page)], engine="tesseract")

    assert payload["error_code"] == "INVALID_PARAMETER"
    assert "choices" in payload and "oemer" in payload["choices"]
    assert runner == []


def test_a_missing_page_is_file_not_found(runner, tmp_path):
    good = tmp_path / "p1.png"
    good.write_bytes(TINY_PNG)
    missing = tmp_path / "private" / "p2.png"

    payload = _sheets([str(good), str(missing)])

    assert payload["error_code"] == "FILE_NOT_FOUND"
    assert "Page 2" in payload["error"]
    assert str(tmp_path) not in payload["error"]


def test_a_gif_page_is_unsupported_format(runner, tmp_path):
    good = tmp_path / "p1.png"
    good.write_bytes(TINY_PNG)
    gif = tmp_path / "p2.gif"
    gif.write_bytes(b"GIF89a")

    payload = _sheets([str(good), str(gif)])

    assert payload["error_code"] == "UNSUPPORTED_FORMAT"
    assert "Page 2" in payload["error"]
    assert str(tmp_path) not in payload["error"]


def test_pages_failing_for_different_reasons_name_each_reason(runner, tmp_path):
    gif = tmp_path / "p1.gif"
    gif.write_bytes(b"GIF89a")

    result = recognize_images([str(gif), str(tmp_path / "p2.png")])

    assert result["error_code"] == "UNSUPPORTED_FORMAT"  # the first failing page decides
    assert "Page 1: unsupported format" in result["error"]
    assert "Page 2: file not found" in result["error"]
