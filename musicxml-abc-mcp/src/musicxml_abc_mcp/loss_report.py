"""What a MusicXML -> ABC export leaves out, one warning per kind (``musicxml_to_abc``).

``LossReport`` scans every exported part recursively (voices included) for the kinds of markings
the ABC serializer does not write, and words one warning per kind, naming the first measure where
it occurs. Each kind is a small detector, so a kind the serializer learns to write is removed
from ``DETECTORS`` alone.

No MCP imports. music21 objects are duck-typed by class name; music21 is never imported here.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Iterable

__all__ = ["DETECTORS", "LossReport", "Detector"]


@dataclass(frozen=True)
class Detector:
    """One kind of loss: ``find`` yields the elements of a part that show it."""

    kind: str
    message: str  # "{measure}" is replaced by the first measure number
    find: Callable[[object], Iterable]


def _classes(*names: str) -> Callable[[object], Iterable]:
    return lambda part: part.recurse().getElementsByClass(names)


def _notes_with(attribute: str) -> Callable[[object], Iterable]:
    return lambda part: (n for n in part.recurse().notes if getattr(n, attribute, None))


def _articulated(part) -> Iterable:
    """Notes with articulations, fermatas or ornaments (repeat marks are a separate kind)."""
    for note in part.recurse().notes:
        if note.articulations or any("RepeatExpression" not in e.classes for e in note.expressions):
            yield note


def _spanners(*names: str) -> Callable[[object], Iterable]:
    return lambda part: (s for s in part.spannerBundle if any(name in s.classes for name in names))


def _first_elements(spanners: Iterable) -> Iterable:
    for spanner in spanners:
        first = spanner.getFirst()
        if first is not None:
            yield first


DETECTORS: tuple[Detector, ...] = (
    Detector(
        "dynamics",
        "Dynamics (pp, mf, ff, etc.) are not written in ABC and were dropped (first in measure {measure}).",
        _classes("Dynamic"),
    ),
    Detector(
        "hairpins",
        "Hairpins (crescendo and diminuendo wedges) were dropped (first in measure {measure}).",
        lambda part: _first_elements(_spanners("DynamicWedge")(part)),
    ),
    Detector(
        "lyrics",
        "Lyrics are not written in the ABC and were dropped (first in measure {measure}).",
        _notes_with("lyrics"),
    ),
    Detector(
        "slurs",
        "Slurs were dropped (first in measure {measure}).",
        lambda part: _first_elements(_spanners("Slur")(part)),
    ),
    Detector(
        "articulations",
        "Articulations, fermatas and ornaments were dropped (first in measure {measure}).",
        _articulated,
    ),
    Detector(
        "jumps",
        "Segno, coda and D.C./D.S. marks were dropped (first in measure {measure}).",
        _classes("RepeatExpression"),
    ),
    Detector(
        "text",
        "Text directions and rehearsal marks were dropped (first in measure {measure}).",
        _classes("TextExpression", "RehearsalMark"),
    ),
)


@dataclass
class LossReport:
    """Collects the first measure of each kind of loss over the exported parts."""

    detectors: tuple[Detector, ...] = DETECTORS
    first: dict[str, int | str] = field(default_factory=dict)

    def scan(self, part) -> None:
        for detector in self.detectors:
            if detector.kind in self.first:
                continue
            for element in detector.find(part):
                self.first[detector.kind] = _measure_number(element)
                break

    def warnings(self) -> list[str]:
        """One warning per kind found, in ``detectors`` order."""
        return [
            detector.message.format(measure=self.first[detector.kind])
            for detector in self.detectors
            if detector.kind in self.first
        ]


def _measure_number(element) -> int | str:
    number = getattr(element, "measureNumber", None)
    return "?" if number is None else number
