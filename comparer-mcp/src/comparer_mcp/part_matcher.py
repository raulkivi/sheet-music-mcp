"""Part matching between two music21 scores. No MCP imports.

Priority cascade (docs/architecture.md section 3, Layer 1); each tier pairs only what earlier tiers left:

    1. Same part name (case-insensitive) or abbreviation
    2. Same voice role ("S" and "Soprano", "Alt" and "Alto", "Soprano 1" and "S1"), through the
       shared ``voice_label`` of sheet-music-mcp-core
    3. Same MusicXML part ID, for parts unnamed on both sides
    4. Pitch range: with two or more parts left on both sides, parts whose median pitches are each
       other's nearest
    5. Position, for whatever is left

Tiers 4 and 5 are guesses, so ``PartMatchResult.methods`` records how each pair was made and the
engine warns about them. Instrument (MIDI program) matching is not implemented.
"""

from __future__ import annotations

import statistics
from dataclasses import dataclass, field
from typing import Callable, Optional, Sequence

from sheet_music_mcp_core.parts import PartInfo, music21_part_infos, voice_label

BY_NAME = "name"
BY_VOICE = "voice"
BY_ID = "id"
BY_RANGE = "pitch range"
BY_POSITION = "position"
GUESSED = (BY_RANGE, BY_POSITION)


@dataclass
class PartMatchResult:
    """Result of matching parts between a reference and target score."""

    matched: list[tuple] = field(default_factory=list)  # [(ref_part, tgt_part), ...]
    missing: list = field(default_factory=list)  # ref parts with no match
    extra: list = field(default_factory=list)  # tgt parts with no match
    methods: list[str] = field(default_factory=list)  # how each matched pair was made


def _text(value: Optional[str]) -> str:
    return (value or "").strip().lower()


def _name_keys(info: PartInfo) -> set[str]:
    return {key for key in (_text(info.name), _text(info.abbreviation).rstrip(".")) if key}


def _voice(info: PartInfo) -> Optional[str]:
    return voice_label(info.name) or voice_label(info.abbreviation)


def median_pitch(part) -> Optional[float]:
    """Median MIDI number of a part's pitched notes, or None when it has none."""
    midis = [pitch.midi for element in part.recurse().notes for pitch in getattr(element, "pitches", ())]
    return float(statistics.median(midis)) if midis else None


class _Side:
    """The unmatched parts of one score, in score order."""

    def __init__(self, parts: Sequence, infos: Sequence[PartInfo]):
        self.items = list(zip(parts, infos))


def _match_by_key(result: PartMatchResult, ref: _Side, tgt: _Side, keys: Callable, method: str) -> None:
    """Pair each reference part with the first unmatched target part sharing a key."""
    remaining_ref = []
    for ref_part, ref_info in ref.items:
        ref_keys = keys(ref_info)
        found = next((i for i, (_, info) in enumerate(tgt.items) if ref_keys & keys(info)), None)
        if found is None:
            remaining_ref.append((ref_part, ref_info))
            continue
        tgt_part, _ = tgt.items.pop(found)
        result.matched.append((ref_part, tgt_part))
        result.methods.append(method)
    ref.items = remaining_ref


def _voice_keys(info: PartInfo) -> set[str]:
    voice = _voice(info)
    return {voice} if voice else set()


def _id_keys(info: PartInfo) -> set[str]:
    return {info.id} if not info.name.strip() else set()


def _match_by_range(result: PartMatchResult, ref: _Side, tgt: _Side, pitch_of: Callable) -> None:
    if len(ref.items) < 2 or len(tgt.items) < 2:
        return
    ref_pitch = [pitch_of(part) for part, _ in ref.items]
    tgt_pitch = [pitch_of(part) for part, _ in tgt.items]

    def nearest(value, candidates):
        options = [(abs(value - other), index) for index, other in enumerate(candidates) if other is not None]
        return min(options)[1] if options and value is not None else None

    pairs = []
    for i, value in enumerate(ref_pitch):
        j = nearest(value, tgt_pitch)
        if j is not None and nearest(tgt_pitch[j], ref_pitch) == i:
            pairs.append((i, j))
    for i, j in pairs:
        result.matched.append((ref.items[i][0], tgt.items[j][0]))
        result.methods.append(BY_RANGE)
    taken_ref = {i for i, _ in pairs}
    taken_tgt = {j for _, j in pairs}
    ref.items = [item for i, item in enumerate(ref.items) if i not in taken_ref]
    tgt.items = [item for j, item in enumerate(tgt.items) if j not in taken_tgt]


def match_parts(
    reference_parts,
    target_parts,
    reference_infos: Optional[Sequence[PartInfo]] = None,
    target_infos: Optional[Sequence[PartInfo]] = None,
    pitch_of: Callable = median_pitch,
) -> PartMatchResult:
    """Match parts between two lists of music21 Part objects.

    ``*_infos`` are the parts' stable IDs and names (``music21_part_infos`` by default);
    ``pitch_of`` gives a part's typical pitch for the range tier.
    """
    reference_parts, target_parts = list(reference_parts), list(target_parts)
    ref = _Side(reference_parts, reference_infos or music21_part_infos(reference_parts))
    tgt = _Side(target_parts, target_infos or music21_part_infos(target_parts))
    result = PartMatchResult()

    _match_by_key(result, ref, tgt, _name_keys, BY_NAME)
    _match_by_key(result, ref, tgt, _voice_keys, BY_VOICE)
    _match_by_key(result, ref, tgt, _id_keys, BY_ID)
    _match_by_range(result, ref, tgt, pitch_of)

    for (ref_part, _), (tgt_part, _) in zip(ref.items, tgt.items):
        result.matched.append((ref_part, tgt_part))
        result.methods.append(BY_POSITION)
    count = min(len(ref.items), len(tgt.items))
    result.missing.extend(part for part, _ in ref.items[count:])
    result.extra.extend(part for part, _ in tgt.items[count:])

    # Report pairs in reference score order, whichever tier made them.
    order = {id(part): index for index, part in enumerate(reference_parts)}
    ranked = sorted(zip(result.matched, result.methods), key=lambda item: order[id(item[0][0])])
    result.matched = [pair for pair, _ in ranked]
    result.methods = [method for _, method in ranked]
    return result
