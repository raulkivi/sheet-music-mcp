"""Clefs and transpositions of a MusicXML score, per part, for round-trip tests.

The shared content digest (``sheet_music_mcp_core.testing``) compares notes, not how a part is
written; this helper lists what it leaves out: every clef and every ``<transpose>`` of each part,
with the index of the measure it is in.
"""

from __future__ import annotations

from xml.etree import ElementTree as ET


def _int(element, tag: str, default: int = 0) -> int:
    text = element.findtext(tag)
    return int(text.strip()) if text and text.strip() else default


def staff_setup(musicxml: str) -> list[dict]:
    """Per part, in score order: ``clefs`` [(measure, staff, sign, line, octave change)] and
    ``transpose`` [(measure, diatonic, chromatic, octave change)]."""
    root = ET.fromstring(musicxml.encode("utf-8"))
    parts = []
    for part in root.findall("part"):
        clefs, transposes = [], []
        for index, measure in enumerate(part.findall("measure")):
            for found in measure.iter("clef"):
                clefs.append(
                    (
                        index,
                        found.get("number", "1"),
                        (found.findtext("sign") or "").strip(),
                        _int(found, "line"),
                        _int(found, "clef-octave-change"),
                    )
                )
            for found in measure.iter("transpose"):
                transposes.append(
                    (index, _int(found, "diatonic"), _int(found, "chromatic"), _int(found, "octave-change"))
                )
        parts.append({"clefs": clefs, "transpose": transposes})
    return parts
