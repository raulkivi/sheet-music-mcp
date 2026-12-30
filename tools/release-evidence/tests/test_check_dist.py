"""check-dist.sh lets the publishing job upload only the two files the build job made."""

import base64
import hashlib
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "check-dist.sh"
WHEEL = "synth_mcp-0.5.3-py3-none-any.whl"
SDIST = "synth_mcp-0.5.3.tar.gz"


def _sums(files: dict[str, bytes]) -> str:
    """What the build job records: `sha256sum` lines, base64 on one line."""
    lines = "".join(f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in files.items())
    return base64.b64encode(lines.encode()).decode()


def _run(folder: Path, sums: str | None):
    env = {"PATH": "/usr/bin:/bin"} | ({"SUMS": sums} if sums is not None else {})
    return subprocess.run(["bash", str(SCRIPT), str(folder), "synth-mcp", "0.5.3"], env=env, capture_output=True, text=True)


@pytest.fixture
def built(tmp_path):
    files = {WHEEL: b"wheel", SDIST: b"sdist"}
    for name, data in files.items():
        (tmp_path / name).write_bytes(data)
    return tmp_path, files


def test_the_two_built_files_pass(built):
    folder, files = built
    done = _run(folder, _sums(files))
    assert done.returncode == 0, done.stdout + done.stderr


def test_an_extra_file_is_refused(built):
    folder, files = built
    (folder / "other_package-9.9.9.tar.gz").write_bytes(b"x")
    done = _run(folder, _sums(files))
    assert done.returncode != 0 and "other_package-9.9.9.tar.gz" in done.stdout


def test_a_hidden_extra_file_is_refused(built):
    folder, files = built
    (folder / ".extra").write_bytes(b"x")
    assert _run(folder, _sums(files)).returncode != 0


def test_a_missing_file_is_refused(built):
    folder, files = built
    (folder / SDIST).unlink()
    assert _run(folder, _sums(files)).returncode != 0


def test_a_file_changed_after_the_build_is_refused(built):
    folder, files = built
    (folder / WHEEL).write_bytes(b"replaced")
    assert _run(folder, _sums(files)).returncode != 0


def test_checksums_that_leave_a_file_out_are_refused(built):
    folder, files = built
    done = _run(folder, _sums({WHEEL: files[WHEEL]}))
    assert done.returncode != 0 and "checksums" in done.stdout


@pytest.mark.parametrize("sums", [None, "", "not base64 !"])
def test_missing_or_unreadable_checksums_are_refused(built, sums):
    folder, _ = built
    assert _run(folder, sums).returncode != 0


def test_a_package_of_another_version_is_refused(tmp_path):
    files = {"synth_mcp-0.5.2-py3-none-any.whl": b"w", "synth_mcp-0.5.2.tar.gz": b"s"}
    for name, data in files.items():
        (tmp_path / name).write_bytes(data)
    assert _run(tmp_path, _sums(files)).returncode != 0
