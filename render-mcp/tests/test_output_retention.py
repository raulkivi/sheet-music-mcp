"""Generated files are reused and swept, never piled up (REN-9, core C3).

``get_pdf`` rendered and wrote a new PDF on every call, and the default outputs of
``render_to_pdf`` / ``render_to_image`` were never listed for the core's retention sweep. Now the
same score reuses its PDF while its id is live, and default-named outputs join the sweep;
caller-chosen paths never do. Dropping an id never deletes a file (core rule).
"""

import json
from pathlib import Path

import pytest
from sheet_music_mcp_core.artifacts import LEDGER_NAME, FileArtifactStore

import render_mcp.server as server
from render_mcp.pdf_reuse import ReusedPdfs
from render_mcp.server import call_tool_result

from .test_server import VALID_MUSICXML

OTHER_MUSICXML = VALID_MUSICXML.replace("<step>C</step>", "<step>D</step>")


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
    return tmp_path


@pytest.fixture
def clock(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(server, "pdf_store", FileArtifactStore(clock=clock, auto_sweep=False))
    monkeypatch.setattr(server, "output_store", FileArtifactStore(auto_sweep=False))
    monkeypatch.setattr(server, "reused_pdfs", ReusedPdfs())
    return clock


@pytest.fixture
def renders(monkeypatch):
    calls = []

    def fake_pdf(musicxml, output_path, **kwargs):
        calls.append(musicxml)
        Path(output_path).write_bytes(b"%PDF-1.4 " + musicxml.encode()[:40])
        return output_path, 1

    def fake_image(musicxml, page, fmt, dpi, output_path, **kwargs):
        Path(output_path).write_bytes(b"<svg/>")
        return {"image_path": output_path, "format": fmt, "page": page, "total_pages": 1, "backend": "verovio"}

    monkeypatch.setattr(server, "render_to_pdf", fake_pdf)
    monkeypatch.setattr(server, "render_to_image", fake_image)
    return calls


async def _get_pdf(score: str) -> str:
    result = await call_tool_result("get_pdf", {"musicxml": score})
    assert not result.is_error, result.content
    return result.structured_content["pdf_id"]


def _ledger(root: Path) -> list[str]:
    ledger = root / LEDGER_NAME
    if not ledger.exists():
        return []
    return [json.loads(line)["path"] for line in ledger.read_text().splitlines()]


class TestGetPdfReuse:
    async def test_eight_calls_for_one_score_leave_one_file(self, root, clock, renders):
        ids = {await _get_pdf(VALID_MUSICXML) for _ in range(8)}
        assert len(list((root / "pdf").glob("*.pdf"))) == 1
        assert len(renders) == 1
        assert len(ids) == 1
        assert len(_ledger(root)) == 1

    async def test_another_score_gets_its_own_file(self, root, clock, renders):
        assert await _get_pdf(VALID_MUSICXML) != await _get_pdf(OTHER_MUSICXML)
        assert len(list((root / "pdf").glob("*.pdf"))) == 2

    async def test_after_the_id_expires_the_score_is_rendered_again(self, root, clock, renders):
        first = await _get_pdf(VALID_MUSICXML)
        clock.now += 3601
        second = await _get_pdf(VALID_MUSICXML)
        assert first != second
        assert len(renders) == 2
        # Expiry ends the handle only; the retention sweep deletes old files (core C3).
        assert len(list((root / "pdf").glob("*.pdf"))) == 2

    async def test_a_replaced_file_is_not_served_again(self, root, clock, renders):
        await _get_pdf(VALID_MUSICXML)
        [pdf] = (root / "pdf").glob("*.pdf")
        pdf.unlink()
        pdf.write_bytes(b"not the render")
        await _get_pdf(VALID_MUSICXML)
        assert len(renders) == 2


class TestRenderOutputsJoinTheSweep:
    @pytest.mark.parametrize("tool, extension", [("render_to_pdf", "pdf"), ("render_to_image", "png")])
    async def test_default_output_is_listed_for_the_sweep(self, root, clock, renders, tool, extension):
        result = await call_tool_result(tool, {"musicxml": VALID_MUSICXML})
        assert not result.is_error, result.content
        assert [Path(p).parent.name for p in _ledger(root)] == ["render"]
        assert _ledger(root)[0].endswith(f".{extension}")

    async def test_caller_chosen_path_is_never_listed(self, root, clock, renders):
        result = await call_tool_result("render_to_pdf", {"musicxml": VALID_MUSICXML, "output_path": str(root / "mine.pdf")})
        assert not result.is_error, result.content
        assert _ledger(root) == []

    async def test_sweep_deletes_an_old_default_output(self, root, clock, renders):
        result = await call_tool_result("render_to_pdf", {"musicxml": VALID_MUSICXML})
        path = Path(result.structured_content["pdf_path"])
        sweeper = FileArtifactStore(auto_sweep=False, retention_seconds=1, wall_clock=lambda: 4e9)
        assert sweeper.sweep() == 1
        assert not path.exists()
