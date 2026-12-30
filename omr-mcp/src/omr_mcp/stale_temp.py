"""Remove the private temporary folders that a stopped or killed omr-mcp process left behind.

The server copies every input image or PDF into ``omr-src-*`` and keeps rasterized PDF pages and
engine output in ``omr-pdf-*``, ``omr-pdf-src-*`` and ``omr-engine-*`` folders directly in the
temporary folder. A call or job removes its folders when it ends; a process that is stopped in the
middle of one cannot, and the folders would keep copies of the user's sheet music forever. The
server therefore sweeps them once at startup (``sweep_stale_temp_folders``).

New folders are named ``<prefix><pid>-<random>`` (``private_temp_prefix``), so a sweep never removes
the folders of a server process that is still running. Folders named before the process id was
added (``<prefix><random>``) are judged by age alone.

No MCP imports: this is an engine-side helper.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import stat
import tempfile
import time
from collections.abc import Callable

logger = logging.getLogger(__name__)

# Every folder prefix this server creates directly in the temporary folder. The engines' own
# ``oemer_*`` and ``audiveris_*`` folders live inside ``omr-engine-*`` and go with it.
TEMP_PREFIXES = ("omr-src-", "omr-pdf-src-", "omr-pdf-", "omr-engine-")

# A folder is stale only once it is older than this (modification time). Jobs have no overall
# time limit: a queued or running job never expires (recognition_jobs.py), an Audiveris page may
# take up to 300 s (_AUDIVERIS_TIMEOUT_SECONDS), oemer has no timeout (about 90 to 100 s a
# page as measured, minutes on a slow machine), and a PDF may have 50 pages. One day covers a long job with a margin, and the process id
# in the folder name protects the folders of any server that is still running, however long its
# queue. 0 or less turns the sweep off.
STALE_AFTER_SECONDS = 24 * 3600

_TAGGED = re.compile(r"(\d+)-")


def private_temp_prefix(prefix: str) -> str:
    """``prefix`` with this process's id, for ``tempfile.mkdtemp(prefix=...)``."""
    return f"{prefix}{os.getpid()}-"


def pid_alive(pid: int) -> bool:
    """Whether a process with this id exists (POSIX). Unsure counts as alive."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except (OSError, OverflowError, ValueError):
        return True  # PermissionError: it exists but belongs to someone else
    return True


def _owner_pid(name: str) -> int | None:
    """The process id in a tagged folder name, or None for a name from before the tag."""
    for prefix in TEMP_PREFIXES:
        if name.startswith(prefix):
            match = _TAGGED.match(name, len(prefix))
            return int(match.group(1)) if match else None
    return None


def _is_stale(entry: os.DirEntry, now: float, max_age_seconds: float, alive: Callable[[int], bool]) -> bool:
    if not entry.name.startswith(TEMP_PREFIXES):
        return False
    info = entry.stat(follow_symlinks=False)  # lstat: a symlink is never a directory here
    if not stat.S_ISDIR(info.st_mode):
        return False
    if info.st_uid != os.geteuid() or info.st_mode & 0o077:
        return False
    if now - info.st_mtime <= max_age_seconds:
        return False
    pid = _owner_pid(entry.name)
    return pid is None or (pid != os.getpid() and not alive(pid))


def _describe(error: BaseException) -> str:
    """The error without its message, which may name a file inside the folder."""
    code = getattr(error, "errno", None)
    return f"{type(error).__name__}" + (f" (errno {code})" if code is not None else "")


def sweep_stale_temp_folders(
    *,
    temp_dir: str | None = None,
    max_age_seconds: float = STALE_AFTER_SECONDS,
    now: float | None = None,
    pid_alive: Callable[[int], bool] = pid_alive,
) -> list[str]:
    """Remove this server's abandoned private folders from the temporary folder; return their names.

    Removes a direct child of ``temp_dir`` (default ``tempfile.gettempdir()``) only if its name
    starts with one of ``TEMP_PREFIXES``, ``lstat`` shows a real directory owned by the current
    user with no group or other permission bits, it was last modified more than
    ``max_age_seconds`` ago, and the process named in it (if any) is not running. One ``scandir``
    of the temporary folder; nothing else is entered. Removal uses ``shutil.rmtree`` only where it
    does not follow symlinks (``avoids_symlink_attacks``); elsewhere, and on non-POSIX systems, the
    sweep does nothing. Never raises: errors are logged as warnings, without file names.
    """
    if max_age_seconds <= 0:
        return []
    if os.name != "posix" or not getattr(shutil.rmtree, "avoids_symlink_attacks", False):
        logger.info("omr-mcp: stale temporary folders are not swept on this platform")
        return []
    removed: list[str] = []
    try:
        folder = tempfile.gettempdir() if temp_dir is None else temp_dir
        moment = time.time() if now is None else now
        with os.scandir(folder) as entries:
            stale = []
            for entry in entries:
                try:
                    if _is_stale(entry, moment, max_age_seconds, pid_alive):
                        stale.append(entry)
                except OSError as error:
                    logger.warning("omr-mcp: could not check %s: %s", entry.name, _describe(error))
        for entry in stale:
            try:
                shutil.rmtree(entry.path)
            except OSError as error:
                logger.warning("omr-mcp: could not remove stale temporary folder %s: %s", entry.name, _describe(error))
            else:
                removed.append(entry.name)
    except Exception as error:  # startup must go on whatever happens here
        logger.warning("omr-mcp: sweep of stale temporary folders failed: %s", _describe(error))
        return removed
    if removed:
        logger.info("omr-mcp: removed %d stale temporary folder(s) left by an earlier run", len(removed))
    return removed
