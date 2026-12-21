"""
The frames of one live take, kept per note (PIT-13). No MCP imports.

Each voiced frame is stored as its (frequency, confidence) under the note it was graded against;
grading happens when the summary is built, so a frame handed to another note (the follower's
``reassign``) costs nothing and memory is a few numbers per frame. A note keeps at most
``max_frames_per_note`` frames: past that, every other stored frame is dropped, which keeps the
note's distribution (its stable-middle median) while bounding a note held for minutes.
"""

from __future__ import annotations

from typing import Callable, Iterable

MAX_FRAMES_PER_NOTE = 4096  # about 95 s of frames at 43 per second


class TakeHistory:
    def __init__(self, max_frames_per_note: int = MAX_FRAMES_PER_NOTE):
        self._max = max_frames_per_note
        self._frames: dict[int, list[tuple[float, float]]] = {}
        self._skipped: set[int] = set()

    def add(self, note: int, freq_hz: float, confidence: float) -> None:
        frames = self._frames.setdefault(note, [])
        frames.append((freq_hz, confidence))
        if len(frames) > self._max:
            del frames[::2]

    def move_last(self, source: int, target: int, count: int) -> None:
        """Hand the last ``count`` frames of note ``source`` to note ``target``."""
        frames = self._frames.get(source, [])
        count = min(count, len(frames))
        if count <= 0:
            return
        moved = frames[len(frames) - count:]
        del frames[len(frames) - count:]
        for freq_hz, confidence in moved:
            self.add(target, freq_hz, confidence)

    def skip(self, note: int) -> None:
        """A note the take passed over without singing it."""
        self._skipped.add(note)

    def stored_frames(self) -> int:
        return sum(len(frames) for frames in self._frames.values())

    def entries(
        self,
        grade: Callable[[int, float, float], dict],
        unsung: Callable[[int], dict],
        notes: Iterable[int] = (),
    ) -> list[dict]:
        """Per-frame entries in score order: ``grade(note, freq, confidence)`` for each stored
        frame, ``unsung(note)`` once for each note without frames among the skipped ones and
        ``notes`` (the whole selection, so a take stopped early lists the rest as unsung)."""
        out: list[dict] = []
        for note in sorted(set(self._frames) | self._skipped | set(notes)):
            frames = self._frames.get(note)
            if frames:
                out.extend(grade(note, freq_hz, confidence) for freq_hz, confidence in frames)
            else:
                out.append(unsung(note))
        return out
