"""SYN-2: a `measures` cut plays the cut bars once, in written order, even across repeats."""

import pytest

from synth_mcp.engine import extract_midi

from .midi_helpers import melodic_tracks, read_midi
from .score_builder import Part, Score, note

FORWARD = '<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>'
BACKWARD = '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>'


def _ending(number: str, kind: str, location: str) -> str:
    return f'<barline location="{location}"><ending number="{number}" type="{kind}"/></barline>'


def repeated_score() -> str:
    """Bar 1 (C4), a repeat of bars 2 (D4) and 3 (E4), bar 4 (F4); whole notes."""
    return Score([Part("P1", "Soprano", [
        note("C4"), FORWARD + note("D4"), note("E4") + BACKWARD, note("F4"),
    ])]).xml()


def volta_score() -> str:
    """Bar 1 (C4) |: bar 2 (D4), first ending bar 3 (E4) :|, second ending bar 4 (G4), bar 5 (A4)."""
    first = _ending("1", "start", "left") + note("E4") + (
        '<barline location="right"><bar-style>light-heavy</bar-style>'
        '<ending number="1" type="stop"/><repeat direction="backward"/></barline>'
    )
    second = _ending("2", "start", "left") + note("G4") + _ending("2", "discontinue", "right")
    return Score([Part("P1", "Soprano", [note("C4"), FORWARD + note("D4"), first, second, note("A4")])]).xml()


def jump_score() -> str:
    """Bar 1 (C4), bar 2 (D4) with "D.C. al Fine" after a Fine in bar 1."""
    fine = '<direction><direction-type><words>Fine</words></direction-type><sound fine="yes"/></direction>'
    dc = '<direction><direction-type><words>D.C. al Fine</words></direction-type><sound dacapo="yes"/></direction>'
    return Score([Part("P1", "Soprano", [note("C4") + fine, note("D4") + dc, note("E4")])]).xml()


def _played(text, **practice):
    """(pitches in onset order, quarter length from the first note-on to the last note-off)."""
    tpq, tracks = read_midi(extract_midi(text, None, 1.0, **practice))
    (track,) = melodic_tracks(tracks)
    onsets = track.of("note_on")
    end = max(e.tick for e in track.of("note_off"))
    return [e.value for e in sorted(onsets, key=lambda e: e.tick)], (end - onsets[0].tick) / tpq


class TestRepeatSplitByCut:
    def test_cut_ending_inside_repeat_plays_two_bars(self):
        assert _played(repeated_score(), measures=[1, 2]) == ([60, 62], 8.0)

    def test_cut_starting_inside_repeat_plays_each_bar_once(self):
        assert _played(repeated_score(), measures=[3, 4]) == ([64, 65], 8.0)

    def test_cut_around_the_repeat_plays_written_order_once(self):
        assert _played(repeated_score(), measures=[2, 3]) == ([62, 64], 8.0)

    def test_whole_score_still_plays_the_repeat(self):
        assert _played(repeated_score()) == ([60, 62, 64, 62, 64, 65], 24.0)

    @pytest.mark.parametrize("practice", [{"repeat": 2}, {"count_in_bars": 1}, {"metronome": True}])
    def test_cut_with_practice_steps(self, practice):
        pitches, _ = _played(repeated_score(), measures=[3, 4], **practice)
        assert pitches == [64, 65] * practice.get("repeat", 1)


class TestVoltasInCut:
    def test_cut_plays_both_endings_in_written_order(self):
        assert _played(volta_score(), measures=[2, 4]) == ([62, 64, 67], 12.0)

    def test_cut_from_the_second_ending(self):
        assert _played(volta_score(), measures=[4, 5]) == ([67, 69], 8.0)


class TestJumpsInCut:
    def test_da_capo_inside_cut_is_not_followed(self):
        assert _played(jump_score(), measures=[1, 2]) == ([60, 62], 8.0)


class TestSharedFixtures:
    """satb06 / satb11: |: bars 1 to 3, first ending bar 4 :| second ending bar 5, bars 6 to 12."""

    @staticmethod
    def _quarters(name, **practice):
        from pathlib import Path

        text = (Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores" / name).read_text()
        tpq, tracks = read_midi(extract_midi(text, None, 1.0, **practice))
        notes = [e for t in melodic_tracks(tracks) for e in t.of("note_on")]
        end = max(e.tick for t in melodic_tracks(tracks) for e in t.of("note_off"))
        return (end - min(e.tick for e in notes)) / tpq

    def test_satb06_whole_score_plays_the_repeat_with_its_endings(self):
        # 1-4, 1-3, 5-12: 15 bars of 4/4
        assert self._quarters("satb06_eb_major_44_repeat_endings.musicxml") == 60.0

    def test_satb06_cut_through_the_endings_plays_three_bars(self):
        assert self._quarters("satb06_eb_major_44_repeat_endings.musicxml", measures=[3, 5]) == 12.0

    def test_satb11_cut_from_the_pickup_into_the_repeat(self):
        # 6/8 pickup of a dotted quarter (bar 0), then bars 1 and 2 once: 1.5 + 2 * 3 quarters
        assert self._quarters("satb11_e_minor_68_pickup_repeat.musicxml", measures=[0, 2]) == 7.5
