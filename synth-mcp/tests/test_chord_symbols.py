"""SYN-11: chord symbols (MusicXML <harmony>) are not played."""

from synth_mcp.engine import extract_midi

from .midi_helpers import melodic_tracks, read_midi
from .score_builder import Part, Score, note

HARMONY = "<harmony><root><root-step>C</root-step></root><kind>major</kind></harmony>"
HARMONY_G7 = "<harmony><root><root-step>G</root-step></root><kind>dominant</kind></harmony>"


def _notes(text, **practice):
    _, tracks = read_midi(extract_midi(text, None, 1.0, **practice))
    return [(e.value) for t in melodic_tracks(tracks) for e in t.of("note_on")]


def test_only_the_melody_is_exported():
    text = Score([Part("P1", "Soprano", [HARMONY + note("E4"), HARMONY_G7 + note("D4")])]).xml()
    assert _notes(text) == [64, 62]


def test_chord_symbols_are_dropped_with_practice_options_too():
    text = Score([Part("P1", "Soprano", [HARMONY + note("E4"), HARMONY_G7 + note("D4")])]).xml()
    assert _notes(text, repeat=2, timbre="piano") == [64, 62, 64, 62]
