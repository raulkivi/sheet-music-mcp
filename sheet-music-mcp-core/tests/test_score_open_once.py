"""Score paths are opened once (docs/conventions.md, Read policy).

``load_score`` used to check a path with ``confine_read_path`` and then open the name again in
``read_score_file``; anyone who could write inside an allowed folder could swap the file, or a
folder above it, for a symlink in between. ``paths.open_confined_read`` adds the suffix and size
checks to ``open_confined_input`` and every later read (size, encoding, parse, ``.mxl``) comes from
the one open file. The error codes and messages of every existing case are unchanged.
"""

import errno
import os
import shutil
import stat
import sys
import zipfile
from pathlib import Path

import pytest

from sheet_music_mcp_core import paths
from sheet_music_mcp_core.errors import ProcessingError
from sheet_music_mcp_core.paths import SCORE_SUFFIXES, PathPolicyError, open_confined_read
from sheet_music_mcp_core.references import load_score
from sheet_music_mcp_core.scores import read_score_file

from .musicxml_fixtures import SATB

LIMIT = 4000
OTHER = SATB.replace("Test Chorale", "Another Score")
SECRET = SATB.replace("Test Chorale", "Secret Score")
OUTSIDE = "musicxml_path must be inside one of the allowed folders"
HINT = (
    "Allowed folders: {root}. Move the file into one of them, or add its folder to "
    "SHEET_MUSIC_INPUT_ROOTS in the server configuration."
)
TOO_LARGE_HINT = "Raise SHEET_MUSIC_MAX_SCORE_BYTES to allow larger scores."

posix_only = pytest.mark.skipif(sys.platform == "win32", reason="symlinks and FIFOs need POSIX here")


@pytest.fixture
def root(tmp_path, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(out))
    monkeypatch.setenv("SHEET_MUSIC_MAX_SCORE_BYTES", str(LIMIT))
    for name in ("SHEET_MUSIC_INPUT_ROOTS", "SHEET_MUSIC_INLINE_MAX_BYTES"):
        monkeypatch.delenv(name, raising=False)
    return out.resolve()


@pytest.fixture
def secret(tmp_path):
    folder = tmp_path / "elsewhere"
    folder.mkdir()
    path = folder / "a.musicxml"
    path.write_text(SECRET)
    return path.resolve()


def _mxl(path: Path, text: str) -> None:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("score.musicxml", text)


async def _load(value):
    return await load_score({"musicxml_path": value}, None)


def _open(path, root, *, max_bytes=LIMIT):
    return open_confined_read(path, roots=[root], suffixes=SCORE_SUFFIXES, max_bytes=max_bytes, param="musicxml_path")


def _assert_outside(info, root, secret=None):
    error = info.value
    assert error.error_code == "INVALID_PARAMETER"
    assert str(error) == OUTSIDE
    assert error.hint == HINT.format(root=root)
    if secret is not None:
        assert str(secret.parent) not in str(error) + error.hint
        assert "Secret Score" not in str(error) + error.hint


def _open_fds() -> set[str]:
    return set(os.listdir("/proc/self/fd")) if os.path.isdir("/proc/self/fd") else set()


# --- Every existing case keeps its code and message ------------------------------------------
# Captured from load_score before the change (confine_read_path, then read_score_file by name).
# "{root}" is the output root, "{tmp}" the test's tmp_path.


def _make_cases(root: Path, tmp: Path) -> None:
    (root / "big.musicxml").write_text(SATB + " " * LIMIT)
    (root / "html.musicxml").write_text("<html/>")
    (root / "latin.musicxml").write_bytes(b"<a>\xff</a>")
    (root / "wrong.txt").write_text(SATB)
    (root / "folder.musicxml").mkdir()
    _mxl(root / "bomb.mxl", SATB + " " * (LIMIT + 1))
    (root / "broken.mxl").write_bytes(b"not a zip archive")
    (root / "empty.mxl").write_bytes(b"")
    with zipfile.ZipFile(root / "no-score.mxl", "w") as archive:
        archive.writestr("readme.txt", "no score here")
    (tmp / "secret.musicxml").write_text(SECRET)


