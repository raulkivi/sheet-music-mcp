"""Image and PDF paths are read once, through the core open_confined_input (security follow-up).

The engines and the PDF rasterizer need a path, so the server copies the open file into its own
private temporary folder, enforcing the size limit while it copies, and hands that copy on. The
caller's name is never opened again, so a symlink swapped in after the check is not followed.
"""

from __future__ import annotations

import asyncio
import io
import json
import tempfile
import time
from pathlib import Path

import pytest

import omr_mcp.omr_engine as eng
import omr_mcp.server as srv
import omr_mcp.utils as utils
from omr_mcp.server import call_tool_result
from sheet_music_mcp_core.errors import ProcessingError

from .conftest import TINY_PNG

SCORE = "<score-partwise><part id='P1'><measure number='1'/></part></score-partwise>"
TOOLS = ["recognize_sheet", "recognize_sheet_to_file", "recognize_sheets", "start_recognition"]


@pytest.fixture
def out(tmp_path):
    """The output root (conftest sets SHEET_MUSIC_OUTPUT_ROOT to tmp_path)."""
    return tmp_path.resolve()


@pytest.fixture
def private_tmp(tmp_path, monkeypatch):
    """The server's temporary folder, outside the roots, so leftovers can be counted."""
    folder = tmp_path.parent / f"{tmp_path.name}-tmp"
    folder.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(folder))
    return folder


@pytest.fixture
def runner(monkeypatch, tmp_path):
    """A fake oemer that records each image path it is given and the bytes there."""
    calls: list[tuple[str, bytes]] = []
    work = tmp_path / "engine-work"
    work.mkdir()

    def fake(image_path: str) -> str:
        calls.append((image_path, Path(image_path).read_bytes()))
        result = work / f"result-{len(calls)}.musicxml"
        result.write_text(SCORE)
        return str(result)

    monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", fake)
    return calls


def _png(folder: Path, name: str = "page.png", data: bytes = TINY_PNG) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_bytes(data)
    return path


def _arguments(tool: str, path: str) -> dict:
    if tool == "recognize_sheet":
        return {"image": path, "return": "inline"}
    if tool == "recognize_sheet_to_file":
        return {"input_path": path}
    if tool == "recognize_sheets":
        return {"images": [path], "return": "inline"}
    return {"images": [path]}


def _call(tool: str, arguments: dict):
    result = asyncio.run(call_tool_result(tool, arguments))
    if tool == "start_recognition" and not result.is_error:
        _wait(result.structured_content["job_id"])
    return result


def _wait(job_id: str) -> None:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        status = asyncio.run(call_tool_result("get_recognition_job", {"job_id": job_id})).structured_content
        if status["state"] not in {"queued", "running"}:
            return
        time.sleep(0.02)
    raise AssertionError("the recognition job did not finish")


def _page_error(tool: str, arguments: dict) -> dict:
    """The error of a refused page: the call's error, or for start_recognition the failed job's
    (a page error stays the page's, as before: the job reports it)."""
    result = asyncio.run(call_tool_result(tool, arguments))
    if tool != "start_recognition":
        assert result.is_error, result.content[0].text
        return json.loads(result.content[0].text)
    assert not result.is_error, result.content[0].text
    job_id = result.structured_content["job_id"]
    _wait(job_id)
    status = asyncio.run(call_tool_result("get_recognition_job", {"job_id": job_id})).structured_content
    assert status["state"] == "failed", status
    return status


def _leftovers(folder: Path) -> list[Path]:
    """What is left in ``folder``; a job removes its inputs just after it reports its state."""
    deadline = time.monotonic() + 5
    while any(folder.iterdir()) and time.monotonic() < deadline:
        time.sleep(0.02)
    return sorted(folder.iterdir())


@pytest.mark.parametrize("tool", TOOLS)
def test_the_engine_gets_a_private_copy_of_the_checked_file(tool, out, runner, private_tmp):
    image = _png(out / "scans", "anthem.png")

    result = _call(tool, _arguments(tool, str(image)))

    assert not result.is_error, result.content[0].text
    [(given, data)] = runner
    assert given != str(image)
    assert Path(given).name == "anthem.png"
    assert Path(given).is_relative_to(private_tmp)
    assert data == TINY_PNG
    assert _leftovers(private_tmp) == []


@pytest.mark.parametrize("tool", TOOLS)
def test_a_symlink_swapped_in_after_the_open_is_not_followed(tool, out, runner, tmp_path, monkeypatch, private_tmp):
    image = _png(out / "scans")
    secret = _png(tmp_path / "elsewhere", "secret.png", TINY_PNG + b"secret trailer")
    real = srv.open_confined_input

    def open_then_swap(*args, **kwargs):
        handle = real(*args, **kwargs)
        image.unlink()
        image.symlink_to(secret)
        return handle

    monkeypatch.setattr(srv, "open_confined_input", open_then_swap)

    result = _call(tool, _arguments(tool, str(image)))

    assert not result.is_error, result.content[0].text
    assert [data for _, data in runner] == [TINY_PNG]


@pytest.mark.parametrize("tool", TOOLS)
def test_a_symlink_swapped_in_before_the_open_is_refused(tool, out, runner, tmp_path, monkeypatch, private_tmp):
    import sheet_music_mcp_core.paths as core_paths

    image = _png(out / "scans")
    secret = _png(tmp_path / "elsewhere", "secret.png")
    real = core_paths.confine_input_path
    swapped: list = []

    def checked_then_swapped(*args, **kwargs):
        resolved = real(*args, **kwargs)
        if not swapped:
            swapped.append(True)
            image.unlink()
            image.symlink_to(secret)
        return resolved

    monkeypatch.setattr(core_paths, "confine_input_path", checked_then_swapped)

    result = _call(tool, _arguments(tool, str(image)))

    assert result.is_error
    payload = json.loads(result.content[0].text)
    assert payload["error_code"] == "INVALID_PARAMETER"
    assert payload["error"].endswith("must be inside one of the allowed folders")
    assert runner == []
    assert _leftovers(private_tmp) == []


