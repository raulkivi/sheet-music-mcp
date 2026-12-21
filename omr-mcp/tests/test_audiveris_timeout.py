"""An Audiveris run past its time limit is killed with its whole process group, and the error
names no path (OMR-13). The binary is a fake that ignores SIGTERM and starts a child that does too.
"""

from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path

import pytest

import omr_mcp.omr_engine as eng
from omr_mcp.omr_engine import recognize_image

from .conftest import AUDIVERIS_PNG


@pytest.fixture
def stubborn_audiveris(tmp_path, monkeypatch):
    pids = tmp_path / "pids"
    script = tmp_path / "bin" / "Audiveris"
    script.parent.mkdir()
    script.write_text(
        f"#!{sys.executable}\n"
        "import os, signal, sys, time\n"
        "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
        "child = os.fork()\n"
        "if child == 0:\n"
        "    time.sleep(60)\n"
        "    os._exit(0)\n"
        f"open({str(pids)!r}, 'w').write(f'{{os.getpid()}} {{child}}')\n"
        "time.sleep(60)\n"
    )
    script.chmod(0o755)
    monkeypatch.setattr(eng, "_ensure_audiveris_installed", lambda: script)
    monkeypatch.setattr(eng, "_AUDIVERIS_TIMEOUT_SECONDS", 0.5)
    monkeypatch.setattr(eng, "_AUDIVERIS_TERM_GRACE_SECONDS", 0.2)
    return pids


def _alive(pid: int) -> bool:
    try:
        finished, _ = os.waitpid(pid, os.WNOHANG)
        if finished == pid:
            return False
    except ChildProcessError:
        pass
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # A zombie still answers kill(0); it is not running any more.
    try:
        return Path(f"/proc/{pid}/stat").read_text().split()[2] != "Z"
    except OSError:
        return False


@pytest.mark.parametrize("cancellable", [False, True])
def test_a_timed_out_run_leaves_no_live_process_and_no_path(tmp_path, stubborn_audiveris, cancellable):
    image = tmp_path / "private-folder" / "page.png"
    image.parent.mkdir()
    image.write_bytes(AUDIVERIS_PNG)

    started = time.monotonic()
    result = recognize_image(str(image), engine="audiveris", cancel_event=threading.Event() if cancellable else None)

    assert time.monotonic() - started < 10
    assert result["error_code"] == "PROCESSING_FAILED"
    assert str(tmp_path) not in result["error"]
    assert "Audiveris" in result["error"]
    parent, child = (int(pid) for pid in stubborn_audiveris.read_text().split())
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline and (_alive(parent) or _alive(child)):
        time.sleep(0.05)
    assert not _alive(parent)
    assert not _alive(child)


def test_without_process_groups_the_launcher_itself_is_stopped(monkeypatch):
    # Windows has no os.killpg; stopping must not fail there (remediation plan, P3).
    killed: list[str] = []

    class Process:
        pid = 4242

        def kill(self):
            killed.append("kill")

        def wait(self, timeout=None):
            return -9

    monkeypatch.delattr(eng.os, "killpg", raising=False)

    eng._stop_process_group(Process())

    assert killed == ["kill"]
