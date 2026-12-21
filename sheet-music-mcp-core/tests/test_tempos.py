"""Tempo maps in quarter notes per minute, honoring the beat unit (remediation C5)."""

from __future__ import annotations

import music21
import pytest

from sheet_music_mcp_core.tempos import DEFAULT_QUARTER_BPM, tempo_map

from .musicxml_fixtures import attributes, metronome, note, partwise, single_part, tempo


def _parse(text: str):
    return music21.converter.parse(text, format="musicxml")


def _one_bar(direction: str, time: str = "4/4") -> str:
    return single_part(attributes(time=time) + direction + note("C", 4, duration=8))


class TestBeatUnit:
    @pytest.mark.parametrize(
        ("direction", "time", "expected"),
        [
            (metronome("quarter", 60, dots=1), "6/8", 90.0),
            (metronome("half", 60), "2/2", 120.0),
            (metronome("quarter", 72), "4/4", 72.0),
            (metronome("eighth", 120), "3/8", 60.0),
        ],
    )
    def test_metronome_mark_in_quarter_notes_per_minute(self, direction, time, expected):
        assert tempo_map(_parse(_one_bar(direction, time))) == [(0.0, expected)]

    def test_sound_tempo_is_already_in_quarter_notes(self):
        assert tempo_map(_parse(_one_bar(tempo(84)))) == [(0.0, 84.0)]


class TestDefaults:
    def test_no_tempo_mark_is_120_from_the_start(self):
        assert DEFAULT_QUARTER_BPM == 120.0
        assert tempo_map(_parse(single_part(attributes() + note("C", 4)))) == [(0.0, 120.0)]

    def test_first_mark_in_measure_3_keeps_120_until_it(self):
        measure = note("C", 4, duration=8)
        score = partwise(
            [("P1", "Voice", None, [attributes(time="4/4") + measure, measure, metronome("half", 50) + measure])]
        )

        assert tempo_map(_parse(score)) == [(0.0, 120.0), (8.0, 100.0)]

    def test_text_only_mark_keeps_the_tempo_in_force(self):
        stream = music21.stream.Part()
        stream.insert(0, music21.tempo.MetronomeMark(number=80))
        stream.insert(4, music21.tempo.MetronomeMark("Allegro"))
        stream.insert(0, music21.note.Note("C4", quarterLength=8))

        assert tempo_map(stream) == [(0.0, 80.0)]


class TestChanges:
    def test_several_changes_in_offset_order(self):
        measure = note("C", 4, duration=8)
        score = partwise(
            [
                (
                    "P1",
                    "Voice",
                    None,
                    [
                        attributes(time="4/4") + metronome("quarter", 60) + measure,
                        metronome("quarter", 90, dots=1) + measure,
                        metronome("quarter", 60) + measure,
                    ],
                )
            ]
        )

        assert tempo_map(_parse(score)) == [(0.0, 60.0), (4.0, 135.0), (8.0, 60.0)]

    def test_marks_repeated_in_every_part_count_once(self):
        measure = note("C", 4, duration=8)
        parts = [
            (part_id, name, None, [attributes(time="4/4") + measure, metronome("half", 40) + measure])
            for part_id, name in (("P1", "Soprano"), ("P2", "Alto"))
        ]

        assert tempo_map(_parse(partwise(parts))) == [(0.0, 120.0), (4.0, 80.0)]

    def test_unchanged_tempo_is_not_repeated(self):
        measure = note("C", 4, duration=8)
        bars = [attributes(time="4/4") + metronome("quarter", 72) + measure, metronome("quarter", 72) + measure]
        score = partwise([("P1", "Voice", None, bars)])

        assert tempo_map(_parse(score)) == [(0.0, 72.0)]

    def test_part_alone_gives_the_same_map(self):
        score = _parse(_one_bar(metronome("quarter", 60, dots=1), "6/8"))

        assert tempo_map(score.parts[0]) == [(0.0, 90.0)]
