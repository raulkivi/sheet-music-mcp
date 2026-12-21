"""Golden path (Q3): the real MIDI export of the shared fixtures, unmocked, in the default run.

FluidSynth cannot run in the default suite, so this covers the deepest layer below it: ``extract_midi``
(music21) on committed scores, with the MIDI notes compared to an expectation computed from the
MusicXML text alone (step, alter, octave, duration, rests). A wrong pitch, a lost note or a shifted
onset fails here. What stays integration (``-m integration``, needs libfluidsynth and a soundfont):
rendering that MIDI to audio, in ``test_audio_content.py`` and ``test_engine.py::TestIntegration``.
"""

from fractions import Fraction
from pathlib import Path
from xml.etree import ElementTree

import pytest

from synth_mcp.engine import extract_midi

from .midi_helpers import melodic_tracks, read_midi

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
# No ties, repeats or transposition: what the score says is what the MIDI must say.
PLAIN = [
    "satb01_c_major_44.musicxml",
    "satb02_g_major_44_dynamics.musicxml",
    "satb03_d_major_34_pickup.musicxml",
    "satb07_a_major_34_accidentals.musicxml",
]
SEMITONES = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def _expected(musicxml: str) -> list[list[tuple[int, Fraction, Fraction]]]:
    """Per part: (MIDI pitch, start in quarters, length in quarters) read straight from the XML."""
    root = ElementTree.fromstring(musicxml.encode("utf-8"))
    parts = []
    for part in root.findall("part"):
        divisions, clock, notes = 1, Fraction(0), []
        for measure in part.findall("measure"):
            for element in measure:
                if element.tag == "attributes" and element.find("divisions") is not None:
                    divisions = int(element.findtext("divisions"))
                elif element.tag == "note":
                    length = Fraction(int(element.findtext("duration")), divisions)
                    pitch = element.find("pitch")
                    if pitch is not None:
                        midi = 12 * (int(pitch.findtext("octave")) + 1) + SEMITONES[pitch.findtext("step")]
                        midi += int(pitch.findtext("alter", "0"))
                        notes.append((midi, clock, length))
                    clock += length
        parts.append(notes)
    return parts


def _heard(midi_bytes: bytes) -> list[list[tuple[int, Fraction, Fraction]]]:
    ticks, tracks = read_midi(midi_bytes)
    heard = []
    for track in melodic_tracks(tracks):
        offs = {(e.value, e.tick) for e in track.of("note_off")}
        notes = []
        for on in sorted(track.of("note_on"), key=lambda e: (e.tick, e.value)):
            end = min(t for p, t in offs if p == on.value and t > on.tick)
            notes.append((on.value, Fraction(on.tick, ticks), Fraction(end - on.tick, ticks)))
        heard.append(notes)
    return heard


@pytest.mark.parametrize("name", PLAIN)
def test_the_midi_has_the_notes_the_score_has(name):
    musicxml = (FIXTURES / name).read_text(encoding="utf-8")

    expected = _expected(musicxml)
    heard = _heard(extract_midi(musicxml, None, 1.0))

    assert len(heard) == len(expected) == 4 and all(expected)
    for part, (want, got) in enumerate(zip(expected, heard)):
        assert got == want, f"part {part + 1} differs"


def test_one_changed_accidental_changes_the_midi_pitch_by_a_semitone():
    plain = (FIXTURES / PLAIN[0]).read_text(encoding="utf-8")
    sharpened = plain.replace("<step>C</step>", "<step>C</step><alter>1</alter>", 1)

    before = _heard(extract_midi(plain, None, 1.0))
    after = _heard(extract_midi(sharpened, None, 1.0))

    changed = [(p, i) for p in range(4) for i, (a, b) in enumerate(zip(before[p], after[p])) if a != b]
    assert len(changed) == 1
    part, index = changed[0]
    assert after[part][index][0] == before[part][index][0] + 1
