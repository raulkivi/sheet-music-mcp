"""Thread-safe recognition jobs kept independently of the MCP request that started them."""

from __future__ import annotations

import logging
import threading
from collections import deque
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Any

from sheet_music_mcp_core.artifacts import DEFAULT_TTL_SECONDS
from sheet_music_mcp_core.errors import ProcessingError
from sheet_music_mcp_core.expiring import EntryNotFound, ExpiringTable

from .recognition_metadata import (
    public_recognition_error_code,
    public_recognition_metadata,
    public_recognition_page_sources,
    public_recognition_pages,
    public_recognition_warnings,
)

logger = logging.getLogger(__name__)

JobResult = dict[str, Any]
JobRunner = Callable[
    [list[str], str, threading.Event, Callable[[int, int, str], None]],
    JobResult,
]
JobPublisher = Callable[[str, JobResult], JobResult]

_TERMINAL = {"succeeded", "partial", "failed", "canceled"}


@dataclass
class _Job:
    images: tuple[str, ...]
    engine: str
    state: str = "queued"
    progress: int = 0
    total: int = 0
    message: str = "Recognition queued."
    result: JobResult | None = None
    error: str | None = None
    error_code: str | None = None
    canceled: threading.Event = field(default_factory=threading.Event)
    lock: threading.Lock = field(default_factory=threading.Lock)
    cleanup_lock: threading.Lock = field(default_factory=threading.Lock)
    owned_paths: tuple[str, ...] = ()
    page_sources: tuple[dict, ...] = ()
    active: bool = False
    cleaned: bool = False


