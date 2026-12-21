"""The merge warnings reach every client (OMR-1), and a page with no parts is not silently dropped.

The OMR runner is a fake that returns one prepared MusicXML page per call; no engine runs.
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

import pytest

import omr_mcp.omr_engine as eng
from omr_mcp.server import call_tool_result

from .conftest import TINY_PNG
from .test_page_merge import _page


class PageRunner:
    def __init__(self, folder: Path, pages: list[str]):
        self._folder = folder
        self._pages = list(pages)
        self.calls = 0

    def __call__(self, image_path: str) -> str:
        self.calls += 1
        out = self._folder / f"page-{self.calls}.musicxml"
        out.write_text(self._pages[self.calls - 1], encoding="utf-8")
        return str(out)


@pytest.fixture
def images(tmp_path):
    paths = []
    for n in (1, 2, 3):
        path = tmp_path / f"p{n}.png"
        path.write_bytes(TINY_PNG)
        paths.append(str(path))
    return paths


def _use_pages(monkeypatch, tmp_path, pages):
    runner = PageRunner(tmp_path, pages)
    monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", runner)
    return runner


def _wait(job_id, states=("succeeded", "partial", "failed")):
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        status = asyncio.run(call_tool_result("get_recognition_job", {"job_id": job_id})).structured_content
        if status["state"] in states:
            return status
        time.sleep(0.01)
    raise AssertionError(f"job did not finish: {status}")


FOUR_TWO_FOUR = [
    _page(["P1", "P2", "P3", "P4"], 1),
    _page(["P1", "P2"], 1),
    _page(["P1", "P2", "P3", "P4"], 1),
]


def test_recognize_sheets_reports_padding_as_measure_count_mismatch(monkeypatch, tmp_path, images):
    _use_pages(monkeypatch, tmp_path, FOUR_TWO_FOUR)

    result = asyncio.run(call_tool_result("recognize_sheets", {"images": images, "return": "inline"}))

    assert not result.is_error
    text = json.loads(result.content[0].text)
    mismatches = [w for w in text["warnings"] if w["code"] == "MEASURE_COUNT_MISMATCH"]
    assert {w.get("part") for w in mismatches} >= {"P3", "P4"}
    assert all(w["severity"] == "warning" for w in mismatches)
    assert result.structured_content["warnings"] == text["warnings"]
    assert not any(key.startswith("_") for key in text)
    assert text["metadata"]["measures"] == 3


def test_a_job_keeps_the_merge_warnings_and_their_wording(monkeypatch, tmp_path, images):
    _use_pages(monkeypatch, tmp_path, FOUR_TWO_FOUR)

    job_id = asyncio.run(call_tool_result("start_recognition", {"images": images})).structured_content["job_id"]
    status = _wait(job_id)

    mismatches = [w for w in status["warnings"] if w["code"] == "MEASURE_COUNT_MISMATCH"]
    assert mismatches
    assert any(w["message"].startswith("Page 2 has no music for part 3") for w in mismatches)
    assert {w.get("part") for w in mismatches} >= {"P3", "P4"}


def test_a_page_without_parts_fails_recognize_sheets_instead_of_vanishing(monkeypatch, tmp_path, images):
    empty = "<score-partwise><part-list/></score-partwise>"
    _use_pages(monkeypatch, tmp_path, [_page(["P1"], 2), empty])

    result = asyncio.run(call_tool_result("recognize_sheets", {"images": images[:2], "return": "inline"}))

    assert result.is_error
    assert "Page 2" in json.loads(result.content[0].text)["error"]


def test_a_page_without_parts_is_a_failed_page_of_a_job(monkeypatch, tmp_path, images):
    empty = "<score-partwise><part-list/></score-partwise>"
    _use_pages(monkeypatch, tmp_path, [_page(["P1"], 2), empty])

    job_id = asyncio.run(call_tool_result("start_recognition", {"images": images[:2]})).structured_content["job_id"]
    status = _wait(job_id)

    assert status["state"] == "partial"
    assert [w for w in status["warnings"] if w["code"] == "PAGE_RECOGNITION_FAILED"]


def test_measure_count_includes_measures_with_non_numeric_labels(monkeypatch, tmp_path, images):
    _use_pages(monkeypatch, tmp_path, [_page(["P1"], 3, labels=["1", "X1", "2"])])

    result = asyncio.run(call_tool_result("recognize_sheet", {"image": images[0], "return": "inline"}))

    assert json.loads(result.content[0].text)["metadata"]["measures"] == 3
