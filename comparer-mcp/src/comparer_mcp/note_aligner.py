"""Edit-distance alignment of two note sequences (one voice of one measure), onset-aware.

Wagner-Fischer dynamic programming (docs/architecture.md section 3, Layer 4). Leaving a note unpaired
(insertion or deletion) costs 1. Pairing two notes costs what differs: nothing for equal notes,
0.5 when only the pitch or only the duration differs, 1 when both do, plus 0.5 when they start
at different onsets. So a transposed melody pairs note by note (eight pitch changes), instead of
sliding one note sideways to match equal pitches at other onsets. Each pair is classified as
MATCH, PITCH_CHANGE, DURATION_CHANGE or SUBSTITUTION by which dimension(s) differ.
"""

from dataclasses import dataclass
from typing import Optional

from sheet_music_mcp_core.errors import ProcessingError

from comparer_mcp.deadline import Check, no_limit
from comparer_mcp.utils import as_event, note_signature

INDEL_COST = 1.0
_PARTIAL_COST = 0.5
_ONSET_COST = 0.5
_EPSILON = 1e-9
# The table of one voice of one bar: 3000 notes against 3000, a few hundred MB at worst.
MAX_CELLS = 9_000_000


@dataclass
class AlignedNote:
    """One step of the alignment between a reference and target note sequence."""

    # MATCH | PITCH_CHANGE | DURATION_CHANGE | SUBSTITUTION | REST_CHANGE | INSERTION | DELETION
    operation: str
    reference: Optional[object]  # note event (or music21 note/rest/chord), None for INSERTION
    target: Optional[object]  # note event (or music21 note/rest/chord), None for DELETION


def _classify(ref_note, tgt_note) -> str:
    ref_pitches, ref_duration, ref_rest = note_signature(ref_note)
    tgt_pitches, tgt_duration, tgt_rest = note_signature(tgt_note)

    if ref_rest != tgt_rest:
        return "REST_CHANGE"  # a note replaced by a rest, or a rest by a note
    if ref_pitches == tgt_pitches and ref_duration == tgt_duration:
        return "MATCH"
    if ref_pitches == tgt_pitches:
        return "DURATION_CHANGE"
    if ref_duration == tgt_duration:
        return "PITCH_CHANGE"
    return "SUBSTITUTION"


def _pair_cost(ref_signature, tgt_signature, ref_onset: float, tgt_onset: float) -> float:
    ref_pitches, ref_duration, _ = ref_signature
    tgt_pitches, tgt_duration, _ = tgt_signature
    differing = (ref_pitches != tgt_pitches) + (ref_duration != tgt_duration)
    content = (0.0, _PARTIAL_COST, 1.0)[differing]
    return content + (0.0 if abs(ref_onset - tgt_onset) < 1e-6 else _ONSET_COST)


def align_notes(reference: list, target: list, check: Check = no_limit) -> list[AlignedNote]:
    """Align two sequences of note events (or music21 notes/rests/chords) via edit distance.

    ``check`` is called for every row and may raise to stop. More than ``MAX_CELLS`` pairs are
    refused (INVALID_INPUT) before the table is allocated.
    """
    n, m = len(reference), len(target)
    if n * m > MAX_CELLS:
        raise ProcessingError(
            f"A bar has too many notes in one voice to compare ({n} and {m}).",
            "INVALID_INPUT",
            hint="Check that the score is divided into bars.",
        )

    signatures_ref = [note_signature(r) for r in reference]
    signatures_tgt = [note_signature(t) for t in target]
    onsets_ref = [as_event(r).offset for r in reference]
    onsets_tgt = [as_event(t).offset for t in target]

    def cost(i: int, j: int) -> float:
        return _pair_cost(signatures_ref[i], signatures_tgt[j], onsets_ref[i], onsets_tgt[j])

    # dp[i][j] = cost of aligning reference[:i] with target[:j]
    dp = [[0.0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        dp[i][0] = i * INDEL_COST
    for j in range(1, m + 1):
        dp[0][j] = j * INDEL_COST

    for i in range(1, n + 1):
        check()
        for j in range(1, m + 1):
            dp[i][j] = min(
                dp[i - 1][j] + INDEL_COST,  # deletion
                dp[i][j - 1] + INDEL_COST,  # insertion
                dp[i - 1][j - 1] + cost(i - 1, j - 1),  # match / change
            )

    ops: list[AlignedNote] = []
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and abs(dp[i][j] - (dp[i - 1][j - 1] + cost(i - 1, j - 1))) < _EPSILON:
            kind = _classify(reference[i - 1], target[j - 1])
            ops.append(AlignedNote(kind, reference[i - 1], target[j - 1]))
            i -= 1
            j -= 1
        elif i > 0 and abs(dp[i][j] - (dp[i - 1][j] + INDEL_COST)) < _EPSILON:
            ops.append(AlignedNote("DELETION", reference[i - 1], None))
            i -= 1
        else:
            ops.append(AlignedNote("INSERTION", None, target[j - 1]))
            j -= 1

    ops.reverse()
    return ops
