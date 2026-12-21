"""Read and write confinement for paths the model chooses (docs/conventions.md, Score References).

No MCP imports: engines may use it. Inputs are read through ``open_confined_input``: the root
check of ``confine_input_path`` and the open as one step, so a symlink swapped in after the check
is not followed. Score files use ``open_confined_read``, which adds the suffix and size checks of
``confine_read_path`` and enforces the size limit while reading; other input kinds (images, PDFs,
audio) keep their own type and size checks.
"""

from __future__ import annotations

import errno
import io
import logging
import math
import os
import re
import stat
import sys
import threading
from collections import OrderedDict, deque
from datetime import datetime
from pathlib import Path
from typing import BinaryIO, Callable, Iterable, Mapping, Sequence

from .errors import ProcessingError

__all__ = [
    "SCORE_SUFFIXES",
    "PathPolicyError",
    "max_score_bytes",
    "APP_FOLDER",
    "default_output_root",
    "output_retention_seconds",
    "output_root",
    "input_roots",
    "read_roots",
    "confine_input_path",
    "open_confined_input",
    "confine_read_path",
    "open_confined_read",
    "confine_output_path",
    "new_output_path",
    "make_private_folders",
    "is_generated_output",
]

SCORE_SUFFIXES = (".musicxml", ".xml", ".mxl")
APP_FOLDER = "sheet-music-mcp"
DEFAULT_MAX_SCORE_BYTES = 16 * 1024 * 1024
DEFAULT_OUTPUT_RETENTION_DAYS = 30.0

_logger = logging.getLogger(__name__)


class PathPolicyError(ProcessingError, ValueError):
    """A path outside the allowed folders, of the wrong type, missing or too large.

    Also a ValueError, so ``except ValueError`` handlers written for the old server copies keep
    working.
    """


def max_score_bytes() -> int:
    """``SHEET_MUSIC_MAX_SCORE_BYTES``; 16 MiB when unset, not a number or not positive."""
    try:
        value = int(os.environ.get("SHEET_MUSIC_MAX_SCORE_BYTES", ""))
    except ValueError:
        return DEFAULT_MAX_SCORE_BYTES
    return value if value > 0 else DEFAULT_MAX_SCORE_BYTES


def default_output_root(
    *,
    platform: str | None = None,
    environ: Mapping[str, str] | None = None,
    home: Callable[[], Path] = Path.home,
) -> Path:
    """The per-user data folder used when ``SHEET_MUSIC_OUTPUT_ROOT`` is unset.

    Linux and other systems: ``$XDG_DATA_HOME/sheet-music-mcp`` (an absolute ``XDG_DATA_HOME``
    only, as the XDG Base Directory specification says), else ``~/.local/share/sheet-music-mcp``.
    macOS: ``~/Library/Application Support/sheet-music-mcp``. Windows: ``%LOCALAPPDATA%`` (else
    ``~/AppData/Local``) ``/sheet-music-mcp``. Never the working directory: a server started in
    ``/`` would otherwise read every score on the disk. Not resolved and not created here.
    Raises ProcessingError (PROCESSING_FAILED, with a hint) when there is no home folder.
    """
    platform = sys.platform if platform is None else platform
    environ = os.environ if environ is None else environ

    def absolute(name: str) -> Path | None:
        value = environ.get(name, "")
        return Path(value) if value and Path(value).is_absolute() else None

    try:
        if platform == "win32":
            base = absolute("LOCALAPPDATA") or home() / "AppData" / "Local"
        elif platform == "darwin":
            base = home() / "Library" / "Application Support"
        else:
            base = absolute("XDG_DATA_HOME") or home() / ".local" / "share"
    except (RuntimeError, KeyError, OSError):
        raise ProcessingError(
            "No home folder to keep output files in",
            "PROCESSING_FAILED",
            hint="Set SHEET_MUSIC_OUTPUT_ROOT to a writable folder in the server configuration.",
        ) from None
    return base / APP_FOLDER


def output_retention_seconds() -> float | None:
    """``SHEET_MUSIC_OUTPUT_RETENTION_DAYS`` in seconds: how long generated files are kept.

    30 days when unset or empty. Fractions are allowed. 0 or a negative number disables automatic
    deletion (returns None). Anything else that is not a finite number falls back to 30 days with
    a logged warning.
    """
    raw = os.environ.get("SHEET_MUSIC_OUTPUT_RETENTION_DAYS", "").strip()
    if not raw:
        return DEFAULT_OUTPUT_RETENTION_DAYS * 86400
    try:
        days = float(raw)
    except ValueError:
        days = math.nan
    if not math.isfinite(days):
        _logger.warning(
            "SHEET_MUSIC_OUTPUT_RETENTION_DAYS=%r is not a number of days; using %g",
            raw,
            DEFAULT_OUTPUT_RETENTION_DAYS,
        )
        return DEFAULT_OUTPUT_RETENTION_DAYS * 86400
    return days * 86400 if days > 0 else None


