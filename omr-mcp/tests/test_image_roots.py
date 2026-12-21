"""Image and PDF paths are read only inside the read roots (owner decision 2026-12-21, W2-3).

The read roots are the output root, the client's MCP roots and SHEET_MUSIC_INPUT_ROOTS, as for
score paths (docs/conventions.md, Read policy). An outside path is refused with INVALID_PARAMETER
before any engine, rasterizer or job starts.
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

import pytest

import omr_mcp.omr_engine as eng
import omr_mcp.server as srv
from omr_mcp.server import call_tool_result

from .conftest import TINY_PNG

SCORE = "<score-partwise><part id='P1'><measure number='1'/></part></score-partwise>"


@pytest.fixture
def out(tmp_path, monkeypatch):
    """The output root; no SHEET_MUSIC_INPUT_ROOTS."""
    root = tmp_path / "out"
    root.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(root))
    monkeypatch.delenv("SHEET_MUSIC_INPUT_ROOTS", raising=False)
    return root.resolve()


@pytest.fixture
def elsewhere(tmp_path):
    folder = tmp_path / "elsewhere"
    folder.mkdir()
    return folder.resolve()


@pytest.fixture
def runner(monkeypatch, tmp_path):
    """A fake oemer that records every image it is given, as (file name, bytes): the engine reads
    a private copy of the caller's file, never the caller's path (tests/test_image_open_once.py)."""
    calls: list[tuple[str, bytes]] = []
    work = tmp_path / "engine"
    work.mkdir()

    def fake(image_path: str) -> str:
        calls.append((Path(image_path).name, Path(image_path).read_bytes()))
        result = work / f"result-{len(calls)}.musicxml"
        result.write_text(SCORE)
        return str(result)

    monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", fake)
    return calls


@pytest.fixture
def rasterized(monkeypatch):
    """Record every PDF the server rasterizes; never really rasterize."""
    calls: list[str] = []

    def fake(path, dpi=300):
        calls.append(str(path))
        raise AssertionError("rasterize_pdf must not run")

    monkeypatch.setattr(srv, "rasterize_pdf", fake)
    return calls


@pytest.fixture
def started(monkeypatch):
    """Record every job start."""
    calls: list = []
    real = srv.recognition_jobs.start

    def recording(images, *args, **kwargs):
        calls.append(list(images))
        return real(images, *args, **kwargs)

    monkeypatch.setattr(srv.recognition_jobs, "start", recording)
    return calls


def _page(path: Path) -> tuple[str, bytes]:
    """What the fake engine records for the caller's file ``path``."""
    return (path.name, path.read_bytes())


def _png(folder: Path, name: str = "page.png") -> Path:
    path = folder / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(TINY_PNG)
    return path


def _call(tool: str, arguments: dict):
    return asyncio.run(call_tool_result(tool, arguments))


def _refused(tool: str, arguments: dict, param: str) -> dict:
    result = _call(tool, arguments)
    assert result.is_error, result.content[0].text
    payload = json.loads(result.content[0].text)
    assert payload["error_code"] == "INVALID_PARAMETER"
    assert payload["error"] == f"{param} must be inside one of the allowed folders"
    assert "SHEET_MUSIC_INPUT_ROOTS" in payload["hint"]
    return payload


def _ok(tool: str, arguments: dict) -> dict:
    result = _call(tool, arguments)
    assert not result.is_error, result.content[0].text
    payload = json.loads(result.content[0].text)
    if tool == "start_recognition":
        payload = _finished(payload["job_id"])
    return payload


def _finished(job_id: str) -> dict:
    """Wait for a job, so its worker never outlives the test's fake engine."""
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        status = _call("get_recognition_job", {"job_id": job_id}).structured_content
        if status["state"] not in {"queued", "running"}:
            assert status["state"] == "succeeded", status
            return status
        time.sleep(0.02)
    raise AssertionError("the recognition job did not finish")


def _arguments(tool: str, path: str) -> dict:
    if tool == "recognize_sheet":
        return {"image": path, "return": "inline"}
    if tool == "recognize_sheet_to_file":
        return {"input_path": path}
    if tool == "recognize_sheets":
        return {"images": [path], "return": "inline"}
    return {"images": [path]}


TOOLS = ["recognize_sheet", "recognize_sheet_to_file", "recognize_sheets", "start_recognition"]
PARAMS = {
    "recognize_sheet": "image",
    "recognize_sheet_to_file": "input_path",
    "recognize_sheets": "images[0]",
    "start_recognition": "images[0]",
}


@pytest.mark.parametrize("tool", TOOLS)
def test_outside_image_is_refused_before_any_engine(tool, out, elsewhere, runner, started):
    outside = _png(elsewhere)

    payload = _refused(tool, _arguments(tool, str(outside)), PARAMS[tool])

    assert str(elsewhere) not in payload["error"] + payload["hint"]
    assert runner == []
    assert started == []


@pytest.mark.parametrize("tool", TOOLS)
def test_missing_outside_image_gets_the_same_error_as_an_existing_one(tool, out, elsewhere, runner):
    existing = _refused(tool, _arguments(tool, str(_png(elsewhere))), PARAMS[tool])
    missing = _refused(tool, _arguments(tool, str(elsewhere / "missing.png")), PARAMS[tool])

    assert existing == missing


@pytest.mark.parametrize("tool", TOOLS)
def test_image_inside_the_output_root_still_works(tool, out, runner):
    inside = _png(out / "scans")

    _ok(tool, _arguments(tool, str(inside)))

    assert runner == [_page(inside)]


