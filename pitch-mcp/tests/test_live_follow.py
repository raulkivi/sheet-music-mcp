"""The live tracker follows a synthesized singer (PIT-2, PIT-3, PIT-4 and the live matrix).

Each case renders a harmonic-tone take with numpy at the tracker's rate and plays it into a
``ScoreSession`` through an in-memory source, in microphone-sized chunks: the real YIN, the real
note follower, the real summary. No microphone.
"""

from dataclasses import replace

import numpy as np
import pytest

from pitch_mcp.engine import ScoreSession

from . import simulated_singer as singer
from .live_singer import silence, sing, take_notes
from .score_builder import melody


def session_for(score: str) -> ScoreSession:
    return ScoreSession(score, "Soprano")


def perfect(score: str):
    return singer.sung_notes(singer.reference_notes(score))


def statuses(notes):
    return [(n["expected"], n["status"]) for n in notes]


REPEATS = melody(["C4", "C4", "C4", "C4", "D4", "E4", "C4"], bpm=90)


class TestRepeatedNotes:
    """PIT-2: equal pitches in a row are separate notes, each graded."""

    def test_four_repeated_notes_then_a_return_are_seven_graded_notes(self):
        session = session_for(REPEATS)
        sing(session, singer.render(perfect(REPEATS)))
        notes = take_notes(session)
        assert statuses(notes) == [(p, "on_pitch") for p in ("C4", "C4", "C4", "C4", "D4", "E4", "C4")]
        assert [n["beat"] for n in notes] == [1.0, 2.0, 3.0, 4.0, 1.0, 2.0, 3.0]

    def test_a_wrong_note_after_repeats_is_still_caught(self):
        session = session_for(REPEATS)
        sing(session, singer.render(singer.sharpen(perfect(REPEATS), 5, cents=60)))  # E4 sharp
        notes = take_notes(session)
        assert notes[5]["expected"] == "E4" and notes[5]["status"] == "sharp"
        assert [n["status"] for i, n in enumerate(notes) if i != 5] == ["on_pitch"] * 6

    def test_a_tied_note_is_one_note(self):
        tied = melody(["C4", "D4", "E4"], bpm=90).replace(
            "<note><pitch><step>D</step><octave>4</octave></pitch><duration>12</duration></note>",
            '<note><pitch><step>D</step><octave>4</octave></pitch><duration>12</duration><tie type="start"/></note>'
            '<note><pitch><step>D</step><octave>4</octave></pitch><duration>12</duration><tie type="stop"/></note>',
        )
        session = session_for(tied)
        assert [n["note_name"] for n in session.note_sequence] == ["C4", "D4", "E4"]
        sing(session, singer.render(perfect(tied)))
        assert statuses(take_notes(session)) == [("C4", "on_pitch"), ("D4", "on_pitch"), ("E4", "on_pitch")]


SCALE_24 = melody(
    ["C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5", "B4", "A4", "G4", "F4", "E4", "D4", "C4",
     "D4", "E4", "F4", "G4", "A4", "B4", "C5", "B4", "A4"],
    bpm=120,
)


def scooped(notes, seconds=0.08, cents=150):
    for i in range(len(notes)):
        notes = singer.scoop(notes, i, seconds, cents)
    return notes


class TestLateStart:
    """PIT-3: the clock starts at the first voiced frame, and one blip does not lose the take."""

    def test_a_scale_started_six_seconds_late_with_scoops_is_all_on_pitch(self):
        session = session_for(SCALE_24)
        audio = np.concatenate([silence(6.0), singer.render(scooped(perfect(SCALE_24)))])
        sing(session, audio)
        notes = take_notes(session)
        assert len(notes) == 24
        assert [n["status"] for n in notes] == ["on_pitch"] * 24, statuses(notes)

    def test_a_wrong_note_after_a_late_start_is_still_caught(self):
        session = session_for(SCALE_24)
        sung = singer.sharpen(scooped(perfect(SCALE_24)), 9, cents=-60)  # A4 flat
        sing(session, np.concatenate([silence(6.0), singer.render(sung)]))
        notes = take_notes(session)
        assert notes[9]["status"] == "flat"
        assert [n["status"] for i, n in enumerate(notes) if i != 9] == ["on_pitch"] * 23


SCALE_8 = melody(["C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5"], bpm=120)


