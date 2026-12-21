"""Multi-page merge (remediation OMR-1, OMR-2): no page's music is misplaced or silently dropped.

Pages are hand-built MusicXML documents, or the repo's SATB fixtures cut into pages the way an
engine would return them (each page restating its attributes and numbering from 1). No engine runs.
"""

from __future__ import annotations

import copy
from fractions import Fraction
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest

from omr_mcp.omr_engine import _merge_musicxml_pages
from omr_mcp.page_merge import PageMerger

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"

NAMES = {"P1": "Soprano", "P2": "Alto", "P3": "Tenor", "P4": "Bass"}


def _page(part_ids, measures, *, labels=None, names=None, pitch_of=None, divisions=1, beats=4):
    """A one-page score: each part holds ``measures`` bars of one whole note (or ``pitch_of(id, i)``)."""
    labels = labels or [str(i) for i in range(1, measures + 1)]
    names = NAMES if names is None else names
    score = ET.Element("score-partwise", version="4.0")
    part_list = ET.SubElement(score, "part-list")
    for part_id in part_ids:
        score_part = ET.SubElement(part_list, "score-part", id=part_id)
        ET.SubElement(score_part, "part-name").text = names.get(part_id, "")
    for part_id in part_ids:
        part = ET.SubElement(score, "part", id=part_id)
        for i, label in enumerate(labels):
            measure = ET.SubElement(part, "measure", number=label)
            if i == 0:
                attributes = ET.SubElement(measure, "attributes")
                ET.SubElement(attributes, "divisions").text = str(divisions)
                time = ET.SubElement(attributes, "time")
                ET.SubElement(time, "beats").text = str(beats)
                ET.SubElement(time, "beat-type").text = "4"
            note = ET.SubElement(measure, "note")
            pitch = ET.SubElement(note, "pitch")
            step = pitch_of(part_id, i) if pitch_of else "C"
            ET.SubElement(pitch, "step").text = step
            ET.SubElement(pitch, "octave").text = "4"
            ET.SubElement(note, "duration").text = str(divisions * beats)
    return ET.tostring(score, encoding="unicode")


def _parts(xml: str) -> list[ET.Element]:
    return ET.fromstring(xml).findall("part")


def _quarters(measure: ET.Element, divisions: int) -> Fraction:
    cursor = longest = 0
    for child in measure:
        duration = child.findtext("duration")
        if child.tag == "note" and child.find("chord") is None and child.find("grace") is None:
            cursor += int(duration or 0)
        elif child.tag == "backup":
            cursor -= int(duration or 0)
        elif child.tag == "forward":
            cursor += int(duration or 0)
        longest = max(longest, cursor)
    return Fraction(longest, divisions)


def _digest(xml: str) -> list[list[list[tuple]]]:
    """Per part, per measure: the events as (pitch or 'rest', quarters, voice), plus clef and key."""
    parts = []
    for part in _parts(xml):
        divisions = 1
        measures = []
        for measure in part.findall("measure"):
            events = []
            for child in measure:
                if child.tag == "attributes":
                    divisions = int(child.findtext("divisions") or divisions)
                if child.tag != "note":
                    continue
                if child.find("rest") is not None:
                    what = "rest"
                else:
                    what = (child.findtext("pitch/step"), child.findtext("pitch/alter"), child.findtext("pitch/octave"))
                events.append((what, Fraction(int(child.findtext("duration") or 0), divisions), child.findtext("voice")))
            measures.append(events)
        parts.append(measures)
    return parts


def _cut_into_pages(path: Path, sizes: list[int]) -> list[str]:
    """Split a fixture into pages as an engine would deliver them: each page renumbered from 1 and
    restating the attributes in effect (divisions, key, time, clef) in its first measure."""
    root = ET.parse(path).getroot()
    pages = []
    start = 0
    for size in sizes:
        page = copy.deepcopy(root)
        for part in page.findall("part"):
            all_measures = part.findall("measure")
            state: dict[str, ET.Element] = {}
            for measure in all_measures[:start]:
                for attributes in measure.findall("attributes"):
                    for child in attributes:
                        state[child.tag] = child
            for measure in all_measures:
                part.remove(measure)
            kept = all_measures[start:start + size]
            for number, measure in enumerate(kept, 1):
                measure.set("number", str(number))
                if start:
                    measure.attrib.pop("implicit", None)
                part.append(measure)
            if start and kept:
                first = kept[0]
                attributes = first.find("attributes")
                if attributes is None:
                    attributes = ET.Element("attributes")
                    first.insert(0, attributes)
                present = {child.tag for child in attributes}
                for tag in ("clef", "time", "key", "divisions"):
                    if tag in state and tag not in present:
                        attributes.insert(0, copy.deepcopy(state[tag]))
        pages.append(ET.tostring(page, encoding="unicode"))
        start += size
    return pages