@pytest.mark.parametrize("tool", TOOLS)
def test_relative_path_resolves_against_the_output_root(tool, out, runner, tmp_path, monkeypatch):
    _png(out / "scans")
    monkeypatch.chdir(tmp_path)

    _ok(tool, _arguments(tool, "scans/page.png"))

    assert runner == [_page(out / "scans" / "page.png")]


@pytest.mark.parametrize("tool", TOOLS)
def test_image_in_an_input_root_works(tool, out, elsewhere, runner, monkeypatch):
    monkeypatch.setenv("SHEET_MUSIC_INPUT_ROOTS", str(elsewhere))
    image = _png(elsewhere)

    _ok(tool, _arguments(tool, str(image)))

    assert runner == [_page(image)]


@pytest.mark.parametrize("tool", TOOLS)
def test_symlink_inside_pointing_out_is_refused(tool, out, elsewhere, runner, started):
    (out / "link.png").symlink_to(_png(elsewhere))

    _refused(tool, _arguments(tool, str(out / "link.png")), PARAMS[tool])

    assert runner == []
    assert started == []


@pytest.mark.parametrize("tool", TOOLS)
def test_parent_traversal_is_refused(tool, out, elsewhere, runner, started):
    _png(elsewhere)

    _refused(tool, _arguments(tool, str(out / ".." / "elsewhere" / "page.png")), PARAMS[tool])
    _refused(tool, _arguments(tool, "../elsewhere/page.png"), PARAMS[tool])

    assert runner == []
    assert started == []


@pytest.mark.parametrize("tool", ["recognize_sheets", "start_recognition"])
def test_every_page_is_checked(tool, out, elsewhere, runner, started):
    inside = _png(out)
    outside = _png(elsewhere)

    _refused(tool, {"images": [str(inside), str(outside), str(inside)]}, "images[1]")

    assert runner == []
    assert started == []


@pytest.mark.parametrize("tool", ["recognize_sheets", "start_recognition"])
def test_a_refused_page_decodes_no_inline_page(tool, out, elsewhere, runner, inline_png_base64, monkeypatch):
    """Every path is checked before any inline page is written to a temporary file."""
    decoded: list[str] = []
    real = srv.decode_base64_to_file

    def recording(data):
        decoded.append(real(data))
        return decoded[-1]

    monkeypatch.setattr(srv, "decode_base64_to_file", recording)

    _refused(tool, {"images": [inline_png_base64, str(_png(elsewhere))]}, "images[1]")

    assert decoded == []


@pytest.mark.parametrize("tool", ["recognize_sheet", "recognize_sheets", "start_recognition"])
def test_outside_pdf_is_refused_before_rasterizing(tool, out, elsewhere, rasterized, runner):
    pdf = elsewhere / "handout.pdf"
    pdf.write_bytes(b"%PDF-1.4\n")

    _refused(tool, _arguments(tool, str(pdf)), PARAMS[tool])

    assert rasterized == []
    assert runner == []


def test_input_path_with_explicit_path_format_is_confined(out, elsewhere, runner):
    _refused("recognize_sheet", {"image": str(_png(elsewhere)), "format": "path"}, "image")

    assert runner == []


def test_inline_images_are_not_paths(out, runner, inline_png_base64):
    _ok("recognize_sheet", {"image": inline_png_base64, "return": "inline"})

    assert len(runner) == 1


def test_client_roots_extend_the_allowed_set(out, elsewhere, runner, monkeypatch):
    image = _png(elsewhere)

    async def roots(ctx):
        return [elsewhere]

    monkeypatch.setattr(srv, "client_roots", roots)

    _ok("recognize_sheet", {"image": str(image), "return": "inline"})

    assert runner == [_page(image)]


def test_to_file_names_the_default_output_after_the_input(out, runner):
    image = _png(out / "scans", "anthem.png")

    payload = _ok("recognize_sheet_to_file", {"input_path": str(image)})

    written = Path(payload["output_path"])
    assert written.parent == out / "scores"
    assert written.name.startswith("anthem-")


def test_previews_in_the_output_root_still_work(out, runner, packaged_ui):
    from .test_recognition_review import _ctx

    image = _png(out / "scans")
    ctx = _ctx(ui=True)

    result = asyncio.run(call_tool_result("recognize_sheet", {"image": str(image), "return": "inline"}, ctx))

    assert not result.is_error, result.content[0].text
    assert list((out / "previews").glob("*.jpg"))
    job_id = result.structured_content["job_id"]
    preview = asyncio.run(call_tool_result("get_source_preview", {"job_id": job_id, "page": 1}, ctx))
    assert not preview.is_error, preview.content[0].text


def test_a_preview_file_can_be_recognized_again(out, runner):
    """A file the server wrote to its output root is itself a valid input."""
    preview = _png(out / "previews", "source-preview.png")

    _ok("recognize_sheet", {"image": str(preview), "return": "inline"})

    assert runner == [_page(preview)]


@pytest.mark.parametrize("tool, param", [
    ("recognize_sheet", "image"),
    ("recognize_sheet_to_file", "input_path"),
    ("recognize_sheets", "images"),
    ("start_recognition", "images"),
])
def test_the_path_parameter_names_the_allowed_folders(tool, param):
    tools = {entry.name: entry for entry in asyncio.run(srv.list_tools())}

    assert "SHEET_MUSIC_INPUT_ROOTS" in tools[tool].input_schema["properties"][param]["description"]
