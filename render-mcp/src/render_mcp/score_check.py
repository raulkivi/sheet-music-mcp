"""Make sure Verovio will draw every part of a score, or say why it cannot (REN-3).

Verovio reads partwise MusicXML only. Given a timewise score, a namespaced root, an empty part
list or a part without measures it draws a blank page; a part that is in the part list but not
among the parts, or the other way round, is dropped without a word. Each of those was reported as
a successful render. ``renderable_score`` returns text Verovio can draw in full: unchanged for a
usable partwise score, converted for a timewise one, otherwise ``INVALID_INPUT``.

Pure: no Verovio, no MCP. Parsing goes through the core's safe parser.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from xml.etree.ElementTree import Element

from sheet_music_mcp_core.errors import ProcessingError
from sheet_music_mcp_core.scores import parse_score

_PARTWISE = "score-partwise"
_TIMEWISE = "score-timewise"
_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n'


def _invalid(message: str, hint: str) -> ProcessingError:
    return ProcessingError(message, "INVALID_INPUT", hint=hint)


def renderable_score(text: str) -> str:
    """``text`` as partwise MusicXML in which every listed part has measures.

    Raises:
        ProcessingError: INVALID_INPUT for a namespaced root, an empty part list, a part without
            measures, or a part that the part list and the parts do not both name.
    """
    root = parse_score(text)
    if root.tag not in (_PARTWISE, _TIMEWISE):
        raise _invalid(
            "The score's elements are in an XML namespace, which MusicXML does not use.",
            "Remove the xmlns attribute from the root element.",
        )
    if root.tag == _TIMEWISE:
        root = _partwise(root)
        _check_parts(root)
        return _DECLARATION + ET.tostring(root, encoding="unicode")
    _check_parts(root)
    return text


def _check_parts(root: Element) -> None:
    listed = [part.get("id", "") for part in root.iterfind("part-list/score-part")]
    if not listed:
        raise _invalid("The score's part list names no part, so nothing can be drawn.", "Add a score-part for each part.")
    music = {part.get("id", ""): part for part in root.iterfind("part")}
    for part_id in music:
        if part_id not in listed:
            raise _invalid(
                f"Part {part_id} is not in the score's part list, so it would not be drawn.",
                "Add a score-part with this id to the part list.",
            )
    for part_id in listed:
        part = music.get(part_id)
        if part is None or part.find("measure") is None:
            raise _invalid(
                f"Part {part_id} has no measures, so it would not be drawn.",
                "Give every part in the part list its measures, or remove the part.",
            )


def _partwise(root: Element) -> Element:
    """The partwise form of a timewise score: same header, measures regrouped by part."""
    partwise = Element(_PARTWISE, root.attrib)
    measures = root.findall("measure")
    parts: dict[str, Element] = {}
    for child in root:
        if child.tag != "measure":
            partwise.append(child)
    for score_part in root.iterfind("part-list/score-part"):
        parts[score_part.get("id", "")] = ET.SubElement(partwise, "part", id=score_part.get("id", ""))
    for measure in measures:
        for content in measure.findall("part"):
            part_id = content.get("id", "")
            if part_id not in parts:
                parts[part_id] = ET.SubElement(partwise, "part", id=part_id)
            regrouped = ET.SubElement(parts[part_id], "measure", measure.attrib)
            regrouped.extend(list(content))
    return partwise
