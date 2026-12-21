"""Slow engine work runs off the event loop (PIT-7): a ticker keeps running meanwhile."""

import asyncio
import time

import pytest

import pitch_mcp.server as server

from .test_engine import FOUR_NOTE_MUSICXML
from .wav_files import pcm_wav

SLOW = 0.3
TICK = 0.02


def slow(result):
    def call(*args, **kwargs):
        time.sleep(SLOW)
        return result
    return call


async def ticks_during(coroutine) -> int:
    count = 0
    done = False

    async def ticker():
        nonlocal count
        while not done:
            await asyncio.sleep(TICK)
            count += 1

    task = asyncio.create_task(ticker())
    await asyncio.sleep(0)
    try:
        await coroutine
    finally:
        done = True
        await task
    return count


ANALYSIS = {
    "part_id": "P1", "part_name": "Soprano", "measures_covered": 1, "avg_accuracy_cents": 0,
    "note_accuracy": [], "accuracy_histogram": {"on_pitch": 0, "sharp": 0, "flat": 0, "uncertain": 0, "no_signal": 0},
    "highlights": [],
}
POSITION = {"session_id": "s", "measure": 1, "beat": 1.0, "expected_note": "C4", "sung_pitch_hz": None,
            "accuracy_cents": None, "status": "no_signal"}
STOPPED = {"session_id": "s", "summary": {"measures_covered": 0, "avg_accuracy_cents": None,
           "accuracy_histogram": ANALYSIS["accuracy_histogram"], "highlights": [], "notes": []}, "timed_out": False}
LOADED = {"session_id": "s", "part_id": "P1", "part_name": "Soprano", "measure_count": 1, "duration_seconds": 2.0}
DESCRIBED = {**LOADED, "tempo_bpm": 120.0}


@pytest.fixture
def wav(audio_root):
    path = pcm_wav(audio_root / "take.wav")
    return str(path)


async def test_analyze_recording_leaves_the_loop_free(monkeypatch, wav):
    monkeypatch.setattr(server, "analyze_recording", slow(ANALYSIS))
    call = server.call_tool("analyze_recording", {"audio_path": wav, "musicxml": FOUR_NOTE_MUSICXML, "part": "S"})
    assert await ticks_during(call) >= SLOW / TICK / 2


async def test_push_audio_chunk_leaves_the_loop_free(monkeypatch):
    monkeypatch.setattr(server, "push_audio_chunk", slow(POSITION))
    call = server.call_tool("push_audio_chunk", {"session_id": "s", "pcm_b64": "", "sample_rate": 16000})
    assert await ticks_during(call) >= SLOW / TICK / 2


async def test_stop_monitoring_leaves_the_loop_free(monkeypatch):
    monkeypatch.setattr(server, "stop_monitoring", slow(STOPPED))
    assert await ticks_during(server.call_tool("stop_monitoring", {"session_id": "s"})) >= SLOW / TICK / 2


async def test_load_score_leaves_the_loop_free(monkeypatch):
    monkeypatch.setattr(server, "load_score", slow(LOADED))
    monkeypatch.setattr(server, "describe_session", lambda sid: DESCRIBED)
    call = server.call_tool("load_score", {"musicxml": FOUR_NOTE_MUSICXML, "part": "S"})
    assert await ticks_during(call) >= SLOW / TICK / 2


async def test_start_practice_leaves_the_loop_free(monkeypatch):
    monkeypatch.setattr(server, "start_practice", slow({**LOADED, "status": "started"}))
    monkeypatch.setattr(server, "describe_session", lambda sid: DESCRIBED)
    call = server.call_tool("start_practice", {"musicxml": FOUR_NOTE_MUSICXML, "part": "S"})
    assert await ticks_during(call) >= SLOW / TICK / 2