EXISTING_CASES = [
    ("big.musicxml", "FILE_TOO_LARGE", f"musicxml_path is {len(SATB) + LIMIT} bytes, larger than the limit of {LIMIT} bytes", None),
    ("html.musicxml", "INVALID_INPUT", "musicxml_path: Not a MusicXML score: the root element must be score-partwise or score-timewise", None),
    ("latin.musicxml", "INVALID_INPUT", "musicxml_path: The score is not valid UTF-8 text", None),
    ("wrong.txt", "INVALID_PARAMETER", "musicxml_path must end with one of .musicxml, .xml, .mxl", None),
    ("missing.txt", "INVALID_PARAMETER", "musicxml_path must end with one of .musicxml, .xml, .mxl", None),
    ("missing.musicxml", "FILE_NOT_FOUND", "musicxml_path does not exist or is not a file: {root}/missing.musicxml", None),
    ("nowhere/missing.musicxml", "FILE_NOT_FOUND", "musicxml_path does not exist or is not a file: {root}/nowhere/missing.musicxml", None),
    ("folder.musicxml", "FILE_NOT_FOUND", "musicxml_path does not exist or is not a file: {root}/folder.musicxml", None),
    ("bomb.mxl", "FILE_TOO_LARGE", f"The score is larger than the limit of {LIMIT} bytes", TOO_LARGE_HINT),
    ("broken.mxl", "INVALID_INPUT", "musicxml_path: The file is not a valid .mxl (compressed MusicXML) archive", None),
    ("empty.mxl", "INVALID_INPUT", "musicxml_path: The file is not a valid .mxl (compressed MusicXML) archive", None),
    ("no-score.mxl", "INVALID_INPUT", "musicxml_path: The .mxl archive contains no MusicXML score", None),
    ("{tmp}/secret.musicxml", "INVALID_PARAMETER", OUTSIDE, HINT),
    ("a\0b.musicxml", "INVALID_PARAMETER", "musicxml_path is not a usable path", None),
]


class TestExistingCasesAreUnchanged:
    @pytest.mark.parametrize(("name", "code", "message", "hint"), EXISTING_CASES, ids=[case[0] for case in EXISTING_CASES])
    async def test_code_message_and_hint(self, root, tmp_path, name, code, message, hint):
        tmp = tmp_path.resolve()
        _make_cases(root, tmp)

        with pytest.raises(ProcessingError) as info:
            await _load(name.format(tmp=tmp))

        assert info.value.error_code == code
        assert str(info.value) == message.format(root=root)
        assert info.value.hint == (hint.format(root=root) if hint else None)

    @posix_only
    async def test_a_fifo_is_not_a_file(self, root):
        os.mkfifo(root / "fifo.musicxml")

        with pytest.raises(PathPolicyError) as info:
            await _load("fifo.musicxml")

        assert info.value.error_code == "FILE_NOT_FOUND"
        assert str(info.value) == f"musicxml_path does not exist or is not a file: {root}/fifo.musicxml"

    @posix_only
    @pytest.mark.skipif(hasattr(os, "geteuid") and os.geteuid() == 0, reason="root reads any file")
    async def test_an_unreadable_file_keeps_the_read_error(self, root):
        (root / "locked.musicxml").write_text(SATB)
        os.chmod(root / "locked.musicxml", 0)

        with pytest.raises(ProcessingError) as info:
            await _load("locked.musicxml")

        assert info.value.error_code == "FILE_NOT_FOUND"
        assert str(info.value) == f"Score file does not exist or cannot be read: {root}/locked.musicxml"

    async def test_a_file_that_cannot_be_opened_keeps_the_read_error(self, root, monkeypatch):
        """The same case without file permissions, so it runs as root too."""
        (root / "locked.musicxml").write_text(SATB)

        def refuse(*args, **kwargs):
            raise PermissionError(errno.EACCES, "Permission denied")

        monkeypatch.setattr(paths, "_open_without_symlinks", refuse)
        with pytest.raises(ProcessingError) as info:
            await _load("locked.musicxml")

        assert info.value.error_code == "FILE_NOT_FOUND"
        assert str(info.value) == f"Score file does not exist or cannot be read: {root}/locked.musicxml"

    async def test_scores_are_read(self, root):
        (root / "a.musicxml").write_text(SATB)
        _mxl(root / "a.mxl", SATB)

        assert await _load("a.musicxml") == SATB
        assert await _load(str(root / "a.mxl")) == SATB

    async def test_a_file_at_the_limit_is_read(self, root):
        text = SATB + " " * (LIMIT - len(SATB))
        (root / "full.musicxml").write_text(text)

        assert await _load("full.musicxml") == text


# --- Swaps between the check and the open ----------------------------------------------------


