"""Thread-safe recognition jobs kept independently of the MCP request that started them."""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from sheet_music_mcp_core.artifacts import DEFAULT_TTL_SECONDS
from sheet_music_mcp_core.errors import ProcessingError
from sheet_music_mcp_core.expiring import EntryNotFound, ExpiringTable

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
        *,
        max_jobs: int = 16,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
    ):
        self._runner = runner
        self._publisher = publisher
        self._discarder = discarder or (lambda _job_id: None)
        self._jobs: ExpiringTable[str, _Job] = ExpiringTable(
            ttl_seconds=ttl_seconds,
            max_entries=max_jobs,
            on_evict=self._evict,
        )

    def start(self, images: list[str], engine: str) -> str:
        job = _Job(tuple(images), engine, total=len(images))
        job_id = self._jobs.put(job)
        worker = threading.Thread(
            target=self._run,
            args=(job_id, job),
            name=f"omr-recognition-{job_id[:8]}",
            daemon=True,
        )
        worker.start()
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
        with job.lock:
            if job.state not in _TERMINAL:
                job.canceled.set()
                job.state = "canceled"
                job.message = "Recognition canceled; its result cannot be published."
                self._discard(str(job_id))
            return self._snapshot_locked(job_id, job)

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
            if "error" in result:
                with job.lock:
                    if job.state == "canceled":
                        return
                    job.state = "failed"
                    job.error = str(result.get("error", "Recognition failed."))
                    job.error_code = str(result.get("error_code", "PROCESSING_FAILED"))
                    job.message = job.error
                return
            published = self._publisher(job_id, result)
            with job.lock:
                if job.state == "canceled":
                    self._discard(job_id)
                    return
                job.result = published
                job.state = "partial" if published.get("_page_errors") or published.get("warnings") else "succeeded"
                job.progress = job.total
                job.message = (
                    "Recognition completed with warnings."
                    if job.state == "partial"
                    else "Recognition completed."
                )
        except Exception as error:
            with job.lock:
                if job.state == "canceled":
                    return
                job.state = "failed"
                job.error = str(error)
                job.error_code = "PROCESSING_FAILED"
                job.message = str(error)

    @staticmethod
    def _progress(job: _Job, completed: int, total: int, message: str) -> None:
        with job.lock:
            if job.state in _TERMINAL:
                return
            job.progress = max(job.progress, max(0, completed))
            job.total = max(job.total, max(0, total))
            job.message = message[:500]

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
        if job.error is not None:
            snapshot["error"] = job.error
            snapshot["error_code"] = job.error_code or "PROCESSING_FAILED"
        if job.result is not None:
            snapshot.update(
                {
                    key: job.result[key]
                    for key in ("metadata", "warnings")
                    if key in job.result
                }
            )
            if "pages" in job.result:
                snapshot["pages"] = job.result["pages"]
            elif "_pages" in job.result:
                snapshot["pages"] = job.result["_pages"]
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
        with job.lock:
            if job.state not in _TERMINAL:
                job.canceled.set()
                job.state = "canceled"
                job.message = "Recognition job expired."
        self._discard(job_id)

    def _discard(self, job_id: str) -> None:
        try:
            self._discarder(job_id)
        except Exception:
            # Idempotent publication cleanup is best effort; the state gate still blocks reads.
            pass
