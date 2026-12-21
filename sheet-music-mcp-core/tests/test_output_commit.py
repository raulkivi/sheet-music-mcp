"""Exclusive output files (docs/conventions.md, Score References: Output files; remediation C2)."""

import errno
import os
import threading
from pathlib import Path

import pytest

from sheet_music_mcp_core.errors import ProcessingError
from sheet_music_mcp_core.output_commit import OutputCommitter
from sheet_music_mcp_core.paths import PathPolicyError


def _writer(data: bytes):
    def write(temp: Path) -> str:
        temp.write_bytes(data)
        return "done"

    return write


def _no_link(source, target):
    raise OSError(errno.EPERM, "Operation not permitted")


@pytest.fixture(params=["link", "copy fallback"])
def committer(request):
    """The committer with hard links, and with links unsupported (the copy fallback)."""
    return OutputCommitter() if request.param == "link" else OutputCommitter(link=_no_link)


class TestCommit:
    def test_writes_the_target_and_returns_the_writer_result(self, tmp_path, committer):
        target = tmp_path / "out.pdf"

        assert committer.commit(target, _writer(b"pdf")) == "done"

        assert target.read_bytes() == b"pdf"

    def test_temporary_file_is_gone_after_success(self, tmp_path, committer):
        committer.commit(tmp_path / "out.pdf", _writer(b"pdf"))

        assert [path.name for path in tmp_path.iterdir()] == ["out.pdf"]

    def test_temporary_file_has_the_target_suffix_and_folder(self, tmp_path, committer):
        # MuseScore picks the format from the suffix of its -o path.
        seen = []

        committer.commit(tmp_path / "out.png", lambda temp: seen.append(temp))

        assert seen[0].parent == tmp_path
        assert seen[0].suffix == ".png"
        assert seen[0] != tmp_path / "out.png"

    def test_temporary_file_is_gone_after_a_writer_failure(self, tmp_path, committer):
        def fail(temp):
            temp.write_bytes(b"half")
            raise ProcessingError("render failed", "PROCESSING_FAILED")

        with pytest.raises(ProcessingError, match="render failed"):
            committer.commit(tmp_path / "out.pdf", fail)

        assert list(tmp_path.iterdir()) == []

    def test_temporary_file_is_gone_after_a_publish_failure(self, tmp_path, committer):
        target = tmp_path / "out.pdf"

        def taken(temp):
            temp.write_bytes(b"mine")
            target.write_bytes(b"theirs")

        with pytest.raises(PathPolicyError):
            committer.commit(target, taken)

        assert [path.name for path in tmp_path.iterdir()] == ["out.pdf"]
        assert target.read_bytes() == b"theirs"

    def test_existing_target_is_the_shared_error(self, tmp_path, committer):
        target = tmp_path / "out.pdf"
        target.write_bytes(b"keep")

        with pytest.raises(PathPolicyError) as info:
            committer.commit(target, _writer(b"new"))

        error = info.value
        assert error.error_code == "INVALID_PARAMETER"
        assert str(error) == f"output_path already exists: {target}"
        assert error.hint
        assert target.read_bytes() == b"keep"
        assert error.to_payload()["error_code"] == "INVALID_PARAMETER"

    def test_creates_the_target_folder_private(self, tmp_path, committer):
        target = tmp_path / "render" / "out.pdf"

        committer.commit(target, _writer(b"pdf"))

        assert target.read_bytes() == b"pdf"
        assert (tmp_path / "render").stat().st_mode & 0o077 == 0

    def test_file_is_private_to_the_user(self, tmp_path, committer):
        target = tmp_path / "out.pdf"

        committer.commit(target, _writer(b"pdf"))

        assert target.stat().st_mode & 0o777 == 0o600

    def test_commit_bytes(self, tmp_path, committer):
        target = tmp_path / "out.svg"

        committer.commit_bytes(target, b"<svg/>")

        assert target.read_bytes() == b"<svg/>"