# --- OMR-1: parts are aligned, never misplaced or dropped ---------------------------------------


def test_pages_with_4_2_and_4_parts_keep_every_part_aligned():
    pitch = {1: "D", 2: "E", 3: "F"}
    pages = [
        _page(["P1", "P2", "P3", "P4"], 2, pitch_of=lambda pid, i: pitch[1]),
        _page(["P1", "P2"], 3, pitch_of=lambda pid, i: pitch[2]),
        _page(["P1", "P2", "P3", "P4"], 2, pitch_of=lambda pid, i: pitch[3]),
    ]

    merged = PageMerger().merge(pages)

    parts = _parts(merged.musicxml)
    assert [part.get("id") for part in parts] == ["P1", "P2", "P3", "P4"]
    assert {len(part.findall("measure")) for part in parts} == {7}
    for part in parts:
        page3_first = part.findall("measure")[5]
        assert page3_first.findtext("note/pitch/step") == "F"
    # Tenor and bass rest through page 2, for the full length of each bar.
    for part in parts[2:]:
        for measure in part.findall("measure")[2:5]:
            note = measure.find("note")
            assert note is not None and note.find("rest") is not None
            assert _quarters(measure, 1) == 4
    codes = [warning["code"] for warning in merged.warnings]
    assert codes and set(codes) == {"MEASURE_COUNT_MISMATCH"}
    assert any("page 2" in warning["message"].lower() for warning in merged.warnings)


def test_merge_function_keeps_the_page_3_music_at_the_same_bar():
    pages = [
        _page(["P1", "P2", "P3", "P4"], 2),
        _page(["P1", "P2"], 3),
        _page(["P1", "P2", "P3", "P4"], 2, pitch_of=lambda pid, i: "G"),
    ]

    merged = _merge_musicxml_pages(pages)

    starts = []
    for part in _parts(merged):
        steps = [measure.findtext("note/pitch/step") for measure in part.findall("measure")]
        starts.append(steps.index("G"))
    assert starts == [5, 5, 5, 5]


def test_a_part_that_first_appears_later_is_rest_padded_backward():
    pages = [_page(["P1", "P2"], 2), _page(["P1", "P2", "P3"], 2, pitch_of=lambda pid, i: "A")]

    merged = PageMerger().merge(pages)

    root = ET.fromstring(merged.musicxml)
    parts = root.findall("part")
    assert len(parts) == 3
    assert {len(part.findall("measure")) for part in parts} == {4}
    new = parts[2]
    assert [m.find("note/rest") is not None for m in new.findall("measure")] == [True, True, False, False]
    # The rest bars carry divisions, so their duration means what it says.
    assert new.find("measure/attributes/divisions") is not None
    assert _quarters(new.findall("measure")[0], int(new.findtext("measure/attributes/divisions"))) == 4
    ids = [score_part.get("id") for score_part in root.find("part-list").findall("score-part")]
    assert ids == [part.get("id") for part in parts] and len(set(ids)) == 3
    assert [w["code"] for w in merged.warnings] == ["MEASURE_COUNT_MISMATCH"]


def test_parts_of_unequal_length_on_one_page_are_padded_at_the_end_with_a_warning():
    short = _page(["P1", "P2"], 3)
    root = ET.fromstring(short)
    second = root.findall("part")[1]
    second.remove(second.findall("measure")[-1])
    pages = [ET.tostring(root, encoding="unicode"), _page(["P1", "P2"], 1, pitch_of=lambda pid, i: "B")]

    merged = PageMerger().merge(pages)

    parts = _parts(merged.musicxml)
    assert {len(part.findall("measure")) for part in parts} == {4}
    assert [part.findall("measure")[3].findtext("note/pitch/step") for part in parts] == ["B", "B"]
    assert parts[1].findall("measure")[2].find("note/rest") is not None
    assert any(w["code"] == "MEASURE_COUNT_MISMATCH" for w in merged.warnings)


def test_parts_are_matched_by_name_when_every_name_is_known():
    names = {"P1": "Tenor", "P2": "Soprano"}
    pages = [
        _page(["P1", "P2", "P3", "P4"], 1),
        _page(["P1", "P2"], 1, names=names, pitch_of=lambda pid, i: {"P1": "E", "P2": "G"}[pid]),
    ]

    merged = PageMerger().merge(pages)

    steps = [part.findall("measure")[1].findtext("note/pitch/step") for part in _parts(merged.musicxml)]
    assert steps == ["G", None, "E", None]


