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

from .abc_clef import clef_name

__all__ = ["DETECTORS", "LossReport", "Detector"]


@dataclass(frozen=True)
class Detector:
    """One kind of loss: ``find`` yields the elements of a part that show it."""

    kind: str
    message: str  # "{measure}" is replaced by the first measure number, "{what}" by ``describe``
    find: Callable[[object], Iterable]
    describe: Callable[[object], str] = str  # the first element found, in words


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


def _unwritable_clefs(part) -> Iterable:
    return (
        found for found in part.recurse().getElementsByClass("Clef")
        if clef_name(found.sign, found.line, found.octaveChange) is None
    )


def _clefs_inside_bars(part) -> Iterable:
    for measure in part.getElementsByClass("Measure"):
        for found in measure.recurse().getElementsByClass("Clef"):
            if found.getOffsetInHierarchy(measure) != 0:
                yield found


def _transpositions(part) -> list:
    return [
        found.transposition for found in part.recurse().getElementsByClass("Instrument")
        if found.transposition is not None
    ]


def _respelled_transpositions(part) -> Iterable:
    """Transpositions that ABC's ``transpose=`` (semitones) reads back with another spelling."""
    return (
        found for found in _transpositions(part)
        if type(found)(found.semitones).directedName != found.directedName
    )


def _transposition_changes(part) -> Iterable:
    found = _transpositions(part)
    return found[1:] if len({item.directedName for item in found}) > 1 else []


def _interval_text(found) -> str:
    return f"{found.directedName} ({found.semitones} semitones)"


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
    Detector(
        "clefs",
        "Clefs ABC cannot write ({what}) were dropped (first in measure {measure}).",
        _unwritable_clefs,
        lambda found: f"{found.sign} on line {found.line}" if found.line else str(found.sign),
    ),
    Detector(
        "clef-changes",
        "Clef changes inside a bar are written at the start of the bar (first in measure {measure}).",
        _clefs_inside_bars,
    ),
    Detector(
        "transposition-spelling",
        "Transposition {what} is written in ABC as semitones only and reads back with the "
        "default spelling of that interval.",
        _respelled_transpositions,
        _interval_text,
    ),
    Detector(
        "transposition-changes",
        "Transposition changes inside a part were dropped; ABC keeps the first one.",
        _transposition_changes,
    ),
)


@dataclass
class LossReport:
    """Collects the first measure of each kind of loss over the exported parts."""

    detectors: tuple[Detector, ...] = DETECTORS
    first: dict[str, tuple[int | str, str]] = field(default_factory=dict)  # kind -> (measure, what)

    def scan(self, part) -> None:
        for detector in self.detectors:
            if detector.kind in self.first:
                continue
            for element in detector.find(part):
                self.first[detector.kind] = (_measure_number(element), detector.describe(element))
                break

    def warnings(self) -> list[str]:
        """One warning per kind found, in ``detectors`` order."""
        return [
            detector.message.format(measure=self.first[detector.kind][0], what=self.first[detector.kind][1])
            for detector in self.detectors
            if detector.kind in self.first
        ]


def _measure_number(element) -> int | str:
    number = getattr(element, "measureNumber", None)
    return "?" if number is None else number
