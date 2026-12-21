"""A job reported succeeded keeps its score and previews readable (OMR-5).

The score of a Studio job and the immediate Recognition Review results share the review table and
the artifact store. Later recognitions must not push a reported job's score or preview out.
"""

from __future__ import annotations

import asyncio
import time

import omr_mcp.server as srv
from omr_mcp.server import call_tool_result

from .test_recognition_review import _ctx, _engine_result, _page_image

JOB_XML = (
    "<score-partwise><part id='P1'><measure number='1'>"
    "<note><rest/><duration>4</duration></note></measure></part></score-partwise>"
)


def _job_result(paths, **kwargs):
    return {
        "musicxml": JOB_XML,
        "metadata": {"page_count": len(paths), "staves_detected": 1, "measures": 1,
                     "processing_time_ms": 1, "engine": "oemer"},
        "_pages": [{"index": i, "staves_detected": 1, "measures": 1} for i in range(1, len(paths) + 1)],
    }


def _finished_job(tmp_path, monkeypatch) -> str:
    monkeypatch.setattr(srv, "recognize_images", _job_result)
    image = str(_page_image(tmp_path, "job.png", size=(400, 300)))
    job_id = asyncio.run(call_tool_result("start_recognition", {"images": [image]})).structured_content["job_id"]
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        status = asyncio.run(call_tool_result("get_recognition_job", {"job_id": job_id})).structured_content
        if status["state"] == "succeeded":
            return job_id
        time.sleep(0.01)
    raise AssertionError(status)


def _immediate_recognitions(tmp_path, monkeypatch, count):
    monkeypatch.setattr(srv, "recognize_image", lambda path, engine="oemer": _engine_result())
    image = str(_page_image(tmp_path, "other.png", size=(400, 300)))
    for _ in range(count):
        result = asyncio.run(call_tool_result("recognize_sheet", {"image": image}, _ctx(ui=True)))
        assert result.structured_content["job_id"]


def test_a_succeeded_jobs_score_survives_sixteen_later_recognitions(tmp_path, monkeypatch):
    job_id = _finished_job(tmp_path, monkeypatch)

    _immediate_recognitions(tmp_path, monkeypatch, 16)

    score = asyncio.run(call_tool_result("get_recognized_score", {"job_id": job_id}))
    assert not score.is_error, score.content[0].text
    assert score.structured_content["musicxml"] == JOB_XML


def test_a_succeeded_jobs_preview_survives_a_full_artifact_store(tmp_path, monkeypatch):
    job_id = _finished_job(tmp_path, monkeypatch)

    _immediate_recognitions(tmp_path, monkeypatch, 70)  # past the store's 64 entries

    preview = asyncio.run(call_tool_result("get_source_preview", {"job_id": job_id, "page": 1}))
    assert not preview.is_error, preview.content[0].text
    assert preview.structured_content["byte_length"] > 0


def test_the_score_goes_when_the_job_expires(tmp_path, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(
        srv,
        "recognition_jobs",
        srv.RecognitionJobs(
            srv._run_recognition_job,
            srv._publish_recognition_job,
            lambda job_id: srv.review_jobs.discard(job_id),
            srv._cleanup_owned_paths,
            ttl_seconds=10,
            clock=lambda: clock[0],
        ),
    )
    job_id = _finished_job(tmp_path, monkeypatch)

    clock[0] += 10

    score = asyncio.run(call_tool_result("get_recognized_score", {"job_id": job_id}))
    assert score.is_error
    assert srv.review_jobs.has(job_id) is False
