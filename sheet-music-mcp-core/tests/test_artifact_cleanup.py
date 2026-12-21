"""Generated files are kept for a retention period, then deleted by a sweep (remediation C3).

Dropping an artifact id (expiry or eviction) only ends the in-app handle; the file stays. The
store owns only files whose names ``paths.new_output_path`` minted in this process and that it
stored inside its root; it lists them in a ledger. A sweep, on the first ``put`` per root and then
at most once per 24 hours, deletes listed files older than the retention age (default 30 days,
``SHEET_MUSIC_OUTPUT_RETENTION_DAYS``; 0 or less disables). Anything else is never touched.
"""

import json
import logging
import os
import threading
import time
from pathlib import Path

import pytest

from sheet_music_mcp_core import blocking, paths
from sheet_music_mcp_core.artifacts import (
    LEDGER_NAME,
    MAX_LEDGER_LINES_PER_SWEEP,
    SWEEP_INTERVAL_SECONDS,
    ArtifactError,
    FileArtifactStore,
    SafeFileDeleter,
)

PAYLOAD = b"RIFF" + bytes(100)
DAY = 86400.0


class FakeClock:
    def __init__(self, now=1000.0):
        self.now = now

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


class RecordingDeleter:
    """Test double for the deletion unit: records calls, deletes nothing (or fails)."""

    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    def delete(self, path, root, device, inode, size):
        self.calls.append(path)
        if self.fail:
            raise OSError("disk on fire")
        return True


@pytest.fixture
def clock():
    return FakeClock()


@pytest.fixture
def wall():
    return FakeClock(time.time())


@pytest.fixture
def root(tmp_path, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(out))
    monkeypatch.delenv("SHEET_MUSIC_OUTPUT_RETENTION_DAYS", raising=False)
    return out.resolve()


def _generated(subdir="audio", suffix=".wav", data=PAYLOAD) -> Path:
    path = paths.new_output_path("output", suffix, subdir=subdir)
    path.write_bytes(data)
    return path


def _user_file(folder: Path, name="mine.wav", data=PAYLOAD) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_bytes(data)
    return path


def _age(path: Path, seconds: float) -> None:
    then = time.time() - seconds
    os.utime(path, (then, then), follow_symlinks=False)


def _inline(job):
    """Run the sweep in the calling thread, so a test sees its effect when ``put`` returns."""
    job()


def _store(root, clock=None, wall=None, **kwargs):
    kwargs.setdefault("background", _inline)
    return FileArtifactStore(
        root, clock=clock or FakeClock(), wall_clock=wall or time.time, **kwargs
    )


def _stored_days_ago(root, days, count=1):
    """Generated files an earlier process stored ``days`` ago (ledger timestamp), no sweep yet."""
    earlier = _store(root, wall=FakeClock(time.time() - days * DAY), auto_sweep=False)
    files = []
    for _ in range(count):
        path = _generated()
        earlier.put(path, "audio/wav")
        files.append(path)
    return files if count > 1 else files[0]


class TestDroppingAnIdKeepsTheFile:
    def test_an_expired_entry_keeps_its_file(self, root, clock):
        store = _store(root, clock, ttl_seconds=10)
        path = _generated()
        artifact_id = store.put(path, "audio/wav")
        clock.advance(11)

        with pytest.raises(ArtifactError):
            store.info(artifact_id)

        assert path.exists()

    def test_an_evicted_entry_keeps_its_file(self, root, clock):
        deleter = RecordingDeleter()
        store = _store(root, clock, max_entries=1, deleter=deleter)
        first = _generated()
        first_id = store.put(first, "audio/wav")

        store.put(_generated(), "audio/wav")

        with pytest.raises(ArtifactError):
            store.info(first_id)
        assert first.exists()
        assert deleter.calls == []