def output_root() -> Path:
    """``SHEET_MUSIC_OUTPUT_ROOT``, default ``default_output_root()``, resolved."""
    return Path(os.environ.get("SHEET_MUSIC_OUTPUT_ROOT") or default_output_root()).resolve()


def input_roots() -> list[Path]:
    """The folders in ``SHEET_MUSIC_INPUT_ROOTS`` (split on ``os.pathsep``), resolved."""
    entries = os.environ.get("SHEET_MUSIC_INPUT_ROOTS", "").split(os.pathsep)
    return [Path(entry.strip()).expanduser().resolve() for entry in entries if entry.strip()]


def read_roots(client_roots: Iterable[str | os.PathLike] = ()) -> list[Path]:
    """Output root, then client roots, then input roots: resolved, without duplicates."""
    roots: list[Path] = []
    for root in [output_root(), *client_roots, *input_roots()]:
        resolved = Path(root).expanduser().resolve()
        if resolved not in roots:
            roots.append(resolved)
    return roots


def confine_input_path(path: str | os.PathLike, *, roots: Sequence[str | os.PathLike], param: str) -> Path:
    """Return ``path`` resolved, if it lies inside one of ``roots``; the root check alone.

    For inputs that are not scores (images, PDFs, audio): the caller keeps its own type, existence
    and size checks and their error codes. To read such an input, use ``open_confined_input``,
    which runs this check and opens the file in one step; opening the returned name later would
    follow a symlink swapped in after the check. ``~``, relative paths (against the output root), ``..`` and
    symlinks are resolved first, so a link inside a root that points outside is refused. Raises
    PathPolicyError INVALID_PARAMETER for a path that cannot be resolved, and for one outside every
    root, with a hint naming the allowed folders and ``SHEET_MUSIC_INPUT_ROOTS``. The message names
    ``param`` only: it never echoes the path, and the error is the same whether or not the path
    exists.
    """
    allowed = [Path(root).expanduser().resolve() for root in roots]
    try:
        candidate = Path(path).expanduser()
        resolved = (candidate if candidate.is_absolute() else output_root() / candidate).resolve()
    except (OSError, RuntimeError, ValueError):
        # Symlink loops, unknown users in "~user" and NUL bytes.
        raise PathPolicyError(f"{param} is not a usable path", "INVALID_PARAMETER") from None

    if not any(resolved.is_relative_to(root) for root in allowed):
        raise _outside_error(param, allowed)
    return resolved


def _outside_error(param: str, allowed: Sequence[Path]) -> PathPolicyError:
    folders = ", ".join(str(root) for root in allowed) or "none"
    return PathPolicyError(
        f"{param} must be inside one of the allowed folders",
        "INVALID_PARAMETER",
        hint=(
            f"Allowed folders: {folders}. Move the file into one of them, or add its folder to "
            "SHEET_MUSIC_INPUT_ROOTS in the server configuration."
        ),
    )


# O_NOFOLLOW refuses a symlink as the last component (absent on Windows); O_NONBLOCK keeps a FIFO
# from blocking the open until a writer appears.
_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
_INPUT_FLAGS = (
    os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NONBLOCK", 0)
)
_FOLDER_FLAGS = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_CLOEXEC", 0)
# Walk from the root one folder at a time, so no folder level is a symlink either.
_WALK_SUPPORTED = hasattr(os, "O_DIRECTORY") and bool(_NOFOLLOW) and os.open in os.supports_dir_fd


