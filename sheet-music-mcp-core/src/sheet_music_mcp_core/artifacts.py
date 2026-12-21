"""Opaque handles to output files, read back in bounded chunks by MCP Apps.

An app iframe cannot open ``audio_path``, and a whole WAV is too large for one tool result
(mcp-apps-ux-proposal.md §5.2). So the producing tool calls ``put`` and returns the id; an app-only
tool returns ``chunk_payload(...)``. App-only tools never take paths (proposal §7): an id is a random
token looked up in a per-process table, so a traversal-looking id is just an unknown id.

Dropping an id (expiry, eviction) never deletes its file. Files the store owns (named by
``paths.new_output_path`` in this process, stored inside its root) are listed in a ledger, and a
sweep deletes listed files older than the retention age (``paths.output_retention_seconds``,
default 30 days) on the first ``put`` per root and then at most once per 24 hours (remediation C3),
in a worker thread so ``put`` never waits for it (C6).
Nothing else is ever deleted.

No MCP imports: engines may use it.
"""

from __future__ import annotations

import base64
import errno
import json
import logging
import math
import os
import stat
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Protocol, runtime_checkable

from . import blocking, paths
from .errors import ProcessingError
from .expiring import EntryNotFound, ExpiringTable

__all__ = [
    "MAX_CHUNK_BYTES",
    "DEFAULT_TTL_SECONDS",
    "DEFAULT_MAX_ENTRIES",
    "ArtifactError",
    "ArtifactInfo",
    "ArtifactStore",
    "FileArtifactStore",
    "FileDeleter",
    "LEDGER_NAME",
    "MAX_LEDGER_LINES_PER_SWEEP",
    "SWEEP_INTERVAL_SECONDS",
    "SafeFileDeleter",
    "InMemoryArtifactStore",
    "chunk_payload",
]

_logger = logging.getLogger(__name__)

MAX_CHUNK_BYTES = 1_048_576
DEFAULT_TTL_SECONDS = 3600.0
DEFAULT_MAX_ENTRIES = 64

_EXPIRED_HINT = (
    "Ids are kept for a limited time and are lost when the server restarts. "
    "Run the tool that produced it again for a new id."
)


class ArtifactError(ProcessingError):
    """An unknown, expired or vanished id, a bad chunk range, or a file ``put`` refuses."""


@dataclass(frozen=True)
class ArtifactInfo:
    """What an app may learn about an artifact; deliberately no path."""

    artifact_id: str
    kind: str
    byte_length: int


@runtime_checkable
class ArtifactStore(Protocol):
    """What tools depend on, so tests can inject ``InMemoryArtifactStore`` (proposal §6.4)."""

    def put(self, path: Path, kind: str) -> str: ...

    def info(self, artifact_id: str) -> ArtifactInfo: ...

    def read_chunk(self, artifact_id: str, offset: int, length: int) -> bytes: ...


def chunk_payload(store: ArtifactStore, artifact_id: str, offset: int, length: int) -> dict:
    """The result of every app-only chunk tool, so all servers return the same shape.

    ``length`` is the number of bytes actually returned (short at the end, 0 past it); ``eof`` is
    true once ``offset + length`` reaches ``byte_length``.
    """
    byte_length = store.info(artifact_id).byte_length
    data = store.read_chunk(artifact_id, offset, length)
    return {
        "artifact_id": artifact_id,
        "offset": offset,
        "length": len(data),
        "byte_length": byte_length,
        "eof": offset + len(data) >= byte_length,
        "data_b64": base64.b64encode(data).decode("ascii"),
    }


def _unknown() -> ArtifactError:
    # The id is not echoed: it is caller-chosen text and may be crafted to look like a path.
    return ArtifactError("Unknown or expired artifact id", "INVALID_PARAMETER", hint=_EXPIRED_HINT)


def _gone() -> ArtifactError:
    return ArtifactError("The artifact is no longer available", "INVALID_PARAMETER", hint=_EXPIRED_HINT)


