"""
Where each detected frame belongs in the score, whatever the singer's timing (PIT-1).

No MCP imports. ``assign_frames`` is the entry point; the steps are separate functions so each
can be tested alone:

1. ``monotonic_assignment``: every frame gets a note, never decreasing, by a left-to-right
   dynamic program. A frame costs its pitch distance to the note, capped at one semitone, so a
   wrong note costs the same against every note and does not pull the alignment; skipping a note
   costs extra.
2. ``time_warp``: frames within ``MATCH_CENTS`` of their note anchor a monotonic map from
   recording time to score time. A lead-in, a breath or a tempo drift is learned, not assumed.
3. The assignment runs again with a time cost on that warped clock, which settles what pitch
   alone cannot (a wrong note sung in a note's time goes to that note, not to a later note of the
   same pitch), and the warp is learned again from the result.
4. ``place_frames``: a matching frame keeps its note (re-split by warped time inside a run of
   equal pitches, which pitch cannot tell apart); any other frame (a wrong note, an octave slip,
   a scoop) goes to the note whose warped time it falls in.
"""

from __future__ import annotations

from typing import Callable, Optional

import numpy as np

# A frame nearer than this to its note's pitch is evidence of where the singer is in the score.
MATCH_CENTS = 50
# A frame's pitch cost is its distance to the note in semitones, capped here: any pitch further
# away is simply "not this note".
PITCH_COST_CAP = 1.0
# Leaving a note without frames costs as much as this many mismatching frames.
SKIP_COST = 3.0
# Second pass: cost per second a frame's warped time lies outside a note's time, beyond a
# tolerance of TIME_TOLERANCE of the note's length (at least MIN_TIME_TOLERANCE seconds).
TIME_COST_PER_SECOND = 2.0
TIME_TOLERANCE = 0.25
MIN_TIME_TOLERANCE = 0.1
# A run needs this many matching frames to anchor the warp.
MIN_ANCHOR_FRAMES = 3
# Below this share of matching frames the take tells little about its timing (sung in another
# octave, or far out of tune): the warp is the identity, the score's own time.
MIN_MATCHING_SHARE = 0.2
# First pass: matching frames of one note further apart than this in time are separate blocks.
# A run with more blocks than notes is ambiguous (a pitch sung twice) and anchors nothing yet.
BLOCK_GAP_SECONDS = 0.15
# Outside the anchors the warp continues with the nearest segment's slope, kept in this range.
MIN_WARP_SLOPE, MAX_WARP_SLOPE = 0.5, 2.0

Warp = Callable[[np.ndarray], np.ndarray]


def assign_frames(
    query_times: np.ndarray, query_midi: np.ndarray, note_sequence: list[dict]
) -> tuple[list[list[int]], np.ndarray]:
    """(frame indices per note, every frame's warped time in score seconds)."""
    ref_midis = np.array([n["midi"] for n in note_sequence], dtype=np.float64)
    runs = equal_pitch_runs(note_sequence)

    first = monotonic_assignment(query_midi, ref_midis)
    warp = time_warp(query_times, query_midi, first, note_sequence, runs, strict=True)

    time_cost = _time_cost(warp(query_times), note_sequence)
    frame_note = monotonic_assignment(query_midi, ref_midis, extra_cost=time_cost)
    warped = time_warp(query_times, query_midi, frame_note, note_sequence, runs)(query_times)

    matching = _matching(query_midi, ref_midis, frame_note)
    return place_frames(frame_note, matching, warped, note_sequence, runs), warped


def matching_frames(query_midi: np.ndarray, ref_midis: np.ndarray) -> int:
    """How many frames match their note after a pitch-only assignment."""
    return int(_matching(query_midi, ref_midis, monotonic_assignment(query_midi, ref_midis)).sum())


