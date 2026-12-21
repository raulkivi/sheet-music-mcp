"""The score inside Audiveris's .mxl is read with the score size limit, whatever it claims to hold."""

import sys

import pytest

import omr_mcp.omr_engine as eng

from .conftest import AUDIVERIS_PNG


@pytest.fixture
def audiveris_writing(tmp_path, monkeypatch):
    """Install a fake Audiveris whose export holds ``size`` bytes of (well compressed) score."""

    def install(size: int) -> str:
        script = tmp_path / "Audiveris"
        script.write_text(
            f"#!{sys.executable}\n"
            "import sys, zipfile, pathlib\n"
            "args = sys.argv[1:]\n"
            "out = pathlib.Path(args[args.index('-output') + 1])\n"
            "stem = pathlib.Path(args[-1]).stem\n"
            "with zipfile.ZipFile(out / (stem + '.mxl'), 'w', zipfile.ZIP_DEFLATED) as z:\n"
            f"    z.writestr(stem + '.xml', '<score-partwise>' + ' ' * {size} + '</score-partwise>')\n"
        )
        script.chmod(0o755)
        monkeypatch.setattr(eng, "_ensure_audiveris_installed", lambda: script)
        image = tmp_path / "page.png"
        image.write_bytes(AUDIVERIS_PNG)
        return str(image)

    return install


def test_an_export_over_the_score_limit_is_refused(audiveris_writing, monkeypatch, tmp_path):
    monkeypatch.setenv("SHEET_MUSIC_MAX_SCORE_BYTES", "2000")

    result = eng.recognize_image(audiveris_writing(100_000), engine="audiveris")

    assert result["error_code"] == "FILE_TOO_LARGE"
    assert "2000" in result["error"]
    assert str(tmp_path) not in result["error"]


def test_an_export_under_the_limit_is_read(audiveris_writing, monkeypatch):
    monkeypatch.setenv("SHEET_MUSIC_MAX_SCORE_BYTES", "2000")

    result = eng.recognize_image(audiveris_writing(100), engine="audiveris")

    assert "error" not in result, result
