"""Output files are created exclusively (core OutputCommitter; core remediation C2).

The backends are replaced by fakes that write into the path they are given, so the tests need
neither MuseScore nor Verovio.
"""

import json
import re
import threading
from pathlib import Path
from unittest.mock import patch

import pytest
from sheet_music_mcp_core import paths as core_paths

from render_mcp.engine import ProcessingError, render_to_image, render_to_pdf
from render_mcp.server import call_tool
from render_mcp.utils import generate_image_path, generate_pdf_path

from .test_server import VALID_MUSICXML


@pytest.fixture
def root(tmp_path, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(out))
    monkeypatch.delenv("SHEET_MUSIC_INPUT_ROOTS", raising=False)
    return out.resolve()


@pytest.fixture(params=["verovio", "musescore"])
def backend(request):
    """Force one backend; yields its name (the suffix of its private render functions)."""
    command = "mscore4" if request.param == "musescore" else None
    with (
        patch("render_mcp.engine._MUSESCORE_CMD", command),
        patch("render_mcp.engine._VEROVIO_AVAILABLE", True),
    ):
        yield request.param


def _fake_pdf(backend, data=b"%PDF-fake", before_return=None):
    def render(text, path, **options):
        Path(path).write_bytes(data)
        if before_return:
            before_return(path)
        return path, 3

    return patch(f"render_mcp.engine._render_pdf_{backend}", side_effect=render)


def _fake_image(backend, data=b"<svg/>"):
    def render(text, page, fmt, dpi, path, **options):
        Path(path).write_bytes(data)
        return {"image_path": path, "format": fmt, "page": page, "total_pages": 1, "backend": backend}

    return patch(f"render_mcp.engine._render_image_{backend}", side_effect=render)


class TestEngineCommitsExclusively:
    def test_pdf_is_published_and_no_temporary_file_is_left(self, root, backend):
        target = root / "score.pdf"

        with _fake_pdf(backend) as fake:
            result = render_to_pdf(VALID_MUSICXML, str(target))

        assert result == (str(target), 3)
        assert target.read_bytes() == b"%PDF-fake"
        assert fake.call_args.args[1] != str(target)  # the backend wrote a temporary file
        assert fake.call_args.args[1].endswith(".pdf")
        assert [path.name for path in root.iterdir()] == ["score.pdf"]

    def test_image_reports_the_target_not_the_temporary_file(self, root, backend):
        target = root / "page.svg"

        with _fake_image(backend):
            result = render_to_image(VALID_MUSICXML, 1, "svg", 150, str(target))

        assert result["image_path"] == str(target)
        assert target.read_bytes() == b"<svg/>"
        assert [path.name for path in root.iterdir()] == ["page.svg"]

    def test_symlink_planted_during_rendering_is_not_followed(self, root, backend, tmp_path):
        victim = tmp_path / "victim.txt"
        victim.write_bytes(b"precious")
        target = root / "score.pdf"

        with _fake_pdf(backend, before_return=lambda path: target.symlink_to(victim)):
            with pytest.raises(ProcessingError) as info:
                render_to_pdf(VALID_MUSICXML, str(target))

        assert info.value.error_code == "INVALID_PARAMETER"
        assert victim.read_bytes() == b"precious"
        assert [path.name for path in root.iterdir()] == ["score.pdf"]

    def test_two_concurrent_renders_to_one_path_one_wins(self, root, backend):
        target = root / "score.pdf"
        barrier = threading.Barrier(2)
        outcomes = []

        def render(text, path, **options):
            Path(path).write_bytes(threading.current_thread().name.encode())
            barrier.wait(timeout=5)
            return path, 1

        def run():
            try:
                render_to_pdf(VALID_MUSICXML, str(target))
                outcomes.append("ok")
            except ProcessingError as error:
                outcomes.append(error.error_code)

        with patch(f"render_mcp.engine._render_pdf_{backend}", side_effect=render):
            threads = [threading.Thread(target=run, name=f"t{i}") for i in range(2)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()

        assert sorted(outcomes) == ["INVALID_PARAMETER", "ok"]
        assert target.read_bytes() in (b"t0", b"t1")
        assert [path.name for path in root.iterdir()] == ["score.pdf"]

    def test_failed_render_leaves_no_file(self, root, backend):
        def fail(text, path, **options):
            Path(path).write_bytes(b"half")
            raise ProcessingError("Verovio failed to load MusicXML", "INVALID_INPUT")

        with patch(f"render_mcp.engine._render_pdf_{backend}", side_effect=fail):
            with pytest.raises(ProcessingError):
                render_to_pdf(VALID_MUSICXML, str(root / "score.pdf"))

        assert list(root.iterdir()) == []


class TestDefaultNames:
    def test_default_pdf_lands_in_the_output_root(self, root):
        path = Path(generate_pdf_path(None))

        assert path.parent == root / "render"
        assert re.fullmatch(r"score-\d{8}-\d{6}-\d{6}\.pdf", path.name)

    def test_default_image_lands_in_the_output_root(self, root):
        path = Path(generate_image_path(None, "png"))

        assert path.parent == root / "render"
        assert path.suffix == ".png"

    def test_two_default_names_in_the_same_second_differ(self, root, monkeypatch):
        monkeypatch.setattr(core_paths, "_timestamp", lambda: "20261221-120000-000000")

        assert generate_pdf_path(None) != generate_pdf_path(None)
        assert generate_image_path(None, "svg") != generate_image_path(None, "svg")

    async def test_two_default_renders_in_the_same_second_both_succeed(self, root, monkeypatch):
        monkeypatch.setattr(core_paths, "_timestamp", lambda: "20261221-120000-000000")

        with (
            patch("render_mcp.engine._MUSESCORE_CMD", None),
            patch("render_mcp.engine._VEROVIO_AVAILABLE", True),
            patch("render_mcp.engine._CAIROSVG_AVAILABLE", True),
            _fake_pdf("verovio"),
        ):
            first = await call_tool("render_to_pdf", {"musicxml": VALID_MUSICXML})
            second = await call_tool("render_to_pdf", {"musicxml": VALID_MUSICXML})

        paths = [json.loads(result[0].text)["pdf_path"] for result in (first, second)]
        assert paths[0] != paths[1]
        assert all(Path(path).read_bytes() == b"%PDF-fake" for path in paths)
