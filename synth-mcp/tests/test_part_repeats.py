"""SYN-10: repeats written in one part only must not make the parts drift apart."""

import pytest
from sheet_music_mcp_core.errors import ProcessingError

from synth_mcp.engine import extract_midi

from .midi_helpers import melodic_tracks, read_midi
from .score_builder import Part, Score, note
from .test_measure_cuts import BACKWARD, FORWARD


def _score(alto_repeats: bool) -> str:
    """|: bar 2, bar 3 :| written in the soprano; in the alto only when ``alto_repeats``."""
    soprano = Part("P1", "Soprano", [note("C5"), FORWARD + note("D5"), note("E5") + BACKWARD, note("F5")])
    alto_bars = [note("A4"), note("B4"), note("C5"), note("D5")]
    if alto_repeats:
        alto_bars = [alto_bars[0], FORWARD + alto_bars[1], alto_bars[2] + BACKWARD, alto_bars[3]]
    return Score([soprano, Part("P2", "Alto", alto_bars)]).xml()


def _onsets(text, parts=None, **practice):
    """{track name: [(quarter, pitch), ...]}"""
    tpq, tracks = read_midi(extract_midi(text, parts, 1.0, **practice))
    return {t.name: [(e.tick / tpq, e.value) for e in t.of("note_on")] for t in melodic_tracks(tracks)}


SOPRANO_PLAYED = [(0.0, 72), (4.0, 74), (8.0, 76), (12.0, 74), (16.0, 76), (20.0, 77)]
ALTO_PLAYED = [(0.0, 69), (4.0, 71), (8.0, 72), (12.0, 71), (16.0, 72), (20.0, 74)]


def test_repeats_in_every_part_play_together():
    assert _onsets(_score(True)) == {"Soprano": SOPRANO_PLAYED, "Alto": ALTO_PLAYED}


def test_repeat_written_in_the_top_part_only_is_played_by_every_part():
    assert _onsets(_score(False)) == {"Soprano": SOPRANO_PLAYED, "Alto": ALTO_PLAYED}


def test_a_part_alone_plays_the_score_repeat():
    assert _onsets(_score(False), ["A"]) == {"Alto": ALTO_PLAYED}


@pytest.mark.parametrize("practice", [{"metronome": True}, {"repeat": 2}, {"count_in_bars": 1}])
def test_with_practice_steps(practice):
    played = _onsets(_score(False), **practice)
    assert len(played["Soprano"]) == len(played["Alto"])
    assert [t for t, _ in played["Soprano"]] == [t for t, _ in played["Alto"]]


def test_jump_written_in_one_part_only_is_an_error():
    dc = '<direction><direction-type><words>D.C.</words></direction-type><sound dacapo="yes"/></direction>'
    soprano = Part("P1", "Soprano", [note("C5"), note("D5") + dc])
    alto = Part("P2", "Alto", [note("A4"), note("B4")])
    with pytest.raises(ProcessingError) as excinfo:
        extract_midi(Score([soprano, alto]).xml(), None, 1.0)
    assert excinfo.value.error_code == "INVALID_INPUT"
    assert excinfo.value.hint
