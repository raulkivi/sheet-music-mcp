"""Merge per-page MusicXML into one score without misplacing or dropping music (OMR-1, OMR-2).

An engine recognizes each page on its own, so pages disagree: a page may show fewer parts (a
system without the tenor), a part may first appear on a later page, the parts of one page may
differ in measure count, and every page numbers its measures from its own start, sometimes with
labels such as "X1" or a pickup numbered 0. ``PageMerger`` keeps every part aligned bar for bar:

- Parts are matched by name when every part of a page names a known part, else by order.
- A part with no music on a page gets whole-bar rests of that page's bar lengths; a part that
  first appears on a later page gets rests for the bars before it; a part shorter than the others
  on its page gets rests at the end. Each case adds a ``MEASURE_COUNT_MISMATCH`` warning, so a
  guess is never reported as a clean result.
- Measures are renumbered by position (from 0 when the score opens with a pickup, else from 1).
  Labels are read through the core ``MeasureIndex`` and never parsed as integers; ``implicit``
  flags are kept.

Warning messages carry page numbers, part positions and counts only, never document text.
No MCP imports.
"""

from __future__ import annotations

import copy
from collections.abc import Sequence
from dataclasses import dataclass, field
from fractions import Fraction
from math import lcm
from xml.etree import ElementTree as ET

from defusedxml.ElementTree import fromstring as _fromstring  # type: ignore[import-untyped]
from sheet_music_mcp_core.measure_index import MeasureIndex

__all__ = ["MEASURE_COUNT_MISMATCH", "MergedScore", "PageMerger"]

MEASURE_COUNT_MISMATCH = "MEASURE_COUNT_MISMATCH"

# Attribute children copied from the reference part into a padded bar: they hold for the whole
# system. Clef, staves and transposition belong to the part itself and are never copied.
_SHARED_ATTRIBUTES = ("key", "time")


@dataclass(frozen=True)
class MergedScore:
    """The merged MusicXML text and the warnings the merge raised (structured warning items)."""

    musicxml: str
    warnings: tuple[dict, ...] = ()


@dataclass
class _PagePart:
    part_id: str
    name: str
    abbreviation: str
    score_part: ET.Element | None
    measures: list[ET.Element]


@dataclass
class _Track:
    """One part of the merged score as it grows page by page.

    ``divisions`` is the value in effect at the end of the part; ``own_divisions`` the last value
    set by recognized music. They differ only after a rest bar that needed finer divisions, and
    the next recognized bar then gets ``own_divisions`` back.
    """

    part_id: str
    keys: frozenset[str]
    score_part: ET.Element
    measures: list[ET.Element] = field(default_factory=list)
    divisions: int | None = None
    own_divisions: int | None = None

    def append(self, measure: ET.Element) -> None:
        own = _divisions_of(measure)
        if own is None and self.own_divisions is not None and self.divisions != self.own_divisions:
            own = self.own_divisions
            _set_divisions(measure, own)
        if own is not None:
            self.divisions = self.own_divisions = own
        self.measures.append(measure)

    def pad(self, reference: ET.Element | None, quarters: Fraction) -> None:
        """Append one bar of rest lasting ``quarters``, in this part's divisions where possible."""
        measure = ET.Element("measure")
        if reference is not None and reference.get("implicit") == "yes":
            measure.set("implicit", "yes")
        attributes = ET.SubElement(measure, "attributes")
        if self.divisions is None or self.divisions % quarters.denominator:
            needed = quarters.denominator
            self.divisions = needed if self.divisions is None else lcm(self.divisions, needed)
            ET.SubElement(attributes, "divisions").text = str(self.divisions)
        if reference is not None:
            for source in reference.findall("attributes"):
                for tag in _SHARED_ATTRIBUTES:
                    for child in source.findall(tag):
                        attributes.append(copy.deepcopy(child))
        if not len(attributes):
            measure.remove(attributes)
        if quarters > 0:
            note = ET.SubElement(measure, "note")
            ET.SubElement(note, "rest", measure="yes")
            ET.SubElement(note, "duration").text = str(int(quarters * self.divisions))
            ET.SubElement(note, "voice").text = "1"
        self.measures.append(measure)


class PageMerger:
    """Merges recognized pages, in the order given, into one partwise score."""

    def merge(self, pages: Sequence[str]) -> MergedScore:
        """Merge ``pages`` (MusicXML text, page order). One page is returned unchanged.

        Raises ValueError when a page is not a partwise MusicXML score.
        """
        if not pages:
            raise ValueError("No pages to merge")
        if len(pages) == 1:
            return MergedScore(pages[0])
        roots = [_parse(page, number) for number, page in enumerate(pages, 1)]
        run = _MergeRun(roots[0])
        for number, root in enumerate(roots, 1):
            run.add_page(number, _page_parts(root))
        return MergedScore(run.finish(), tuple(run.warnings))


