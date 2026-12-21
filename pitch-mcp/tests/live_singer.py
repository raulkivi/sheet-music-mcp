"""Sing a synthesized take into a live ScoreSession (test support, not product code).

``sing(session, audio)`` starts the session on an in-memory source and feeds the audio in
~93 ms chunks, as a microphone would; ``take_notes`` returns the per-note summary of the stop.
No microphone, no sounddevice, no files.
"""

import numpy as np

from pitch_mcp.engine import TRACKER_SAMPLE_RATE

CHUNK = 2048


class MemorySource:
    """An AudioSource that delivers whatever the test plays into it."""

    def __init__(self):
        self.sink = None

    def start(self, sink):
        self.sink = sink

    def stop(self):
        pass

    def close(self):
        self.sink = None

    def play(self, audio: np.ndarray) -> None:
        audio = np.asarray(audio, dtype=np.float32)
        for i in range(0, len(audio), CHUNK):
            self.sink(audio[i:i + CHUNK])


def sing(session, audio: np.ndarray, *, tempo_bpm=None) -> MemorySource:
    source = MemorySource()
    session.start(tempo_bpm=tempo_bpm, source=source)
    source.play(audio)
    return source


def silence(seconds: float) -> np.ndarray:
    return np.zeros(int(seconds * TRACKER_SAMPLE_RATE))


def take_notes(session) -> list[dict]:
    """The stop summary's notes: one entry per note the take reached."""
    return session.stop()["summary"]["notes"]
