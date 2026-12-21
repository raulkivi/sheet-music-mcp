"""SYN-1: transposing parts sound at their sounding pitch (core ``sounding``), at MIDI level."""

from pathlib import Path

from synth_mcp.clip import starting_pitches
from synth_mcp.engine import extract_midi

from .midi_helpers import melodic_tracks, read_midi
from .score_builder import Part, Score, midi_number, note, transpose

SCORES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
SATB08 = (SCORES / "satb08_ab_major_44_transposing_tenor.musicxml").read_text(encoding="utf-8")


def _pitches(text, parts=None, **practice):
    _, tracks = read_midi(extract_midi(text, parts, 1.0, **practice))
    return {t.name: [e.value for e in t.of("note_on")] for t in melodic_tracks(tracks)}


def test_major_second_down_sounds_a_tone_lower():
    clarinet = Part("P1", "Clarinet", [note("D4"), note("E4")], extra=transpose(-1, -2))
    assert _pitches(Score([clarinet]).xml()) == {"Clarinet": [60, 62]}


def test_octave_tenor_sounds_an_octave_lower():
    tenor = Part("P1", "Tenor", [note("C4"), note("G4")], extra=transpose(0, 0, -1))
    assert _pitches(Score([tenor]).xml()) == {"Tenor": [48, 55]}


def test_chords_are_transposed_too():
    chord = note("C4") + note("E4", chord=True)
    tenor = Part("P1", "Tenor", [chord], extra=transpose(0, 0, -1))
    assert sorted(_pitches(Score([tenor]).xml())["Tenor"]) == [48, 52]


def test_untransposed_parts_keep_their_pitch():
    soprano = Part("P1", "Soprano", [note("D5")])
    assert _pitches(Score([soprano]).xml()) == {"Soprano": [midi_number("D5")]}


class TestSatb08:
    """The fixture's tenor is written in treble clef with octave-change -1."""

    def test_tenor_alone_matches_starting_pitches(self):
        first = {e["label"]: e["midi"] for e in starting_pitches(SATB08, None)}
        assert _pitches(SATB08, ["T"])["Tenor"][0] == first["T"] == 56

    def test_every_tenor_note_is_an_octave_below_written(self):
        import music21

        score = music21.converter.parseData(SATB08, format="musicxml")
        tenor = score.parts[2]
        written = [p.midi for n in tenor.recurse().notes for p in n.pitches if not _tied_on(n)]
        assert _pitches(SATB08, ["T"])["Tenor"] == [m - 12 for m in written]

    def test_every_part_starts_where_starting_pitches_says(self):
        first = [e["midi"] for e in starting_pitches(SATB08, None)]
        played = _pitches(SATB08)
        assert [played[name][0] for name in ("Soprano", "Alto", "Tenor", "Bass")] == first

    def test_transposition_survives_practice_options(self):
        tenor = _pitches(SATB08, ["T"], measures=[2, 3], repeat=2, count_in_bars=1, timbre="piano")
        assert max(tenor["Tenor"]) < 68  # written Ab4 = 68 would be an octave too high


def _tied_on(n) -> bool:
    return n.tie is not None and n.tie.type in ("stop", "continue")
