"""
Which note a live singer is on, one pitch frame at a time (PIT-2, PIT-3, PIT-4).

No MCP imports, no audio: ``NoteFollower`` takes the times and pitches of voiced and unvoiced
frames and answers with a ``FollowStep``. ``ScoreSession`` grades each frame against the note the
step names.

How it decides:

- The clock starts at the first voiced frame that matches one of the first notes, not when the
  stream opens, so a late start does not put the score ahead of the singer. Each confirmed move
  to a note re-anchors the clock at that note's written start, so tempo drift does not pile up.
- A frame matches a note within ``MATCH_CENTS``. The follower moves to a later note that matches
  better than the current one only when the clock makes it plausible (at least the second part
  of the previous note has passed) and only after ``CONFIRM_FRAMES`` frames in a row; the frames
  that confirmed the move are handed back as ``reassign`` so they are graded against the new
  note too. Jumping past notes costs ``SKIP_COST_CENTS`` per note, and the notes passed over
  without a frame are reported in ``skipped`` (graded ``no_signal``).
- Notes of the same pitch in a row (repeated notes) cannot be told apart by pitch: the follower
  moves to the next one when the clock reaches it, or earlier at a re-onset (a voiced frame after
  silence) once half of the current note has passed.
- A wrong note, even one that equals a later note's pitch, stays graded against the current note
  while the clock says it is the current note's time.
- The octave the take is sung at (``octave_shift``, PIT-9) is fixed, or with ``None`` (auto)
  decided at the start: a first frame matching at the written octave starts the take there;
  otherwise ``SHIFT_CONFIRM_FRAMES`` frames in a row matching an octave down (or up) start it at
  that shift. It does not change during the take, so a single note slipped an octave is still
  graded as an octave off.
- When no nearby note matches for ``FALLBACK_FRAMES`` frames in a row and the current note's time
  is over, the follower moves to the note the clock says (the singer is lost or singing wrong
  notes). If that was wrong, it can go back to a note that has had no frames yet
  (``BACK_CONFIRM_FRAMES`` frames in a row), so a late singer is re-acquired.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional, Sequence

MATCH_CENTS = 75  # a frame within this of a note's pitch matches the note
LOOKAHEAD = 4  # later notes considered
LOOKBACK = 2  # earlier notes considered (only those without frames)
CONFIRM_FRAMES = 2  # frames in a row before moving forward
BACK_CONFIRM_FRAMES = 8  # frames in a row before moving back (about 0.19 s)
FALLBACK_FRAMES = 8  # mismatching frames in a row before following the clock alone
SKIP_COST_CENTS = 50  # cost per note jumped over
BACK_COST_CENTS = 50  # cost per note stepped back
EARLY_FRACTION = 0.5  # a later note is plausible once this share of the note before it has passed
MIN_EARLY_SECONDS = 0.15
SAME_PITCH_EARLY_SECONDS = 0.05  # a repeated note without a re-onset: move this close to its start
OVERSTAY_FRACTION = 0.25  # the clock fallback waits this share of the note past its end
SHIFT_CONFIRM_FRAMES = 6  # frames in a row an octave away before an auto shift is taken (0.14 s)
AUTO_SHIFTS = (0, -1, 1)  # tried in this order


@dataclass(frozen=True)
class FollowStep:
    """Where a frame belongs: ``index`` (the note), ``reassign`` (how many of the frames just
    before it, graded against the previous note, belong to ``index`` too) and ``skipped`` (notes
    passed over without any frame)."""

    index: int
    reassign: int = 0
    skipped: tuple[int, ...] = ()


class NoteFollower:
    """Follows one take through ``notes`` (dicts with ``start_sec``, ``end_sec``, ``freq_hz`` and
    ``midi``). ``tempo_ratio`` is the singer's tempo over the score's (a ``tempo_bpm`` override)."""

    def __init__(self, notes: Sequence[dict], tempo_ratio: float = 1.0, octave_shift: Optional[int] = 0):
        self._notes = list(notes)
        self._ratio = tempo_ratio if tempo_ratio and tempo_ratio > 0 else 1.0
        self._auto_shift = octave_shift is None
        self._shift = 0 if octave_shift is None else octave_shift
        self._start_shift: Optional[tuple[int, int]] = None  # (shift, frames in a row) before start
        self._index = 0
        self._frames = [0] * len(self._notes)  # graded frames per note
        self._anchor: Optional[tuple[float, float]] = None  # (frame time, score time)
        self._first_voiced: Optional[float] = None
        self._unmatched_before_start = 0
        self._gap = False  # the previous frame was unvoiced: the next voiced one is an onset
        self._pending: Optional[int] = None
        self._pending_count = 0
        self._pending_since = 0.0
        self._mismatches = 0

    @property
    def index(self) -> int:
        """The note the take is on (0 before the first voiced frame)."""
        return self._index

    @property
    def octave_shift(self) -> int:
        """The whole octaves the take is graded at (-1: sung an octave down); 0 until an auto
        shift is decided."""
        return self._shift

    @property
    def started(self) -> bool:
        return self._anchor is not None

    def unvoiced(self, time: float) -> None:
        """A frame without pitch: the next voiced frame starts a new onset."""
        self._gap = True
        self._pending, self._pending_count = None, 0

    def voiced(self, time: float, freq_hz: float) -> FollowStep:
        """The note a voiced frame at ``time`` (seconds of audio) belongs to."""
        onset, self._gap = self._gap, False
        if self._anchor is None:
            return self._start(time, freq_hz)
        now = self._score_time(time)

        if self._repeat_due(now, freq_hz, onset):
            return self._move(self._index + 1, time, reassign=0)

        best = self._best_match(now, freq_hz)
        if best is None:
            self._pending, self._pending_count = None, 0
            self._mismatches += 1
            return self._fallback(now, time)
        self._mismatches = 0
        if best == self._index:
            self._pending, self._pending_count = None, 0
            return self._stay()
        if best != self._pending:
            self._pending, self._pending_count, self._pending_since = best, 0, time
        self._pending_count += 1
        needed = CONFIRM_FRAMES if best > self._index else BACK_CONFIRM_FRAMES
        if self._pending_count >= needed:
            return self._move(best, self._pending_since, reassign=self._pending_count - 1)
        return self._stay()

    # -- decisions ---------------------------------------------------------------------------

    def _start(self, time: float, freq_hz: float) -> FollowStep:
        """Before the clock runs: start it on the first frame matching one of the first notes
        (at the fixed shift, or in auto mode at the written octave, else after
        SHIFT_CONFIRM_FRAMES frames at one octave away). A singer who matches none of them for
        FALLBACK_FRAMES frames starts on the first note at the written octave."""
        if self._first_voiced is None:
            self._first_voiced = time
        for shift in AUTO_SHIFTS if self._auto_shift else (self._shift,):
            j = self._first_match(freq_hz, shift)
            if j is None:
                continue
            if shift == 0 or not self._auto_shift:
                return self._begin(time, j, shift, reassign=0)
            count = self._start_shift[1] + 1 if self._start_shift and self._start_shift[0] == shift else 1
            self._start_shift = (shift, count)
            if count >= SHIFT_CONFIRM_FRAMES:
                return self._begin(time, j, shift, reassign=count - 1)
            return self._stay()
        self._start_shift = None
        self._unmatched_before_start += 1
        if self._unmatched_before_start >= FALLBACK_FRAMES:
            self._anchor = (self._first_voiced, self._notes[0]["start_sec"])
            self._auto_shift = False
        return self._stay()

    def _first_match(self, freq_hz: float, shift: int) -> Optional[int]:
        candidates = [
            (self._cents(freq_hz, j, shift) + SKIP_COST_CENTS * j, j)
            for j in range(min(len(self._notes), LOOKAHEAD + 1))
            if self._cents(freq_hz, j, shift) <= MATCH_CENTS
        ]
        return min(candidates)[1] if candidates else None

    def _begin(self, time: float, j: int, shift: int, *, reassign: int) -> FollowStep:
        self._shift, self._auto_shift = shift, False
        self._anchor = (time, self._notes[j]["start_sec"])
        self._frames[self._index] -= min(reassign, self._frames[self._index])
        self._index = j
        self._frames[j] += reassign + 1
        return FollowStep(j, reassign=reassign, skipped=tuple(range(j)))

    def _repeat_due(self, now: float, freq_hz: float, onset: bool) -> bool:
        """The next note repeats this pitch and its time (or a re-onset) has come."""
        nxt = self._index + 1
        if nxt >= len(self._notes) or self._notes[nxt]["midi"] != self._notes[self._index]["midi"]:
            return False
        if self._cents(freq_hz, nxt) > MATCH_CENTS:
            return False
        start = self._notes[nxt]["start_sec"]
        return now >= start - SAME_PITCH_EARLY_SECONDS or (onset and now >= start - self._early(nxt))

    def _best_match(self, now: float, freq_hz: float) -> Optional[int]:
        """The matching note with the lowest cost among the plausible ones, or None."""
        best: Optional[tuple[float, int]] = None
        low = max(0, self._index - LOOKBACK)
        high = min(len(self._notes), self._index + LOOKAHEAD + 1)
        for j in range(low, high):
            cents = self._cents(freq_hz, j)
            if cents > MATCH_CENTS:
                continue
            if j > self._index:
                if now < self._notes[j]["start_sec"] - self._early(j):
                    continue
                if self._notes[j]["midi"] == self._notes[self._index]["midi"]:
                    continue  # repeated pitches advance by the clock (_repeat_due)
                cost = cents + SKIP_COST_CENTS * (j - self._index - 1)
            elif j < self._index:
                if self._frames[j]:
                    continue  # only a note passed over without frames can be re-acquired
                cost = cents + BACK_COST_CENTS * (self._index - j)
            else:
                cost = cents
            if best is None or cost < best[0]:
                best = (cost, j)
        return None if best is None else best[1]

    def _fallback(self, now: float, time: float) -> FollowStep:
        """Nothing matches: once the current note's time is over and the mismatch has lasted,
        follow the clock to the note it names."""
        note = self._notes[self._index]
        overstay = OVERSTAY_FRACTION * (note["end_sec"] - note["start_sec"])
        if self._mismatches < FALLBACK_FRAMES or now <= note["end_sec"] + overstay:
            return self._stay()
        target = self._index
        while target + 1 < len(self._notes) and self._notes[target + 1]["start_sec"] <= now:
            target += 1
        if target == self._index:
            return self._stay()
        return self._move(target, time, reassign=0, keep_clock=True)

    # -- state -------------------------------------------------------------------------------

    def _stay(self) -> FollowStep:
        self._frames[self._index] += 1
        return FollowStep(self._index)

    def _move(self, target: int, since: float, *, reassign: int, keep_clock: bool = False) -> FollowStep:
        previous = self._index
        skipped = tuple(j for j in range(previous + 1, target) if self._frames[j] == 0)
        self._frames[previous] -= min(reassign, self._frames[previous])
        self._frames[target] += reassign + 1
        self._index = target
        if not keep_clock:
            self._anchor = (since, self._notes[target]["start_sec"])
        self._pending, self._pending_count, self._mismatches = None, 0, 0
        return FollowStep(target, reassign=reassign, skipped=skipped)

    def _score_time(self, time: float) -> float:
        anchor_time, anchor_score = self._anchor
        return anchor_score + (time - anchor_time) * self._ratio

    def _early(self, j: int) -> float:
        """How long before note ``j``'s start the clock may let the take move to it."""
        before = self._notes[j - 1] if j > 0 else self._notes[j]
        return max(MIN_EARLY_SECONDS, EARLY_FRACTION * (before["end_sec"] - before["start_sec"]))

    def _cents(self, freq_hz: float, j: int, shift: Optional[int] = None) -> float:
        shift = self._shift if shift is None else shift
        return abs(1200.0 * math.log2(freq_hz / (self._notes[j]["freq_hz"] * 2.0**shift)))
