"""
Score alignment for pitch-mcp.

Maps a sequence of detected pitches to a reference note sequence and returns per-note pitch
accuracy data.

Algorithm:
    1. Convert both sequences to MIDI note numbers (continuous float for detected, integer for
       reference).
    2. Assign every frame to a note, left to right (``monotonic_assignment``): a dynamic
       program in which a frame costs its pitch distance to the note, capped at one semitone,
       and skipping a note costs extra. Every frame within ``MATCH_CENTS`` of its note's pitch
       anchors a map from recording time to score time (``time_warp``): a lead-in, a breath or
       a tempo drift is learned, not assumed away.
    3. Frames that do not match their note (a wrong note, an octave slip, a scoop) go to the note
       whose time they fall in on that warped clock; runs of same-pitch notes are re-split by
       warped time.
    4. For each reference note, take its frames inside its own warped time and compute the
       median frequency deviation of their stable middle in cents.
"""

import logging
import math
import statistics
from typing import Optional

import numpy as np

from .warping import assign_frames, matching_frames

logger = logging.getLogger(__name__)


def align(
    detected: list[tuple[float, float, float]],
    note_sequence: list[dict],
    octave_shift: int = 0,
) -> list[dict]:
    """Align detected pitches to a reference note sequence.

    Args:
        detected: List of (time_sec, freq_hz, confidence) from pitch_detector.
        note_sequence: List of note dicts from utils.extract_note_sequence.
        octave_shift: Whole octaves the singer sings away from the part (-1: an octave down);
            notes are aligned and graded against their pitch moved by it (PIT-9). ``expected``,
            ``expected_hz`` and ``sung_hz`` stay as written and as sung.

    Returns:
        List of per-note accuracy dicts:
            {
                "measure": int,
                "beat": float,
                "expected": "G4",
                "expected_hz": 392.0,
                "sung_hz": 395.2,
                "accuracy_cents": 12,
                "status": "sharp",   # "on_pitch" | "sharp" | "flat" | "uncertain" | "no_signal"
            }
        Returns an empty list if either sequence is empty.
    """
    if not note_sequence:
        return []

    if not detected:
        # No audio — every note is "no_signal"
        return [_no_signal_result(n) for n in note_sequence]

    # --- Step 1: Build query and reference sequences in MIDI numbers ---
    query_times = np.array([t for t, f, c in detected], dtype=np.float64)
    query_hz = np.array([f for t, f, c in detected], dtype=np.float64)
    query_confidence = np.array([c for t, f, c in detected], dtype=np.float64)
    query_midi = _hz_to_midi_continuous(query_hz)  # fractional MIDI numbers

    ref_midis = np.array([n["midi"] for n in note_sequence], dtype=np.float64)

    # --- Step 2: Monotonic assignment, then placement in warped time ---
    # The assignment is trusted only for frames that match their note's pitch; from those it
    # learns how the recording's time maps onto the score's (a lead-in, a breath, a slower or
    # faster tempo). Every other frame (a wrong note, an octave slip, a scoop) goes to the note
    # whose time it falls in on that warped clock, so a wrong note is graded against its own
    # note, never silently dropped (PIT-1).
    targets = shift_notes(note_sequence, octave_shift)
    frame_indices_by_note, warped = assign_frames(query_times, query_midi, targets)

    # --- Step 3: Per-note accuracy, gated by temporal plausibility ---
    # The assignment gives every frame before the score's start or after its end to the first or
    # last note. Only frames inside a note's own time on the warped clock (with a margin) count;
    # a note with none is not a real signal: report it as such rather than a spurious pitch
    # reading.
    results: list[dict] = []
    for note, target, frame_idxs in zip(note_sequence, targets, frame_indices_by_note):
        frame_idxs = _frames_in_time(frame_idxs, warped, target)
        if not frame_idxs:
            results.append(_no_signal_result(note))
            continue

        # The median of the note's stable middle: the onset (a scoop) is skipped, and the median
        # averages across vibrato and stays robust to outliers.
        frame_idxs = stable_middle(sorted(frame_idxs, key=lambda f: query_times[f]))
        sung_hz = float(np.median(query_hz[frame_idxs]))
        accuracy_cents = _hz_to_cents_deviation(sung_hz, target["freq_hz"])
        status = _note_status(accuracy_cents, float(np.median(query_confidence[frame_idxs])))

        results.append(
            {
                "measure": note["measure"],
                "beat": note["beat"],
                "expected": note["note_name"],
                "expected_hz": round(note["freq_hz"], 2),
                "sung_hz": round(sung_hz, 2),
                # An uncertain note carries no cents: nothing downstream can grade it.
                "accuracy_cents": None if status == "uncertain" else accuracy_cents,
                "status": status,
            }
        )

    return results