class TestRetention:
    def test_default_is_30_days(self, root):
        assert paths.output_retention_seconds() == 30 * DAY

    def test_a_file_younger_than_30_days_is_kept(self, root):
        recent = _stored_days_ago(root, 29)

        assert _store(root).sweep() == 0
        assert recent.exists()

    def test_a_file_older_than_30_days_is_deleted(self, root):
        old = _stored_days_ago(root, 31)

        assert _store(root).sweep() == 1
        assert not old.exists()

    def test_age_comes_from_the_ledger_not_the_file_time(self, root):
        recent = _stored_days_ago(root, 1)
        _age(recent, 365 * DAY)  # an old mtime does not make a recently stored file old

        assert _store(root).sweep() == 0
        assert recent.exists()

    def test_a_ledger_line_without_a_created_time_falls_back_to_mtime(self, root):
        path = _generated()
        status = path.stat()
        line = {"path": path.relative_to(root).as_posix(), "dev": status.st_dev, "ino": status.st_ino,
                "size": status.st_size}
        (root / LEDGER_NAME).write_text(json.dumps(line) + "\n")
        _age(path, 31 * DAY)

        assert _store(root).sweep() == 1
        assert not path.exists()

    def test_the_environment_variable_sets_the_age(self, root, monkeypatch):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_RETENTION_DAYS", "2")
        old, recent = _stored_days_ago(root, 3), _stored_days_ago(root, 1)

        assert _store(root).sweep() == 1
        assert not old.exists() and recent.exists()

    def test_fractional_days_are_accepted(self, root, monkeypatch):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_RETENTION_DAYS", "0.5")

        assert paths.output_retention_seconds() == 0.5 * DAY

    @pytest.mark.parametrize("value", ["0", "-3"])
    def test_zero_or_negative_disables_deletion(self, root, monkeypatch, value):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_RETENTION_DAYS", value)
        old = _stored_days_ago(root, 400)

        assert paths.output_retention_seconds() is None
        assert _store(root).sweep() == 0
        assert old.exists()

    @pytest.mark.parametrize("value", ["soon", "nan", "inf", ""])
    def test_an_invalid_value_falls_back_to_30_days_with_a_warning(self, root, monkeypatch, caplog, value):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_RETENTION_DAYS", value)

        with caplog.at_level(logging.WARNING):
            assert paths.output_retention_seconds() == 30 * DAY
        if value:
            assert "SHEET_MUSIC_OUTPUT_RETENTION_DAYS" in caplog.text

    def test_the_constructor_overrides_the_environment(self, root, monkeypatch):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_RETENTION_DAYS", "0")
        old = _stored_days_ago(root, 2)

        assert _store(root, retention_seconds=DAY).sweep() == 1
        assert not old.exists()

    def test_a_constructor_value_of_zero_disables(self, root):
        old = _stored_days_ago(root, 400)

        assert _store(root, retention_seconds=0).sweep() == 0
        assert old.exists()


class TestFilesTheStoreDidNotCreateAreNeverDeleted:
    def test_an_old_user_file_in_the_same_folder_is_kept(self, root):
        mine = _user_file(root / "audio")
        _age(mine, 400 * DAY)
        _store(root, wall=FakeClock(time.time() - 400 * DAY), auto_sweep=False).put(mine, "audio/wav")

        assert _store(root).sweep() == 0
        assert mine.exists()

    def test_a_caller_chosen_output_path_is_kept(self, root):
        chosen = Path(paths.confine_output_path("my-practice.wav", (".wav",)))
        chosen.write_bytes(PAYLOAD)
        _age(chosen, 400 * DAY)
        _store(root, wall=FakeClock(time.time() - 400 * DAY), auto_sweep=False).put(chosen, "audio/wav")

        assert _store(root).sweep() == 0
        assert chosen.exists()

    def test_a_generated_file_never_stored_is_kept(self, root):
        unstored = _generated()
        _age(unstored, 400 * DAY)

        assert _store(root).sweep() == 0
        assert unstored.exists()

    def test_a_path_outside_the_root_is_refused_and_kept(self, root, tmp_path):
        outside = _user_file(tmp_path / "elsewhere")
        store = _store(root)

        with pytest.raises(ArtifactError):
            store.put(outside, "audio/wav")
        assert outside.exists()

    def test_ledger_entries_pointing_outside_the_root_are_ignored(self, root, tmp_path):
        outside = _user_file(tmp_path / "elsewhere")
        _age(outside, 400 * DAY)
        status = outside.stat()
        identity = f'"dev": {status.st_dev}, "ino": {status.st_ino}, "size": {status.st_size}, "created": 0'
        (root / LEDGER_NAME).write_text(
            f'{{"path": "../elsewhere/mine.wav", {identity}}}\n'
            f'{{"path": "{outside}", {identity}}}\n'
            "not json\n"
        )

        assert _store(root).sweep() == 0
        assert outside.exists()

    def test_a_file_replaced_after_put_is_kept(self, root):
        path = _stored_days_ago(root, 400)
        path.unlink()
        path.write_bytes(b"someone else's bytes")

        assert _store(root).sweep() == 0
        assert path.read_bytes() == b"someone else's bytes"

    def test_a_symlinked_folder_is_not_followed(self, root, tmp_path):
        old = _stored_days_ago(root, 400)
        outside = tmp_path / "elsewhere"
        (root / "audio").rename(outside)
        (root / "audio").symlink_to(outside)

        assert _store(root).sweep() == 0
        assert (outside / old.name).exists()

    def test_a_failed_delete_is_logged_and_skipped(self, root, caplog):
        first, second = _stored_days_ago(root, 400, count=2)
        deleter = RecordingDeleter(fail=True)

        with caplog.at_level(logging.WARNING):
            assert _store(root, deleter=deleter).sweep() == 0

        assert deleter.calls == [first, second]
        assert "Could not delete" in caplog.text

    def test_the_deleter_only_sees_old_owned_files(self, root):
        old = _stored_days_ago(root, 400)
        _stored_days_ago(root, 1)
        mine = _user_file(root / "audio")
        _age(mine, 400 * DAY)
        deleter = RecordingDeleter()

        _store(root, deleter=deleter).sweep()

        assert deleter.calls == [old]