def _check_range(offset: object, length: object) -> tuple[int, int]:
    for name, value in (("offset", offset), ("length", length)):
        # bool is an int subclass; True as an offset is a caller bug, not 1.
        if not isinstance(value, int) or isinstance(value, bool):
            raise ArtifactError(f"{name} must be an integer", "INVALID_PARAMETER")
        if value < 0:
            raise ArtifactError(f"{name} must not be negative", "INVALID_PARAMETER")
    if length > MAX_CHUNK_BYTES:
        raise ArtifactError(
            f"length {length} is larger than the chunk limit",
            "INVALID_PARAMETER",
            hint=f"Request at most {MAX_CHUNK_BYTES} bytes per call and continue from offset + length.",
        )
    return offset, length


class _BaseStore:
    """Shared lookup and range checks; subclasses decide how bytes are kept and read.

    Ids live in an ``ExpiringTable``: a fixed TTL from ``put`` (reads do not extend it, so an id's
    lifetime is predictable) and a size cap, oldest first.
    """

    def __init__(self, ttl_seconds: float, max_entries: int, clock: Callable[[], float]):
        self._records: ExpiringTable[str, Any] = ExpiringTable(
            ttl_seconds=ttl_seconds, max_entries=max_entries, clock=clock
        )

    def info(self, artifact_id: str) -> ArtifactInfo:
        record = self._record(artifact_id)
        return ArtifactInfo(artifact_id, record.kind, record.byte_length)

    def read_chunk(self, artifact_id: str, offset: int, length: int) -> bytes:
        record = self._record(artifact_id)
        offset, length = _check_range(offset, length)
        length = min(length, max(record.byte_length - offset, 0))
        try:
            return self._read(record, offset, length)
        except _Vanished:
            self._records.discard(artifact_id)
            raise _gone() from None

    def _record(self, artifact_id: object):
        # Ids are always tokens; anything else (a number, a list) is just an unknown id.
        if not isinstance(artifact_id, str):
            raise _unknown()
        try:
            return self._records.get(artifact_id)
        except EntryNotFound:
            raise _unknown() from None

    def _add(self, record) -> str:
        return self._records.put(record)

    def _read(self, record, offset: int, length: int) -> bytes:
        raise NotImplementedError


def _check_kind(kind: object) -> str:
    if not isinstance(kind, str) or not kind:
        raise ValueError("kind must be a non-empty string, for example 'audio/wav'")
    return kind


class _Vanished(Exception):
    """The stored file was deleted, swapped or changed since ``put``."""


@dataclass(frozen=True)
class _FileRecord:
    kind: str
    byte_length: int
    path: Path
    root: Path
    device: int
    inode: int


_OPEN_FLAGS = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0) | getattr(os, "O_CLOEXEC", 0)


LEDGER_NAME = ".sheet-music-artifacts.jsonl"
SWEEP_INTERVAL_SECONDS = 86400.0
MAX_LEDGER_LINES_PER_SWEEP = 10_000
_MAX_LEDGER_LINE_CHARS = 4096

_DIR_FLAGS = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
_DIR_FD_SUPPORTED = (
    hasattr(os, "O_DIRECTORY")
    and hasattr(os, "O_NOFOLLOW")
    and {os.open, os.stat, os.unlink} <= os.supports_dir_fd
)


@runtime_checkable
class FileDeleter(Protocol):
    """The one place the store deletes a file, injectable so tests can swap it.

    ``delete`` returns True if it removed the file and False if it refused (outside ``root``, a
    symlink, not a regular file, another device, inode or size, already gone). Size is checked too
    because a file system may give a replacement file the freed inode number. It may raise
    ``OSError``; the sweep logs that, keeps the ledger line and carries on.
    """

    def delete(self, path: Path, root: Path, device: int, inode: int, size: int) -> bool: ...