def monotonic_assignment(
    query_midi: np.ndarray,
    ref_midis: np.ndarray,
    skip_cost: float = SKIP_COST,
    extra_cost: Optional[Callable[[int], np.ndarray]] = None,
) -> np.ndarray:
    """The note of each frame: never decreasing, minimising each frame's capped pitch distance
    (plus ``extra_cost(frame)`` per note, when given) and ``skip_cost`` per note left without
    frames before the last note reached.

    A left-to-right dynamic program over frames (stay on a note, move to the next one, or jump
    ahead past skipped notes). Notes after the last one reached cost nothing: a take may stop
    early. O(frames x notes) time; the back pointers take 4 bytes per cell.
    """
    frames, notes = len(query_midi), len(ref_midis)
    index = np.arange(notes)
    back = np.empty((frames, notes), dtype=np.int32)

    def local(f: int) -> np.ndarray:
        cost = np.minimum(np.abs(query_midi[f] - ref_midis), PITCH_COST_CAP)
        return cost if extra_cost is None else cost + extra_cost(f)

    cost = local(0) + skip_cost * index  # starting on note j skips the j notes before it
    back[0] = -1
    for f in range(1, frames):
        # Jump from note k to j (k <= j - 2): cost[k] + skip_cost * (j - k - 1).
        shifted = cost - skip_cost * index
        running = np.minimum.accumulate(shifted)
        running_arg = np.maximum.accumulate(np.where(shifted == running, index, 0))
        jump = np.full(notes, np.inf)
        jump_from = np.zeros(notes, dtype=np.int64)
        if notes > 2:
            jump[2:] = running[:-2] + skip_cost * (index[2:] - 1)
            jump_from[2:] = running_arg[:-2]
        advance = np.concatenate(([np.inf], cost[:-1]))
        best = cost.copy()
        source = index.copy()
        better = advance < best
        best[better], source[better] = advance[better], index[better] - 1
        better = jump < best
        best[better], source[better] = jump[better], jump_from[better]
        back[f] = source
        cost = best + local(f)

    assignment = np.empty(frames, dtype=np.int64)
    note = int(np.argmin(cost))
    for f in range(frames - 1, -1, -1):
        assignment[f] = note
        note = int(back[f, note])
    return assignment


def equal_pitch_runs(note_sequence: list[dict]) -> list[range]:
    """Maximal runs of consecutive notes with the same pitch (a single note is a run of one)."""
    runs: list[range] = []
    start = 0
    for i in range(1, len(note_sequence) + 1):
        if i == len(note_sequence) or note_sequence[i]["midi"] != note_sequence[start]["midi"]:
            runs.append(range(start, i))
            start = i
    return runs


def time_warp(
    query_times: np.ndarray,
    query_midi: np.ndarray,
    frame_note: np.ndarray,
    note_sequence: list[dict],
    runs: list[range],
    *,
    strict: bool = False,
) -> Warp:
    """A monotonic map from recording time to score time, learned from the matching frames.

    Each run of equal-pitch notes with at least ``MIN_ANCHOR_FRAMES`` matching frames is one
    anchor: the median time of those frames against the middle of the run's written time.
    ``strict`` skips a run whose matching frames form more time blocks than it has notes (the
    pitch was sung somewhere else too, so the frames may not be its own). Between anchors the
    map is linear; beyond them it continues with the nearest segment's slope (slope 1 with one
    anchor). With no anchor, or fewer than ``MIN_MATCHING_SHARE`` of the frames matching (a
    take in another octave: a few coincidental matches would shift everything), it is the
    identity.
    """
    ref_midis = np.array([n["midi"] for n in note_sequence], dtype=np.float64)
    matching = _matching(query_midi, ref_midis, frame_note)
    if matching.sum() < MIN_MATCHING_SHARE * len(matching):
        return piecewise_linear(np.array([]), np.array([]))
    run_of_note = np.empty(len(note_sequence), dtype=np.int64)
    for r, run in enumerate(runs):
        run_of_note[list(run)] = r
    frame_run = run_of_note[frame_note]
    xs: list[float] = []
    ys: list[float] = []
    for r, run in enumerate(runs):
        times = np.sort(query_times[matching & (frame_run == r)])
        if len(times) < MIN_ANCHOR_FRAMES:
            continue
        if strict and int(np.sum(np.diff(times) > BLOCK_GAP_SECONDS)) + 1 > len(run):
            continue
        x = float(np.median(times))
        y = (note_sequence[run[0]]["start_sec"] + note_sequence[run[-1]]["end_sec"]) / 2
        if xs and (x <= xs[-1] or y <= ys[-1]):
            continue  # keep the map monotonic
        xs.append(x)
        ys.append(y)
    return piecewise_linear(np.array(xs), np.array(ys))


