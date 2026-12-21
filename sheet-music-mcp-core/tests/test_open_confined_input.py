"""open_confined_input: the root check and the open as one step (docs/conventions.md, Read policy).

confine_input_path resolves and checks a path; a caller that opened the name later followed a
symlink swapped in between by anyone who can write inside an allowed folder. The helper opens the
checked file without following a symlink and verifies that the open file is the checked one.
"""

import os
import stat
import sys
from pathlib import Path

import pytest

from sheet_music_mcp_core import paths
from sheet_music_mcp_core.paths import PathPolicyError, confine_input_path, open_confined_input

SECRET = b"secret bytes outside the roots"
INSIDE = b"the recording inside the root"
OUTSIDE_MESSAGE = "audio_path must be inside one of the allowed folders"

posix_only = pytest.mark.skipif(sys.platform == "win32", reason="symlinks and FIFOs need POSIX here")


@pytest.fixture
def root(tmp_path, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(out))
    monkeypatch.delenv("SHEET_MUSIC_INPUT_ROOTS", raising=False)
    return out.resolve()


@pytest.fixture
def secret(tmp_path):
    folder = tmp_path / "elsewhere"
    folder.mkdir()
    path = folder / "take.wav"
    path.write_bytes(SECRET)
    return path.resolve()


def _open(path, root, **kwargs):
    return open_confined_input(path, roots=[root], param="audio_path", **kwargs)


def _assert_outside(info, *, secret=None):
    error = info.value
    assert error.error_code == "INVALID_PARAMETER"
    assert str(error) == OUTSIDE_MESSAGE
    assert "SHEET_MUSIC_INPUT_ROOTS" in error.hint
    if secret is not None:
        assert str(secret.parent) not in str(error) + error.hint


def _swap_after_check(monkeypatch, swap):
    """Run ``swap`` once, right after the root check passed and before the file is opened."""
    real = paths.confine_input_path
    done = []

    def checked_then_swapped(*args, **kwargs):
        result = real(*args, **kwargs)
        if not done:
            done.append(True)
            swap()
        return result

    monkeypatch.setattr(paths, "confine_input_path", checked_then_swapped)


def _open_fds() -> set[str]:
    return set(os.listdir("/proc/self/fd")) if os.path.isdir("/proc/self/fd") else set()


class TestOpens:
    def test_a_file_inside_the_root_is_read(self, root):
        (root / "takes").mkdir()
        (root / "takes" / "take.wav").write_bytes(INSIDE)

        with _open("takes/take.wav", root) as handle:
            assert handle.read() == INSIDE
            assert handle.name == str(root / "takes" / "take.wav")

    def test_it_is_read_only_and_binary(self, root):
        (root / "take.wav").write_bytes(INSIDE)

        with _open(str(root / "take.wav"), root) as handle:
            assert handle.mode == "rb"
            with pytest.raises(OSError):
                os.write(handle.fileno(), b"x")

    def test_the_descriptor_is_not_inherited(self, root):
        (root / "take.wav").write_bytes(INSIDE)

        with _open(str(root / "take.wav"), root) as handle:
            assert os.get_inheritable(handle.fileno()) is False

    @posix_only
    def test_a_symlink_inside_the_roots_opens_its_target(self, root):
        (root / "real.wav").write_bytes(INSIDE)
        (root / "alias.wav").symlink_to(root / "real.wav")

        with _open("alias.wav", root) as handle:
            assert handle.read() == INSIDE
            assert handle.name == str(root / "real.wav")

    def test_an_input_root_is_allowed(self, root, secret):
        with open_confined_input(str(secret), roots=[root, secret.parent], param="audio_path") as handle:
            assert handle.read() == SECRET