@pytest.mark.parametrize("tool", TOOLS)
def test_the_size_limit_is_enforced_while_copying(tool, out, runner, monkeypatch, private_tmp):
    image = _png(out / "scans")
    monkeypatch.setattr(utils, "MAX_IMAGE_SIZE", len(TINY_PNG) - 1)

    payload = _page_error(tool, _arguments(tool, str(image)))

    assert payload["error_code"] == "FILE_TOO_LARGE"
    assert str(out) not in payload["error"]
    assert runner == []
    assert _leftovers(private_tmp) == []


@pytest.mark.parametrize("tool", TOOLS)
def test_a_missing_image_is_file_not_found_without_its_path(tool, out, runner, private_tmp):
    payload = _page_error(tool, _arguments(tool, str(out / "scans" / "missing.png")))

    assert payload["error_code"] == "FILE_NOT_FOUND"
    assert "scans" not in payload["error"]
    assert runner == []
    assert _leftovers(private_tmp) == []


@pytest.mark.parametrize("tool", ["recognize_sheets", "start_recognition"])
def test_a_refused_page_stays_that_page_s_error(tool, out, runner, private_tmp):
    """recognize_sheets names the page; start_recognition keeps the other pages (partial)."""
    good = _png(out / "scans", "p1.png")
    missing = out / "scans" / "p2.png"

    result = _call(tool, {"images": [str(good), str(missing)]})

    if tool == "recognize_sheets":
        payload = json.loads(result.content[0].text)
        assert payload["error_code"] == "FILE_NOT_FOUND"
        assert "Page 2" in payload["error"]
    else:
        status = asyncio.run(
            call_tool_result("get_recognition_job", {"job_id": result.structured_content["job_id"]})
        ).structured_content
        assert status["state"] == "partial"
    assert [Path(given).name for given, _ in runner] == ["p1.png"]
    assert _leftovers(private_tmp) == []


@pytest.mark.parametrize("tool", TOOLS)
def test_an_unsupported_suffix_is_refused_before_copying(tool, out, runner, private_tmp, monkeypatch):
    image = _png(out / "scans", "page.gif")
    copies: list = []
    monkeypatch.setattr(srv, "copy_to_private_file", lambda *a, **k: copies.append(a) or None)

    payload = _page_error(tool, _arguments(tool, str(image)))

    assert payload["error_code"] == "UNSUPPORTED_FORMAT"
    assert copies == []
    assert runner == []


def test_to_file_reports_the_original_source_and_names_the_output_after_it(out, runner, private_tmp):
    image = _png(out / "scans", "anthem.png")

    result = _call("recognize_sheet_to_file", {"input_path": str(image)})

    payload = json.loads(result.content[0].text)
    assert payload["metadata"]["source"] == str(image)
    assert Path(payload["output_path"]).name.startswith("anthem-")
    assert _leftovers(private_tmp) == []


def test_recognize_sheet_reports_the_original_source(out, runner, private_tmp):
    image = _png(out / "scans", "anthem.png")

    result = _call("recognize_sheet", {"image": str(image), "return": "inline"})

    assert json.loads(result.content[0].text)["metadata"]["source"] == str(image)


@pytest.mark.parametrize("tool", ["recognize_sheet", "recognize_sheets", "start_recognition"])
def test_a_pdf_is_rasterized_from_a_private_copy(tool, out, runner, make_pdf, monkeypatch, private_tmp):
    pdf = make_pdf(1, "handout.pdf")
    rasterized: list = []
    real = srv.rasterize_pdf

    def recording(path, dpi=300):
        rasterized.append((str(path), Path(path).read_bytes()))
        return real(path, dpi=36)

    monkeypatch.setattr(srv, "rasterize_pdf", recording)

    result = _call(tool, _arguments(tool, str(pdf)))

    assert not result.is_error, result.content[0].text
    [(given, data)] = rasterized
    assert given != str(pdf) and Path(given).name == "handout.pdf"
    assert data == pdf.read_bytes()
    if tool != "start_recognition":
        assert result.structured_content["page_sources"] == [{"file": "handout.pdf", "page": 1}]
    assert _leftovers(private_tmp) == []


class TestCopyToPrivateFile:
    def test_copies_into_a_fresh_private_folder(self, private_tmp):
        copy = utils.copy_to_private_file(io.BytesIO(b"abc"), "page.png", max_bytes=10)

        try:
            assert copy.read_bytes() == b"abc"
            assert copy.name == "page.png"
            assert copy.parent.parent == private_tmp
            assert copy.parent.stat().st_mode & 0o077 == 0
            assert copy.stat().st_mode & 0o077 == 0
        finally:
            srv._cleanup_owned_paths([str(copy), str(copy.parent)])

    def test_stops_at_the_limit_without_trusting_stat(self, private_tmp):
        with pytest.raises(ProcessingError) as info:
            utils.copy_to_private_file(io.BytesIO(b"x" * 11), "page.png", max_bytes=10)

        assert info.value.error_code == "FILE_TOO_LARGE"
        assert "max: 10 bytes" in str(info.value)
        assert _leftovers(private_tmp) == []

    def test_the_name_cannot_leave_the_folder(self, private_tmp):
        copy = utils.copy_to_private_file(io.BytesIO(b"abc"), "../../page.png", max_bytes=10)

        try:
            assert copy.parent.parent == private_tmp
            assert copy.name == "page.png"
        finally:
            srv._cleanup_owned_paths([str(copy), str(copy.parent)])