def piecewise_linear(xs: np.ndarray, ys: np.ndarray) -> Warp:
    """Linear between the points (increasing in both), continued with the end segments' slopes
    (clamped to MIN_WARP_SLOPE..MAX_WARP_SLOPE); a shift with one point, the identity with none."""
    if len(xs) == 0:
        return lambda t: np.asarray(t, dtype=np.float64)
    if len(xs) == 1:
        return lambda t: np.asarray(t, dtype=np.float64) - xs[0] + ys[0]
    first = float(np.clip((ys[1] - ys[0]) / (xs[1] - xs[0]), MIN_WARP_SLOPE, MAX_WARP_SLOPE))
    last = float(np.clip((ys[-1] - ys[-2]) / (xs[-1] - xs[-2]), MIN_WARP_SLOPE, MAX_WARP_SLOPE))

    def warp(t):
        t = np.asarray(t, dtype=np.float64)
        out = np.interp(t, xs, ys)
        out = np.where(t < xs[0], ys[0] + (t - xs[0]) * first, out)
        return np.where(t > xs[-1], ys[-1] + (t - xs[-1]) * last, out)

    return warp


def place_frames(
    frame_note: np.ndarray,
    matching: np.ndarray,
    warped: np.ndarray,
    note_sequence: list[dict],
    runs: list[range],
) -> list[list[int]]:
    """Frame indices per note: a matching frame keeps its note, re-split by warped time inside a
    run of equal pitches; any other frame goes to the note its warped time falls in."""
    run_by_note = {n: run for run in runs for n in run}
    starts = np.array([n["start_sec"] for n in note_sequence])
    by_note: list[list[int]] = [[] for _ in note_sequence]
    for frame, note in enumerate(frame_note):
        if matching[frame]:
            run = run_by_note[int(note)]
            target = _note_at(warped[frame], note_sequence, run) if len(run) > 1 else int(note)
        else:
            target = note_in_time(warped[frame], note_sequence, starts)
        by_note[target].append(frame)
    return by_note


def note_in_time(time: float, note_sequence: list[dict], starts: np.ndarray) -> int:
    """The note sounding at score ``time``; in a rest or past either end, the nearer neighbor."""
    i = int(np.searchsorted(starts, time, side="right")) - 1
    if i < 0:
        return 0
    if time < note_sequence[i]["end_sec"] or i + 1 == len(note_sequence):
        return i
    gap_before = time - note_sequence[i]["end_sec"]
    gap_after = note_sequence[i + 1]["start_sec"] - time
    return i if gap_before <= gap_after else i + 1


def _note_at(time: float, note_sequence: list[dict], run: range) -> int:
    for n in run:
        if time < note_sequence[n]["end_sec"]:
            return n
    return run[-1]


def _matching(query_midi: np.ndarray, ref_midis: np.ndarray, frame_note: np.ndarray) -> np.ndarray:
    return np.abs(query_midi - ref_midis[frame_note]) * 100 < MATCH_CENTS


def _time_cost(warped: np.ndarray, note_sequence: list[dict]) -> Callable[[int], np.ndarray]:
    starts = np.array([n["start_sec"] for n in note_sequence])
    ends = np.array([n["end_sec"] for n in note_sequence])
    tolerance = np.maximum(MIN_TIME_TOLERANCE, TIME_TOLERANCE * (ends - starts))

    def cost(f: int) -> np.ndarray:
        outside = np.maximum(starts - warped[f], warped[f] - ends)
        return TIME_COST_PER_SECOND * np.maximum(0.0, outside - tolerance)

    return cost
