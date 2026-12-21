"""Failures in the audio path are visible and memory stays bounded (PIT-13).

The server microphone is a fake sounddevice module (tests/test_practice.py ``mic``); nothing
touches audio hardware.
"""

import logging
import threading

import numpy as np
import pytest

from pitch_mcp import engine
from pitch_mcp.engine import HOP_SIZE, ProcessingError, ScoreSession, SoundDeviceSource

from .live_singer import MemorySource
from .test_engine import FOUR_NOTE_MUSICXML
from .test_live_signal import sine
from .test_practice import mic  # noqa: F401  (mic is a fixture)


def block():
    return np.ones((HOP_SIZE, 1), dtype=np.float32)


class TestFailures:
    def test_a_raising_sink_does_not_die_silently_in_the_pump(self, mic, caplog):  # noqa: F811
        called = threading.Event()

        def sink(chunk):
            called.set()
            raise RuntimeError("analysis broke")

        source = SoundDeviceSource()
        source.start(sink)
        with caplog.at_level(logging.ERROR, logger="pitch_mcp.engine"):
            mic.instances[0].kwargs["callback"](block(), HOP_SIZE, None, None)
            assert called.wait(2.0)
            source.close()
        assert "analysis broke" in caplog.text
        assert isinstance(source.error, RuntimeError)

    def test_a_failing_analysis_puts_the_session_in_an_error_state(self, monkeypatch):
        session = ScoreSession(FOUR_NOTE_MUSICXML, "Soprano")
        source = MemorySource()
        session.start(source=source)

        def broken(*args):
            raise RuntimeError("analysis broke")

        monkeypatch.setattr(session, "_process_pitch_frame", broken)
        source.play(sine(261.63, seconds=0.2))

        assert session.state == "failed"
        with pytest.raises(ProcessingError) as exc:
            session.get_position()
        assert exc.value.error_code == "PROCESSING_FAILED"
        assert "analysis broke" in str(exc.value)
        assert session.stop()["summary"] is not None  # what was graded before is still there

    def test_list_sessions_shows_the_failed_state(self, monkeypatch):
        registry = engine.SessionRegistry(idle_minutes=10)
        session = ScoreSession(FOUR_NOTE_MUSICXML, "Soprano")
        registry.add(session)
        source = MemorySource()
        session.start(source=source)
        monkeypatch.setattr(session, "_process_pitch_frame", lambda *a: 1 / 0)
        source.play(sine(261.63, seconds=0.1))
        assert registry.list()[0]["state"] == "failed"

    def test_a_restart_clears_the_failure(self, monkeypatch):
        session = ScoreSession(FOUR_NOTE_MUSICXML, "Soprano")
        source = MemorySource()
        session.start(source=source)
        monkeypatch.setattr(session, "_process_pitch_frame", lambda *a: 1 / 0)
        source.play(sine(261.63, seconds=0.1))
        monkeypatch.undo()
        session.start(source=MemorySource())
        assert session.state == "monitoring"
        assert session.get_position()["status"] == "no_signal"


class TestBounds:
    def test_a_slow_sink_keeps_the_queue_at_its_limit(self, mic):  # noqa: F811
        release, busy = threading.Event(), threading.Event()

        def slow_sink(chunk):
            busy.set()
            release.wait(5.0)

        source = SoundDeviceSource(max_queued_blocks=8)
        source.start(slow_sink)
        callback = mic.instances[0].kwargs["callback"]
        callback(block(), HOP_SIZE, None, None)
        assert busy.wait(2.0)  # the worker is stuck in the sink
        for _ in range(100):
            callback(block(), HOP_SIZE, None, None)
        assert source.queued_blocks <= 8
        assert source.dropped_blocks >= 100 - 8
        release.set()
        source.close()

    def test_the_default_queue_holds_a_few_seconds(self):
        assert 1.0 <= engine.MAX_QUEUED_BLOCKS * HOP_SIZE / engine.TRACKER_SAMPLE_RATE <= 10.0

    def test_a_long_held_note_keeps_a_bounded_history(self):
        session = ScoreSession(FOUR_NOTE_MUSICXML, "Soprano")
        for i in range(3 * engine.MAX_FRAMES_PER_NOTE):
            session._process_pitch_frame(261.63, 0.9, i * 0.023)
        assert session.stored_frames() <= engine.MAX_FRAMES_PER_NOTE
        note = session.stop()["summary"]["notes"][0]
        assert (note["expected"], note["status"]) == ("C4", "on_pitch")
