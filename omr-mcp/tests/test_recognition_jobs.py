"""Durable, cancellable recognition jobs for the Rehearsal Studio."""

from __future__ import annotations

import threading
import time

import pytest

from sheet_music_mcp_core.errors import ProcessingError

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


def test_audiveris_job_never_publishes_input_or_output_paths():
    started = threading.Event()
    release = threading.Event()

    def runner(images, engine, canceled, progress):
        progress(
            1,
            1,
            "Audiveris failed on /srv/recognition/private-caller.png; "
            "log: /var/tmp/audiveris/page-1.log",
        )
        started.set()
        assert release.wait(1)
        return {
            "error": "Audiveris did not produce /srv/recognition/private-caller.mxl",
            "error_code": "PROCESSING_FAILED",
        }

    jobs = RecognitionJobs(runner, lambda job_id, result: result)
    job_id = jobs.start(["incoming/private-caller.png"], "audiveris")
    assert started.wait(1)

    running = jobs.status(job_id)
    assert "private-caller.png" not in running["message"]
    assert "/srv/" not in running["message"]
    assert "audiveris" not in running["message"].lower()

    release.set()
    failed = _wait_for(lambda: jobs.status(job_id), "failed")
    assert failed["error"] == "Recognition failed."
    assert "private-caller" not in str(failed)
    assert "/srv/" not in str(failed)


@pytest.mark.parametrize("page_count", [1, 2])
def test_job_status_publishes_only_allowlisted_metadata(page_count):
    images = [f"page-{index}.png" for index in range(1, page_count + 1)]
    allowed = {
        "page_count": page_count,
        "engine": "oemer",
        "staves_detected": 4,
        "measures": 8 * page_count,
        "processing_time_ms": 4,
        "staff_systems_estimate": 4,
    }

    def runner(request, engine, canceled, progress):
        return {
            "musicxml": XML,
            "metadata": {
                **allowed,
                "source": "/home/performer/private/score.png",
                "input_path": "/home/performer/private/score.png",
                "diagnostics": {"cache": "C:\\performer\\private\\cache.json"},
            },
            "_pages": [
                {"index": index, "staves_detected": 4, "measures": 8}
                for index in range(1, page_count + 1)
            ],
        }

    jobs = RecognitionJobs(runner, lambda job_id, result: result)
    job_id = jobs.start(images, "oemer")

    completed = _wait_for(lambda: jobs.status(job_id), "succeeded")

    assert completed["metadata"] == allowed
    assert len(completed["pages"]) == page_count


def test_partial_multi_page_diagnostics_are_sanitized():
    jobs = RecognitionJobs(
        lambda images, engine, canceled, progress: {
            "musicxml": XML,
            "metadata": {
                "engine": engine,
                "page_count": 2,
                "source": "/home/performer/private/page-1.png",
                "working_dir": "../private/jobs/abc",
            },
            "_pages": [
                {
                    "index": 1,
                    "staves_detected": 2,
                    "measures": 4,
                    "source": "incoming/page-1.png",
                },
                {
                    "index": 2,
                    "staves_detected": None,
                    "measures": None,
                    "error": "C:\\private\\page-2.png could not be read",
                },
            ],
            "_page_errors": [
                {
                    "index": 2,
                    "error": "Audiveris log /srv/cache/jobs/abc/page-2.log",
                    "error_code": "PROCESSING_FAILED",
                }
            ],
            "warnings": [
                {
                    "code": "PAGE_RECOGNITION_FAILED",
                    "severity": "error",
                    "message": "Page 2 (/home/performer/private/page-2.png): failed",
                },
                {
                    "code": "LOW_RESOLUTION",
                    "severity": "warning",
                    "message": "Incoming/private/page-1.png is too small",
                },
            ],
        },
        lambda job_id, result: result,
    )

    job_id = jobs.start(["incoming/page-1.png", "incoming/page-2.png"], "oemer")
    completed = _wait_for(lambda: jobs.status(job_id), "partial")

    assert completed["metadata"] == {"engine": "oemer", "page_count": 2}
    assert completed["pages"] == [
        {"index": 1, "staves_detected": 2, "measures": 4},
        {"index": 2, "staves_detected": None, "measures": None},
    ]
    assert completed["warnings"] == [
        {
            "code": "PAGE_RECOGNITION_FAILED",
            "severity": "error",
            "message": "Page 2 could not be recognized.",
        },
        {
            "code": "LOW_RESOLUTION",
            "severity": "warning",
            "message": "Recognition image resolution is lower than recommended.",
        },
    ]
    result = jobs.result(job_id)
    assert "_page_errors" not in result
    assert "page-1.png" not in str(result)
    assert "page-2.png" not in str(result)


@pytest.mark.parametrize(
    ("metadata", "expected"),
    [
        (None, {}),
        ("/home/performer/private/score.png", {}),
        (["C:\\performer\\private\\score.png"], {}),
        (
            {
                "engine": ["/home/performer/private/engine"],
                "page_count": 0,
                "staves_detected": True,
                "measures": "8",
                "processing_time_ms": -1,
                "source": "/home/performer/private/score.png",
            },
            {},
        ),
        (
            {
                "engine": "audiveris",
                "page_count": 2,
                "staves_detected": 1,
                "measures": 9,
                "processing_time_ms": 5,
                "cache_path": "/home/performer/private/cache",
            },
            {
                "engine": "audiveris",
                "page_count": 2,
                "staves_detected": 1,
                "measures": 9,
                "processing_time_ms": 5,
            },
        ),
    ],
)
def test_job_status_discards_malformed_or_path_bearing_metadata(metadata, expected):
    jobs = RecognitionJobs(
        lambda images, engine, canceled, progress: {
            "musicxml": XML,
            "metadata": metadata,
        },
        lambda job_id, result: result,
    )
    job_id = jobs.start(["page.png"], "oemer")

    completed = _wait_for(lambda: jobs.status(job_id), "succeeded")

    assert completed["metadata"] == expected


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

    canceled = jobs.cancel(job_id)
    assert canceled["state"] == "canceled"
    assert "page.png" not in str(canceled)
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

    assert failed["error"] == "Recognition failed."
    assert failed["error_code"] == "PROCESSING_FAILED"