OCTAVE_SHIFTS = (-1, 0, 1)
# Auto octave shift: another octave wins only with this many times the frames matching at none,
# and at least this share of all frames matching.
SHIFT_MARGIN = 1.5
SHIFT_MIN_SHARE = 0.3


def shift_notes(note_sequence: list[dict], octave_shift: int) -> list[dict]:
    """The notes with pitch moved by whole octaves (unchanged for 0)."""
    if not octave_shift:
        return note_sequence
    factor = 2.0**octave_shift
    return [{**n, "midi": n["midi"] + 12 * octave_shift, "freq_hz": n["freq_hz"] * factor} for n in note_sequence]


def detect_octave_shift(detected: list[tuple[float, float, float]], note_sequence: list[dict]) -> int:
    """The whole-octave offset (-1, 0 or +1) the take is sung at, or 0 when no offset is
    clearly consistent: for each shift, the frames that match their note after a pitch-only
    assignment are counted, and 0 is kept unless another shift matches clearly more."""
    if not detected or not note_sequence:
        return 0
    query_midi = _hz_to_midi_continuous(np.array([f for _, f, _ in detected], dtype=np.float64))
    ref_midis = np.array([n["midi"] for n in note_sequence], dtype=np.float64)
    counts = {k: matching_frames(query_midi, ref_midis + 12 * k) for k in OCTAVE_SHIFTS}
    best = max(OCTAVE_SHIFTS, key=lambda k: (counts[k], k == 0))
    if best != 0 and counts[best] >= max(SHIFT_MARGIN * counts[0], SHIFT_MIN_SHARE * len(detected)):
        return best
    return 0


# A note's onset (a scoop into the pitch) is this share of its readings, skipped before the median.
# A note with fewer than four readings keeps them all: there is too little to drop.
ONSET_FRACTION = 0.25


def stable_middle(readings: list) -> list:
    """A note's time-ordered readings without the onset (Coach decision Q3)."""
    return list(readings[int(len(readings) * ONSET_FRACTION):])


def stable_median(cents: list[float]) -> Optional[float]:
    """A note's deviation: the median of its stable middle, which averages across vibrato.
    None when there is nothing to measure."""
    middle = stable_middle(cents)
    return statistics.median(middle) if middle else None


def _frames_in_time(frame_idxs: list[int], warped: np.ndarray, note: dict) -> list[int]:
    """The frames whose warped time is within the note's time, widened by max(0.15 s, 75% of
    its length)."""
    start, end = note["start_sec"], note["end_sec"]
    margin = max(0.15, (end - start) * 0.75)
    return [f for f in frame_idxs if start - margin <= warped[f] <= end + margin]


def _note_status(cents: int, confidence: float) -> str:
    """A note's grade. An octave off on weak detections may be the detector's own octave error,
    so it is ``uncertain`` (same thresholds as a live frame); otherwise ``_classify``."""
    if confidence < GRADING_CONFIDENCE and _octave_ambiguous(cents):
        return "uncertain"
    return _classify(cents)


def _no_signal_result(note: dict) -> dict:
    return {
        "measure": note["measure"],
        "beat": note["beat"],
        "expected": note["note_name"],
        "expected_hz": round(note["freq_hz"], 2),
        "sung_hz": None,
        "accuracy_cents": None,
        "status": "no_signal",
    }


def _hz_to_midi_continuous(hz_array: np.ndarray) -> np.ndarray:
    """Convert Hz array to fractional MIDI note numbers."""
    with np.errstate(divide="ignore", invalid="ignore"):
        midi = 69.0 + 12.0 * np.log2(np.maximum(hz_array, 1.0) / 440.0)
    return midi.astype(np.float32)