def open_confined_input(
    path: str | os.PathLike,
    *,
    roots: Sequence[str | os.PathLike],
    param: str,
    missing_message: str | None = None,
) -> BinaryIO:
    """Open ``path`` read-only, if it is a regular file inside one of ``roots``; the caller closes it.

    ``confine_input_path`` first (outside every root is its INVALID_PARAMETER error). Then the
    resolved path is opened without following a symlink: with ``O_NOFOLLOW``, from the root one
    folder at a time where the platform allows, so neither the file nor a folder above it can be a
    symlink swapped in after the check. The open file must be a regular file, the same file
    (device and inode) the resolved path names now, and the path must still resolve to the same
    place inside the roots. A symlink or any mismatch raises the same INVALID_PARAMETER as an
    outside path. A missing file, a folder, a FIFO or an unreadable file raises PathPolicyError
    FILE_NOT_FOUND with ``missing_message`` (default "<param> does not exist or is not a readable
    file"). No message names the path. The file object's ``name`` is the resolved path.

    Read the file through the returned object only; reopening the name gives up the guarantee.
    Without ``O_NOFOLLOW`` (Windows) the last component is checked with ``lstat`` before the open
    and the identity after it, which leaves a short window for a swap that is undone in between.
    """
    resolved = confine_input_path(path, roots=roots, param=param)
    allowed = [Path(root).expanduser().resolve() for root in roots]
    missing = PathPolicyError(
        missing_message or f"{param} does not exist or is not a readable file", "FILE_NOT_FOUND"
    )
    try:
        fd = _open_without_symlinks(resolved, allowed)
    except OSError as error:
        if error.errno == errno.ELOOP or _moved(path, resolved, roots, param):
            raise _outside_error(param, allowed) from None
        raise missing from None
    except _SymlinkFound:
        raise _outside_error(param, allowed) from None
    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode):
            raise missing
        try:
            now = os.lstat(resolved)
        except OSError:
            now = None
        if now is None or (now.st_dev, now.st_ino) != (opened.st_dev, opened.st_ino):
            raise _outside_error(param, allowed)
        if _moved(path, resolved, roots, param):
            raise _outside_error(param, allowed)
        _set_blocking(fd)
        raw = io.FileIO(fd, "rb", closefd=True)
    except BaseException:
        os.close(fd)
        raise
    raw.name = str(resolved)
    return io.BufferedReader(raw)


class _SymlinkFound(Exception):
    """lstat saw a symlink where the file should be (platforms without O_NOFOLLOW)."""


def _open_without_symlinks(resolved: Path, allowed: Sequence[Path]) -> int:
    root = max((root for root in allowed if resolved.is_relative_to(root)), key=lambda r: len(r.parts))
    parts = resolved.relative_to(root).parts
    if not _WALK_SUPPORTED or not parts:
        if not _NOFOLLOW and stat.S_ISLNK(os.lstat(resolved).st_mode):
            raise _SymlinkFound()
        return os.open(resolved, _INPUT_FLAGS | _NOFOLLOW)
    folder = os.open(root, _FOLDER_FLAGS)
    try:
        for part in parts[:-1]:
            inner = os.open(part, _FOLDER_FLAGS | _NOFOLLOW, dir_fd=folder)
            os.close(folder)
            folder = inner
        return os.open(parts[-1], _INPUT_FLAGS | _NOFOLLOW, dir_fd=folder)
    finally:
        os.close(folder)


def _moved(path, resolved: Path, roots, param: str) -> bool:
    """Whether ``path`` no longer resolves to ``resolved`` inside the roots."""
    try:
        return confine_input_path(path, roots=roots, param=param) != resolved
    except PathPolicyError:
        return True


def _set_blocking(fd: int) -> None:
    try:
        os.set_blocking(fd, True)
    except (AttributeError, OSError):  # Windows before 3.12 has no set_blocking for files
        pass


def confine_read_path(
    path: str | os.PathLike,
    *,
    roots: Sequence[str | os.PathLike],
    suffixes: Sequence[str],
    max_bytes: int,
    param: str,
) -> Path:
    """Return ``path`` resolved, if it is a readable file inside one of ``roots``.

    ``confine_input_path`` first (outside every root is INVALID_PARAMETER). Then, in this order: a
    wrong suffix is INVALID_PARAMETER; missing or not a file is FILE_NOT_FOUND; larger than
    ``max_bytes`` is FILE_TOO_LARGE. The root check comes first, so a path outside the roots never
    reveals whether it exists. ``param`` names the parameter in the messages, which never include
    file contents. The check alone: to read the file, use ``open_confined_read``, which makes the
    same checks and opens it in one step.
    """
    resolved = _confine_suffix(path, roots, suffixes, param)
    try:
        size = resolved.stat().st_size
    except OSError:
        size = None
    if size is None or not resolved.is_file():
        raise PathPolicyError(f"{param} does not exist or is not a file: {resolved}", "FILE_NOT_FOUND")
    _check_size(size, max_bytes, param)
    return resolved


