"""Private temporary folders left behind by a stopped or killed server are swept at startup.

The server copies every input into ``omr-src-*`` and keeps rasterized PDF pages and engine output
in ``omr-pdf-*``, ``omr-pdf-src-*`` and ``omr-engine-*`` folders in the temporary folder. A call
or job removes them when it ends; a process that is stopped mid-job leaves them, with copies of
the user's sheet music, so the next start removes those that are clearly abandoned.
"""

from __future__ import annotations

import io
import logging
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

import pytest

import omr_mcp.omr_engine as eng
import omr_mcp.server as srv
import omr_mcp.stale_temp as stale
import omr_mcp.utils as utils

pytestmark = pytest.mark.skipif(os.name != "posix", reason="the sweep runs on POSIX only")

DAY = 24 * 3600
OLD = time.time() - 3 * DAY
DEAD_PID = 999_999_999  # above any pid_max, so never a live process


def _folder(parent: Path, name: str, *, age: float = OLD, mode: int = 0o700, content: bool = True) -> Path:
    folder = parent / name
    folder.mkdir(mode=0o700)
    if content:
        (folder / "My Choir Song.png").write_bytes(b"sheet music")
        (folder / "inner").mkdir()
        (folder / "inner" / "page-1.png").write_bytes(b"page")
    os.chmod(folder, mode)
    os.utime(folder, (age, age))
    return folder


def _sweep(temp_dir: Path, **kwargs):
    kwargs.setdefault("pid_alive", lambda pid: False)
    return stale.sweep_stale_temp_folders(temp_dir=str(temp_dir), **kwargs)


class TestWhatIsRemoved:
    @pytest.mark.parametrize("prefix", ["omr-src-", "omr-pdf-", "omr-pdf-src-", "omr-engine-"])
    def test_an_old_private_folder_of_each_kind_is_removed(self, tmp_path, prefix):
        _folder(tmp_path, f"{prefix}{DEAD_PID}-abc123")
        _folder(tmp_path, f"{prefix}legacy_9")  # named before the process id was added

        removed = _sweep(tmp_path)

        assert sorted(removed) == sorted([f"{prefix}{DEAD_PID}-abc123", f"{prefix}legacy_9"])
        assert list(tmp_path.iterdir()) == []

    def test_the_prefixes_are_exactly_the_folders_the_server_creates(self):
        assert set(stale.TEMP_PREFIXES) == {"omr-src-", "omr-pdf-", "omr-pdf-src-", "omr-engine-"}

    def test_a_fresh_folder_stays(self, tmp_path):
        fresh = _folder(tmp_path, f"omr-src-{DEAD_PID}-fresh", age=time.time() - 60)

        assert _sweep(tmp_path) == []
        assert (fresh / "My Choir Song.png").exists()

    def test_the_default_age_is_one_day(self, tmp_path):
        assert stale.STALE_AFTER_SECONDS == DAY
        _folder(tmp_path, "omr-src-under", age=time.time() - DAY + 600)
        _folder(tmp_path, "omr-src-over", age=time.time() - DAY - 600)

        assert _sweep(tmp_path) == ["omr-src-over"]

    @pytest.mark.parametrize("age", [0, -1, -DAY])
    def test_zero_or_negative_age_turns_the_sweep_off(self, tmp_path, age):
        folder = _folder(tmp_path, "omr-src-old")

        assert _sweep(tmp_path, max_age_seconds=age) == []
        assert folder.exists()


class TestWhatIsLeftAlone:
    @pytest.mark.parametrize(
        "name",
        ["omr-src", "omr-srcx", "xomr-src-1", "omr-SRC-1", "omr-engine", "omr-pdfx-1", "tmpabc", "oemer_1"],
    )
    def test_other_names(self, tmp_path, name):
        folder = _folder(tmp_path, name)

        assert _sweep(tmp_path) == []
        assert folder.exists()

    def test_a_regular_file_with_the_prefix(self, tmp_path):
        planted = tmp_path / "omr-src-file"
        planted.write_bytes(b"x")
        os.utime(planted, (OLD, OLD))

        assert _sweep(tmp_path) == []
        assert planted.exists()

    def test_a_symlink_with_the_prefix_is_not_followed(self, tmp_path):
        elsewhere = tmp_path / "elsewhere"
        elsewhere.mkdir()
        target = _folder(elsewhere, "important")
        link = tmp_path / "omr-src-link"
        link.symlink_to(target, target_is_directory=True)
        os.utime(link, (OLD, OLD), follow_symlinks=False)

        assert _sweep(tmp_path) == []
        assert link.is_symlink()
        assert (target / "My Choir Song.png").exists()

    def test_a_symlink_inside_a_stale_folder_is_removed_not_followed(self, tmp_path):
        outside = tmp_path / "outside"
        outside.mkdir()
        (outside / "keep.png").write_bytes(b"keep")
        folder = _folder(tmp_path, "omr-src-old")
        (folder / "link").symlink_to(outside, target_is_directory=True)
        os.utime(folder, (OLD, OLD))

        assert _sweep(tmp_path) == ["omr-src-old"]
        assert (outside / "keep.png").read_bytes() == b"keep"

    @pytest.mark.parametrize("mode", [0o750, 0o705, 0o777, 0o701])
    def test_a_folder_others_may_use(self, tmp_path, mode):
        folder = _folder(tmp_path, "omr-src-shared", mode=mode)

        assert _sweep(tmp_path) == []
        assert folder.exists()

    def test_a_folder_owned_by_someone_else(self, tmp_path, monkeypatch):
        folder = _folder(tmp_path, "omr-src-theirs")
        monkeypatch.setattr(stale.os, "geteuid", lambda: os.geteuid() + 1)

        assert _sweep(tmp_path) == []
        assert folder.exists()

    def test_a_folder_of_a_running_server(self, tmp_path):
        live = _folder(tmp_path, "omr-src-4242-abc")
        dead = _folder(tmp_path, "omr-src-4343-abc")

        assert _sweep(tmp_path, pid_alive=lambda pid: pid == 4242) == ["omr-src-4343-abc"]
        assert live.exists() and not dead.exists()

    def test_a_folder_of_this_process(self, tmp_path):
        own = _folder(tmp_path, f"omr-engine-{os.getpid()}-abc")

        assert _sweep(tmp_path, pid_alive=lambda pid: False) == []
        assert own.exists()

    def test_the_real_liveness_check(self):
        assert stale.pid_alive(os.getpid())
        assert not stale.pid_alive(DEAD_PID)

    def test_nothing_when_rmtree_may_follow_symlinks(self, tmp_path, monkeypatch, caplog):
        folder = _folder(tmp_path, "omr-src-old")

        def unsafe(*args, **kwargs):
            raise AssertionError("must not be called")

        unsafe.avoids_symlink_attacks = False
        monkeypatch.setattr(stale.shutil, "rmtree", unsafe)
        with caplog.at_level(logging.INFO, logger=stale.__name__):
            assert _sweep(tmp_path) == []
        assert folder.exists()


