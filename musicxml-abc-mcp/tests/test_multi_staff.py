"""Part IDs of a multi-staff part are the same for every tool (ABC-15).

musicxml_to_abc names each staff of a multi-staff part (``P2-Staff1``, ``P2-Staff2``) and
apply_abc_edit names the score part (``P2``); each tool accepts the other's IDs.
"""

from __future__ import annotations

from xml.etree import ElementTree as ET

import pytest

from musicxml_abc_mcp.abc_edit import apply_abc_edit
from musicxml_abc_mcp.engine import musicxml_to_abc


def _note(step, octave, staff, kind="whole", duration=4, voice=None):
    voice = voice or ("1" if staff == 1 else "5")
    return (
        f"<note><pitch><step>{step}</step><octave>{octave}</octave></pitch><duration>{duration}</duration>"
        f"<voice>{voice}</voice><type>{kind}</type><staff>{staff}</staff></note>"
    )


def _piano_bar(number, right, left, attributes=""):
    return (
        f'<measure number="{number}">{attributes}{_note(*right, 1)}'
        f"<backup><duration>4</duration></backup>{_note(*left, 2)}</measure>"
    )


PIANO_ATTRIBUTES = (
    "<attributes><divisions>1</divisions><key><fifths>0</fifths></key>"
    "<time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves>"
    '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>'
    "</attributes>"
)
SOPRANO_ATTRIBUTES = (
    "<attributes><divisions>1</divisions><key><fifths>0</fifths></key>"
    "<time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>"
)

SCORE = (
    '<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0">\n'
    "  <part-list>\n"
    '    <score-part id="P1"><part-name>Soprano</part-name></score-part>\n'
    '    <score-part id="P2"><part-name>Piano</part-name></score-part>\n'
    "  </part-list>\n"
    '  <part id="P1">\n'
    f'    <measure number="1">{SOPRANO_ATTRIBUTES}<note><pitch><step>E</step><octave>5</octave></pitch><duration>4</duration><type>whole</type></note></measure>\n'
    '    <measure number="2"><note><pitch><step>D</step><octave>5</octave></pitch><duration>4</duration><type>whole</type></note></measure>\n'
    "  </part>\n"
    '  <part id="P2">\n'
    f"    {_piano_bar(1, ('C', 5), ('C', 3), PIANO_ATTRIBUTES)}\n"
    f"    {_piano_bar(2, ('B', 4), ('G', 2))}\n"
    "  </part>\n</score-partwise>\n"
)


def _staff_notes(score: str, part: str, number: str, staff: str) -> list[str]:
    measure = ET.fromstring(score.encode()).find(f"part[@id='{part}']/measure[@number='{number}']")
    return [
        n.findtext("pitch/step") + n.findtext("pitch/octave")
        for n in measure.findall("note")
        if (n.findtext("staff") or "1") == staff
    ]


def test_export_names_each_staff():
    assert musicxml_to_abc(SCORE)["parts_included"] == ["P1", "P2-Staff1", "P2-Staff2"]


def test_export_accepts_the_score_part_id_of_a_multi_staff_part():
    assert musicxml_to_abc(SCORE, "P2")["parts_included"] == ["P2-Staff1", "P2-Staff2"]


@pytest.mark.parametrize("staff_id", ["P2-Staff1", "P2-Staff2"])
def test_edit_accepts_every_id_the_export_returns(staff_id):
    abc = musicxml_to_abc(SCORE, staff_id, [2, 2])["abc"]
    result = apply_abc_edit(SCORE, staff_id, [2, 2], abc)
    assert result["part"] == staff_id
    assert result["warnings"] == []
    assert _staff_notes(result["musicxml"], "P2", "2", "1") == ["B4"]
    assert _staff_notes(result["musicxml"], "P2", "2", "2") == ["G2"]


def test_editing_one_staff_keeps_the_other():
    abc = "X:1\nM:4/4\nL:1/8\nK:C\nA4 G4 |]"
    result = apply_abc_edit(SCORE, "P2-Staff1", [2, 2], abc)["musicxml"]
    assert _staff_notes(result, "P2", "2", "1") == ["A4", "G4"]
    assert _staff_notes(result, "P2", "2", "2") == ["G2"]
    assert musicxml_to_abc(result, "P2-Staff2", [2, 2])["abc"].rstrip().endswith("G,,8 |]")


def test_export_accepts_every_id_the_edit_returns():
    abc = musicxml_to_abc(SCORE, "P2-Staff2", [2, 2])["abc"]
    edited = apply_abc_edit(SCORE, "P2-Staff2", [2, 2], abc)
    assert musicxml_to_abc(edited["musicxml"], edited["part"])["parts_included"] == ["P2-Staff2"]
    assert musicxml_to_abc(edited["musicxml"], "P2")["parts_included"] == ["P2-Staff1", "P2-Staff2"]


def test_the_other_staffs_markings_are_kept_once():
    marked = SCORE.replace(
        "<backup><duration>4</duration></backup><note><pitch><step>G</step>",
        "<backup><duration>4</duration></backup>"
        "<direction><direction-type><dynamics><p/></dynamics></direction-type><staff>2</staff></direction>"
        "<note><pitch><step>G</step>",
    ).replace(
        "<type>whole</type><staff>2</staff></note></measure>\n  </part>",
        "<type>whole</type><staff>2</staff><notations><fermata/></notations></note></measure>\n  </part>",
    )
    assert marked.count("<dynamics>") == 1 and marked.count("<fermata/>") == 1
    result = apply_abc_edit(marked, "P2-Staff1", [2, 2], "X:1\nM:4/4\nL:1/8\nK:C\nA4 G4 |]")
    assert result["warnings"] == []
    root = ET.fromstring(result["musicxml"].encode())
    assert len(root.findall(".//dynamics")) == 1
    assert len(root.findall(".//fermata")) == 1