def open_confined_read(
    path: str | os.PathLike,
    *,
    roots: Sequence[str | os.PathLike],
    suffixes: Sequence[str],
    max_bytes: int,
    param: str,
) -> BinaryIO:
    """Open a score file read-only after the checks of ``confine_read_path``; the caller closes it.

    The same checks, in the same order and with the same codes and messages, but the file is
    opened once through ``open_confined_input`` (no symlink followed, the open file verified against
    the checked path; a swap is the INVALID_PARAMETER of an outside path), and the size is taken
    from the open file. Reads past ``max_bytes`` raise PathPolicyError FILE_TOO_LARGE ("<param> is
    larger than the limit of ..."), so a file that grows after the open is never read beyond the
    limit. When the open fails for a missing, non-regular or unreadable file, the error is the one
    the check by name gives (``confine_read_path``), or, for a file that exists but cannot be
    opened, FILE_NOT_FOUND "Score file does not exist or cannot be read: <path>", as the read used
    to report it. The object is seekable (``.mxl`` archives) and its ``name`` is the resolved path.
    """
    resolved = _confine_suffix(path, roots, suffixes, param)
    try:
        source = open_confined_input(path, roots=roots, param=param)
    except PathPolicyError as error:
        if error.error_code != "FILE_NOT_FOUND":
            raise
        confine_read_path(path, roots=roots, suffixes=suffixes, max_bytes=max_bytes, param=param)
        raise PathPolicyError(
            f"Score file does not exist or cannot be read: {resolved}", "FILE_NOT_FOUND"
        ) from None
    raw = source.detach()
    try:
        _check_size(os.fstat(raw.fileno()).st_size, max_bytes, param)
        return io.BufferedReader(_LimitedReader(raw, max_bytes, param))
    except BaseException:
        raw.close()
        raise


def _confine_suffix(path, roots, suffixes: Sequence[str], param: str) -> Path:
    resolved = confine_input_path(path, roots=roots, param=param)
    if resolved.suffix.lower() not in suffixes:
        raise PathPolicyError(f"{param} must end with one of {', '.join(suffixes)}", "INVALID_PARAMETER")
    return resolved


def _check_size(size: int, max_bytes: int, param: str) -> None:
    if size > max_bytes:
        raise PathPolicyError(
            f"{param} is {size} bytes, larger than the limit of {max_bytes} bytes", "FILE_TOO_LARGE"
        )


class _LimitedReader(io.RawIOBase):
    """A seekable read-only view of ``raw`` that never reads a byte past offset ``max_bytes``.

    Asking for data beyond the limit reads at most one byte past it, to tell a file that ends at
    the limit from one that goes on, and then raises PathPolicyError FILE_TOO_LARGE.
    """

    def __init__(self, raw: io.FileIO, max_bytes: int, param: str):
        super().__init__()
        self._raw = raw
        self._max_bytes = max_bytes
        self._param = param

    @property
    def name(self) -> str:
        return self._raw.name

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def fileno(self) -> int:
        return self._raw.fileno()

    def tell(self) -> int:
        return self._raw.tell()

    def seek(self, offset: int, whence: int = os.SEEK_SET) -> int:
        return self._raw.seek(offset, whence)

    def readinto(self, buffer) -> int:
        position = self._raw.tell()
        allowed = self._max_bytes + 1 - position
        if allowed <= 0:
            raise self._too_large()
        view = memoryview(buffer).cast("B")
        count = self._raw.readinto(view[: min(len(view), allowed)]) or 0
        if position + count > self._max_bytes:
            raise self._too_large()
        return count

    def close(self) -> None:
        try:
            self._raw.close()
        finally:
            super().close()

    def _too_large(self) -> PathPolicyError:
        return PathPolicyError(
            f"{self._param} is larger than the limit of {self._max_bytes} bytes", "FILE_TOO_LARGE"
        )


