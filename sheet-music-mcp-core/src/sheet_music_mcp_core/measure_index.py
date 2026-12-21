"""Measure identity (docs/conventions.md, Measure Ranges).

``MeasureIndex`` names every measure of one part by its position (0-based written order), keeps
its printed label as text ("12a", "X1", ""), its leading integer when it has one, its implicit
(pickup) flag, the bar number that ranges use, and the numbering run it belongs to. A new run
starts where the bar number goes down (a second movement numbered from 1 again).

Built from raw MusicXML ``<measure>`` elements, a parsed score root, or a music21 part or score
(duck-typed, never imported). No MCP imports: engines may use it. Errors name measure numbers
only, never labels or other document text.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable, Iterator
from xml.etree.ElementTree import Element

from .errors import ProcessingError
from .scores import _local

__all__ = ["MeasureIndex", "MeasureRangeError", "MeasureRef"]

# The leading integer of a measure number ("12a" -> 12), bounded so int() stays cheap.
_LEADING_NUMBER = re.compile(r"\d{1,6}(?!\d)")


class MeasureRangeError(ProcessingError):
    """A measure range is malformed or outside the score (INVALID_PARAMETER)."""

    def __init__(self, message: str, *, hint: str):
        super().__init__(message, "INVALID_PARAMETER", hint=hint)


@dataclass(frozen=True, slots=True)
class MeasureRef:
    """One measure of a part.

    ``position`` is its 0-based written order. ``label`` is the printed number as written
    (stripped; "" when absent). ``number`` is the label's leading integer, or None. ``implicit``
    is ``implicit="yes"`` (music21: number never shown). ``bar`` is the number ranges use: 0 for
    an implicit first measure, else ``number``, else the previous measure's ``bar`` (0 at the
    start). ``run`` is the 1-based numbering run.
    """

    position: int
    label: str
    number: int | None
    implicit: bool
    bar: int
    run: int


@dataclass(frozen=True, slots=True)
class MeasureIndex:
    """The measures of one part in written order (immutable)."""

    measures: tuple[MeasureRef, ...]

    # --- Building ------------------------------------------------------------------------------

    @classmethod
    def from_labels(cls, labels: Iterable[tuple[str, bool]]) -> MeasureIndex:
        """From ``(label, implicit)`` pairs in written order."""
        refs: list[MeasureRef] = []
        for position, (label, implicit) in enumerate(labels):
            label = (label or "").strip()
            match = _LEADING_NUMBER.match(label)
            number = int(match.group()) if match else None
            previous = refs[-1] if refs else None
            if position == 0 and implicit:
                bar = 0
            elif number is not None:
                bar = number
            else:
                bar = previous.bar if previous else 0
            run = 1 if previous is None else previous.run + (bar < previous.bar)
            refs.append(MeasureRef(position, label, number, bool(implicit), bar, run))
        return cls(tuple(refs))

    @classmethod
    def from_measures(cls, measures: Iterable[Element]) -> MeasureIndex:
        """From raw MusicXML ``<measure>`` elements of one part."""
        return cls.from_labels((measure.get("number", ""), measure.get("implicit") == "yes") for measure in measures)

    @classmethod
    def from_score(cls, root: Element) -> MeasureIndex:
        """From a parsed score: the first part's measures, or the top-level ones of a timewise score."""
        if _local(root.tag) == "score-partwise":
            part = root.find("part")
            measures = part.findall("measure") if part is not None else []
        else:
            measures = root.findall("measure")
        return cls.from_measures(measures)

    @classmethod
    def from_music21(cls, stream) -> MeasureIndex:
        """From a music21 Part, or a Score (its first part). music21 is duck-typed, not imported."""
        parts = getattr(stream, "parts", None)
        if parts is not None:
            parts = list(parts)
            if not parts:
                return cls(())
            stream = parts[0]
        return cls.from_labels((_music21_label(m), _music21_implicit(m)) for m in stream.getElementsByClass("Measure"))

    # --- Reading -------------------------------------------------------------------------------

    def __len__(self) -> int:
        return len(self.measures)

    def __iter__(self) -> Iterator[MeasureRef]:
        return iter(self.measures)

    def __getitem__(self, position: int) -> MeasureRef:
        return self.measures[position]

    @property
    def bars(self) -> list[int]:
        """The ``bar`` of each measure, in written order."""
        return [ref.bar for ref in self.measures]

    @property
    def runs(self) -> tuple[tuple[int, int], ...]:
        """``(lowest bar, highest bar)`` of each numbering run, in order."""
        bounds: dict[int, tuple[int, int]] = {}
        for ref in self.measures:
            low, high = bounds.get(ref.run, (ref.bar, ref.bar))
            bounds[ref.run] = (min(low, ref.bar), max(high, ref.bar))
        return tuple(bounds.values())

    # --- Ranges --------------------------------------------------------------------------------

    def positions(self, start: int, end: int, *, run: int | None = None) -> tuple[int, ...]:
        """Positions of the measures whose ``bar`` is in ``[start, end]``, in written order.

        The range must lie within the lowest and highest bar of the score (or of ``run``, a 1-based
        run number). Without ``run``, the bars must all come from one numbering run: a range that
        matches more than one run is ambiguous. Raises MeasureRangeError (INVALID_PARAMETER).
        """
        if not self.measures:
            raise MeasureRangeError(f"Measures {start}–{end} are not in this score.", hint="This score has no measures.")
        runs = self.runs
        low, high = min(bounds[0] for bounds in runs), max(bounds[1] for bounds in runs)
        hint = f"This score has measures {low}–{high}." + self._runs_note(runs)
        if start > end:
            raise MeasureRangeError(f"measures start ({start}) is after its end ({end}).", hint=hint)
        if run is not None:
            if isinstance(run, bool) or not isinstance(run, int) or not 1 <= run <= len(runs):
                raise MeasureRangeError(f"run must be a whole number from 1 to {len(runs)}.", hint=hint)
            low, high = runs[run - 1]
            if start < low or end > high:
                raise MeasureRangeError(
                    f"Measures {start}-{end} are outside run {run}.", hint=f"Run {run} has measures {low}-{high}."
                )
        elif start < low or end > high:
            raise MeasureRangeError(f"Measures {start}–{end} are outside this score.", hint=hint)
        matches = [ref for ref in self.measures if start <= ref.bar <= end and run in (None, ref.run)]
        if not matches:
            raise MeasureRangeError(f"No measure is numbered {start}–{end}.", hint=hint)
        matched_runs = sorted({ref.run for ref in matches})
        if len(matched_runs) > 1:
            listed = ", ".join(str(number) for number in matched_runs)
            raise MeasureRangeError(
                f"Measures {start}-{end} occur in more than one numbering run (runs {listed}).",
                hint=(
                    f"Measure numbers restart in this score ({self._runs_list(runs)}). Ask for numbers"
                    " printed in one run only, or name the run (run=N) where the tool accepts one."
                ),
            )
        return tuple(ref.position for ref in matches)

    @staticmethod
    def _runs_list(runs: tuple[tuple[int, int], ...]) -> str:
        return ", ".join(f"run {number}: {low}-{high}" for number, (low, high) in enumerate(runs, 1))

    @classmethod
    def _runs_note(cls, runs: tuple[tuple[int, int], ...]) -> str:
        return f" Measure numbers restart ({cls._runs_list(runs)})." if len(runs) > 1 else ""


def _music21_label(measure) -> str:
    with_suffix = getattr(measure, "measureNumberWithSuffix", None)
    if callable(with_suffix):
        return str(with_suffix())
    number = getattr(measure, "number", None)
    return "" if number is None else str(number)


def _music21_implicit(measure) -> bool:
    show_number = getattr(measure, "showNumber", None)
    return getattr(show_number, "name", None) == "NEVER"
