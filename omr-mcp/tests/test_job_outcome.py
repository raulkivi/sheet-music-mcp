"""What a finished job reports: page failures only as PAGE_RECOGNITION_FAILED (OMR-9), and
``partial`` only when a page failed (OMR-10). The OMR runner is a fake; no engine runs."""

from __future__ import annotations

import asyncio
import time

import pytest

import omr_mcp.omr_engine as eng
from omr_mcp.omr_engine import recognize_images
from omr_mcp.server import call_tool_result

from .conftest import TINY_PNG

GOOD = (
    "<score-partwise><part-list><score-part id='P1'><part-name>S</part-name></score-part></part-list>"
    "<part id='P1'><measure number='1'><attributes><divisions>1</divisions></attributes>"
    "<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>"
    "</measure></part></score-partwise>"
)
EMPTY_BAR = GOOD.replace(
    "<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>", ""
)


@pytest.fixture
def pages(tmp_path, monkeypatch):
    """Two page files; the runner returns ``outputs[n]`` for page n, or raises for None."""
    outputs: dict[str, str | None] = {}
    paths = []
    for n in (1, 2):
        path = tmp_path / f"p{n}.png"
        path.write_bytes(TINY_PNG)
        paths.append(str(path))

    def runner(image_path: str) -> str:
        # The engine reads a private copy with the caller's file name; map it back by name.
        xml = outputs[str(tmp_path / image_path.rsplit("/", 1)[-1])]
        if xml is None:
            raise RuntimeError(f"engine crashed on {image_path}")
        out = tmp_path / (image_path.rsplit("/", 1)[-1] + ".musicxml")
        out.write_text(xml, encoding="utf-8")
        return str(out)

    monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", runner)
    return paths, outputs


def _finish(images) -> dict:
    job_id = asyncio.run(call_tool_result("start_recognition", {"images": images})).structured_content["job_id"]
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        status = asyncio.run(call_tool_result("get_recognition_job", {"job_id": job_id})).structured_content
        if status["state"] not in {"queued", "running"}:
            return status
        time.sleep(0.01)
    raise AssertionError(status)


# --- OMR-9 ---------------------------------------------------------------------------------------


def test_a_failed_page_is_reported_once_as_page_recognition_failed(pages):
    paths, outputs = pages
    outputs[paths[0]] = GOOD
    outputs[paths[1]] = None

    status = _finish(paths)

    assert status["state"] == "partial"
    assert [w["code"] for w in status["warnings"]] == ["PAGE_RECOGNITION_FAILED"]
    assert status["warnings"][0]["message"] == "Page 2 could not be recognized."


def test_engine_notes_hold_no_page_errors(pages):
    paths, outputs = pages
    outputs[paths[0]] = GOOD
    outputs[paths[1]] = None

    result = recognize_images(paths, allow_partial=True)

    assert result.get("warnings", []) == []
    assert [error["index"] for error in result["_page_errors"]] == [2]


# --- OMR-10 --------------------------------------------------------------------------------------


def test_all_pages_recognized_with_a_warning_is_succeeded(pages):
    paths, outputs = pages
    outputs[paths[0]] = GOOD
    outputs[paths[1]] = EMPTY_BAR

    status = _finish(paths)

    assert status["state"] == "succeeded"
    assert "EMPTY_MEASURE" in [w["code"] for w in status["warnings"]]