def _hz_to_cents_deviation(sung_hz: float, expected_hz: float) -> int:
    """Return cents deviation: positive = sharp, negative = flat."""
    if expected_hz <= 0 or sung_hz <= 0:
        return 0
    ratio = sung_hz / expected_hz
    cents = round(1200.0 * math.log2(ratio))
    return int(cents)


def _classify(cents: int, threshold: int = 25) -> str:
    if abs(cents) <= threshold:
        return "on_pitch"
    return "sharp" if cents > 0 else "flat"


# Every grading state. Add new states here (and to the histogram) so schemas follow.
STATUSES = ("on_pitch", "sharp", "flat", "uncertain", "no_signal")
GRADED_STATUSES = ("on_pitch", "sharp", "flat")

VOICING_CONFIDENCE = 0.3  # below this a frame is unvoiced: no_signal
GRADING_CONFIDENCE = 0.6  # voiced but below this the YIN dip is too shallow to grade
OCTAVE_AMBIGUITY_CENTS = 100  # within this of a whole number of octaves off: slip or true note?


def frame_status(freq_hz: float, confidence: float, cents: int) -> str:
    """Grade one live frame, or decline: ``no_signal`` (unvoiced), ``uncertain`` (voiced but
    low confidence or an octave away from the expected note), else ``_classify``."""
    if freq_hz <= 0 or confidence < VOICING_CONFIDENCE:
        return "no_signal"
    if confidence < GRADING_CONFIDENCE or _octave_ambiguous(cents):
        return "uncertain"
    return _classify(cents)


def _octave_ambiguous(cents: int) -> bool:
    octaves = round(abs(cents) / 1200)
    return octaves >= 1 and abs(abs(cents) - octaves * 1200) <= OCTAVE_AMBIGUITY_CENTS


def summarize(note_results: list[dict]) -> dict:
    """Compute summary statistics from per-note alignment results.

    Returns:
        {
            "measures_covered": int,
            "avg_accuracy_cents": float | None,
            "accuracy_histogram": {"on_pitch": N, "sharp": N, "flat": N, "no_signal": N},
            "highlights": [...],  # see highlights()
            "notes": [...],  # one per note, see note_summaries()
        }
    """
    # Counts are per note: a live history has one entry per frame, merged here (P3).
    notes = note_summaries(note_results)
    histogram = {status: 0 for status in STATUSES}
    for note in notes:
        histogram[note["status"]] = histogram.get(note["status"], 0) + 1
    # Only graded notes count toward accuracy.
    cents_values = [abs(note["cents"]) for note in notes if note["cents"] is not None]
    avg_cents = round(sum(cents_values) / len(cents_values)) if cents_values else None
    # A measure is covered when the take was heard in it: unsung notes are listed, not covered.
    measures_seen = {
        entry["measure"]
        for entry in note_results
        if entry.get("measure") is not None and entry.get("status", "no_signal") != "no_signal"
    }

    return {
        "measures_covered": len(measures_seen),
        "avg_accuracy_cents": avg_cents,
        "accuracy_histogram": histogram,
        "highlights": highlights(note_results),
        "notes": notes,
    }


# ---------------------------------------------------------------------------
# Highlights: runs of flat or sharp notes in plain words (UX Wave 3, W3-7)
# ---------------------------------------------------------------------------

def highlights(
    note_results: list[dict], *, threshold: int = 25, min_run: int = 2, limit: int = 3
) -> list[dict]:
    """Name the worst runs of consecutive flat or sharp notes.

    ``note_results`` are analyze_recording's per-note results (``expected``) or a live
    session's per-frame history (``expected_note``); consecutive entries for the same note are
    merged first. A run is at least ``min_run`` consecutive notes all below ``-threshold`` cents
    (flat) or all above ``threshold`` (sharp); a no-signal or on-pitch note ends it. Runs are
    ranked by notes x |average cents| and the top ``limit`` are returned in that order:

        {"direction": "flat", "measures": [12, 14], "notes": 4, "avg_cents": -35, "pitch": "E5",
         "text": "flat on E5 in m.12–14 (-35 cents avg)"}
    """
    runs = [run for run in _runs(_notes(note_results), threshold) if len(run) >= min_run]
    runs.sort(key=lambda run: len(run) * abs(_mean_cents(run)), reverse=True)  # stable on ties
    return [_highlight(run) for run in runs[:limit]]