class TestSweepSchedule:
    def test_runs_on_the_first_put_not_on_construction(self, root):
        old = _stored_days_ago(root, 400)
        store = _store(root)
        assert old.exists()

        store.put(_generated(), "audio/wav")

        assert not old.exists()

    def test_runs_again_only_after_24_hours(self, root, clock):
        store = _store(root, clock)
        store.put(_generated(), "audio/wav")  # first sweep
        old = _stored_days_ago(root, 400)

        clock.advance(SWEEP_INTERVAL_SECONDS - 1)
        store.put(_generated(), "audio/wav")
        assert old.exists()

        clock.advance(1)
        store.put(_generated(), "audio/wav")
        assert not old.exists()

    def test_the_interval_is_24_hours(self):
        assert SWEEP_INTERVAL_SECONDS == DAY

    def test_can_be_turned_off(self, root, clock):
        old = _stored_days_ago(root, 400)
        store = _store(root, clock, auto_sweep=False)

        store.put(_generated(), "audio/wav")
        clock.advance(10 * DAY)
        store.put(_generated(), "audio/wav")

        assert old.exists()


class TestSweepOffTheCaller:
    """Core C6: put() never waits for the sweep; it runs on the shared blocking pool."""

    def test_put_returns_while_the_sweep_is_still_deleting(self, root):
        old = _stored_days_ago(root, 400)
        started, release, done = threading.Event(), threading.Event(), threading.Event()
        threads = []

        class SlowDeleter(SafeFileDeleter):
            def delete(self, *args):
                threads.append(threading.current_thread().name)
                started.set()
                release.wait(5)
                try:
                    return super().delete(*args)
                finally:
                    done.set()

        store = FileArtifactStore(root, deleter=SlowDeleter())
        new = _generated()

        artifact_id = store.put(new, "audio/wav")  # returns although the deleter is blocked

        assert store.info(artifact_id).byte_length == len(PAYLOAD)
        assert started.wait(5)
        assert old.exists()
        release.set()
        assert done.wait(5)
        assert not old.exists()
        assert threads[0].startswith(blocking.THREAD_NAME_PREFIX)
        # The line put() added while the sweep rewrote the ledger is kept.
        expected = [new.relative_to(root).as_posix()]
        deadline = time.monotonic() + 5
        while self._listed(root) != expected and time.monotonic() < deadline:
            time.sleep(0.01)  # the sweep swaps the ledger just after its last delete
        assert self._listed(root) == expected

    @staticmethod
    def _listed(root):
        return [json.loads(line)["path"] for line in (root / LEDGER_NAME).read_text().splitlines()]

    def test_the_sweep_uses_the_clock_of_the_put(self, root):
        # The age is judged when put() schedules the sweep, not when a worker gets to it.
        recent = _stored_days_ago(root, 29)
        wall = FakeClock(time.time())
        jobs = []
        store = FileArtifactStore(root, wall_clock=wall, background=jobs.append)

        store.put(_generated(), "audio/wav")
        wall.advance(10 * DAY)
        jobs.pop()()

        assert recent.exists()


