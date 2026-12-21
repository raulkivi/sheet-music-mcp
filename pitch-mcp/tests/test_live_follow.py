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