class TestWrongNote:
    """PIT-4: a wrong note that equals a later note does not jump the take ahead."""

    def test_g_sung_for_e_is_wrong_and_f_stays_in_the_summary(self):
        session = session_for(SCALE_8)
        sing(session, singer.render(singer.sharpen(perfect(SCALE_8), 2, cents=300)))
        notes = take_notes(session)
        assert [n["expected"] for n in notes] == ["C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5"]
        assert notes[2]["status"] == "sharp" and notes[2]["cents"] == pytest.approx(300, abs=10)
        assert [n["status"] for i, n in enumerate(notes) if i != 2] == ["on_pitch"] * 7

    def test_a_skipped_note_is_no_signal(self):
        session = session_for(SCALE_8)
        sung = perfect(SCALE_8)
        sung = [n for i, n in enumerate(sung) if i != 3]  # F4 not sung: silence in its time
        sing(session, singer.render(sung))
        notes = take_notes(session)
        assert statuses(notes)[3] == ("F4", "no_signal")
        assert [n["status"] for i, n in enumerate(notes) if i != 3] == ["on_pitch"] * 7


TIMINGS = {
    "lead_in": dict(lead_in=1.0),
    "breath": dict(breath_after=3, breath=1.0),
    "80_percent_tempo": dict(tempo=0.8),
    "120_percent_tempo": dict(tempo=1.2),
}


@pytest.mark.parametrize("case", TIMINGS, ids=list(TIMINGS))
def test_live_correct_singing_off_the_written_timing_is_on_pitch(case):
    session = session_for(SCALE_8)
    sing(session, singer.render(singer.retime(perfect(SCALE_8), **TIMINGS[case])))
    notes = take_notes(session)
    assert statuses(notes) == [(n, "on_pitch") for n in ["C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5"]]


@pytest.mark.parametrize("case", TIMINGS, ids=list(TIMINGS))
def test_live_wrong_note_off_the_written_timing_is_caught(case):
    session = session_for(SCALE_8)
    sung = singer.retime(singer.sharpen(perfect(SCALE_8), 5, cents=60), **TIMINGS[case])
    sing(session, singer.render(sung))
    notes = take_notes(session)
    assert notes[5]["status"] == "sharp"
    assert [n["status"] for i, n in enumerate(notes) if i != 5] == ["on_pitch"] * 7


class TestRestart:
    """PIT-6: a restarted take starts from nothing."""

    def test_a_restart_clears_the_previous_take(self):
        session = session_for(SCALE_8)
        first = sing(session, singer.render(perfect(SCALE_8)[:4]))
        assert session.get_position()["expected_note"] == "F4"

        second = sing(session, np.zeros(0))
        position = session.get_position()
        assert (position["expected_note"], position["status"], position["sung_pitch_hz"]) == ("C4", "no_signal", None)
        assert first.sink is None  # the first source was closed before the second started

        second.play(singer.render(perfect(SCALE_8)[:2]))
        notes = take_notes(session)
        assert statuses(notes)[:3] == [("C4", "on_pitch"), ("D4", "on_pitch"), ("E4", "no_signal")]


class TestLiveSummaryCountsNotes:
    """P3: the live summary counts notes, as analyze_recording does, and lists unsung notes."""

    def test_a_take_stopped_after_three_notes_lists_the_other_five_as_no_signal(self):
        session = session_for(SCALE_8)
        sing(session, singer.render(perfect(SCALE_8)[:3]))
        summary = session.stop()["summary"]
        assert [n["expected"] for n in summary["notes"]] == ["C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5"]
        assert [n["status"] for n in summary["notes"]] == ["on_pitch"] * 3 + ["no_signal"] * 5
        assert summary["accuracy_histogram"] == {"on_pitch": 3, "sharp": 0, "flat": 0, "uncertain": 0, "no_signal": 5}

    def test_the_histogram_counts_one_per_note_not_one_per_frame(self):
        session = session_for(SCALE_8)
        sing(session, singer.render(singer.sharpen(perfect(SCALE_8), 2, cents=60)))
        summary = session.stop()["summary"]
        assert summary["accuracy_histogram"] == {"on_pitch": 7, "sharp": 1, "flat": 0, "uncertain": 0, "no_signal": 0}

    def test_a_take_with_no_singing_lists_every_note_as_no_signal(self):
        session = session_for(SCALE_8)
        sing(session, silence(1.0))
        summary = session.stop()["summary"]
        assert summary["accuracy_histogram"]["no_signal"] == 8
        assert summary["avg_accuracy_cents"] is None and summary["highlights"] == []