class SafeFileDeleter:
    """Deletes ``path`` only if it is the recorded regular file, inside ``root``, reached without symlinks.

    Where the platform allows, it walks from ``root`` one folder at a time with ``O_NOFOLLOW`` and
    unlinks relative to the last folder, so a folder swapped for a symlink between check and delete
    is refused rather than followed.
    """

    def delete(self, path: Path, root: Path, device: int, inode: int, size: int) -> bool:
        path, root = Path(path), Path(root)
        if not path.is_absolute() or not root.is_absolute() or not path.is_relative_to(root):
            return False
        parts = path.relative_to(root).parts
        if not parts or any(part in ("", ".", "..") for part in parts):
            return False
        try:
            if _DIR_FD_SUPPORTED:
                return self._delete_at(root, parts, (device, inode, size))
            return self._delete_by_path(path, (device, inode, size))
        except (FileNotFoundError, NotADirectoryError):
            return False
        except OSError as e:
            if e.errno == errno.ELOOP:  # a symlink where a folder should be
                return False
            raise

    @staticmethod
    def _delete_at(root: Path, parts: tuple[str, ...], identity: tuple[int, int, int]) -> bool:
        fd = os.open(root, _DIR_FLAGS)
        try:
            for name in parts[:-1]:
                next_fd = os.open(name, _DIR_FLAGS, dir_fd=fd)
                os.close(fd)
                fd = next_fd
            status = os.stat(parts[-1], dir_fd=fd, follow_symlinks=False)
            if not _is_recorded_file(status, identity):
                return False
            os.unlink(parts[-1], dir_fd=fd)
            return True
        finally:
            os.close(fd)

    @staticmethod
    def _delete_by_path(path: Path, identity: tuple[int, int, int]) -> bool:
        if path.resolve() != path:
            return False
        if not _is_recorded_file(os.lstat(path), identity):
            return False
        os.unlink(path)
        return True


def _is_recorded_file(status: os.stat_result, identity: tuple[int, int, int]) -> bool:
    """A regular file with the recorded ``(device, inode, size)``."""
    return stat.S_ISREG(status.st_mode) and (status.st_dev, status.st_ino, status.st_size) == identity