class _MergeRun:
    def __init__(self, base: ET.Element):
        self.base = base
        self.tracks: list[_Track] = []
        self.bars = 0
        self.warnings: list[dict] = []
        self.starts_with_pickup = False

    # --- Pages -------------------------------------------------------------------------------

    def add_page(self, number: int, parts: list[_PagePart]) -> None:
        matches, by_order = self._match(parts)
        if number > 1 and by_order and len(parts) != len(self.tracks):
            self._warn(
                f"Page {number} has {len(parts)} {_plural(len(parts), 'part')} where earlier pages "
                f"have {len(self.tracks)}; parts were matched by order, check that each voice sits "
                "in its part."
            )
        if number == 1:
            self.starts_with_pickup = _opens_with_pickup(parts)
        length = max((len(part.measures) for part in parts), default=0)
        references, quarters = _bar_lengths(parts, matches, length)
        # New parts first, so their leading rests end where this page starts.
        assigned = [
            track if track is not None else self._add_track(number, part)
            for part, track in zip(parts, matches)
        ]
        for part, track in zip(parts, assigned):
            for measure in part.measures:
                track.append(measure)
            missing = length - len(part.measures)
            if missing:
                self._pad(track, references, quarters, len(part.measures), length)
                self._warn(
                    f"Page {number}: part {self._position(track)} has {len(part.measures)} "
                    f"{_plural(len(part.measures), 'measure')} where the page has {length}; "
                    f"{missing} {_plural(missing, 'measure')} of rests were added at the end.",
                    track,
                )
        on_page = {id(track) for track in assigned}
        for track in self.tracks:
            if id(track) in on_page or not length:
                continue
            self._pad(track, references, quarters, 0, length)
            self._warn(
                f"Page {number} has no music for part {self._position(track)}; {length} "
                f"{_plural(length, 'measure')} of rests were added.",
                track,
            )
        self.bars += length

    def _match(self, parts: list[_PagePart]) -> tuple[list[_Track | None], bool]:
        """The track of each page part (None: a new part) and whether the match went by order."""
        by_name = self._match_by_name(parts)
        if by_name is not None:
            return by_name, False
        matches: list[_Track | None] = [
            self.tracks[i] if i < len(self.tracks) else None for i in range(len(parts))
        ]
        return matches, True

    def _match_by_name(self, parts: list[_PagePart]) -> list[_Track | None] | None:
        """Match by part name (or abbreviation) when every part of the page has a distinct name,
        each name belongs to at most one known part, and at least one is known. A name no known
        part has is a new part. None: names cannot decide, match by order."""
        if not self.tracks or not parts:
            return None
        page_keys = [_keys(part.name, part.abbreviation) for part in parts]
        if any(not keys for keys in page_keys):
            return None
        owners: dict[str, list[_Track]] = {}
        for track in self.tracks:
            for key in track.keys:
                owners.setdefault(key, []).append(track)
        matches: list[_Track | None] = []
        for keys in page_keys:
            candidates = {id(track): track for key in keys for track in owners.get(key, [])}
            if len(candidates) > 1:
                return None
            matches.append(next(iter(candidates.values()), None))
        known = [id(track) for track in matches if track is not None]
        if not known or len(set(known)) != len(known):
            return None
        return matches

    def _add_track(self, number: int, part: _PagePart) -> _Track:
        part_id = self._free_id(part.part_id)
        score_part = copy.deepcopy(part.score_part) if part.score_part is not None else None
        if score_part is None:
            score_part = ET.Element("score-part")
            ET.SubElement(score_part, "part-name").text = part.name
        score_part.set("id", part_id)
        track = _Track(part_id, _keys(part.name, part.abbreviation), score_part)
        self.tracks.append(track)
        if self.bars:
            reference = self.tracks[0].measures
            for measure, quarters in zip(reference, _quarters_of(reference)):
                track.pad(measure, quarters)
            _carry_part_attributes(track, part)
            self._warn(
                f"Part {self._position(track)} first appears on page {number}; {self.bars} "
                f"{_plural(self.bars, 'measure')} of rests were added before it.",
                track,
            )
        return track

    def _pad(self, track, references, quarters, start: int, end: int) -> None:
        for position in range(start, end):
            track.pad(references[position], quarters[position])

    # --- Output ------------------------------------------------------------------------------

    def finish(self) -> str:
        base = self.base
        for part in base.findall("part"):
            base.remove(part)
        part_list = base.find("part-list")
        if part_list is None:
            part_list = ET.Element("part-list")
            base.append(part_list)
        listed = {score_part.get("id") for score_part in part_list.findall("score-part")}
        for track in self.tracks:
            if track.part_id not in listed:
                part_list.append(track.score_part)
        first = 0 if self.starts_with_pickup else 1
        for track in self.tracks:
            element = ET.SubElement(base, "part", id=track.part_id)
            for position, measure in enumerate(track.measures):
                measure.set("number", str(first + position))
                element.append(measure)
        return ET.tostring(base, encoding="unicode")

    # --- Helpers -----------------------------------------------------------------------------

    def _free_id(self, wanted: str) -> str:
        taken = {track.part_id for track in self.tracks}
        if wanted and wanted not in taken:
            return wanted
        number = len(self.tracks) + 1
        while f"P{number}" in taken:
            number += 1
        return f"P{number}"

    def _position(self, track: _Track) -> int:
        return next(i for i, known in enumerate(self.tracks, 1) if known is track)

    def _warn(self, message: str, track: _Track | None = None) -> None:
        item = {"code": MEASURE_COUNT_MISMATCH, "severity": "warning", "message": message}
        if track is not None:
            item["part"] = track.part_id
        self.warnings.append(item)