def note_summaries(note_results: list[dict]) -> list[dict]:
    """One entry per note, in order (live history has one entry per frame; they are merged).

    ``cents`` is the stable-middle median of the note's graded readings (``stable_median``),
    rounded; ``status`` grades it, or is ``uncertain`` / ``no_signal`` when nothing was graded:

        {"measure": 2, "beat": 1.0, "expected": "B3", "cents": 31, "status": "sharp"}
    """
    notes: list[dict] = []
    for (measure, beat, pitch), entries in _note_groups(note_results):
        median = stable_median(_graded_cents(entries))
        if median is None:
            uncertain = any(entry.get("status") == "uncertain" for entry in entries)
            cents, status = None, "uncertain" if uncertain else "no_signal"
        else:
            cents = int(round(median))
            status = _classify(cents)
        notes.append({"measure": measure, "beat": beat, "expected": pitch, "cents": cents, "status": status})
    return notes


def _notes(note_results: list[dict]) -> list[tuple[int, str, Optional[float]]]:
    """(measure, pitch, stable-middle median cents or None) per note, for the highlight runs."""
    return [
        (measure, pitch, stable_median(_graded_cents(entries)))
        for (measure, _beat, pitch), entries in _note_groups(note_results)
    ]


def _note_groups(note_results: list[dict]) -> list[tuple[tuple, list[dict]]]:
    """Consecutive entries of one note (same measure, beat and expected pitch), grouped.

    Entries that carry a ``note_index`` (the live history) are grouped by it as well, so a bar
    sung twice through a repeat stays two notes even where both share measure, beat and pitch.
    Per-note results (``expected``) are never merged.
    """
    groups: list[tuple[tuple, list[dict]]] = []
    for position, entry in enumerate(note_results):
        pitch = entry.get("expected", entry.get("expected_note"))
        key = (entry.get("measure"), entry.get("beat"), pitch)
        # analyze_recording's results (``expected``) are one entry per note already: never merged,
        # so a one-note bar sung twice through a repeat stays two notes.
        identity = (position,) if "expected" in entry else (entry.get("note_index"), key)
        if groups and groups[-1][2] == identity:
            groups[-1][1].append(entry)
        else:
            groups.append((key, [entry], identity))
    return [(key, entries) for key, entries, _ in groups]


def _graded_cents(entries: list[dict]) -> list[int]:
    return [
        entry["accuracy_cents"]
        for entry in entries
        if entry.get("status") in GRADED_STATUSES and entry.get("accuracy_cents") is not None
    ]


def _runs(notes: list[tuple[int, str, Optional[float]]], threshold: int) -> list[list[tuple]]:
    """Maximal runs of consecutive notes off pitch in the same direction."""
    runs: list[list[tuple]] = []
    run: list[tuple] = []
    direction = None
    for note in notes:
        cents = note[2]
        note_direction = None if cents is None else _classify(cents, threshold)
        if note_direction not in ("flat", "sharp") or note_direction != direction:
            if run:
                runs.append(run)
            run = []
        direction = note_direction
        if note_direction in ("flat", "sharp"):
            run.append(note)
    if run:
        runs.append(run)
    return runs


def _mean_cents(run: list[tuple]) -> float:
    return sum(note[2] for note in run) / len(run)


def _highlight(run: list[tuple]) -> dict:
    avg_cents = round(_mean_cents(run))
    direction = "flat" if avg_cents < 0 else "sharp"
    first, last = run[0][0], run[-1][0]
    span = f"m.{first}" if first == last else f"m.{first}–{last}"
    pitches = {note[1] for note in run}
    if len(pitches) == 1:
        text = f"{direction} on {run[0][1]} in {span} ({avg_cents:+d} cents avg)"
    else:
        text = f"{direction} in {span} ({avg_cents:+d} cents avg over {len(run)} notes)"
    return {
        "direction": direction,
        "measures": [first, last],
        "notes": len(run),
        "avg_cents": avg_cents,
        "pitch": run[0][1] if len(pitches) == 1 else None,
        "text": text,
    }
