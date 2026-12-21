"""CMP-2: notes in missing or extra parts and measures count in the score; nothing compared is said.

The note term of ``similarity_score`` divides the credit of the aligned notes by every note and
rest on either side that was in scope: aligned pairs plus the notes of measures and parts that
only one score has. When nothing at all is in scope, the result carries a warning and scores 0,
never a silent 1.00.
"""

from __future__ import annotations

from pathlib import Path
from xml.etree import ElementTree

import pytest

from comparer_mcp import engine
from comparer_mcp.engine import compare
from .xmlbuild import measure, n, part, score

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
SIMPLE = "satb01_c_major_44.musicxml"


def _text() -> str:
    return (FIXTURES / SIMPLE).read_text(encoding="utf-8")


def _only_parts(text: str, keep: set[str]) -> str:
    root = ElementTree.fromstring(text.encode("utf-8"))
    part_list = root.find("part-list")
    for entry in part_list.findall("score-part"):
        if entry.get("id") not in keep:
            part_list.remove(entry)
    for element in root.findall("part"):
        if element.get("id") not in keep:
            root.remove(element)
    return ElementTree.tostring(root, encoding="unicode")


def _four_bars(*pitches: str) -> str:
    return score(
        part(
            "P1",
            "Soprano",
            *[measure(str(i + 1), n(p, 4.0), key=0 if i == 0 else None, time="4/4" if i == 0 else None)
              for i, p in enumerate(pitches)],
        )
    )


class TestMissingMaterialCounts:
    def test_satb_against_soprano_only_scores_about_a_quarter(self):
        full = _text()
        soprano = _only_parts(full, {"P1"})

        forward = compare(full, soprano)
        backward = compare(soprano, full)

        assert forward.similarity_score == pytest.approx(0.25, abs=0.05)
        assert backward.similarity_score == pytest.approx(forward.similarity_score)

    def test_deleted_measures_count_as_missing_notes(self):
        reference = _four_bars("C4", "D4", "E4", "F4")
        target = score(part("P1", "Soprano", measure("1", n("C4", 4.0), key=0, time="4/4")))

        result = compare(reference, target)

        # One of four bars compared and matched: structure 1/4, notes 1/4.
        assert result.similarity_score == pytest.approx(0.25)
        assert result.part_diffs[0].similarity_score == pytest.approx(0.25)

    def test_nothing_in_common_scores_zero(self):
        # The target part has the reference's bars but not one note or rest in them.
        reference = _four_bars("C4", "D4", "E4", "F4")
        target = score(part("P1", "Soprano"))

        result = compare(reference, target)

        assert result.similarity_score == pytest.approx(0.0)

    def test_identical_scores_still_score_one(self):
        assert compare(_text(), _text()).similarity_score == pytest.approx(1.0)


class TestNothingCompared:
    def test_measure_range_outside_the_score_warns_instead_of_one(self):
        text = _four_bars("C4", "D4", "E4", "F4")

        result = compare(text, text, {"measures": [10, 12]})

        assert result.similarity_score == pytest.approx(0.0)
        assert engine.NOTHING_COMPARED_WARNING in result.warnings
        assert result.summary.total_notes_compared == 0

    def test_warning_is_absent_when_something_was_compared(self):
        text = _four_bars("C4", "D4", "E4", "F4")

        result = compare(text, text, {"measures": [1, 2]})

        assert result.similarity_score == pytest.approx(1.0)
        assert engine.NOTHING_COMPARED_WARNING not in result.warnings
