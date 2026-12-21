"""Repeat structure shared by every part (SYN-10). No MCP imports.

Repeats are a property of the whole score, but MusicXML writes them per part, and a score (often
an OMR result) can carry them in one part only. music21 expands each part on its own, so such a
part played its repeat while the others ran on, and the parts drifted apart without a warning.

``align_repeats`` copies the repeat barlines and volta endings of the first part that has any
to the same measure positions of every other part, before music21 parses the text.
``check_aligned`` is the last check after expansion: parts that still grew by different amounts
(a jump such as D.C. written in one part only) are INVALID_INPUT.
"""

from __future__ import annotations

import copy
from xml.etree import ElementTree
from xml.etree.ElementTree import Element

from sheet_music_mcp_core.errors import ProcessingError
from sheet_music_mcp_core.scores import parse_score

__all__ = ["align_repeats", "check_aligned"]

_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n'
_HINT = (
    "Write the same repeats, endings and jumps (D.C., D.S., coda) in every part, or play a range "
    "with measures: a range plays its bars once, as written."
)


def align_repeats(text: str) -> str:
    """``text`` with every part given the repeat barlines of the first part that has any.

    Returns ``text`` unchanged when all parts already agree (or the score is timewise or has one
    part), so an ordinary score reaches music21 byte for byte as before.
    """
    root = parse_score(text)
    if root.tag.rsplit("}", 1)[-1] != "score-partwise":
        return text
    parts = [part.findall("measure") for part in root.findall("part")]
    signatures = [_signature(measures) for measures in parts]
    source = next((index for index, signature in enumerate(signatures) if any(signature)), None)
    if source is None or all(signature == signatures[source] for signature in signatures):
        return text
    for index, measures in enumerate(parts):
        if signatures[index] != signatures[source]:
            _copy_repeats(parts[source], measures)
    return _DECLARATION + ElementTree.tostring(root, encoding="unicode")


def check_aligned(before: list[float], after: list[float]) -> None:
    """Raise INVALID_INPUT when expansion lengthened the parts by different amounts.

    ``before`` and ``after`` are each part's length in quarters before and after expansion.
    """
    growth = [round(end - start, 6) for start, end in zip(before, after)]
    if len(set(growth)) > 1:
        raise ProcessingError(
            "The parts repeat different bars: a repeat, ending or jump is written in some parts "
            "only, so the parts would play out of step.",
            "INVALID_INPUT",
            hint=_HINT,
        )


def _is_repeat_barline(element: Element) -> bool:
    return element.tag == "barline" and (element.find("repeat") is not None or element.find("ending") is not None)


def _signature(measures: list[Element]) -> list[tuple[str, ...]]:
    """Per measure position, the repeat barlines it holds, as comparable text."""
    return [
        tuple(ElementTree.tostring(child, encoding="unicode") for child in measure if _is_repeat_barline(child))
        for measure in measures
    ]


def _copy_repeats(source: list[Element], target: list[Element]) -> None:
    for measure in target:
        for child in [c for c in measure if _is_repeat_barline(c)]:
            measure.remove(child)
    for from_measure, to_measure in zip(source, target):
        for barline in (c for c in from_measure if _is_repeat_barline(c)):
            if barline.get("location", "right") == "left":
                to_measure.insert(_after_leading(to_measure), copy.deepcopy(barline))
            else:
                to_measure.append(copy.deepcopy(barline))


def _after_leading(measure: Element) -> int:
    """Index after the measure's leading print and attributes, where a left barline goes."""
    index = 0
    for child in measure:
        if child.tag not in ("print", "attributes"):
            break
        index += 1
    return index
