"""Key/time signature comparison and voice grouping for comparer-mcp.

Phase 2 (docs/PLAN.md): key/time signature diffs with measure locations, plus
voice-aware grouping so note_aligner can align voice-by-voice instead of a
single sequence with every voice's notes interleaved by offset (Phase 1
behaviour, see docs/HANDOVER.md).
"""

import operator
from typing import Callable, NamedTuple, Optional

from music21 import harmony as harmony_mod
from music21 import key as key_mod
from music21 import meter as meter_mod
from sheet_music_mcp_core.measure_index import MeasureIndex

from comparer_mcp.events import NoteEvent, fill_gaps, voice_events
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


class _Key(NamedTuple):
    """A key signature: its sharps (negative for flats) and its mode when written."""

    sharps: int
    mode: Optional[str]
    text: str


def _key_value(ks) -> _Key:
    mode = getattr(ks, "mode", None) if getattr(ks, "tonic", None) is not None else None
    return _Key(ks.sharps, mode, _key_repr(ks))


def _same_key(a: _Key, b: _Key) -> bool:
    """Same number of sharps; the modes count only when both sides write one."""
    return a.sharps == b.sharps and (a.mode is None or b.mode is None or a.mode == b.mode)


class _Time(NamedTuple):
    text: str


def _time_value(ts) -> _Time:
    return _Time(_time_repr(ts))


class _SignatureState(NamedTuple):
    """The signature in force at one measure (with a ``text`` to show), and whether the measure sets it."""

    changed: bool
    value: Optional[NamedTuple]


def _signature_states(part, cls, value_fn) -> list[_SignatureState]:
    """Per measure position: the value in force (carried forward) and whether it is set there."""
    states = []
    current = None
    for measure in part.getElementsByClass("Measure"):
        found = list(measure.getElementsByClass(cls))
        if found:
            current = value_fn(found[-1])
        states.append(_SignatureState(bool(found), current))
    return states


def diff_signatures(
    ref_states: list[_SignatureState],
    tgt_states: list[_SignatureState],
    pairs: list[MeasurePair],
    ref_index: MeasureIndex,
    same: Callable = operator.eq,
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
        if ref_value is None and tgt_value is None:
            continue
        if ref_value is None or tgt_value is None or not same(ref_value, tgt_value):
            diffs.append(
                SignatureDiff(
                    measure_number=ref_index[pair.reference].bar,
                    reference_value=ref_value.text if ref_value is not None else None,
                    target_value=tgt_value.text if tgt_value is not None else None,
                )
            )
    return diffs


def _compare_signatures(ref_part, tgt_part, cls, value_fn, pairs, same=operator.eq) -> list[SignatureDiff]:
    ref_states = _signature_states(ref_part, cls, value_fn)
    tgt_states = _signature_states(tgt_part, cls, value_fn)
    if pairs is None:
        pairs = pair_by_position(len(ref_states), len(tgt_states))
    return diff_signatures(ref_states, tgt_states, pairs, MeasureIndex.from_music21(ref_part), same)


def compare_key_signatures(ref_part, tgt_part, pairs: Optional[list[MeasurePair]] = None) -> list[SignatureDiff]:
    """Key signature differences at the measures where either part's key signature changes.

    ``pairs`` is the measure alignment (positions); by default measures are paired by position.
    """
    return _compare_signatures(ref_part, tgt_part, key_mod.KeySignature, _key_value, pairs, _same_key)


def compare_time_signatures(ref_part, tgt_part, pairs: Optional[list[MeasurePair]] = None) -> list[SignatureDiff]:
    """Time signature differences at the measures where either part's time signature changes."""
    return _compare_signatures(ref_part, tgt_part, meter_mod.TimeSignature, _time_value, pairs)


def _notes_and_rests(stream) -> list:
    """Notes, chords and rests in offset order; chord symbols (harmony) are not notes."""
    return sorted(
        (element for element in stream.notesAndRests if not isinstance(element, harmony_mod.Harmony)),
        key=lambda element: element.offset,
    )


def measure_voices(measure) -> dict:
    """Map voice number -> ordered list of notes/rests within that voice.

    A measure with no explicit multi-voice content (measure.voices empty) is
    treated as a single voice numbered 1. Chord symbols are left out.
    """
    voices = measure.voices
    if not voices:
        return {1: _notes_and_rests(measure)}

    result = {}
    for v in voices:
        try:
            vid = int(v.id)
        except (TypeError, ValueError):
            vid = v.id
        result[vid] = _notes_and_rests(v)
    return result


def voice_ordinals(voice_ids) -> dict[str, int]:
    """A whole number for every voice ID: numbers keep their value, names ("a", "alto") follow the
    highest number in sorted order, so the same IDs always get the same numbers."""
    ids = sorted({str(voice_id) for voice_id in voice_ids})
    numeric = {voice_id: int(voice_id) for voice_id in ids if voice_id.isdigit()}
    named = [voice_id for voice_id in ids if voice_id not in numeric]
    start = max(numeric.values(), default=0)
    return {**numeric, **{voice_id: start + rank for rank, voice_id in enumerate(named, 1)}}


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


def measure_events(measure) -> dict[object, list[NoteEvent]]:
    """Map voice number -> the voice's note events (tie chains merged), as ``measure_voices``.

    Gaps in a voice (``<forward>``) are filled with rests up to the end of the measure's longest
    voice, so they equal explicit rests.
    """
    events = {voice: voice_events(notes) for voice, notes in measure_voices(measure).items()}
    end = max(
        (event.offset + event.quarter_length for voice_events_ in events.values() for event in voice_events_),
        default=0.0,
    )
    return {voice: fill_gaps(voice_events_, end) for voice, voice_events_ in events.items()}


def measure_content(measure) -> MeasureContent:
    """The notes of ``measure`` as ``(voice, onset, note signature)`` items, for measure alignment."""
    items = []
    for voice, events in measure_events(measure).items():
        for event in events:
            items.append((str(voice), round(event.offset, 6), note_signature(event)))
    return MeasureContent(tuple(sorted(items, key=repr)))