class TestLedgerCompaction:
    def _lines(self, root):
        return (root / LEDGER_NAME).read_text().splitlines()

    def test_deleted_and_vanished_files_leave_the_ledger(self, root):
        old = _stored_days_ago(root, 400)
        gone = _stored_days_ago(root, 1)
        gone.unlink()
        recent = _stored_days_ago(root, 1)

        _store(root).sweep()

        kept = [json.loads(line)["path"] for line in self._lines(root)]
        assert kept == [recent.relative_to(root).as_posix()]
        assert not old.exists()

    def test_disabled_retention_still_compacts(self, root, monkeypatch):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_RETENTION_DAYS", "0")
        gone = _stored_days_ago(root, 1)
        gone.unlink()
        old = _stored_days_ago(root, 400)

        _store(root).sweep()

        assert len(self._lines(root)) == 1 and old.exists()

    def test_a_sweep_reads_a_bounded_number_of_lines(self, root):
        first, last = _stored_days_ago(root, 400, count=2)
        first_line, last_line = self._lines(root)
        filler = json.dumps(json.loads(first_line) | {"path": "audio/never-there.wav"})
        (root / LEDGER_NAME).write_text(
            "\n".join([first_line, *[filler] * (MAX_LEDGER_LINES_PER_SWEEP - 1), last_line]) + "\n"
        )

        assert _store(root).sweep() == 1
        assert not first.exists() and last.exists()  # past the cap: left for the next sweep
        assert self._lines(root) == [last_line]  # the unread tail is carried over

        assert _store(root).sweep() == 1
        assert not last.exists()

    def test_an_overlong_line_is_dropped(self, root):
        recent = _stored_days_ago(root, 1)
        with (root / LEDGER_NAME).open("a") as ledger:
            ledger.write("x" * 100_000 + "\n")

        _store(root).sweep()

        assert len(self._lines(root)) == 1 and recent.exists()

    def test_a_missing_ledger_removes_nothing(self, root):
        mine = _user_file(root / "audio")
        _age(mine, 400 * DAY)

        assert _store(root).sweep() == 0
        assert mine.exists()


class TestSafeFileDeleter:
    def _identity(self, path):
        status = path.stat()
        return status.st_dev, status.st_ino, status.st_size

    def test_deletes_the_recorded_file(self, root):
        path = _generated()

        assert SafeFileDeleter().delete(path, root, *self._identity(path)) is True
        assert not path.exists()

    def test_refuses_a_path_outside_the_root(self, root, tmp_path):
        outside = _user_file(tmp_path / "elsewhere")

        assert SafeFileDeleter().delete(outside, root, *self._identity(outside)) is False
        assert outside.exists()

    def test_refuses_a_symlink_in_place_of_the_file(self, root, tmp_path):
        outside = _user_file(tmp_path / "elsewhere")
        (root / "audio").mkdir()
        link = root / "audio" / "x.wav"
        link.symlink_to(outside)

        assert SafeFileDeleter().delete(link, root, *self._identity(outside)) is False
        assert link.is_symlink() and outside.exists()

    def test_refuses_a_different_size(self, root):
        path = _generated()
        device, inode, size = self._identity(path)

        assert SafeFileDeleter().delete(path, root, device, inode, size + 1) is False
        assert path.exists()

    def test_refuses_a_different_inode(self, root):
        path = _generated()
        device, inode, size = self._identity(path)

        assert SafeFileDeleter().delete(path, root, device, inode + 1, size) is False
        assert path.exists()

    def test_a_missing_file_is_not_an_error(self, root):
        path = _generated()
        identity = self._identity(path)
        path.unlink()

        assert SafeFileDeleter().delete(path, root, *identity) is False


class TestGeneratedPathRegistry:
    def test_new_output_paths_are_recognized(self, root):
        assert paths.is_generated_output(paths.new_output_path("x", ".wav", subdir="audio"))

    def test_other_paths_are_not(self, root):
        assert not paths.is_generated_output(root / "audio" / "x.wav")
        assert not paths.is_generated_output(Path(paths.confine_output_path("y.wav", (".wav",))))