def _swap_before_open(monkeypatch, swap):
    """Run ``swap`` once, after every check by name and right before the file is opened."""
    real = paths._open_without_symlinks
    done = []

    def swapped_then_opened(*args, **kwargs):
        if not done:
            done.append(True)
            swap()
        return real(*args, **kwargs)

    monkeypatch.setattr(paths, "_open_without_symlinks", swapped_then_opened)


@posix_only
class TestSwaps:
    async def test_a_file_swapped_for_a_symlink_is_refused(self, root, secret, monkeypatch):
        target = root / "a.musicxml"
        target.write_text(SATB)

        def swap():
            target.unlink()
            target.symlink_to(secret)

        _swap_before_open(monkeypatch, swap)
        with pytest.raises(PathPolicyError) as info:
            await _load("a.musicxml")

        _assert_outside(info, root, secret)

    async def test_a_folder_swapped_for_a_symlink_is_refused(self, root, secret, monkeypatch):
        folder = root / "choir"
        folder.mkdir()
        (folder / "a.musicxml").write_text(SATB)

        def swap():
            shutil.rmtree(folder)
            folder.symlink_to(secret.parent, target_is_directory=True)

        _swap_before_open(monkeypatch, swap)
        with pytest.raises(PathPolicyError) as info:
            await _load("choir/a.musicxml")

        _assert_outside(info, root, secret)

    async def test_without_o_nofollow_a_swapped_symlink_is_refused(self, root, secret, monkeypatch):
        """The Windows path: no O_NOFOLLOW and no folder walk; lstat sees the symlink."""
        monkeypatch.setattr(paths, "_WALK_SUPPORTED", False)
        monkeypatch.setattr(paths, "_NOFOLLOW", 0)
        target = root / "a.musicxml"
        target.write_text(SATB)

        def swap():
            target.unlink()
            target.symlink_to(secret)

        _swap_before_open(monkeypatch, swap)
        with pytest.raises(PathPolicyError) as info:
            await _load("a.musicxml")

        _assert_outside(info, root, secret)

    async def test_an_mxl_swapped_for_a_symlink_is_refused(self, root, tmp_path, monkeypatch):
        target = root / "a.mxl"
        _mxl(target, SATB)
        outside = tmp_path / "secret.mxl"
        _mxl(outside, SECRET)

        def swap():
            target.unlink()
            target.symlink_to(outside)

        _swap_before_open(monkeypatch, swap)
        with pytest.raises(PathPolicyError) as info:
            await _load("a.mxl")

        _assert_outside(info, root)

    async def test_a_file_replaced_during_the_open_is_refused(self, root, monkeypatch):
        target = root / "a.musicxml"
        target.write_text(SATB)
        other = root / "other.musicxml"
        other.write_text(OTHER)
        real_open = os.open

        def open_then_replace(*args, **kwargs):
            fd = real_open(*args, **kwargs)
            if not stat.S_ISDIR(os.fstat(fd).st_mode) and other.exists():
                os.replace(other, target)
            return fd

        monkeypatch.setattr(paths.os, "open", open_then_replace)
        with pytest.raises(PathPolicyError) as info:
            await _load("a.musicxml")

        _assert_outside(info, root)

    @pytest.mark.parametrize("name", ["a.musicxml", "a.mxl"])
    async def test_a_file_replaced_after_the_open_is_harmless(self, root, monkeypatch, name):
        """Everything is read from the open file, never from the name again."""
        target = root / name
        if name.endswith(".mxl"):
            _mxl(target, SATB)
            _mxl(root / "other.mxl", OTHER)
            other = root / "other.mxl"
        else:
            target.write_text(SATB)
            other = root / "other.musicxml"
            other.write_text(OTHER)
        replacement = other.read_bytes()
        real = paths.open_confined_input

        def open_then_replace(*args, **kwargs):
            source = real(*args, **kwargs)
            os.replace(other, target)
            return source

        monkeypatch.setattr(paths, "open_confined_input", open_then_replace)

        assert await _load(name) == SATB
        assert target.read_bytes() == replacement

    async def test_a_swap_is_reported_without_the_path(self, root, secret, monkeypatch):
        target = root / "private-name.musicxml"
        target.write_text(SATB)

        def swap():
            target.unlink()
            target.symlink_to(secret)

        _swap_before_open(monkeypatch, swap)
        with pytest.raises(PathPolicyError) as info:
            await _load("private-name.musicxml")

        assert "private-name" not in str(info.value) + info.value.hint


# --- The size limit is enforced while reading ------------------------------------------------


