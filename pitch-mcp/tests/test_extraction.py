"""The note sequence a singer actually sings (PIT-8): repeats expanded, one voice per part, no
grace notes, sounding pitch for transposing parts (core ``sounding``)."""

from pathlib import Path

import pytest

from pitch_mcp.utils import extract_part_notes

from .score_builder import melody

SCORES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"


def names(score, part="Soprano"):
    return [(n["note_name"], n["measure"]) for n in extract_part_notes(score, part)[1]]


def with_repeat(bars_between: tuple[int, int]) -> str:
    """Three 4/4 bars of whole notes C4 D4 E4 with a repeat around the given bars."""
    score = melody([("C4", 4), ("D4", 4), ("E4", 4)])
    first, last = bars_between
    score = score.replace(
        f'<measure number="{first}">',
        f'<measure number="{first}"><barline location="left"><repeat direction="forward"/></barline>',
    )
    return score.replace(
        f'<measure number="{last}">',
        f'<measure number="{last}">' "<!--end-->",
    ).replace(
        "<!--end-->" + _bar_body(score, last),
        _bar_body(score, last) + '<barline location="right"><repeat direction="backward"/></barline>',
    )


def _bar_body(score: str, number: int) -> str:
    start = score.index(f'<measure number="{number}">') + len(f'<measure number="{number}">')
    return score[start:score.index("</measure>", start)]


class TestRepeats:
    def test_a_repeated_bar_yields_its_notes_twice(self):
        score = with_repeat((1, 2))
        assert names(score) == [("C4", 1), ("D4", 2), ("C4", 1), ("D4", 2), ("E4", 3)]

    def test_the_repeat_is_timed_in_order(self):
        notes = extract_part_notes(with_repeat((1, 2)), "Soprano")[1]
        assert [n["start_sec"] for n in notes] == [0.0, 4.0, 8.0, 12.0, 16.0]

    def test_first_and_second_endings_are_sung_once_each(self):
        score = (SCORES / "satb06_eb_major_44_repeat_endings.musicxml").read_text()
        measures = [m for _, m in names(score)]
        assert len(measures) > 27  # the repeated bars come twice
        starts = [n["start_sec"] for n in extract_part_notes(score, "Soprano")[1]]
        assert starts == sorted(starts)


TWO_VOICES = melody([("C5", 4)], part_name="Women").replace(
    "<duration>48</duration></note>",
    "<duration>48</duration><voice>1</voice></note><backup><duration>48</duration></backup>"
    "<note><pitch><step>E</step><octave>4</octave></pitch><duration>24</duration><voice>2</voice></note>"
    "<note><pitch><step>F</step><octave>4</octave></pitch><duration>24</duration><voice>2</voice></note>",
)


class TestVoices:
    def test_a_two_voice_part_yields_one_singable_line(self):
        assert names(TWO_VOICES, "Women") == [("C5", 1)]

    def test_the_other_voice_can_be_chosen(self):
        notes = extract_part_notes(TWO_VOICES, "Women", voice="2")[1]
        assert [n["note_name"] for n in notes] == ["E4", "F4"]


def test_grace_notes_are_skipped():
    score = melody(["C4", "D4"]).replace(
        "<note><pitch><step>D</step>",
        "<note><grace/><pitch><step>E</step><octave>4</octave></pitch></note><note><pitch><step>D</step>",
    )
    assert names(score) == [("C4", 1), ("D4", 1)]


class TestSoundingPitch:
    def test_the_octave_tenor_yields_sounding_frequencies(self):
        score = (SCORES / "satb08_ab_major_44_transposing_tenor.musicxml").read_text()
        written = extract_part_notes(score.replace("<octave-change>-1</octave-change>", "<octave-change>0</octave-change>"), "Tenor")[1]
        sounding = extract_part_notes(score, "Tenor")[1]
        assert [n["midi"] for n in sounding] == [n["midi"] - 12 for n in written]
        assert sounding[0]["note_name"] == "A-3"
        assert sounding[0]["freq_hz"] == pytest.approx(written[0]["freq_hz"] / 2, rel=1e-3)

    def test_a_built_transposing_part_sounds_an_octave_down(self):
        score = melody(["C4", "D4"], transpose_octaves=-1, part_name="Tenor")
        assert names(score, "Tenor") == [("C3", 1), ("D3", 1)]


class TestRepeatedBarInSummaries:
    """A one-note bar sung twice is two notes in both summaries, though they share measure,
    beat and pitch (synthesized takes, real pYIN and live YIN)."""

    SCORE = with_repeat((1, 1))

    def test_the_sequence_has_the_bar_twice(self):
        assert names(self.SCORE) == [("C4", 1), ("C4", 1), ("D4", 2), ("E4", 3)]

    def test_offline_summary(self, tmp_path):
        from pitch_mcp.engine import analyze_recording

        from . import simulated_singer as singer

        path = tmp_path / "take.wav"
        singer.write_wav(path, singer.render(singer.sung_notes(singer.reference_notes(self.SCORE))))
        result = analyze_recording(str(path), self.SCORE, "Soprano")
        assert [n["status"] for n in result["note_accuracy"]] == ["on_pitch"] * 4
        assert result["accuracy_histogram"]["on_pitch"] == 4

    def test_live_summary(self):
        from pitch_mcp.engine import ScoreSession

        from . import simulated_singer as singer
        from .live_singer import sing, take_notes

        session = ScoreSession(self.SCORE, "Soprano")
        sing(session, singer.render(singer.sung_notes(singer.reference_notes(self.SCORE))))
        assert [(n["expected"], n["status"]) for n in take_notes(session)] == [
            ("C4", "on_pitch"), ("C4", "on_pitch"), ("D4", "on_pitch"), ("E4", "on_pitch")
        ]
