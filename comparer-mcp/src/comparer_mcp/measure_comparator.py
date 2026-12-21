"""Key/time signature comparison and voice grouping for comparer-mcp.

Phase 2 (docs/PLAN.md): key/time signature diffs with measure locations, plus
voice-aware grouping so note_aligner can align voice-by-voice instead of a
single sequence with every voice's notes interleaved by offset (Phase 1
behaviour, see docs/HANDOVER.md).
"""

from typing import NamedTuple, Optional

from music21 import key as key_mod
from music21 import meter as meter_mod
from sheet_music_mcp_core.measure_index import MeasureIndex

from comparer_mcp.measure_aligner import MeasureContent, MeasurePair, pair_by_position
from comparer_mcp.models import SignatureDiff
from comparer_mcp.utils import note_signature


def _key_repr(ks) -> str:
    """Human-readable key signature, e.g. 'G major' or '2 sharps'.

    music21.key.Key (tonic + mode known) renders as 'G major' via str(); a
    bare music21.key.KeySignature (fifths only, no mode) does not, so it is
    described by its sharps/flats count instead.
    """
    if getattr(ks, "tonic", None) is not None:
        return str(ks)
    sharps = ks.sharps
    if sharps == 0:
        return "0 sharps"
    count = abs(sharps)
    kind = "sharp" if sharps > 0 else "flat"
    return f"{count} {kind}{'s' if count != 1 else ''}"


def _time_repr(ts) -> str:
    return ts.ratioString


class _SignatureState(NamedTuple):
    """The signature in force at one measure, and whether the measure sets it."""

    changed: bool
    value: Optional[str]


def _signature_states(part, cls, repr_fn) -> list[_SignatureState]:
    """Per measure position: the value in force (carried forward) and whether it is set there."""
    states = []
    current = None
    for measure in part.getElementsByClass("Measure"):
        found = list(measure.getElementsByClass(cls))
        if found:
            current = repr_fn(found[-1])
        states.append(_SignatureState(bool(found), current))
    return states


def diff_signatures(
    ref_states: list[_SignatureState],
    tgt_states: list[_SignatureState],
    pairs: list[MeasurePair],
    ref_index: MeasureIndex,
) -> list[SignatureDiff]:
    """Differences at the change points of either side, walking the aligned measures.

    A change in a measure that has no counterpart (added or missing) is compared at the next
    compared pair. Reported at the reference measure's bar number.
    """
    diffs = []
    pending = True  # the first compared pair always compares the opening signatures
    for pair in pairs:
        if pair.reference is not None and ref_states[pair.reference].changed:
            pending = True
        if pair.target is not None and tgt_states[pair.target].changed:
            pending = True
        if pair.reference is None or pair.target is None or not pending:
            continue
        pending = False
        ref_value = ref_states[pair.reference].value
        tgt_value = tgt_states[pair.target].value
        if ref_value != tgt_value:
            diffs.append(
                SignatureDiff(
                    measure_number=ref_index[pair.reference].bar,
                    reference_value=ref_value,
                    target_value=tgt_value,
                )
            )
    return diffs


def _compare_signatures(ref_part, tgt_part, cls, repr_fn, pairs) -> list[SignatureDiff]:
    ref_states = _signature_states(ref_part, cls, repr_fn)
    tgt_states = _signature_states(tgt_part, cls, repr_fn)
    if pairs is None:
        pairs = pair_by_position(len(ref_states), len(tgt_states))
    return diff_signatures(ref_states, tgt_states, pairs, MeasureIndex.from_music21(ref_part))


def compare_key_signatures(ref_part, tgt_part, pairs: Optional[list[MeasurePair]] = None) -> list[SignatureDiff]:
    """Key signature differences at the measures where either part's key signature changes.

    ``pairs`` is the measure alignment (positions); by default measures are paired by position.
    """
    return _compare_signatures(ref_part, tgt_part, key_mod.KeySignature, _key_repr, pairs)


def compare_time_signatures(ref_part, tgt_part, pairs: Optional[list[MeasurePair]] = None) -> list[SignatureDiff]:
    """Time signature differences at the measures where either part's time signature changes."""
    return _compare_signatures(ref_part, tgt_part, meter_mod.TimeSignature, _time_repr, pairs)


def measure_voices(measure) -> dict:
    """Map voice number -> ordered list of notes/rests within that voice.

    A measure with no explicit multi-voice content (measure.voices empty) is
    treated as a single voice numbered 1.
    """
    voices = measure.voices
    if not voices:
        return {1: sorted(measure.notesAndRests, key=lambda n: n.offset)}

    result = {}
    for v in voices:
        try:
            vid = int(v.id)
        except (TypeError, ValueError):
            vid = v.id
        result[vid] = sorted(v.notesAndRests, key=lambda n: n.offset)
    return result


def match_voices(ref_voices: dict, tgt_voices: dict) -> list[tuple]:
    """Pair up voices between a reference and target measure.

    Cascade: 1) same voice number, 2) positional fallback for whatever is
    left on both sides. Voices with no counterpart are paired against an
    empty list (all their notes surface as INSERTION/DELETION).

    Returns a list of (voice_number, ref_notes, tgt_notes) triples.
    """
    ref_ids = sorted(ref_voices, key=str)
    tgt_ids = sorted(tgt_voices, key=str)

    matched_ids = [vid for vid in ref_ids if vid in tgt_voices]
    unmatched_ref = [vid for vid in ref_ids if vid not in tgt_voices]
    unmatched_tgt = [vid for vid in tgt_ids if vid not in ref_voices]

    pairs = [(vid, ref_voices[vid], tgt_voices[vid]) for vid in matched_ids]

    n = min(len(unmatched_ref), len(unmatched_tgt))
    for ref_vid, tgt_vid in zip(unmatched_ref[:n], unmatched_tgt[:n]):
        pairs.append((ref_vid, ref_voices[ref_vid], tgt_voices[tgt_vid]))
    for ref_vid in unmatched_ref[n:]:
        pairs.append((ref_vid, ref_voices[ref_vid], []))
    for tgt_vid in unmatched_tgt[n:]:
        pairs.append((tgt_vid, [], tgt_voices[tgt_vid]))

    return pairs


def measure_content(measure) -> MeasureContent:
    """The notes of ``measure`` as ``(voice, onset, note signature)`` items, for measure alignment."""
    items = []
    for voice, notes in measure_voices(measure).items():
        for element in notes:
            items.append((str(voice), round(float(element.offset), 6), note_signature(element)))
    return MeasureContent(tuple(sorted(items, key=repr)))
