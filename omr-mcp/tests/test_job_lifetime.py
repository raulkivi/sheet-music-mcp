"""Recognition job lifetime (OMR-3) and capacity (OMR-4).

A job is never dropped while it is queued or running; its time to live starts when it finishes.
A full table drops the oldest finished job, and when every job is still active, a new start is
refused with a busy error instead of evicting someone's running work.
"""

from __future__ import annotations

import asyncio
import json
import os
import threading
import time

import pytest
from sheet_music_mcp_core.errors import ProcessingError

import omr_mcp.server as srv
from omr_mcp.recognition_jobs import RecognitionJobs

XML = "<score-partwise><part id='P1'><measure number='1'/></part></score-partwise>"


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def _result():
    return {"musicxml": XML, "metadata": {"page_count": 1, "staves_detected": 1}}


def _wait_for(jobs, job_id, state, timeout=2.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if jobs.status(job_id)["state"] == state:
            return
        time.sleep(0.005)
    raise AssertionError(f"job never reached {state}: {jobs.status(job_id)}")


@pytest.fixture
def gate():
    started, release = threading.Event(), threading.Event()
    yield started, release
    release.set()


def _blocking_runner(started, release, ran=None):
    def runner(images, engine, canceled, progress):
        if ran is not None:
            ran.append(images[0])
        started.set()
        release.wait(5)
        return _result()

    return runner


# --- OMR-3 ---------------------------------------------------------------------------------------


def test_a_running_job_outlives_the_ttl(gate):
    started, release = gate
    clock = Clock()
    jobs = RecognitionJobs(_blocking_runner(started, release), lambda job_id, r: r, ttl_seconds=10, clock=clock)
    job_id = jobs.start(["page.png"], "oemer")
    assert started.wait(1)

    clock.now += 3600

    assert jobs.status(job_id)["state"] == "running"


def test_a_queued_job_outlives_the_ttl(gate):
    started, release = gate
    clock = Clock()
    jobs = RecognitionJobs(_blocking_runner(started, release), lambda job_id, r: r, ttl_seconds=10, clock=clock)
    jobs.start(["running.png"], "oemer")
    assert started.wait(1)
    queued = jobs.start(["queued.png"], "oemer")

    clock.now += 3600

    assert jobs.status(queued)["state"] == "queued"
    release.set()
    _wait_for(jobs, queued, "succeeded")


def test_a_finished_job_expires_ttl_after_it_finished(gate):
    started, release = gate
    clock = Clock()
    jobs = RecognitionJobs(_blocking_runner(started, release), lambda job_id, r: r, ttl_seconds=10, clock=clock)
    job_id = jobs.start(["page.png"], "oemer")
    assert started.wait(1)
    clock.now += 100  # long after start
    release.set()
    _wait_for(jobs, job_id, "succeeded")

    clock.now += 9
    assert jobs.status(job_id)["state"] == "succeeded"
    clock.now += 1
    with pytest.raises(ProcessingError) as raised:
        jobs.status(job_id)
    assert raised.value.error_code == "INVALID_PARAMETER"


def test_expiry_of_a_finished_job_discards_its_published_score():
    clock = Clock()
    discarded: list[str] = []
    jobs = RecognitionJobs(
        lambda images, engine, canceled, progress: _result(),
        lambda job_id, r: r,
        discarded.append,
        ttl_seconds=10,
        clock=clock,
    )
    job_id = jobs.start(["page.png"], "oemer")
    _wait_for(jobs, job_id, "succeeded")

    clock.now += 10

    assert not jobs.has(job_id)
    assert discarded == [job_id]


# --- OMR-4 ---------------------------------------------------------------------------------------


def test_a_full_table_of_active_jobs_refuses_the_next_start(gate):
    started, release = gate
    ran: list[str] = []
    jobs = RecognitionJobs(_blocking_runner(started, release, ran), lambda job_id, r: r, max_jobs=16)
    running = jobs.start(["running.png"], "oemer")
    assert started.wait(1)
    queued = [jobs.start([f"q{i}.png"], "oemer") for i in range(15)]

    with pytest.raises(ProcessingError) as raised:
        jobs.start(["seventeenth.png"], "oemer")

    assert raised.value.error_code == "PROCESSING_FAILED"
    assert raised.value.hint
    assert jobs.status(running)["state"] == "running"
    assert all(jobs.status(job_id)["state"] == "queued" for job_id in queued)
    release.set()
    _wait_for(jobs, queued[-1], "succeeded")
    assert "seventeenth.png" not in ran
    assert len(ran) == 16


def test_a_full_table_drops_the_oldest_finished_job_first(gate):
    started, release = gate
    clock = Clock()
    jobs = RecognitionJobs(
        lambda images, engine, canceled, progress: _result(),
        lambda job_id, r: r,
        max_jobs=2,
        clock=clock,
    )
    first = jobs.start(["a.png"], "oemer")
    _wait_for(jobs, first, "succeeded")
    clock.now += 1
    second = jobs.start(["b.png"], "oemer")
    _wait_for(jobs, second, "succeeded")

    third = jobs.start(["c.png"], "oemer")

    assert not jobs.has(first)
    assert jobs.has(second) and jobs.has(third)


def test_a_canceled_job_frees_its_place(gate):
    started, release = gate
    jobs = RecognitionJobs(_blocking_runner(started, release), lambda job_id, r: r, max_jobs=2)
    jobs.start(["running.png"], "oemer")
    assert started.wait(1)
    queued = jobs.start(["queued.png"], "oemer")
    jobs.cancel(queued)

    replacement = jobs.start(["replacement.png"], "oemer")

    assert jobs.status(replacement)["state"] == "queued"


def test_start_recognition_answers_busy_and_removes_its_decoded_input(gate, monkeypatch, inline_png_base64):
    started, release = gate
    cleaned: list[list[str]] = []
    monkeypatch.setattr(
        srv,
        "recognition_jobs",
        RecognitionJobs(
            _blocking_runner(started, release),
            lambda job_id, r: r,
            cleaner=lambda paths: cleaned.append(list(paths)),
            max_jobs=1,
        ),
    )
    asyncio.run(srv.call_tool_result("start_recognition", {"images": ["first.png"]}))
    assert started.wait(1)
    original_cleanup = srv._cleanup_owned_paths
    removed: list[str] = []
    monkeypatch.setattr(srv, "_cleanup_owned_paths", lambda paths: (removed.extend(paths), original_cleanup(paths)))

    refused = asyncio.run(srv.call_tool_result("start_recognition", {"images": [inline_png_base64]}))

    assert refused.is_error
    payload = json.loads(refused.content[0].text)
    assert payload["error_code"] == "PROCESSING_FAILED"
    assert "cancel_recognition" in payload["hint"]
    assert removed and not any(os.path.exists(path) for path in removed)