class RecognitionJobs:
    """A bounded, expiring table of long-running recognition requests.

    A worker may finish after cancellation when an in-process engine cannot be interrupted.
    Cancellation and the final publication check share the job's lock, and a canceled identity
    discards anything the publisher raced to register.
    """

    def __init__(
        self,
        runner: JobRunner,
        publisher: JobPublisher,
        discarder: Callable[[str], None] | None = None,
        cleaner: Callable[[Iterable[str]], None] | None = None,
        *,
        max_jobs: int = 16,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        audiveris_workers: int = 2,
    ):
        if audiveris_workers < 1:
            raise ValueError("audiveris_workers must be positive")
        self._runner = runner
        self._publisher = publisher
        self._discarder = discarder or (lambda _job_id: None)
        self._cleaner = cleaner or (lambda _paths: None)
        self._worker_limits = {"oemer": 1, "audiveris": audiveris_workers}
        self._worker_counts = {"oemer": 0, "audiveris": 0}
        self._queues: dict[str, deque[tuple[str, _Job]]] = {
            "oemer": deque(),
            "audiveris": deque(),
        }
        self._queue_lock = threading.Lock()
        self._jobs: ExpiringTable[str, _Job] = ExpiringTable(
            ttl_seconds=ttl_seconds,
            max_entries=max_jobs,
            on_evict=self._evict,
        )

    def start(
        self,
        images: list[str],
        engine: str,
        owned_paths: Iterable[str] = (),
        page_sources: Iterable[dict] = (),
    ) -> str:
        if engine not in self._queues:
            raise ValueError(f"Unknown recognition engine: {engine!r}")
        job = _Job(
            tuple(images),
            engine,
            total=len(images),
            owned_paths=tuple(owned_paths),
            page_sources=tuple(page_sources),
        )
        job_id = self._jobs.put(job)
        self._enqueue(job_id, job)
        return job_id

    def status(self, job_id: object) -> JobResult:
        job = self._job(job_id)
        return self._snapshot(job_id, job)

    def result(self, job_id: object) -> JobResult:
        job = self._job(job_id)
        with job.lock:
            if job.state not in {"succeeded", "partial"} or job.result is None:
                raise ProcessingError(
                    "Recognition result is not ready.",
                    "PROCESSING_FAILED",
                    hint="Poll get_recognition_job until the job is succeeded or partial.",
                )
            return dict(job.result)

    def cancel(self, job_id: object) -> JobResult:
        job = self._job(job_id)
        queued = False
        with job.lock:
            if job.state not in _TERMINAL:
                job.canceled.set()
                queued = not job.active
                job.state = "canceled"
                job.message = "Recognition canceled; its result cannot be published."
                self._discard(str(job_id))
            snapshot = self._snapshot_locked(job_id, job)
        if queued:
            self._remove_pending(str(job_id), job)
            self._cleanup_job(job)
        return snapshot

    def has(self, job_id: object) -> bool:
        try:
            self._job(job_id)
        except ProcessingError:
            return False
        return True

    def _run(self, job_id: str, job: _Job) -> None:
        with job.lock:
            if job.state == "canceled":
                return
            job.active = True
            job.state = "running"
            job.message = "Recognition started."
        try:
            result = self._runner(
                list(job.images),
                job.engine,
                job.canceled,
                lambda completed, total, message: self._progress(
                    job, completed, total, message
                ),
            )
            if job.canceled.is_set():
                return
            if result.get("_page_errors"):
                logger.warning(
                    "Recognition job %s page errors: %r",
                    job_id,
                    result["_page_errors"],
                )
            if result.get("warnings"):
                logger.info(
                    "Recognition job %s engine warnings: %r",
                    job_id,
                    result["warnings"],
                )
            if "error" in result:
                with job.lock:
                    if job.state == "canceled":
                        return
                    job.state = "failed"
                    logger.warning(
                        "Recognition job failed (%s, %s): %s",
                        job_id,
                        job.engine,
                        result.get("error"),
                    )
                    job.error = "Recognition failed."
                    job.error_code = public_recognition_error_code(
                        result.get("error_code")
                    )
                    job.message = job.error
                return
            published = self._publisher(job_id, result)
            partial = bool(
                published.get("_page_errors") or published.get("warnings")
            )
            if "metadata" in published:
                published["metadata"] = public_recognition_metadata(
                    published["metadata"]
                )
            if "warnings" in published:
                published["warnings"] = public_recognition_warnings(
                    published["warnings"]
                )
            if "pages" in published:
                published["pages"] = public_recognition_pages(published["pages"])
            elif "_pages" in published:
                published["_pages"] = public_recognition_pages(published["_pages"])
            published.pop("_page_errors", None)
            published.pop("_image_paths", None)
            with job.lock:
                if job.state == "canceled":
                    self._discard(job_id)
                    return
                job.result = published
                job.state = "partial" if partial else "succeeded"
                job.progress = job.total
                job.message = (
                    "Recognition completed with warnings."
                    if job.state == "partial"
                    else "Recognition completed."
                )
        except Exception:
            logger.exception("Recognition job %s failed", job_id)
            with job.lock:
                if job.state == "canceled":
                    return
                job.state = "failed"
                job.error = "Recognition failed."
                job.error_code = "PROCESSING_FAILED"
                job.message = job.error
        finally:
            with job.lock:
                job.active = False
            self._cleanup_job(job)

    @staticmethod
    def _progress(job: _Job, completed: int, total: int, message: str) -> None:
        with job.lock:
            if job.state in _TERMINAL:
                return
            job.progress = max(job.progress, max(0, completed))
            job.total = max(job.total, max(0, total))
            job.message = (
                f"Processed {job.progress} of {job.total} "
                f"page{'s' if job.total != 1 else ''}."
            )

    def _snapshot(self, job_id: object, job: _Job) -> JobResult:
        with job.lock:
            return self._snapshot_locked(job_id, job)

    @staticmethod
    def _snapshot_locked(job_id: object, job: _Job) -> JobResult:
        snapshot: JobResult = {
            "job_id": job_id,
            "state": job.state,
            "progress": job.progress,
            "total": job.total,
            "message": job.message,
        }
        if job.page_sources:
            snapshot["page_sources"] = public_recognition_page_sources(job.page_sources)
        if job.error is not None:
            snapshot["error"] = job.error
            snapshot["error_code"] = job.error_code or "PROCESSING_FAILED"
        if job.result is not None:
            if "metadata" in job.result:
                snapshot["metadata"] = public_recognition_metadata(
                    job.result["metadata"]
                )
            if "warnings" in job.result:
                snapshot["warnings"] = public_recognition_warnings(
                    job.result["warnings"]
                )
            if "pages" in job.result:
                snapshot["pages"] = public_recognition_pages(job.result["pages"])
            elif "_pages" in job.result:
                snapshot["pages"] = public_recognition_pages(job.result["_pages"])
        return snapshot

    def _job(self, job_id: object) -> _Job:
        try:
            return self._jobs.get(job_id)
        except EntryNotFound:
            raise ProcessingError(
                "Unknown or expired recognition job_id",
                "INVALID_PARAMETER",
                hint="Recognition jobs are retained for one hour and do not survive a server restart.",
            ) from None

    def _evict(self, job_id: str, job: _Job) -> None:
        queued = False
        with job.lock:
            if job.state not in _TERMINAL:
                job.canceled.set()
                queued = not job.active
                job.state = "canceled"
                job.message = "Recognition job expired."
        if queued:
            self._remove_pending(job_id, job)
            self._cleanup_job(job)
        self._discard(job_id)

    def _discard(self, job_id: str) -> None:
        try:
            self._discarder(job_id)
        except Exception:
            # Idempotent publication cleanup is best effort; the state gate still blocks reads.
            pass

    def _enqueue(self, job_id: str, job: _Job) -> None:
        engine = job.engine
        start_worker = False
        with self._queue_lock:
            self._queues[engine].append((job_id, job))
            if self._worker_counts[engine] < self._worker_limits[engine]:
                self._worker_counts[engine] += 1
                start_worker = True
        if start_worker:
            threading.Thread(
                target=self._drain,
                args=(engine,),
                name=f"omr-{engine}-worker",
                daemon=True,
            ).start()

    def _drain(self, engine: str) -> None:
        queue = self._queues[engine]
        while True:
            with self._queue_lock:
                try:
                    job_id, job = queue.popleft()
                except IndexError:
                    self._worker_counts[engine] -= 1
                    return
            self._run(job_id, job)

    def _remove_pending(self, job_id: str, job: _Job) -> None:
        with self._queue_lock:
            try:
                self._queues[job.engine].remove((job_id, job))
            except ValueError:
                pass

    def _cleanup_job(self, job: _Job) -> None:
        with job.cleanup_lock:
            if job.cleaned:
                return
            job.cleaned = True
            paths = job.owned_paths
        if not paths:
            return
        try:
            self._cleaner(paths)
        except Exception:
            logger.exception("Recognition input cleanup failed")
