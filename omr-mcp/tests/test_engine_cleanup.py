"""Engine working folders are removed once the result is read (OMR-12).

oemer's ``extract`` and the Audiveris subprocess are replaced by fakes that write their output where
the real engines do; the system temp folder points at ``tmp_path`` so leftovers can be counted.
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

import pytest

import omr_mcp.omr_engine as eng
from omr_mcp.omr_engine import recognize_image, recognize_image_to_file, recognize_images

from .conftest import AUDIVERIS_PNG

XML = "<score-partwise><part id='P1'><measure number='1'><note><rest/><duration>1</duration></note></measure></part></score-partwise>"


@pytest.fixture
def temp_root(tmp_path, monkeypatch):
    root = tmp_path / "system-temp"
    root.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(root))
    return root


def _leftovers(root: Path) -> list[str]:
    return sorted(p.name for p in root.iterdir())


@pytest.fixture
def image(tmp_path):
    path = tmp_path / "page.png"
    path.write_bytes(AUDIVERIS_PNG)
    return str(path)


@pytest.fixture
def fake_oemer(monkeypatch):
    import oemer.ete

    def extract(args):
        out = Path(args.output_path) / "page.musicxml"
        out.write_text(XML, encoding="utf-8")
        return str(out)

    monkeypatch.setattr(oemer.ete, "extract", extract)
    monkeypatch.setattr(oemer.ete, "clear_data", lambda: None)
    monkeypatch.setattr(eng, "_ensure_oemer_checkpoints", lambda: None)
    monkeypatch.setattr(eng, "_oemer_checkpoint_path", lambda: None)


@pytest.fixture
def fake_audiveris(tmp_path, monkeypatch):
    """A fake Audiveris executable that exports ``<stem>.mxl`` into its -output folder."""
    script = tmp_path / "Audiveris"
    script.write_text(
        f"#!{sys.executable}\n"
        "import sys, zipfile, pathlib\n"
        "args = sys.argv[1:]\n"
        "out = pathlib.Path(args[args.index('-output') + 1])\n"
        "stem = pathlib.Path(args[-1]).stem\n"
        "with zipfile.ZipFile(out / (stem + '.mxl'), 'w') as z:\n"
        f"    z.writestr(stem + '.xml', {XML!r})\n"
    )
    script.chmod(0o755)
    monkeypatch.setattr(eng, "_ensure_audiveris_installed", lambda: script)


def test_oemer_leaves_no_working_folder(temp_root, image, fake_oemer):
    result = recognize_image(image)

    assert "error" not in result, result
    assert _leftovers(temp_root) == []


def test_audiveris_leaves_no_working_folder(temp_root, image, fake_audiveris):
    result = recognize_image(image, engine="audiveris")

    assert "error" not in result, result
    assert result["musicxml"] == XML
    assert _leftovers(temp_root) == []


def test_a_cancellable_audiveris_run_leaves_no_working_folder(temp_root, image, fake_audiveris):
    import threading

    result = recognize_images([image, image], engine="audiveris", cancel_event=threading.Event())

    assert "error" not in result, result
    assert _leftovers(temp_root) == []


def test_recognize_to_file_leaves_no_working_folder(temp_root, image, fake_oemer):
    result = recognize_image_to_file(image)

    assert "error" not in result, result
    assert _leftovers(temp_root) == []


def test_a_failed_engine_leaves_no_working_folder(temp_root, image, monkeypatch):
    def broken(image_path):
        folder = eng._engine_output_dir("oemer_")
        (Path(folder) / "partial.txt").write_text("half done")
        raise RuntimeError("engine crashed")

    monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", broken)

    result = recognize_image(image)

    assert result["error_code"] == "PROCESSING_FAILED"
    assert _leftovers(temp_root) == []
