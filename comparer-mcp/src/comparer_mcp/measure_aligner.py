"""Which reference measure is compared with which target measure. No MCP or music21 imports.

Measures are identified by position (0-based written order in their part), never by printed
number: numbers can repeat ("1" and "1a", two measures numbered "2"), be absent, or be shifted
by a pickup numbered 1. The two measure sequences of a part are aligned by content (edit
distance over measure contents), so one inserted or deleted bar is one added or missing
measure and the bars after it are still compared with their counterparts.

Every part is aligned on its own, so a bar dropped from one part only (common in OMR output)
does not shift the others. Where a part's own alignment is no better than the alignment of all
parts together, the joint one is used, so a bar inserted in every part is placed at the same
bar in each, even in a part whose bars all look alike (rests).
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from typing import Callable, Hashable, NamedTuple, Optional, Sequence

INDEL_COST = 1.0
# Two different measures never cost less than this to pair, so equal content always wins.
_MIN_CHANGE_COST = 0.1
_EPSILON = 1e-9


class MeasurePair(NamedTuple):
    """Positions of one aligned pair; None on the side that has no counterpart."""

    reference: Optional[int]
    target: Optional[int]


@dataclass(frozen=True)
class MeasureContent:
    """What a measure holds, as hashable items (e.g. ``(voice, onset, note signature)``)."""

    items: tuple[Hashable, ...]
    _counts: Counter = field(init=False, repr=False, compare=False, hash=False)

    def __post_init__(self):
        object.__setattr__(self, "_counts", Counter(self.items))

    def change_cost(self, other: MeasureContent) -> float:
        """0 for equal content; otherwise 1 minus the shared share of items, at least 0.1."""
        if self.items == other.items:
            return 0.0
        largest = max(len(self.items), len(other.items))
        shared = sum((self._counts & other._counts).values())
        return max(_MIN_CHANGE_COST, 1.0 - shared / largest) if largest else _MIN_CHANGE_COST


CostFn = Callable[[int, int], float]


def align_sequence(reference_count: int, target_count: int, cost: CostFn) -> list[MeasurePair]:
    """Minimum-cost alignment: pairing i with j costs ``cost(i, j)``; leaving one unpaired costs 1.

    Ties prefer pairing, then a missing reference measure, so equal-length sequences with no
    better option pair position by position.
    """
    n, m = reference_count, target_count
    dp = [[0.0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        dp[i][0] = i * INDEL_COST
    for j in range(1, m + 1):
        dp[0][j] = j * INDEL_COST
    for i in range(1, n + 1):
        row, previous = dp[i], dp[i - 1]
        for j in range(1, m + 1):
            row[j] = min(previous[j - 1] + cost(i - 1, j - 1), previous[j] + INDEL_COST, row[j - 1] + INDEL_COST)

    pairs: list[MeasurePair] = []
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and abs(dp[i][j] - (dp[i - 1][j - 1] + cost(i - 1, j - 1))) < _EPSILON:
            pairs.append(MeasurePair(i - 1, j - 1))
            i, j = i - 1, j - 1
        elif i > 0 and abs(dp[i][j] - (dp[i - 1][j] + INDEL_COST)) < _EPSILON:
            pairs.append(MeasurePair(i - 1, None))
            i -= 1
        else:
            pairs.append(MeasurePair(None, j - 1))
            j -= 1
    pairs.reverse()
    return pairs


def pair_by_position(reference_count: int, target_count: int) -> list[MeasurePair]:
    """The i-th reference measure with the i-th target measure; the longer part's tail unpaired."""
    common = min(reference_count, target_count)
    pairs = [MeasurePair(i, i) for i in range(common)]
    pairs.extend(MeasurePair(i, None) for i in range(common, reference_count))
    pairs.extend(MeasurePair(None, j) for j in range(common, target_count))
    return pairs


class _PartCosts:
    """Pairing costs of one part's measures, computed once per cell."""

    def __init__(self, reference: Sequence[MeasureContent], target: Sequence[MeasureContent]):
        self.reference, self.target = reference, target
        self._cache: dict[tuple[int, int], float] = {}

    def __call__(self, i: int, j: int) -> float:
        key = (i, j)
        if key not in self._cache:
            if i < len(self.reference) and j < len(self.target):
                self._cache[key] = self.reference[i].change_cost(self.target[j])
            else:
                self._cache[key] = 2 * INDEL_COST  # a measure this part does not have
        return self._cache[key]

    def total(self, pairs: Sequence[MeasurePair]) -> float:
        return sum(
            self(pair.reference, pair.target) if pair.reference is not None and pair.target is not None else INDEL_COST
            for pair in pairs
        )


def _restricted(pairs: Sequence[MeasurePair], reference_count: int, target_count: int) -> list[MeasurePair]:
    """``pairs`` for a part with these counts: positions it lacks are dropped."""
    restricted = []
    for pair in pairs:
        reference = pair.reference if pair.reference is not None and pair.reference < reference_count else None
        target = pair.target if pair.target is not None and pair.target < target_count else None
        if reference is not None or target is not None:
            restricted.append(MeasurePair(reference, target))
    return restricted


def align_parts(
    parts: Sequence[tuple[Sequence[MeasureContent], Sequence[MeasureContent]]],
) -> list[list[MeasurePair]]:
    """The measure alignment of each matched part, given its reference and target contents."""
    if not parts:
        return []
    costs = [_PartCosts(reference, target) for reference, target in parts]
    joint_n = max(len(reference) for reference, _ in parts)
    joint_m = max(len(target) for _, target in parts)
    joint = align_sequence(joint_n, joint_m, lambda i, j: sum(c(i, j) for c in costs) / len(costs))

    alignments = []
    for (reference, target), part_costs in zip(parts, costs):
        own = align_sequence(len(reference), len(target), part_costs)
        shared = _restricted(joint, len(reference), len(target))
        if part_costs.total(shared) <= part_costs.total(own) + _EPSILON:
            alignments.append(shared)
        else:
            alignments.append(own)
    return alignments
