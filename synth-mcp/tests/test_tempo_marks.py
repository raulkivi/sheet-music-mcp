"""SYN-3 and SYN-4: the tempo the MIDI plays, from the first beat, for every part selection."""

import pytest

from synth_mcp.engine import extract_midi

from .midi_helpers import click_events, read_midi, tempos
from .score_builder import Part, Score, note, tempo


def _tempos(text, parts=None, tempo_factor=1.0, **practice):
    """[(quarter offset, quarter BPM)] of the MIDI's tempo events."""
    tpq, tracks = read_midi(extract_midi(text, parts, tempo_factor, **practice))
    return [(tick / tpq, bpm) for tick, bpm in tempos(tracks)]


def late_mark_score() -> str:
    """One part, 3 bars of 4/4; no tempo in bar 1, quarter = 80 from bar 2."""
    return Score([Part("P1", "Soprano", [note("C4"), tempo(80) + note("D4"), note("E4")])]).xml()


class TestFactorBeforeTheFirstMark:
    """SYN-3: the bars before the first mark play at 120 x factor, not MIDI's unscaled 120."""

    def test_factor_two(self):
        assert _tempos(late_mark_score(), tempo_factor=2.0) == [(0.0, 240.0), (4.0, 160.0)]

    def test_factor_half(self):
        assert _tempos(late_mark_score(), tempo_factor=0.5) == [(0.0, 60.0), (4.0, 40.0)]

    def test_factor_one_is_unchanged(self):
        # Without scaling, MIDI's own default (120) already applies before the first mark.
        assert dict(_tempos(late_mark_score()))[4.0] == 80.0
        assert dict(_tempos(late_mark_score())).get(0.0, 120.0) == 120.0

    def test_count_in_runs_at_the_scaled_tempo(self):
        tpq, tracks = read_midi(extract_midi(late_mark_score(), None, 2.0, count_in_bars=1))
        changes = tempos(tracks)
        assert changes[0] == (0, 240.0)
        clicks = [e.tick / tpq for e in click_events(tracks)]
        assert clicks == [0.0, 1.0, 2.0, 3.0]

    def test_second_pass_starts_at_the_opening_tempo_again(self):
        changes = _tempos(late_mark_score(), repeat=2)
        assert (12.0, 120.0) in changes and (16.0, 80.0) in changes

    def test_written_repeat_back_to_the_start_restores_the_opening_tempo(self):
        backward = '<barline location="right"><repeat direction="backward"/></barline>'
        text = Score([Part("P1", "Soprano", [note("C4"), tempo(80) + note("D4") + backward])]).xml()
        assert _tempos(text, tempo_factor=2.0) == [(0.0, 240.0), (4.0, 160.0), (8.0, 240.0), (12.0, 160.0)]


def split_marks_score() -> str:
    """Soprano: 90 at bar 1 and 100 at bar 4; Alto: 60 at bar 3. Four bars of 4/4."""
    soprano = Part("P1", "Soprano", [tempo(90) + note("C5"), note("D5"), note("E5"), tempo(100) + note("F5")])
    alto = Part("P2", "Alto", [note("A4"), note("B4"), tempo(60) + note("C5"), note("D5")])
    return Score([soprano, alto]).xml()


class TestMarksFromOtherParts:
    """SYN-4: a selection plays every tempo change of the score, wherever it is written."""

    def test_alto_alone_keeps_the_opening_tempo(self):
        assert _tempos(split_marks_score(), ["A"]) == [(0.0, 90.0), (8.0, 60.0), (12.0, 100.0)]

    def test_soprano_alone_gets_the_alto_change(self):
        assert _tempos(split_marks_score(), ["S"]) == [(0.0, 90.0), (8.0, 60.0), (12.0, 100.0)]

    def test_both_parts_play_every_change_in_order(self):
        assert _tempos(split_marks_score()) == [(0.0, 90.0), (8.0, 60.0), (12.0, 100.0)]

    def test_factor_scales_every_carried_mark(self):
        assert _tempos(split_marks_score(), ["A"], tempo_factor=0.5) == [(0.0, 45.0), (4.0 * 2, 30.0), (12.0, 50.0)]

    @pytest.mark.parametrize("parts", [["S"], ["A"], None])
    def test_cut_keeps_the_tempo_in_force(self, parts):
        assert _tempos(split_marks_score(), parts, measures=[3, 4]) == [(0.0, 60.0), (4.0, 100.0)]
