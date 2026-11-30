"""Durable, cancellable recognition jobs for the Rehearsal Studio."""

from __future__ import annotations

import threading
import time

import pytest

from omr_mcp.recognition_jobs import RecognitionJobs


XML = "<score-partwise><part id='P1'><measure number='1'/></part></score-partwise>"


def _wait_for(get, state: str, timeout: float = 1.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        current = get()
        if current["state"] == state:
            return current
        time.sleep(0.005)
    raise AssertionError(f"job never reached {state}: {get()}")


def test_job_reports_queued_running_and_partial_without_overwriting_request():
    started = threading.Event()
    release = threading.Event()
    request = ["page-1.png", "page-2.png"]

    def runner(images, engine, canceled, progress):
        assert images == request
        assert engine == "audiveris"
        progress(1, len(images), "Recognized page 1.")
        started.set()
        assert release.wait(1)
        return {
            "musicxml": XML,
            "metadata": {
                "page_count": 2,
                "engine": engine,
                "staves_detected": 1,
                "measures": 1,
                "processing_time_ms": 4,
            },
            "_pages": [
                {"index": 1, "staves_detected": 1, "measures": 1},
                {"index": 2, "staves_detected": None, "measures": None},
            ],
            "warnings": ["page failed"],
            "_page_errors": [{"page": 2, "error": "no score", "error_code": "PROCESSING_FAILED"}],
        }

    jobs = RecognitionJobs(runner, lambda job_id, result: result)
    job_id = jobs.start(request, "audiveris")

    assert started.wait(1)
    running = jobs.status(job_id)
    assert running["state"] == "running"
    assert running["progress"] == 1
    assert running["total"] == 2

    release.set()
    completed = _wait_for(lambda: jobs.status(job_id), "partial")

    assert completed["metadata"]["engine"] == "audiveris"
    assert completed["pages"][1]["index"] == 2
    assert request == ["page-1.png", "page-2.png"]


def test_cancel_rejects_late_worker_publication():
    started = threading.Event()
    release = threading.Event()
    published: list[str] = []

    def runner(images, engine, canceled, progress):
        started.set()
        assert release.wait(1)
        return {"musicxml": XML, "metadata": {"page_count": 1, "staves_detected": 1}}

    jobs = RecognitionJobs(
        runner,
        lambda job_id, result: published.append(job_id) or result,
    )
    job_id = jobs.start(["page.png"], "oemer")
    assert started.wait(1)

    assert jobs.cancel(job_id)["state"] == "canceled"
    release.set()
    time.sleep(0.02)

    assert jobs.status(job_id)["state"] == "canceled"
    assert published == []
    with pytest.raises(Exception, match="not ready"):
        jobs.result(job_id)


def test_terminal_jobs_are_not_cancelable_again():
    jobs = RecognitionJobs(
        lambda images, engine, canceled, progress: {
            "musicxml": XML,
            "metadata": {"page_count": 1, "staves_detected": 1},
        },
        lambda job_id, result: result,
    )
    job_id = jobs.start(["page.png"], "oemer")
    _wait_for(lambda: jobs.status(job_id), "succeeded")

    assert jobs.cancel(job_id)["state"] == "succeeded"


def test_cancel_during_publication_discards_the_late_artifact():
    publishing = threading.Event()
    release = threading.Event()
    published: list[str] = []

    def publish(job_id, result):
        published.append(job_id)
        publishing.set()
        assert release.wait(1)
        return result

    jobs = RecognitionJobs(
        lambda images, engine, canceled, progress: {
            "musicxml": XML,
            "metadata": {"page_count": 1, "staves_detected": 1},
        },
        publish,
        published.remove,
    )
    job_id = jobs.start(["page.png"], "oemer")
    assert publishing.wait(1)

    assert jobs.cancel(job_id)["state"] == "canceled"
    release.set()
    time.sleep(0.02)

    assert published == []
    assert jobs.status(job_id)["state"] == "canceled"


def test_failed_job_preserves_error_without_publishing():
    jobs = RecognitionJobs(
        lambda images, engine, canceled, progress: {
            "error": "No recognized parts",
            "error_code": "PROCESSING_FAILED",
        },
        lambda job_id, result: result,
    )
    job_id = jobs.start(["page.png"], "oemer")

    failed = _wait_for(lambda: jobs.status(job_id), "failed")

    assert failed["error"] == "No recognized parts"
    assert failed["error_code"] == "PROCESSING_FAILED"