class TestNeverReplaces:
    def test_two_concurrent_commits_one_wins(self, tmp_path, committer):
        target = tmp_path / "out.wav"
        barrier = threading.Barrier(2)
        outcomes = {}

        def run(name):
            def write(temp):
                temp.write_bytes(name.encode())
                barrier.wait(timeout=5)  # both have passed every check before either publishes

            try:
                committer.commit(target, write)
                outcomes[name] = "ok"
            except ProcessingError as error:
                outcomes[name] = error

        threads = [threading.Thread(target=run, args=(name,)) for name in ("first", "second")]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        winners = [name for name, outcome in outcomes.items() if outcome == "ok"]
        losers = [outcome for outcome in outcomes.values() if outcome != "ok"]
        assert len(winners) == 1
        assert len(losers) == 1
        assert isinstance(losers[0], PathPolicyError)
        assert losers[0].to_payload()["error_code"] == "INVALID_PARAMETER"
        assert target.read_bytes() == winners[0].encode()
        assert [path.name for path in tmp_path.iterdir()] == ["out.wav"]

    def test_symlink_at_the_target_is_not_followed(self, tmp_path, committer):
        victim = tmp_path / "victim.txt"
        victim.write_bytes(b"precious")
        folder = tmp_path / "out"
        folder.mkdir()
        target = folder / "out.pdf"
        target.symlink_to(victim)

        with pytest.raises(PathPolicyError):
            committer.commit(target, _writer(b"attack"))

        assert victim.read_bytes() == b"precious"
        assert target.is_symlink()
        assert list(folder.iterdir()) == [target]

    def test_symlink_planted_while_writing_is_not_followed(self, tmp_path, committer):
        victim = tmp_path / "victim.txt"
        victim.write_bytes(b"precious")
        folder = tmp_path / "out"
        folder.mkdir()
        target = folder / "out.pdf"

        def write(temp):
            temp.write_bytes(b"attack")
            target.symlink_to(victim)

        with pytest.raises(PathPolicyError):
            committer.commit(target, write)

        assert victim.read_bytes() == b"precious"
        assert target.is_symlink()

    def test_dangling_symlink_at_the_target_is_not_followed(self, tmp_path, committer):
        missing = tmp_path / "created-by-attacker.txt"
        target = tmp_path / "out.pdf"
        target.symlink_to(missing)

        with pytest.raises(PathPolicyError):
            committer.commit(target, _writer(b"attack"))

        assert not missing.exists()


class TestUnexpectedFailures:
    def test_other_publish_errors_are_the_shared_error_shape(self, tmp_path):
        def broken_link(source, target):
            raise OSError(errno.EIO, "I/O error")

        def broken_copy(source, target):
            raise OSError(errno.ENOSPC, "No space left on device")

        committer = OutputCommitter(link=broken_link, copy=broken_copy)

        with pytest.raises(ProcessingError) as info:
            committer.commit(tmp_path / "out.pdf", _writer(b"pdf"))

        assert not isinstance(info.value, OSError)
        assert info.value.error_code == "PROCESSING_FAILED"
        assert "SHEET_MUSIC_OUTPUT_ROOT" in info.value.hint
        assert list(tmp_path.iterdir()) == []

    def test_unwritable_folder_is_the_shared_error_shape(self, tmp_path):
        blocker = tmp_path / "render"
        blocker.write_text("a file, not a folder")

        with pytest.raises(ProcessingError) as info:
            OutputCommitter().commit(blocker / "out.pdf", _writer(b"pdf"))

        assert info.value.error_code == "PROCESSING_FAILED"
        assert info.value.hint


class TestPrivateFolders:
    """Core C11: folders the committer creates are 0700 at every level."""

    def test_missing_folders_are_created_private_at_every_level(self, tmp_path, committer):
        previous = os.umask(0)
        try:
            committer.commit(tmp_path / "a" / "b" / "out.pdf", _writer(b"pdf"))
        finally:
            os.umask(previous)

        assert (tmp_path / "a").stat().st_mode & 0o777 == 0o700
        assert (tmp_path / "a" / "b").stat().st_mode & 0o777 == 0o700

    def test_an_existing_folder_keeps_its_mode(self, tmp_path, committer):
        folder = tmp_path / "mine"
        folder.mkdir()
        folder.chmod(0o755)

        committer.commit(folder / "out.pdf", _writer(b"pdf"))

        assert folder.stat().st_mode & 0o777 == 0o755