# --- Reading pages -----------------------------------------------------------------------------


def _parse(text: str, number: int) -> ET.Element:
    try:
        root = _fromstring(text)
    except ET.ParseError as e:
        raise ValueError(f"Page {number} is not well-formed MusicXML") from e
    if _local(root.tag) != "score-partwise":
        raise ValueError(f"Page {number} is not a partwise MusicXML score")
    return root


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _page_parts(root: ET.Element) -> list[_PagePart]:
    score_parts = {
        score_part.get("id"): score_part
        for score_part in root.iterfind("part-list/score-part")
    }
    parts = []
    for part in root.findall("part"):
        score_part = score_parts.get(part.get("id"))
        parts.append(
            _PagePart(
                part_id=part.get("id") or "",
                name=(score_part.findtext("part-name") or "") if score_part is not None else "",
                abbreviation=(score_part.findtext("part-abbreviation") or "")
                if score_part is not None
                else "",
                score_part=score_part,
                measures=part.findall("measure"),
            )
        )
    return parts


def _keys(*names: str) -> frozenset[str]:
    return frozenset(key for name in names if (key := name.strip().rstrip(".").casefold()))


def _opens_with_pickup(parts: list[_PagePart]) -> bool:
    for part in parts:
        index = MeasureIndex.from_measures(part.measures)
        if len(index):
            return index[0].implicit or index[0].number == 0
    return False


# --- Bar lengths -------------------------------------------------------------------------------


def _divisions_of(measure: ET.Element) -> int | None:
    found = None
    for text in measure.findall("attributes/divisions"):
        try:
            value = int((text.text or "").strip())
        except ValueError:
            continue
        if value > 0:
            found = value
    return found


def _set_divisions(measure: ET.Element, divisions: int) -> None:
    attributes = measure.find("attributes")
    if attributes is None:
        attributes = ET.Element("attributes")
        measure.insert(0, attributes)
    element = ET.Element("divisions")
    element.text = str(divisions)
    attributes.insert(0, element)


def _duration(element: ET.Element) -> int:
    try:
        return max(0, int((element.findtext("duration") or "0").strip()))
    except ValueError:
        return 0


def _measure_length(measure: ET.Element) -> int:
    """The bar length in divisions: the furthest point any voice reaches."""
    cursor = longest = 0
    for child in measure:
        tag = _local(child.tag)
        if tag == "note" and child.find("chord") is None and child.find("grace") is None:
            cursor += _duration(child)
        elif tag == "backup":
            cursor = max(0, cursor - _duration(child))
        elif tag == "forward":
            cursor += _duration(child)
        longest = max(longest, cursor)
    return longest


def _quarters_of(measures: list[ET.Element], initial: int | None = None) -> list[Fraction]:
    divisions = initial or 1
    lengths = []
    for measure in measures:
        divisions = _divisions_of(measure) or divisions
        lengths.append(Fraction(_measure_length(measure), divisions))
    return lengths


def _bar_lengths(
    parts: list[_PagePart], matches: list[_Track | None], length: int
) -> tuple[list[ET.Element | None], list[Fraction]]:
    """Per bar of the page: the longest part's measure (the reference) and its length in quarters."""
    references: list[ET.Element | None] = [None] * length
    quarters = [Fraction(0)] * length
    for part, track in zip(parts, matches):
        initial = track.own_divisions if track is not None else None
        for position, value in enumerate(_quarters_of(part.measures, initial)):
            if references[position] is None or value > quarters[position]:
                references[position] = part.measures[position]
                quarters[position] = value
    return references, quarters


def _carry_part_attributes(track: _Track, part: _PagePart) -> None:
    """Give a part's leading rest bars its own clef (and other own attributes) from its first bar."""
    if not track.measures or not part.measures:
        return
    own = part.measures[0].find("attributes")
    if own is None:
        return
    first = track.measures[0]
    attributes = first.find("attributes")
    if attributes is None:
        attributes = ET.Element("attributes")
        first.insert(0, attributes)
    present = {_local(child.tag) for child in attributes}
    for child in own:
        tag = _local(child.tag)
        if tag in ("clef", "staves", "transpose") and tag not in present:
            attributes.append(copy.deepcopy(child))


def _plural(count: int, word: str) -> str:
    return word if count == 1 else f"{word}s"