class TestSizeWhileReading:
    def test_a_file_that_grows_after_the_open_stops_at_the_limit(self, root):
        target = root / "a.musicxml"
        target.write_text(SATB)

        with _open("a.musicxml", root) as source:
            with target.open("a") as grow:
                grow.write(" " * (2 * LIMIT))
            with pytest.raises(PathPolicyError) as info:
                source.read()

        assert info.value.error_code == "FILE_TOO_LARGE"
        assert str(info.value) == f"musicxml_path is larger than the limit of {LIMIT} bytes"

    def test_reads_up_to_the_limit_are_allowed(self, root):
        text = SATB + " " * (LIMIT - len(SATB))
        (root / "a.musicxml").write_text(text)

        with _open("a.musicxml", root) as source:
            assert source.read(LIMIT + 1) == text.encode()
            assert source.read() == b""

    async def test_load_score_reports_a_grown_file_as_too_large(self, root, monkeypatch):
        target = root / "a.musicxml"
        target.write_text(SATB)
        real = paths.open_confined_input

        def open_then_grow(*args, **kwargs):
            source = real(*args, **kwargs)
            with target.open("a") as grow:
                grow.write(" " * (2 * LIMIT))
            return source

        monkeypatch.setattr(paths, "open_confined_input", open_then_grow)
        with pytest.raises(PathPolicyError) as info:
            await _load("a.musicxml")

        assert info.value.error_code == "FILE_TOO_LARGE"

    async def test_an_mxl_that_grows_after_the_open_is_too_large(self, root, monkeypatch):
        target = root / "a.mxl"
        _mxl(target, SATB)
        real = paths.open_confined_input

        def open_then_grow(*args, **kwargs):
            source = real(*args, **kwargs)
            with target.open("ab") as grow:
                grow.write(b"\0" * (2 * LIMIT))
            return source

        monkeypatch.setattr(paths, "open_confined_input", open_then_grow)
        with pytest.raises(ProcessingError) as info:
            await _load("a.mxl")

        # The archive's end (its central directory) now lies past the limit: never read.
        assert info.value.error_code == "FILE_TOO_LARGE"

    def test_the_size_is_checked_on_the_open_file(self, root, monkeypatch):
        (root / "a.musicxml").write_text(SATB + " " * LIMIT)

        with pytest.raises(PathPolicyError) as info:
            _open("a.musicxml", root)

        assert info.value.error_code == "FILE_TOO_LARGE"
        assert str(info.value) == f"musicxml_path is {len(SATB) + LIMIT} bytes, larger than the limit of {LIMIT} bytes"


# --- The open file -----------------------------------------------------------------------------


class TestOpenConfinedRead:
    def test_name_is_the_resolved_path(self, root):
        (root / "a.musicxml").write_text(SATB)

        with _open("a.musicxml", root) as source:
            assert source.name == str(root / "a.musicxml")
            assert read_score_file(source, max_bytes=LIMIT) == SATB

    def test_an_mxl_is_read_from_the_open_file(self, root):
        _mxl(root / "a.mxl", SATB)

        with _open("a.mxl", root) as source:
            (root / "a.mxl").unlink()
            assert read_score_file(source, max_bytes=LIMIT) == SATB

    @pytest.mark.skipif(not os.path.isdir("/proc/self/fd"), reason="needs /proc")
    async def test_no_descriptor_is_left_open_on_a_refusal(self, root, tmp_path, secret, monkeypatch):
        tmp = tmp_path.resolve()
        _make_cases(root, tmp)
        os.mkfifo(root / "fifo.musicxml")
        before = _open_fds()

        for name, *_ in EXISTING_CASES:
            with pytest.raises(ProcessingError):
                await _load(name.format(tmp=tmp))
        with pytest.raises(ProcessingError):
            await _load("fifo.musicxml")

        target = root / "a.musicxml"
        target.write_text(SATB)

        def swap():
            target.unlink()
            target.symlink_to(secret)

        _swap_before_open(monkeypatch, swap)
        with pytest.raises(PathPolicyError):
            await _load("a.musicxml")

        assert _open_fds() == before

    def test_confine_read_path_is_unchanged(self, root):
        (root / "a.musicxml").write_text(SATB)

        assert paths.confine_read_path(
            "a.musicxml", roots=[root], suffixes=SCORE_SUFFIXES, max_bytes=LIMIT, param="musicxml_path"
        ) == root / "a.musicxml"


def test_it_is_exported():
    assert "open_confined_read" in paths.__all__
    assert Path(paths.__file__).read_text().count("import mcp") == 0