class TestRefuses:
    def test_outside_is_the_confine_input_path_error(self, root, secret):
        with pytest.raises(PathPolicyError) as info:
            _open(str(secret), root)

        _assert_outside(info, secret=secret)
        with pytest.raises(PathPolicyError) as expected:
            confine_input_path(str(secret), roots=[root], param="audio_path")
        assert (str(info.value), info.value.hint) == (str(expected.value), expected.value.hint)

    def test_missing_is_file_not_found_without_the_path(self, root):
        with pytest.raises(PathPolicyError) as info:
            _open(str(root / "private-name" / "missing.wav"), root)

        assert info.value.error_code == "FILE_NOT_FOUND"
        assert str(info.value) == "audio_path does not exist or is not a readable file"
        assert "private-name" not in str(info.value)

    def test_the_caller_chooses_the_missing_message(self, root):
        with pytest.raises(PathPolicyError) as info:
            _open("missing.wav", root, missing_message="audio_path: file not found")

        assert info.value.error_code == "FILE_NOT_FOUND"
        assert str(info.value) == "audio_path: file not found"

    def test_a_folder_is_not_a_file(self, root):
        (root / "takes").mkdir()

        with pytest.raises(PathPolicyError) as info:
            _open("takes", root)

        assert info.value.error_code == "FILE_NOT_FOUND"

    @posix_only
    def test_a_fifo_is_refused_without_blocking(self, root):
        os.mkfifo(root / "take.wav")

        with pytest.raises(PathPolicyError) as info:
            _open("take.wav", root)

        assert info.value.error_code == "FILE_NOT_FOUND"

    @posix_only
    def test_a_file_swapped_for_a_symlink_after_the_check_is_refused(self, root, secret, monkeypatch):
        target = root / "take.wav"
        target.write_bytes(INSIDE)

        def swap():
            target.unlink()
            target.symlink_to(secret)

        _swap_after_check(monkeypatch, swap)
        with pytest.raises(PathPolicyError) as info:
            _open(str(target), root)

        _assert_outside(info, secret=secret)

    @posix_only
    def test_a_folder_swapped_for_a_symlink_after_the_check_is_refused(self, root, secret, monkeypatch):
        folder = root / "takes"
        folder.mkdir()
        (folder / "take.wav").write_bytes(INSIDE)

        def swap():
            (folder / "take.wav").unlink()
            folder.rmdir()
            folder.symlink_to(secret.parent, target_is_directory=True)

        _swap_after_check(monkeypatch, swap)
        with pytest.raises(PathPolicyError) as info:
            _open("takes/take.wav", root)

        _assert_outside(info, secret=secret)

    @posix_only
    def test_a_file_replaced_after_the_open_is_refused(self, root, monkeypatch):
        target = root / "take.wav"
        target.write_bytes(INSIDE)
        other = root / "other.wav"
        other.write_bytes(b"another file")
        real_open = os.open

        def open_then_replace(*args, **kwargs):
            fd = real_open(*args, **kwargs)
            if not stat.S_ISDIR(os.fstat(fd).st_mode) and other.exists():
                os.replace(other, target)
            return fd

        monkeypatch.setattr(paths.os, "open", open_then_replace)
        with pytest.raises(PathPolicyError) as info:
            _open(str(target), root)

        _assert_outside(info)

    @posix_only
    def test_without_the_folder_walk_a_swapped_symlink_is_still_refused(self, root, secret, monkeypatch):
        monkeypatch.setattr(paths, "_WALK_SUPPORTED", False)
        target = root / "take.wav"
        target.write_bytes(INSIDE)

        def swap():
            target.unlink()
            target.symlink_to(secret)

        _swap_after_check(monkeypatch, swap)
        with pytest.raises(PathPolicyError) as info:
            _open(str(target), root)

        _assert_outside(info, secret=secret)

    @posix_only
    def test_without_o_nofollow_a_swapped_symlink_is_refused_by_lstat(self, root, secret, monkeypatch):
        """The Windows path: no O_NOFOLLOW and no folder walk."""
        monkeypatch.setattr(paths, "_WALK_SUPPORTED", False)
        monkeypatch.setattr(paths, "_NOFOLLOW", 0)
        target = root / "take.wav"
        target.write_bytes(INSIDE)

        def swap():
            target.unlink()
            target.symlink_to(secret)

        _swap_after_check(monkeypatch, swap)
        with pytest.raises(PathPolicyError) as info:
            _open(str(target), root)

        _assert_outside(info, secret=secret)

    @pytest.mark.skipif(not os.path.isdir("/proc/self/fd"), reason="needs /proc")
    def test_no_descriptor_is_left_open_on_a_refusal(self, root):
        (root / "takes").mkdir()
        before = _open_fds()

        for name in ("takes", "missing.wav", "takes/missing.wav"):
            with pytest.raises(PathPolicyError):
                _open(name, root)

        assert _open_fds() == before


def test_it_is_exported():
    assert "open_confined_input" in paths.__all__
    assert Path(paths.__file__).read_text().count("import mcp") == 0