class _Ledger:
    """``<root>/LEDGER_NAME``: one JSON line per owned file, so any later sweep can find it.

    Lines are ``{"path": <relative to root>, "dev", "ino", "size": int, "created": <epoch seconds>}``;
    a line without ``created`` ages by the file's mtime. Appends are single writes with
    ``O_APPEND``. A sweep reads at most ``MAX_LEDGER_LINES_PER_SWEEP`` lines, drops lines of files
    it deleted or that are gone, replaced or invalid, copies the unread rest unchanged, and swaps
    the result in through a temporary name and ``os.replace``. A line appended by another process
    during that rewrite is lost, which only means its file is never swept: the safe direction.
    """

    # _lock is held only briefly: an append, the final swap and _sweeping. A sweep runs for as long
    # as its deletes take, under _sweep_lock, so put() (which appends) never waits for it (C6):
    # lines appended while a root is swept are kept in _sweeping[root] and written into the new
    # ledger just before the swap.
    _lock = threading.Lock()
    _sweep_lock = threading.Lock()
    _sweeping: dict[Path, list[str]] = {}

    @classmethod
    def append(cls, root: Path, path: Path, identity: tuple[int, int, int], created: float) -> None:
        device, inode, size = identity
        relative = path.relative_to(root).as_posix()
        line = json.dumps({"path": relative, "dev": device, "ino": inode, "size": size, "created": created})
        with cls._lock:
            pending = cls._sweeping.get(root)
            if pending is not None:
                pending.append(line)
                return
            cls._append_lines(root / LEDGER_NAME, [line])

    @staticmethod
    def _append_lines(ledger: Path, lines: list[str]) -> None:
        flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
        fd = os.open(ledger, flags, 0o600)
        try:
            os.write(fd, "".join(line + "\n" for line in lines).encode("utf-8"))
        finally:
            os.close(fd)

    @classmethod
    def sweep(cls, root: Path, retention_seconds: float | None, now: float, deleter: FileDeleter) -> int:
        """Delete listed files older than ``retention_seconds`` (None: delete nothing, only compact)."""
        ledger = root / LEDGER_NAME
        with cls._sweep_lock:
            with cls._lock:
                try:
                    fd = os.open(ledger, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0))
                except FileNotFoundError:
                    return 0
                cls._sweeping[root] = []
            swapped = False
            try:
                temporary = ledger.with_name(f"{ledger.name}.{os.getpid()}.tmp")
                flags = (
                    os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
                )
                removed = 0
                with os.fdopen(fd, "r", encoding="utf-8", errors="replace") as source, os.fdopen(
                    os.open(temporary, flags, 0o600), "w", encoding="utf-8"
                ) as target:
                    for index, line in enumerate(_bounded_lines(source)):
                        if line is None:
                            continue  # overlong: never written by the store
                        if index >= MAX_LEDGER_LINES_PER_SWEEP:
                            target.write(line + "\n")  # left for the next sweep
                            continue
                        keep, deleted = cls._sweep_line(root, line, retention_seconds, now, deleter)
                        removed += deleted
                        if keep:
                            target.write(line + "\n")
                    with cls._lock:
                        for line in cls._sweeping.pop(root):
                            target.write(line + "\n")
                        target.close()
                        os.replace(temporary, ledger)
                        swapped = True
            finally:
                if not swapped:
                    with cls._lock:
                        pending = cls._sweeping.pop(root, [])
                        if pending:
                            cls._append_lines(ledger, pending)  # keep them in the old ledger
        return removed

    @staticmethod
    def _sweep_line(
        root: Path, line: str, retention_seconds: float | None, now: float, deleter: FileDeleter
    ) -> tuple[bool, int]:
        """``(keep the line, files deleted)`` for one ledger line."""
        entry = _parse_entry(root, line)
        if entry is None:
            return False, 0
        path, identity, created = entry
        try:
            if path.resolve() != path:
                return False, 0  # a symlink on the way: not ours to touch, forget it
            status = os.lstat(path)
        except (OSError, RuntimeError):
            return False, 0  # gone: forget it
        if not _is_recorded_file(status, identity):
            return False, 0  # replaced since: not ours any more
        age = now - (status.st_mtime if created is None else created)
        if retention_seconds is None or age < retention_seconds:
            return True, 0
        try:
            deleted = deleter.delete(path, root, *identity)
        except OSError as e:
            _logger.warning("Could not delete old generated file %s: %s", path, e)
            return True, 0
        return False, int(bool(deleted))


def _bounded_lines(handle):
    """Lines without their newline; None for a line longer than ``_MAX_LEDGER_LINE_CHARS``."""
    while True:
        line = handle.readline(_MAX_LEDGER_LINE_CHARS + 1)
        if not line:
            return
        if len(line) > _MAX_LEDGER_LINE_CHARS and not line.endswith("\n"):
            while line and not line.endswith("\n"):  # skip the rest of the overlong line
                line = handle.readline(_MAX_LEDGER_LINE_CHARS + 1)
            yield None
            continue
        yield line.rstrip("\n")


def _parse_entry(root: Path, line: str) -> tuple[Path, tuple[int, int, int], float | None] | None:
    """A ledger line as ``(absolute path, (dev, ino, size), created)``, or None if malformed or outside ``root``."""
    try:
        entry = json.loads(line)
    except ValueError:
        return None
    if not isinstance(entry, dict):
        return None
    relative = entry.get("path")
    identity = (entry.get("dev"), entry.get("ino"), entry.get("size"))
    if not isinstance(relative, str) or not all(
        isinstance(value, int) and not isinstance(value, bool) for value in identity
    ):
        return None
    parts = Path(relative).parts
    if not parts or Path(relative).is_absolute() or any(part in ("", ".", "..") for part in parts):
        return None
    created = entry.get("created")
    if isinstance(created, bool) or not isinstance(created, (int, float)) or not math.isfinite(created):
        created = None
    return root.joinpath(*parts), identity, created  # type: ignore[return-value]