def confine_output_path(output_path: str, suffixes: tuple[str, ...]) -> str:
    """Return *output_path* resolved inside the output root, or raise PathPolicyError.

    The path is chosen by the model, so it must not escape SHEET_MUSIC_OUTPUT_ROOT
    (default: ``default_output_root()``), carry another file type, or
    overwrite an existing file. A path that cannot be resolved or checked (an unknown user in
    ``~user``, a name too long for the file system, a NUL byte) is INVALID_PARAMETER, as in
    ``confine_read_path``.
    """
    root = output_root()
    try:
        candidate = Path(output_path).expanduser()
        resolved = (candidate if candidate.is_absolute() else root / candidate).resolve()
    except (OSError, RuntimeError, ValueError):
        raise PathPolicyError("output_path is not a usable path", "INVALID_PARAMETER") from None
    if not resolved.is_relative_to(root):
        raise PathPolicyError(f"output_path must be inside {root}", "INVALID_PARAMETER")
    if resolved.suffix.lower() not in suffixes:
        raise PathPolicyError(f"output_path must end with one of {', '.join(suffixes)}", "INVALID_PARAMETER")
    try:
        exists = resolved.exists()
    except (OSError, ValueError):
        raise PathPolicyError("output_path is not a usable path", "INVALID_PARAMETER") from None
    if exists:
        raise PathPolicyError(f"output_path already exists: {resolved}", "INVALID_PARAMETER")
    return str(resolved)


def new_output_path(stem: str, suffix: str, *, subdir: str = "scores") -> Path:
    """A new file name ``<output root>/<subdir>/<stem>-<YYYYmmdd-HHMMSS-ffffff><suffix>``.

    The single source of default output names. Every missing folder level (the output root
    included) is created with mode 0700, and every existing level below the root is made 0700; a
    level owned by another user raises PermissionError. An existing root keeps its mode. A name that
    exists, or that this process already handed out (the file may not be written yet), gets a
    counter (``-1``, ``-2`` ...). The stem is reduced to letters, digits, ``.``, ``_`` and ``-``.
    Create the file with ``OutputCommitter`` (or ``O_EXCL``): another process may pick the same
    name, and then the later one fails instead of replacing the file.
    """
    root = output_root()
    folder = (root / subdir).resolve()
    if not folder.is_relative_to(root):
        raise PathPolicyError(f"Output folder {subdir!r} must be inside {root}", "INVALID_PARAMETER")
    make_private_folders(folder)
    _make_private_below(root, folder)

    safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip(".-") or "score"
    base = f"{safe_stem}-{_timestamp()}"
    with _issued_lock:
        counter = 0
        path = folder / f"{base}{suffix}"
        while path in _issued or path.exists():
            counter += 1
            path = folder / f"{base}-{counter}{suffix}"
        _issued.append(path)
    _remember_generated(path)
    return path


def make_private_folders(folder: str | os.PathLike) -> None:
    """Create each missing level of ``folder`` with mode 0700; existing levels are left as they are.

    ``Path.mkdir(parents=True)`` gives the intermediate levels the default mode, so they are
    created one at a time here.
    """
    missing: list[Path] = []
    level = Path(folder)
    while not os.path.lexists(level):
        missing.append(level)
        if level.parent == level:
            break
        level = level.parent
    for path in reversed(missing):
        try:
            path.mkdir(mode=0o700)
        except FileExistsError:
            continue  # created meantime by another call; checked by the caller if it matters
        os.chmod(path, 0o700)


def _current_uid() -> int | None:
    getuid = getattr(os, "getuid", None)  # absent on Windows
    return getuid() if getuid is not None else None


def _make_private_below(root: Path, folder: Path) -> None:
    """Make every level below ``root`` down to ``folder`` private (0700), refusing another owner."""
    uid = _current_uid()
    levels = [folder, *folder.parents]
    for level in reversed(levels[: levels.index(root)] if root in levels else []):
        status = level.lstat()
        if uid is not None and status.st_uid != uid:
            raise PermissionError(f"Output folder {level} belongs to another user")
        if status.st_mode & 0o077:
            os.chmod(level, 0o700)


# Names handed out recently: two calls in one clock tick must not get the same name before either
# file exists. Bounded; an old name that is reused is still caught by the exists() check once its
# file is written.
_issued: deque[Path] = deque(maxlen=1024)
_issued_lock = threading.Lock()


# Paths minted by new_output_path in this process, newest last. The artifact store deletes a file
# on expiry only if its name came from here, so a caller-chosen output path is never deleted.
# Bounded: a name not stored within the last _GENERATED_LIMIT mints is simply not owned.
_GENERATED_LIMIT = 4096
_generated: OrderedDict[Path, None] = OrderedDict()
_generated_lock = threading.Lock()


def _remember_generated(path: Path) -> None:
    with _generated_lock:
        _generated[path] = None
        while len(_generated) > _GENERATED_LIMIT:
            _generated.popitem(last=False)


def is_generated_output(path: str | os.PathLike) -> bool:
    """Whether ``path`` (as given, not resolved) was returned by ``new_output_path`` in this process."""
    with _generated_lock:
        return Path(path) in _generated


def _timestamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S-%f")
