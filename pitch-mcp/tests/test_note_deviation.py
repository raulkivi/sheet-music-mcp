"""A note's deviation is the median of its stable middle (Coach decision Q3, 2026-12-04).

The onset (a scoop into the note) is skipped and the median of the remaining readings averages
across vibrato. ``summarize`` lists every note with that deviation, so the Coach counts notes,
not detector frames.
"""

import math

from pitch_mcp.aligner import align, stable_median, summarize
from pitch_mcp.engine import ScoreSession
from pitch_mcp.utils import note_name_to_hz

from .test_engine import FOUR_NOTE_MUSICXML
from .test_highlights import frame, note


class TestStableMedian:
    def test_skips_the_onset_scoop(self):
        # Half of a short note scoops up from 60 cents below; the raw median would say -30.
        assert stable_median([-60, -60, -60, -60, 0, 2, -2, 0]) == -1

    def test_averages_across_vibrato(self):
        center = 10
        vibrato = [center + 40 * math.sin(2 * math.pi * i / 12) for i in range(48)]

        assert abs(stable_median(vibrato) - center) <= 3

    def test_keeps_every_reading_of_a_very_short_note(self):
        assert stable_median([-40, 0, 0]) == 0
        assert stable_median([30]) == 30

    def test_nothing_to_measure(self):
        assert stable_median([]) is None


class TestAlignUsesTheStableMiddle:
    def test_a_scooped_note_is_on_pitch(self):
        a4 = {
            "note_name": "A4",
            "freq_hz": 440.0,
            "start_sec": 0.0,
            "end_sec": 0.8,
            "measure": 1,
            "beat": 1.0,
            "midi": 69,
        }
        scoop = 440.0 * 2 ** (-60 / 1200)
        detected = [(i / 10, scoop if i < 4 else 440.0, 0.9) for i in range(8)]

        [result] = align(detected, [a4])

        assert result["status"] == "on_pitch"
        assert abs(result["accuracy_cents"]) <= 1


class TestSummaryNotes:
    def test_offline_results_are_listed_one_per_note(self):
        results = [note(1, 1.0, 4, "A3"), note(2, 1.0, 51, "B3"), note(2, 3.0, None, "B3")]

        assert summarize(results)["notes"] == [
            {"measure": 1, "beat": 1.0, "expected": "A3", "cents": 4, "status": "on_pitch"},
            {"measure": 2, "beat": 1.0, "expected": "B3", "cents": 51, "status": "sharp"},
            {"measure": 2, "beat": 3.0, "expected": "B3", "cents": None, "status": "no_signal"},
        ]

    def test_live_frames_merge_into_notes_with_the_stable_median(self):
        frames = [
            *(frame(2, 1.0, c, "B3") for c in (-60, -60, -60, 30, 32, 34, 30, 32)),
            frame(2, 3.0, 70, "B3"),
        ]

        assert summarize(frames)["notes"] == [
            {"measure": 2, "beat": 1.0, "expected": "B3", "cents": 31, "status": "sharp"},
            {"measure": 2, "beat": 3.0, "expected": "B3", "cents": 70, "status": "sharp"},
        ]

    def test_a_note_with_only_uncertain_frames_has_no_cents(self):
        uncertain = {**frame(3, 1.0, None, "C4"), "status": "uncertain"}

        assert summarize([uncertain])["notes"] == [
            {"measure": 3, "beat": 1.0, "expected": "C4", "cents": None, "status": "uncertain"},
        ]

    def test_existing_keys_are_unchanged(self):
        summary = summarize([note(1, 1.0, 4, "A3")])

        assert set(summary) == {
            "measures_covered",
            "avg_accuracy_cents",
            "accuracy_histogram",
            "highlights",
            "notes",
        }
        assert summary["avg_accuracy_cents"] == 4

    def test_stop_summary_lists_the_notes_sung(self):
        session = ScoreSession(FOUR_NOTE_MUSICXML, "Soprano")
        flat = 2 ** (-40 / 1200)
        for elapsed, name in ((0.1, "C4"), (0.2, "C4"), (0.6, "E4"), (0.7, "E4")):
            session._process_pitch_frame(note_name_to_hz(name) * flat, 0.9, elapsed)

        notes = session.stop()["summary"]["notes"]

        sung = [n for n in notes if n["status"] != "no_signal"]
        assert [(n["expected"], n["status"]) for n in sung] == [("C4", "flat"), ("E4", "flat")]
        assert all(abs(n["cents"] + 40) <= 1 for n in sung)
