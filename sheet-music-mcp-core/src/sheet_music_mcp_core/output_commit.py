"""Exclusive creation of output files (docs/conventions.md, Score References: Output files).

No MCP imports: engines may use it.

``confine_output_path`` only checks that a target is absent when the call starts. Between that check
and the write, another call may create the same file, or someone may plant a symlink there. The
``OutputCommitter`` closes that gap: the content is written to a temporary file in the target's
folder, then published under the target name with an operation that fails if the name exists, as a
file or as a symlink, and never follows a symlink there.

Publishing uses a hard link (``os.link`` never replaces nor follows its destination), then removes
the temporary name. Where hard links are not supported (some network, FAT or exFAT file systems),
it falls back to copying the temporary file into a target opened with ``O_CREAT | O_EXCL`` (and
``O_NOFOLLOW`` where the platform has it). On POSIX that gives the same guarantee, since
``O_EXCL`` refuses a symlink at the target; on Windows, which has no ``O_NOFOLLOW``, the fallback
is best effort. The temporary file is removed on every path, success or failure; a process killed
mid-write can leave a private ``.tmp-*`` file behind.
"""

from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path
from typing import Callable, TypeVar

from .errors import ProcessingError
from .paths import PathPolicyError, make_private_folders

__all__ = ["OutputCommitter", "copy_exclusive"]

T = TypeVar("T")

_EXCLUSIVE_FLAGS = (
    os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
)
_HINT_WRITABLE = "Set SHEET_MUSIC_OUTPUT_ROOT to a writable folder in the server configuration."


def copy_exclusive(source: str | os.PathLike, target: str | os.PathLike) -> None:
    """Copy ``source`` to a new file ``target`` (mode 0600); FileExistsError if ``target`` exists.

    A target created here and not completely written is removed again.
    """
    fd = os.open(target, _EXCLUSIVE_FLAGS, 0o600)
    try:
        with os.fdopen(fd, "wb") as out, open(source, "rb") as src:
            shutil.copyfileobj(src, out)
    except BaseException:
        Path(target).unlink(missing_ok=True)
        raise


class OutputCommitter:
    """Write a file to a temporary name, then publish it under its final name, never replacing.

    ``link`` and ``copy`` are injectable for tests: ``link(source, target)`` defaults to
    ``os.link``; ``copy(source, target)`` is the fallback for file systems without hard links and
    must create ``target`` exclusively (default ``copy_exclusive``).
    """

    def __init__(
        self,
        *,
        link: Callable[[str, str], None] = os.link,
        copy: Callable[[str, str], None] = copy_exclusive,
    ):
        self._link = link
        self._copy = copy

    def commit(self, target: str | os.PathLike, write: Callable[[Path], T]) -> T:
        """Call ``write(temporary)``, then publish the temporary file as ``target``.

        The temporary file is created empty (mode 0600) in the target's folder with the target's
        suffix; missing folder levels are created (0700 each). Returns what ``write`` returned.

        Raises PathPolicyError (INVALID_PARAMETER) when ``target`` exists, as a file, folder or
        symlink, at the start or by the time of publishing; ProcessingError (PROCESSING_FAILED,
        with a hint) when the folder or file cannot be created. Exceptions from ``write`` pass
        through unchanged.
        """
        target = Path(target)
        if os.path.lexists(target):
            raise _exists(target)
        temporary = self._temporary(target)
        try:
            result = write(temporary)
            self._publish(temporary, target)
            return result
        finally:
            temporary.unlink(missing_ok=True)

    def commit_bytes(self, target: str | os.PathLike, data: bytes) -> None:
        """Publish ``data`` as the new file ``target``; see ``commit``."""
        self.commit(target, lambda temporary: temporary.write_bytes(data))

    def _temporary(self, target: Path) -> Path:
        try:
            make_private_folders(target.parent)
            fd, name = tempfile.mkstemp(prefix=".tmp-", suffix=target.suffix, dir=target.parent)
        except OSError:
            raise _not_writable(target) from None
        os.close(fd)
        return Path(name)

    def _publish(self, temporary: Path, target: Path) -> None:
        try:
            self._link(str(temporary), str(target))
            return
        except FileExistsError:
            raise _exists(target) from None
        except OSError:
            pass  # No hard links here: fall back to an exclusive copy.
        try:
            self._copy(str(temporary), str(target))
        except FileExistsError:
            raise _exists(target) from None
        except OSError:
            raise _not_writable(target) from None


def _exists(target: Path) -> PathPolicyError:
    return PathPolicyError(
        f"output_path already exists: {target}",
        "INVALID_PARAMETER",
        hint="Choose an output_path that does not exist yet, or omit it to get a new file name.",
    )


def _not_writable(target: Path) -> ProcessingError:
    return ProcessingError(f"Could not write the output file {target}", "PROCESSING_FAILED", hint=_HINT_WRITABLE)