class TestNeverRaises:
    def test_a_failed_removal_is_logged_without_the_contents(self, tmp_path, monkeypatch, caplog):
        _folder(tmp_path, "omr-src-a")
        _folder(tmp_path, "omr-src-b")
        real = shutil.rmtree

        def failing(path, *args, **kwargs):
            if path.endswith("omr-src-a"):
                raise PermissionError(13, "Permission denied", os.path.join(path, "My Choir Song.png"))
            return real(path, *args, **kwargs)

        failing.avoids_symlink_attacks = True
        monkeypatch.setattr(stale.shutil, "rmtree", failing)
        with caplog.at_level(logging.WARNING, logger=stale.__name__):
            removed = _sweep(tmp_path)

        assert removed == ["omr-src-b"]
        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert warnings
        assert all("Choir" not in r.getMessage() for r in caplog.records)

    def test_a_missing_temp_folder(self, tmp_path, caplog):
        with caplog.at_level(logging.WARNING, logger=stale.__name__):
            assert _sweep(tmp_path / "missing") == []
        assert any(r.levelno == logging.WARNING for r in caplog.records)

    def test_an_unexpected_error(self, tmp_path, monkeypatch, caplog):
        _folder(tmp_path, "omr-src-a")
        monkeypatch.setattr(stale.os, "scandir", lambda path: (_ for _ in ()).throw(RuntimeError("boom")))
        with caplog.at_level(logging.WARNING, logger=stale.__name__):
            assert _sweep(tmp_path) == []
        assert any(r.levelno == logging.WARNING for r in caplog.records)

    def test_the_default_folder_is_the_system_temporary_folder(self, monkeypatch):
        seen = []
        monkeypatch.setattr(stale.os, "scandir", lambda path: seen.append(path) or _Empty())
        stale.sweep_stale_temp_folders()
        assert seen == [tempfile.gettempdir()]


class _Empty:
    def __enter__(self):
        return iter(())

    def __exit__(self, *exc):
        return False


class TestTheServerNamesItsFolders:
    """New folders carry the creating process id, so another server never removes a live one."""

    def _tagged(self, name: str, prefix: str) -> bool:
        return name.startswith(f"{prefix}{os.getpid()}-")

    def test_private_copy(self):
        copy = utils.copy_to_private_file(io.BytesIO(b"x"), "a.png")
        try:
            assert self._tagged(copy.parent.name, "omr-src-")
        finally:
            shutil.rmtree(copy.parent)

    def test_refused_page_placeholder(self, tmp_path):
        missing = tmp_path / "missing.png"
        refused, owned, _ = srv._page_input(str(missing), [tmp_path], "image")
        try:
            assert self._tagged(Path(owned[0]).name, "omr-src-")
        finally:
            for path in owned:
                shutil.rmtree(path, ignore_errors=True)

    def test_engine_workspace(self):
        with eng._engine_workspace() as folder:
            assert self._tagged(Path(folder).name, "omr-engine-")

    def test_pdf_folders(self, monkeypatch, make_pdf):
        pytest.importorskip("pypdfium2")
        made = []
        real = tempfile.mkdtemp
        monkeypatch.setattr(utils.tempfile, "mkdtemp", lambda *a, **k: made.append(k.get("prefix")) or real(*a, **k))
        pages = utils.rasterize_pdf_bytes(make_pdf(1).read_bytes(), 72)
        utils.cleanup_pdf_pages(pages)
        assert any(p.startswith(f"omr-pdf-src-{os.getpid()}-") for p in made)
        assert any(p.startswith(f"omr-pdf-{os.getpid()}-") for p in made)


def test_main_sweeps_before_serving(monkeypatch):
    order = []
    monkeypatch.setattr(srv, "sweep_stale_temp_folders", lambda: order.append("sweep"))
    monkeypatch.setattr(eng, "health_check", lambda: {"status": "ok", "checks": {}})

    def fake_run(coroutine):
        coroutine.close()
        order.append("serve")

    monkeypatch.setattr(sys.modules["asyncio"], "run", fake_run)
    srv.main()
    assert order == ["sweep", "serve"]