class FileArtifactStore(_BaseStore):
    """Artifacts are files inside the output root, re-checked on every read.

    ``put`` refuses symlinks anywhere in the path (not just escaping ones): the stored path must be
    the file's real path, so a later swap of any component is detectable. Each read reopens the file
    with ``O_NOFOLLOW`` and compares device, inode and size with what ``put`` saw, so a replaced,
    grown or symlinked file reads as "no longer available" rather than as someone else's bytes.

    Dropping an id (expiry, eviction) only ends the in-app handle; the file stays. A file is owned
    if ``paths.new_output_path`` minted its name in this process; caller-chosen paths and files a
    user placed in the output root never are. Owned files are listed in ``<root>/LEDGER_NAME`` with
    their creation time. With ``auto_sweep``, the first ``put`` for a root and then at most one
    ``put`` per ``SWEEP_INTERVAL_SECONDS`` (by ``clock``) sweep the ledger: ``deleter`` removes
    listed files older than the retention age (by ``wall_clock`` at that ``put``) if each is still
    the same file. The sweep runs off the caller: ``background(job)`` starts it, by default on the
    shared blocking pool (``blocking.submit_background``, core C6), so ``put`` never waits for it;
    tests pass a function that runs ``job`` at once.
    ``retention_seconds`` overrides ``SHEET_MUSIC_OUTPUT_RETENTION_DAYS`` (default 30 days); 0 or
    less disables deletion. A failed delete is logged and skipped; nothing else is ever deleted.
    """

    def __init__(
        self,
        output_root: str | os.PathLike | None = None,
        *,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        max_entries: int = DEFAULT_MAX_ENTRIES,
        clock: Callable[[], float] = time.monotonic,
        wall_clock: Callable[[], float] = time.time,
        deleter: FileDeleter | None = None,
        auto_sweep: bool = True,
        retention_seconds: float | None = None,
        background: Callable[[Callable[[], None]], object] | None = None,
    ):
        super().__init__(ttl_seconds, max_entries, clock)
        # None follows SHEET_MUSIC_OUTPUT_ROOT at each put, like paths.new_output_path does.
        self._root = None if output_root is None else Path(output_root).expanduser().resolve()
        self._clock = clock
        self._wall_clock = wall_clock
        self._deleter: FileDeleter = deleter if deleter is not None else SafeFileDeleter()
        self._auto_sweep = auto_sweep
        self._retention_override = retention_seconds
        self._last_sweep: dict[Path, float] = {}
        self._sweep_lock = threading.Lock()
        self._background = background if background is not None else blocking.submit_background

    def sweep(self) -> int:
        """Delete owned files under the output root older than the retention age; return how many."""
        return _Ledger.sweep(
            self._root or paths.output_root(), self._retention(), self._wall_clock(), self._deleter
        )

    def _retention(self) -> float | None:
        if self._retention_override is None:
            return paths.output_retention_seconds()
        return self._retention_override if self._retention_override > 0 else None

    def _maybe_sweep(self, root: Path) -> None:
        if not self._auto_sweep:
            return
        now = self._clock()
        with self._sweep_lock:
            last = self._last_sweep.get(root)
            if last is not None and now - last < SWEEP_INTERVAL_SECONDS:
                return
            self._last_sweep[root] = now
        # Judge ages as of this put, wherever and whenever the sweep runs.
        retention, wall_now = self._retention(), self._wall_clock()
        try:
            self._background(lambda: self._sweep_logged(root, retention, wall_now))
        except RuntimeError:
            _logger.warning("Sweep of old generated files skipped: the process is shutting down")

    def _sweep_logged(self, root: Path, retention: float | None, wall_now: float) -> None:
        try:
            removed = _Ledger.sweep(root, retention, wall_now, self._deleter)
        except Exception:
            _logger.exception("Sweep of old generated files failed")
            return
        if removed:
            _logger.info("Removed %d old generated file(s) from %s", removed, root)

    def put(self, path: Path, kind: str) -> str:
        kind = _check_kind(kind)
        root = self._root or paths.output_root()
        self._maybe_sweep(root)
        candidate = Path(path).expanduser()
        absolute = Path(os.path.abspath(candidate if candidate.is_absolute() else root / candidate))
        try:
            resolved = absolute.resolve()
        except (OSError, RuntimeError):
            raise ArtifactError("Artifact path is not usable", "INVALID_PARAMETER") from None
        if not resolved.is_relative_to(root):
            raise ArtifactError(
                f"Artifact files must be inside the output root {root}",
                "INVALID_PARAMETER",
                hint="Write the file with paths.new_output_path() before storing it.",
            )
        if resolved != absolute:
            raise ArtifactError(f"Artifact path must not contain symlinks: {absolute}", "INVALID_PARAMETER")
        try:
            fd = os.open(resolved, _OPEN_FLAGS)
        except OSError:
            raise ArtifactError(f"Artifact file does not exist: {resolved}", "FILE_NOT_FOUND") from None
        try:
            status = os.fstat(fd)
        finally:
            os.close(fd)
        if not stat.S_ISREG(status.st_mode):
            raise ArtifactError(f"Artifact path is not a regular file: {resolved}", "FILE_NOT_FOUND")
        if paths.is_generated_output(resolved):
            try:
                _Ledger.append(root, resolved, (status.st_dev, status.st_ino, status.st_size), self._wall_clock())
            except OSError as e:
                _logger.warning("Could not record %s for the retention sweep: %s", resolved, e)
        return self._add(_FileRecord(kind, status.st_size, resolved, root, status.st_dev, status.st_ino))

    def _read(self, record: _FileRecord, offset: int, length: int) -> bytes:
        # A folder swapped for a symlink changes the resolved path; O_NOFOLLOW covers the file name.
        try:
            if record.path.resolve() != record.path or not record.path.is_relative_to(record.root):
                raise _Vanished
            fd = os.open(record.path, _OPEN_FLAGS)
        except (OSError, RuntimeError):
            raise _Vanished from None
        try:
            status = os.fstat(fd)
            if (
                not stat.S_ISREG(status.st_mode)
                or (status.st_dev, status.st_ino) != (record.device, record.inode)
                or status.st_size != record.byte_length
            ):
                raise _Vanished
            return _read_at(fd, offset, length)
        finally:
            os.close(fd)


