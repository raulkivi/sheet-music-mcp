"""score_digest and diff_digests: content comparison for round-trip tests."""

import json

import pytest

pytest.importorskip("music21")

from music21 import chord, meter, note, stream, tie  # noqa: E402

from sheet_music_mcp_core.testing import ScoreDigestMismatch, assert_same_content, diff_digests, score_digest  # noqa: E402


def build_score(pitches=("C4", "D4", "E4", "F4"), *, second_bar=("G4", "A4", "B4", "C5"), name="Soprano"):
    part = stream.Part(id="P1")
    part.partName = name
    for number, names in enumerate((pitches, second_bar), start=1):
        measure = stream.Measure(number=number)
        if number == 1:
            measure.append(meter.TimeSignature("4/4"))
        for pitch_name in names:
            measure.append(note.Note(pitch_name, quarterLength=1))
        part.append(measure)
    score = stream.Score()
    score.insert(0, part)
    return score


def test_identical_scores_give_equal_digests():
    assert score_digest(build_score()) == score_digest(build_score())
    assert diff_digests(score_digest(build_score()), score_digest(build_score())) == []


def test_digest_is_json_serializable_and_counts_parts_and_bars():
    digest = score_digest(build_score())
    assert json.loads(json.dumps(digest)) == digest
    assert digest["part_count"] == 1
    assert digest["parts"][0]["bar_count"] == 2


def test_changed_accidental_names_part_and_measure():
    expected = score_digest(build_score())
    actual = score_digest(build_score(pitches=("C4", "D4", "E4", "F#4")))
    assert expected != actual
    differences = diff_digests(expected, actual)
    assert len(differences) == 1
    assert "Soprano" in differences[0]
    assert "measure 1" in differences[0]
    assert "event 4" in differences[0]
    assert "F4" in differences[0] and "F#4" in differences[0]


def test_changed_duration_is_detected():
    other = build_score()
    other.parts[0].getElementsByClass("Measure")[0].notes[0].quarterLength = 2
    differences = diff_digests(score_digest(build_score()), score_digest(other))
    assert differences and "measure 1" in differences[0]


def test_removed_tie_is_detected():
    tied, plain = build_score(), build_score()
    tied.parts[0].getElementsByClass("Measure")[0].notes[3].tie = tie.Tie("start")
    differences = diff_digests(score_digest(tied), score_digest(plain))
    assert differences and "tie" in differences[0]


def test_dropped_measure_is_detected():
    short = build_score()
    part = short.parts[0]
    part.remove(part.getElementsByClass("Measure")[1])
    differences = diff_digests(score_digest(build_score()), score_digest(short))
    assert any("bar count" in d for d in differences)
    assert any("measure 2" in d for d in differences)


def test_renumbered_measures_are_detected():
    other = build_score()
    for measure in other.parts[0].getElementsByClass("Measure"):
        measure.number += 1
    differences = diff_digests(score_digest(build_score()), score_digest(other))
    assert differences and "measure" in differences[0]


def test_enharmonic_respelling_detected_by_default_and_ignorable():
    sharp = build_score(pitches=("C4", "D4", "E4", "F#4"))
    flat = build_score(pitches=("C4", "D4", "E4", "G-4"))
    assert score_digest(sharp) != score_digest(flat)
    assert diff_digests(score_digest(sharp), score_digest(flat))
    assert score_digest(sharp, enharmonic=True) == score_digest(flat, enharmonic=True)


def test_part_names_compared_by_default_and_ignorable():
    a, b = build_score(name="Soprano"), build_score(name="S")
    assert score_digest(a) != score_digest(b)
    assert score_digest(a, ignore_part_names=True) == score_digest(b, ignore_part_names=True)


def test_chords_rests_and_voices_are_recorded():
    part = stream.Part(id="P1")
    measure = stream.Measure(number=1)
    measure.append(chord.Chord(["C4", "E-4", "G4"], quarterLength=2))
    measure.append(note.Rest(quarterLength=2))
    part.append(measure)
    score = stream.Score()
    score.insert(0, part)
    events = score_digest(score)["parts"][0]["measures"][0]["events"]
    assert events[0]["pitches"] == ["C4", "E-4", "G4"]
    assert events[0]["duration"] == 2.0
    assert events[1]["kind"] == "rest" and events[1]["pitches"] == []
    assert events[0]["voice"] == events[1]["voice"]


def test_assert_same_content_raises_with_readable_message():
    assert_same_content(build_score(), build_score())
    with pytest.raises(ScoreDigestMismatch, match="measure 1"):
        assert_same_content(build_score(), build_score(pitches=("C4", "D4", "E4", "F#4")))


def test_only_first_differences_are_reported():
    other = build_score(pitches=("D4", "E4", "F4", "G4"), second_bar=("A4", "B4", "C5", "D5"))
    assert len(diff_digests(score_digest(build_score()), score_digest(other), limit=3)) == 3


def test_digest_stable_across_musicxml_round_trip(tmp_path):
    score = build_score(pitches=("C4", "D4", "E4", "F#4"))
    score.parts[0].getElementsByClass("Measure")[0].notes[3].tie = tie.Tie("start")
    second = score.parts[0].getElementsByClass("Measure")[1].notes[0]
    second.pitch.accidental = None
    second.pitch.name = "F#"
    second.tie = tie.Tie("stop")
    path = score.write("musicxml", fp=str(tmp_path / "roundtrip.musicxml"))
    assert score_digest(path, ignore_part_names=True) == score_digest(score, ignore_part_names=True)
    assert score_digest(str(path), ignore_part_names=True)["part_count"] == 1
