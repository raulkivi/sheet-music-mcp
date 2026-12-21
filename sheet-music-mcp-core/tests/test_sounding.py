"""Sounding pitches of music21 notes, honoring the part's transposition (remediation C5)."""

from __future__ import annotations

import music21

from sheet_music_mcp_core.sounding import sounding_pitches, transposition_at

from .musicxml_fixtures import attributes, note, partwise, rest, single_part


def _parse(text: str):
    return music21.converter.parse(text, format="musicxml")


def _octave_down() -> str:
    return "<transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>-1</octave-change></transpose>"


def _tenor_8vb_score() -> str:
    """A tenor in treble clef 8vb whose part declares it sounds an octave below written."""
    content = attributes(clef=("G", 2, -1)).replace("</attributes>", _octave_down() + "</attributes>")
    return single_part(content + note("C", 4) + note("E", 4, -1))


def _names(pitches) -> list[str]:
    return [pitch.nameWithOctave for pitch in pitches]


def _notes(score):
    return list(score.parts[0].recurse().notes)


class TestSoundingPitches:
    def test_octave_down_tenor_sounds_an_octave_below_written(self):
        score = _parse(_tenor_8vb_score())

        first, second = _notes(score)

        assert _names(sounding_pitches(first)) == ["C3"]
        assert _names(sounding_pitches(second)) == ["E-3"]

    def test_non_transposing_part_is_unchanged(self):
        score = _parse(single_part(attributes(clef=("G", 2)) + note("F", 4, 1)))

        assert _names(sounding_pitches(_notes(score)[0])) == ["F#4"]

    def test_b_flat_instrument_sounds_a_major_second_lower(self):
        score = _parse(single_part(attributes(transpose=(-1, -2)) + note("D", 5)))

        assert _names(sounding_pitches(_notes(score)[0])) == ["C5"]

    def test_chord_gives_every_sounding_pitch_in_order(self):
        score = _parse(single_part(attributes(transpose=(-1, -2)) + note("D", 5) + note("F", 5, chord=True)))

        assert _names(sounding_pitches(_notes(score)[0])) == ["C5", "E-5"]

    def test_rest_has_no_pitches(self):
        score = _parse(single_part(attributes() + rest() + note("C", 4)))
        rests = list(score.parts[0].recurse().getElementsByClass("Rest"))

        assert sounding_pitches(rests[0]) == []

    def test_transposition_change_mid_part_applies_from_its_measure(self):
        score = _parse(
            partwise(
                [
                    (
                        "P1",
                        "Clarinet",
                        None,
                        [
                            attributes(transpose=(-1, -2)) + note("D", 5),
                            attributes(divisions=None, transpose=(-5, -9)) + note("D", 5),
                        ],
                    )
                ]
            )
        )

        first, second = _notes(score)

        assert _names(sounding_pitches(first)) == ["C5"]
        assert _names(sounding_pitches(second)) == ["F4"]

    def test_part_already_at_sounding_pitch_is_not_transposed_again(self):
        score = _parse(single_part(attributes(transpose=(-1, -2)) + note("D", 5))).toSoundingPitch(inPlace=False)

        assert _names(sounding_pitches(_notes(score)[0])) == ["C5"]

    def test_input_is_not_mutated(self):
        score = _parse(_tenor_8vb_score())
        first = _notes(score)[0]

        returned = sounding_pitches(first)
        returned[0].octave = 0

        assert first.pitch.nameWithOctave == "C4"
        assert score.parts[0].atSoundingPitch is False
        assert _names(sounding_pitches(first)) == ["C3"]

    def test_loose_note_is_its_written_pitch(self):
        assert _names(sounding_pitches(music21.note.Note("G4"))) == ["G4"]


class TestTranspositionAt:
    def test_none_for_a_non_transposing_part(self):
        score = _parse(single_part(attributes() + note("C", 4)))

        assert transposition_at(_notes(score)[0]) is None

    def test_interval_written_to_sounding(self):
        score = _parse(_tenor_8vb_score())

        assert transposition_at(_notes(score)[0]).semitones == -12