def _read_at(fd: int, offset: int, length: int) -> bytes:
    """Read ``length`` bytes at ``offset`` without relying on one call returning them all."""
    parts: list[bytes] = []
    while length > 0:
        if hasattr(os, "pread"):
            block = os.pread(fd, length, offset)
        else:  # Windows
            os.lseek(fd, offset, os.SEEK_SET)
            block = os.read(fd, length)
        if not block:
            break
        parts.append(block)
        offset += len(block)
        length -= len(block)
    return b"".join(parts)


@dataclass(frozen=True)
class _BytesRecord:
    kind: str
    data: bytes

    @property
    def byte_length(self) -> int:
        return len(self.data)


class InMemoryArtifactStore(_BaseStore):
    """Test double: keeps bytes in memory, with the same ids, expiry and errors as the file store.

    ``put`` copies the file without confinement checks; ``put_bytes`` needs no file at all.
    """

    def __init__(
        self,
        *,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        max_entries: int = DEFAULT_MAX_ENTRIES,
        clock: Callable[[], float] = time.monotonic,
    ):
        super().__init__(ttl_seconds, max_entries, clock)

    def put(self, path: Path, kind: str) -> str:
        return self.put_bytes(Path(path).read_bytes(), kind)

    def put_bytes(self, data: bytes, kind: str) -> str:
        return self._add(_BytesRecord(_check_kind(kind), bytes(data)))

    def _read(self, record: _BytesRecord, offset: int, length: int) -> bytes:
        return record.data[offset : offset + length]
