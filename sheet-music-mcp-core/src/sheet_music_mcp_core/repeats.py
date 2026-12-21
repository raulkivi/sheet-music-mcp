"""How long a score is once its repeats are played out, worked out without playing them out.

A few bars can play for ever: ``times="1000000"``, an ending numbered "1-1000000", or simply
repeat ends whose starts are missing (common in OMR output), each of which repeats everything
before it and so doubles the piece. A server that expands repeats calls ``check_played_length``
on the MusicXML first; the expansion itself (music21) copies every bar and cannot be interrupted.

The count follows music21's reading: the innermost repeat first, a repeat end without a start
goes back to the beginning, and each ending is played after the bars its group shares, once per
number. Jumps (D.C., D.S.) are not counted; they can at most triple the length.

No MCP imports: engines may use it.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterable, NamedTuple
from xml.etree.ElementTree import Element

from .errors import ProcessingError
from .scores import ending_count, parse_score

__all__ = ["MAX_PLAYED_BARS", "MAX_PLAYED_NOTES", "PlayedSize", "check_played_length", "played_size"]

# Several times the longest symphonic movement, for one part.
MAX_PLAYED_BARS = 5_000
# Over all parts. music21 copies each note, so this bounds the time and memory of one expansion.
MAX_PLAYED_NOTES = 500_000

# Counts stop growing here: nested repeats would otherwise make numbers of any length.
_CEILING = 10**12
_HINT = (
    "Check the repeat signs and endings: a repeat end without its start repeats everything "
    "before it. Remove the repeats, or correct their count, and try again."
)


class PlayedSize(NamedTuple):
    """Bars of the longest part and notes of all parts, repeats played out."""

    bars: int
    notes: int


_NOTHING = PlayedSize(0, 0)


def _sum(a: PlayedSize, b: PlayedSize) -> PlayedSize:
    return PlayedSize(min(a.bars + b.bars, _CEILING), min(a.notes + b.notes, _CEILING))


def _times(size: PlayedSize, count: int) -> PlayedSize:
    return PlayedSize(min(size.bars * count, _CEILING), min(size.notes * count, _CEILING))


@dataclass
class _Section:
    """The bars since a repeat start (or the beginning), and the endings met after them."""

    body: PlayedSize = _NOTHING
    endings: PlayedSize | None = None  # closed endings of the current group, body included
    open_count: int | None = None  # how often the ending being read is played; None outside one
    ending: PlayedSize = _NOTHING

    def add(self, size: PlayedSize) -> None:
        if self.open_count is not None:
            self.ending = _sum(self.ending, size)
        else:
            self.body = _sum(self.body, size)

    def close_ending(self) -> None:
        if self.open_count is not None:
            played = _times(_sum(self.body, self.ending), self.open_count)
            self.endings = _sum(self.endings or _NOTHING, played)
            self.open_count, self.ending = None, _NOTHING


@dataclass
class _Reader:
    """Reads one part's bars in written order; ``sections`` are the repeats open at this point."""

    sections: list[_Section] = field(default_factory=lambda: [_Section()])

    def bar(self, measure: Element) -> None:
        barlines = list(measure.iter("barline"))
        left = [b for b in barlines if b.get("location") == "left"]
        if not any(_starts_ending(b) for b in left):
            self._finish_group()  # the music goes on after the last ending
        for barline in left:
            self._barline(barline)
        self.sections[-1].add(PlayedSize(1, sum(1 for _ in measure.iter("note"))))
        for barline in barlines:
            if barline.get("location") != "left":
                self._barline(barline)

    def finish(self) -> PlayedSize:
        while True:
            self.sections[-1].close_ending()
            self._finish_group()
            if len(self.sections) == 1:
                return self.sections[0].body
            unclosed = self.sections.pop()
            self.sections[-1].add(unclosed.body)

    def _barline(self, barline: Element) -> None:
        ending, repeat = barline.find("ending"), barline.find("repeat")
        if ending is not None and ending.get("type") == "start":
            count = max(1, ending_count(ending.get("number", "")))
            self.sections[-1].close_ending()
            self.sections[-1].open_count = count
        backward = repeat is not None and repeat.get("direction") == "backward"
        if backward and self.sections[-1].open_count is None and self.sections[-1].endings is None:
            self._replace(_times(self.sections[-1].body, _repeat_count(repeat)))
        if ending is not None and ending.get("type") in ("stop", "discontinue"):
            self.sections[-1].close_ending()
        if repeat is not None and repeat.get("direction") == "forward":
            self.sections.append(_Section())

    def _finish_group(self) -> None:
        if self.sections[-1].endings is not None and self.sections[-1].open_count is None:
            self._replace(self.sections[-1].endings)

    def _replace(self, played: PlayedSize) -> None:
        """Close the innermost section: its bars become ``played`` bars of the one around it."""
        if len(self.sections) > 1:
            self.sections.pop()
            self.sections[-1].add(played)
        else:
            self.sections[0] = _Section(body=played)


def _starts_ending(barline: Element) -> bool:
    ending = barline.find("ending")
    return ending is not None and ending.get("type") == "start"


def _repeat_count(repeat: Element) -> int:
    written = repeat.get("times", "").strip()
    if not written.isdecimal():
        return 2
    return int(written) if len(written) <= 9 else _CEILING


def _part_size(measures: Iterable[Element]) -> PlayedSize:
    reader = _Reader()
    for measure in measures:
        reader.bar(measure)
    return reader.finish()


def _total(sizes: Iterable[PlayedSize]) -> PlayedSize:
    sizes = list(sizes)
    return PlayedSize(max((s.bars for s in sizes), default=0), sum(s.notes for s in sizes))


def _parts(root: Element) -> list[list[Element]]:
    return [part.findall("measure") for part in root.findall("part")]


def played_size(musicxml: str) -> PlayedSize:
    """The size of a partwise score with its repeats played out (jumps not counted)."""
    return _total(_part_size(part) for part in _parts(parse_score(musicxml)))


def check_played_length(musicxml: str) -> None:
    """Raise ProcessingError INVALID_INPUT when the repeats of a score make it too long to expand.

    The limits are ``MAX_PLAYED_BARS`` per part and ``MAX_PLAYED_NOTES`` over all parts. A score that
    is that long as written, without its repeats adding anything, passes: the size limit of
    score files bounds it.
    """
    parts = _parts(parse_score(musicxml))
    played = _total(_part_size(part) for part in parts)
    written = _total(PlayedSize(len(part), sum(1 for m in part for _ in m.iter("note"))) for part in parts)
    if played.bars > max(MAX_PLAYED_BARS, written.bars):
        raise _too_long(f"{MAX_PLAYED_BARS} bars")
    if played.notes > max(MAX_PLAYED_NOTES, written.notes):
        raise _too_long(f"{MAX_PLAYED_NOTES} notes")


def _too_long(limit: str) -> ProcessingError:
    return ProcessingError(f"With its repeats played out the score exceeds {limit}.", "INVALID_INPUT", hint=_HINT)
