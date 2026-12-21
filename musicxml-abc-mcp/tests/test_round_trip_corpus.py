"""MusicXML -> ABC -> MusicXML over the shared SATB corpus (tests/fixtures/scores/ at the repo root).

Pure Python (music21), so it runs in the default suite. Every score must come back with the same
part names, bars, bar numbers, pitches (spelled), durations, ties and voices. What ABC cannot carry is
named in ``warnings`` instead (tests below and in test_abc_fidelity.py).
"""

from __future__ import annotations

from pathlib import Path

import music21
import pytest
from sheet_music_mcp_core.testing import assert_same_content

from musicxml_abc_mcp.engine import abc_to_musicxml, musicxml_to_abc

from .staff_setup import staff_setup

CORPUS = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
SCORES = sorted(CORPUS.glob("*.musicxml"))


def _parse(text: str):
    return music21.converter.parseData(text, format="musicxml")


def test_corpus_is_present():
    assert len(SCORES) == 12


@pytest.mark.parametrize("path", SCORES, ids=lambda path: path.stem)
def test_round_trip_keeps_the_music(path):
    original = path.read_text(encoding="utf-8")
    abc = musicxml_to_abc(original)["abc"]
    back = abc_to_musicxml(abc)["musicxml"]
    assert_same_content(_parse(original), _parse(back))
    # The digest compares notes only: clefs and transpositions are compared here.
    assert staff_setup(back) == staff_setup(original)



@pytest.mark.parametrize("path", SCORES, ids=lambda path: path.stem)
def test_round_trip_is_stable(path):
    """A second round trip writes the same ABC as the first (title and part names included)."""
    first = musicxml_to_abc(path.read_text(encoding="utf-8"))["abc"]
    second = musicxml_to_abc(abc_to_musicxml(first)["musicxml"])["abc"]
    assert second == first