def test_oemer_jobs_are_serialized_while_audiveris_jobs_may_run_concurrently():
    lock = threading.Lock()
    active = {"oemer": 0, "audiveris": 0}
    maximum = {"oemer": 0, "audiveris": 0}
    releases = {"oemer": threading.Event(), "audiveris": threading.Event()}
    both_audiveris = threading.Event()

    def runner(images, engine, canceled, progress):
        with lock:
            active[engine] += 1
            maximum[engine] = max(maximum[engine], active[engine])
            if engine == "audiveris" and active[engine] == 2:
                both_audiveris.set()
        releases[engine].wait(1)
        with lock:
            active[engine] -= 1
        return {"musicxml": XML, "metadata": {"page_count": 1, "staves_detected": 1}}

    jobs = RecognitionJobs(
        runner,
        lambda job_id, result: result,
        audiveris_workers=2,
    )
    first_oemer = jobs.start(["one.png"], "oemer")
    second_oemer = jobs.start(["two.png"], "oemer")
    first_audiveris = jobs.start(["three.png"], "audiveris")
    second_audiveris = jobs.start(["four.png"], "audiveris")

    assert both_audiveris.wait(1)
    assert maximum["oemer"] == 1
    releases["audiveris"].set()
    releases["oemer"].set()
    assert _wait_for(lambda: jobs.status(first_oemer), "succeeded")
    assert _wait_for(lambda: jobs.status(second_oemer), "succeeded")
    assert _wait_for(lambda: jobs.status(first_audiveris), "succeeded")
    assert _wait_for(lambda: jobs.status(second_audiveris), "succeeded")


def test_a_refused_start_never_runs_and_active_jobs_keep_their_paths():
    # OMR-4: a full table of active jobs refuses a new one instead of evicting queued work.
    release = threading.Event()
    first_started = threading.Event()
    ran: list[str] = []
    cleaned: list[list[str]] = []

    def runner(images, engine, canceled, progress):
        ran.append(images[0])
        first_started.set()
        assert release.wait(1)
        return {"musicxml": XML, "metadata": {"page_count": 1, "staves_detected": 1}}

    jobs = RecognitionJobs(
        runner,
        lambda job_id, result: result,
        cleaner=lambda paths: cleaned.append(list(paths)),
        max_jobs=2,
    )
    jobs.start(["active.png"], "oemer", owned_paths=["active.decoded"])
    assert first_started.wait(1)
    jobs.start(["kept.png"], "oemer", owned_paths=["kept.decoded"])
    with pytest.raises(ProcessingError):
        jobs.start(["refused.png"], "oemer", owned_paths=["refused.decoded"])

    release.set()
    for _ in range(100):
        if len(cleaned) >= 2:
            break
        time.sleep(0.005)

    assert ran == ["active.png", "kept.png"]
    assert sorted(path for paths in cleaned for path in paths) == [
        "active.decoded",
        "kept.decoded",
    ]


def test_running_job_paths_are_cleaned_after_cancellation_finishes():
    started = threading.Event()
    release = threading.Event()
    cleaned: list[list[str]] = []

    def runner(images, engine, canceled, progress):
        started.set()
        assert release.wait(1)
        return {"musicxml": XML, "metadata": {"page_count": 1, "staves_detected": 1}}

    jobs = RecognitionJobs(
        runner,
        lambda job_id, result: result,
        cleaner=lambda paths: cleaned.append(list(paths)),
    )
    job_id = jobs.start(["page.png"], "oemer", owned_paths=["decoded.png"])
    assert started.wait(1)

    jobs.cancel(job_id)
    assert cleaned == []
    release.set()
    assert _wait_for(lambda: jobs.status(job_id), "canceled")
    for _ in range(100):
        if cleaned:
            break
        time.sleep(0.005)

    assert cleaned == [["decoded.png"]]


def test_queued_jobs_do_not_expire_and_paths_are_cleaned_when_they_finish():
    # OMR-3: the time to live starts when a job finishes, never while it waits or runs.
    started = threading.Event()
    release = threading.Event()
    cleaned: list[list[str]] = []

    def runner(images, engine, canceled, progress):
        started.set()
        release.wait(1)
        return {"musicxml": XML, "metadata": {"page_count": 1, "staves_detected": 1}}

    jobs = RecognitionJobs(
        runner,
        lambda job_id, result: result,
        cleaner=lambda paths: cleaned.append(list(paths)),
        ttl_seconds=0.01,
    )
    jobs.start(["active.png"], "oemer", owned_paths=["active.decoded"])
    assert started.wait(1)
    queued_id = jobs.start(["queued.png"], "oemer", owned_paths=["queued.decoded"])
    time.sleep(0.02)

    assert jobs.status(queued_id)["state"] == "queued"
    assert cleaned == []

    release.set()
    for _ in range(100):
        if ["queued.decoded"] in cleaned:
            break
        time.sleep(0.005)
    assert ["active.decoded"] in cleaned
    assert ["queued.decoded"] in cleaned