def test_pages_matched_by_order_with_fewer_parts_say_so():
    pages = [_page(["P1", "P2", "P3"], 1), _page(["P1", "P2"], 1, names={})]

    merged = PageMerger().merge(pages)

    assert any("matched by order" in w["message"] for w in merged.warnings)


def test_rest_padding_follows_the_bar_length_and_divisions_of_each_part():
    # Page 2 is in 3/4 with divisions 2; the missing alto still gets whole bars of 3 quarters,
    # written in its own divisions (4 from page 1).
    pages = [_page(["P1", "P2"], 1, divisions=4), _page(["P1"], 2, divisions=2, beats=3)]

    merged = PageMerger().merge(pages)

    alto = _parts(merged.musicxml)[1]
    for measure in alto.findall("measure")[1:]:
        assert measure.find("note/rest") is not None
        assert _quarters(measure, 4) == 3
    # The time change on page 2 reaches the padded part too.
    assert alto.findall("measure")[1].findtext("attributes/time/beats") == "3"


@pytest.mark.parametrize(
    "fixture, sizes",
    [
        ("satb01_c_major_44.musicxml", [5, 4, 3]),
        ("satb03_d_major_34_pickup.musicxml", [4, 100]),
        ("satb12_c_minor_44_all_features.musicxml", [3, 3, 100]),
    ],
)
def test_cutting_a_fixture_into_pages_and_merging_keeps_every_note(fixture, sizes):
    path = FIXTURES / fixture
    original = ET.parse(path).getroot()
    pages = _cut_into_pages(path, sizes)

    merged = PageMerger().merge(pages)

    assert _digest(merged.musicxml) == _digest(ET.tostring(original, encoding="unicode"))
    assert merged.warnings == ()
    for part, original_part in zip(_parts(merged.musicxml), original.findall("part")):
        assert part.get("id") == original_part.get("id")


# --- OMR-2: measure labels are never parsed as integers -----------------------------------------


def test_a_page_with_x1_and_a_page_starting_at_0_merge_with_increasing_numbers():
    pages = [
        _page(["P1", "P2"], 3, labels=["1", "X1", "2"]),
        _page(["P1", "P2"], 3, labels=["0", "1", "2"]),
    ]

    merged = PageMerger().merge(pages)

    for part in _parts(merged.musicxml):
        numbers = [int(m.get("number")) for m in part.findall("measure")]
        assert numbers == sorted(set(numbers)) and len(numbers) == 6
        assert numbers == [1, 2, 3, 4, 5, 6]


def test_a_score_opening_with_a_pickup_is_numbered_from_0():
    pages = _cut_into_pages(FIXTURES / "satb03_d_major_34_pickup.musicxml", [4, 5])

    merged = PageMerger().merge(pages)

    for part in _parts(merged.musicxml):
        measures = part.findall("measure")
        assert [int(m.get("number")) for m in measures] == list(range(len(measures)))
        assert measures[0].get("implicit") == "yes"


def test_merge_function_does_not_raise_on_non_numeric_labels():
    pages = [_page(["P1"], 2, labels=["X1", "X2"]), _page(["P1"], 1, labels=[""])]

    merged = _merge_musicxml_pages(pages)

    numbers = [int(m.get("number")) for m in _parts(merged)[0].findall("measure")]
    assert numbers == [1, 2, 3]


def test_a_page_that_is_not_a_partwise_score_is_an_error():
    with pytest.raises(ValueError):
        PageMerger().merge([_page(["P1"], 1), "<score-timewise/>"])


def test_a_rest_bar_needing_finer_divisions_hands_the_old_value_back():
    # Page 2 has only the soprano, in bars of 1.5 quarters (divisions 2, duration 3). The alto's
    # rests need divisions 2; its page-3 bar, written without divisions, still means divisions 1.
    page2 = ET.fromstring(_page(["P1"], 1, divisions=2, beats=4))
    page2.find("part/measure/note/duration").text = "3"
    page3 = ET.fromstring(_page(["P1", "P2"], 1))
    for attributes in page3.iter("attributes"):
        attributes.remove(attributes.find("divisions"))
    pages = [_page(["P1", "P2"], 1), ET.tostring(page2, encoding="unicode"), ET.tostring(page3, encoding="unicode")]

    merged = PageMerger().merge(pages)

    alto = _parts(merged.musicxml)[1].findall("measure")
    assert alto[1].findtext("attributes/divisions") == "2"
    assert alto[1].findtext("note/duration") == "3"
    assert alto[2].findtext("attributes/divisions") == "1"
    assert _digest(merged.musicxml)[1][2] == [(("C", None, "4"), 4, None)]
