"""
Core comparison engine for comparer-mcp.

No MCP SDK imports here — this module is independently unit-testable, per
docs/architecture.md §2.

Orchestrates the layered comparison pipeline:
    part_matcher.match_parts()   -> matched/missing/extra parts
    measure_aligner                  -> which measure is compared with which (by position)
    note_aligner.align_notes()   -> per-measure note-level diff operations

Phase 1 scope (see docs/PLAN.md): part + measure + note-level comparison and
a weighted similarity score. Phase 2 adds key/time signature diffs,
voice-aware alignment, and articulation comparison.
"""

from pathlib import Path
from typing import NamedTuple, Optional

from music21 import converter
from sheet_music_mcp_core.errors import ProcessingError, public_message  # re-exported for server.py
from sheet_music_mcp_core.measure_index import MeasureIndex, MeasureRef
from sheet_music_mcp_core.measures import parse_range
from sheet_music_mcp_core.params import aliased
from sheet_music_mcp_core.parts import PartSelectionError, music21_part_infos, resolve_parts
from sheet_music_mcp_core.repeats import check_played_length

from comparer_mcp.measure_comparator import (
    compare_key_signatures,
    compare_time_signatures,
    match_voices,
    measure_content,
    measure_events,
    voice_ordinals,
)
from comparer_mcp.beats import BeatClock, time_signatures_in_force
from comparer_mcp.deadline import Check, Deadline, max_seconds, no_limit
from comparer_mcp.measure_aligner import MeasurePair, align_parts
from comparer_mcp.measure_selection import MeasureRange
from comparer_mcp.models import (
    ComparisonResult,
    ComparisonSummary,
    MeasureDiff,
    NoteDiff,
    PartDiff,
)
from comparer_mcp.note_aligner import align_notes
from comparer_mcp.note_attributes import (
    ARTICULATION_CHANGE,
    ATTRIBUTE_OPERATIONS,
    LYRIC_CHANGE,
    SPELLING,
    TIE_CHANGE,
    attribute_changes,
)
from comparer_mcp.part_matcher import GUESSED, match_parts
from comparer_mcp.pitches import pitch_keys
from comparer_mcp.utils import as_event, note_to_info, validate_musicxml

# Note-diff operations that count as "partial matches" in the note-score term
# of the similarity formula (docs/architecture.md §5): right on one axis,
# wrong on the other.
_PARTIAL_MATCH_OPS = {"PITCH_CHANGE", "DURATION_CHANGE"}
# Right in pitch and duration, different in notation (lyric, tie, articulation, spelling): between
# a match and a partial match, so a lyric change lowers the score less than a pitch change.
_ATTRIBUTE_CHANGE_CREDIT = 0.75
_PARTIAL_MATCH_CREDIT = 0.5

_STRUCTURE_WEIGHT = 0.3
_NOTE_WEIGHT = 0.7

# The compared set was empty: no measure and no note of either score was in scope. The score is
# 0 with this warning rather than a perfect score for comparing nothing (CMP-2).
NOTHING_COMPARED_WARNING = (
    "Nothing was compared: no measure of either score is in the selected parts and measures, "
    "so the similarity score is 0."
)


# Input formats (docs/requirements.md "Interfaces"): .musicxml, .xml, or
# compressed .mxl. compare_files() rejects anything else up front rather than
# letting an unrelated file type fall through to a generic parse failure
# (INVALID_INPUT) — see docs/HANDOVER.md "Known gotchas".
_SUPPORTED_FILE_EXTENSIONS = {".musicxml", ".xml", ".mxl"}


_TIMEWISE_HINT = (
    "Convert the score to score-partwise MusicXML first (re-export it from the notation program, "
    "or apply the MusicXML timewise-to-partwise stylesheet)."
)


def _parse_score_from_string(xml_str: str):
    ok, reason = validate_musicxml(xml_str)
    if not ok:
        raise ProcessingError(reason, "INVALID_INPUT")
    if "<score-partwise" not in xml_str:
        # music21 reads only score-partwise; say so before its parser does, in words.
        raise ProcessingError(
            "score-timewise MusicXML is not supported; only score-partwise can be compared.",
            "UNSUPPORTED_FORMAT",
            hint=_TIMEWISE_HINT,
        )
    try:
        return converter.parseData(xml_str, format="musicxml")
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to parse MusicXML"), "INVALID_INPUT")


def _parse_pair(reference_xml: str, target_xml: str, options: Optional[dict], check: Check):
    """Both scores parsed, after refusing repeats that options.expand_repeats could not play out."""
    scores = []
    for xml in (reference_xml, target_xml):
        if (options or {}).get("expand_repeats") and validate_musicxml(xml)[0]:
            check_played_length(xml)
        scores.append(_parse_score_from_string(xml))
        check()
    return tuple(scores)


def _parse_score_from_path(path: Path):
    # music21's path-based parser auto-detects and decompresses .mxl, unlike
    # the raw-string path above — so file input goes through this instead of
    # reading text and reusing _parse_score_from_string.
    try:
        return converter.parse(str(path))
    except Exception as e:
        raise ProcessingError(public_message(e, "Failed to parse MusicXML file"), "INVALID_INPUT")


def _interval_error(op) -> Optional[int]:
    """Signed semitones from reference to target (+2: the target is a whole tone higher).

    For chords, every note must have moved by the same interval; otherwise, and for rests and
    unpitched notes, None.
    """
    if op.reference is None or op.target is None:
        return None
    ref_keys = pitch_keys(as_event(op.reference).first) if not as_event(op.reference).is_rest else ()
    tgt_keys = pitch_keys(as_event(op.target).first) if not as_event(op.target).is_rest else ()
    if not ref_keys or len(ref_keys) != len(tgt_keys):
        return None
    if any(kind != 0 for kind, _, _ in (*ref_keys, *tgt_keys)):
        return None  # unpitched
    shifts = {tgt[1] - ref[1] for ref, tgt in zip(ref_keys, tgt_keys)}
    return shifts.pop() if len(shifts) == 1 else None


def _validate_part_filter(part_filter) -> None:
    if part_filter is None:
        return
    if not isinstance(part_filter, list) or not all(isinstance(n, str) for n in part_filter):
        raise ProcessingError(
            "options.parts must be a list of strings (part IDs, names or voices).",
            "INVALID_PARAMETER",
        )


def _select_parts(requested, reference_parts, reference_infos, target_parts, target_infos):
    """Resolve options.parts against the reference score (IDs, names or voices), then find each
    selected part in the target through the same shared resolver: by its name (so "Soprano" finds
    "S" or "Sop."), or by its ID when it has no name. A selected part the target lacks is reported
    missing."""
    wanted = set(resolve_parts(requested, reference_infos))
    selected = [(p, i) for p, i in zip(reference_parts, reference_infos) if i.id in wanted]
    target_ids: list[str] = []
    for _, info in selected:
        try:
            found = resolve_parts([info.name or info.id], target_infos)
        except PartSelectionError:
            continue
        target_ids.extend(part_id for part_id in found if part_id not in target_ids)
    targets = [p for p, i in zip(target_parts, target_infos) if i.id in target_ids]
    return [p for p, _ in selected], targets


def _part_label(info) -> str:
    return info.name or info.id


def _expand_repeats(score, label: str):
    try:
        expanded = score.expandRepeats()
    except Exception as e:
        raise ProcessingError(public_message(e, f"Failed to expand repeats in {label} score"), "PROCESSING_FAILED")
    # expandRepeats() keeps each repeated measure's original number (e.g.
    # 1, 2, 1, 2), which would collide in _measure_map's number -> Measure
    # dict. Renumber sequentially so every unfolded measure survives.
    for part in expanded.parts:
        for i, measure in enumerate(part.getElementsByClass("Measure"), start=1):
            measure.number = i
    return expanded


def _apply_score_options(reference, target, options: Optional[dict]):
    """Apply options.expand_repeats / options.normalize_pitch (score-level
    transforms) and validate options.parts / options.measures (or their deprecated aliases
    options.part_filter / options.measure_range).

    options.measures filters the differences by measure number; unlike the other servers'
    ``measures``, it does not cut the scores (docs/research/ux-wave3-plan.md §3.4).

    expand_repeats and normalize_pitch return new music21 Score objects
    (music21 does not mutate in place), so the transformed reference/target
    must be returned and used for everything downstream — including
    annotation export, which needs to color notes on the same objects that
    were actually compared.
    """
    options = options or {}
    measures = parse_range(aliased(options, "measures", "measure_range"), param="options.measures")
    requested_parts = aliased(options, "parts", "part_filter")
    _validate_part_filter(requested_parts)

    if options.get("expand_repeats"):
        reference = _expand_repeats(reference, "reference")
        target = _expand_repeats(target, "target")

    if options.get("normalize_pitch"):
        reference = reference.toSoundingPitch()
        target = target.toSoundingPitch()

    return (
        reference,
        target,
        requested_parts,
        measures,
        bool(options.get("ignore_articulations")),
    )


def _compare_measure(
    ref_id: MeasureRef,
    tgt_id: MeasureRef,
    ref_measure,
    tgt_measure,
    ref_clock: BeatClock,
    tgt_clock: BeatClock,
    ignore_articulations: bool = False,
    aligned_collector: Optional[list] = None,
    check: Check = no_limit,
) -> MeasureDiff:
    ref_voices = measure_events(ref_measure)
    tgt_voices = measure_events(tgt_measure)

    note_diffs = []
    ordinals = voice_ordinals([*ref_voices, *tgt_voices])
    for voice_id, ref_notes, tgt_notes in match_voices(ref_voices, tgt_voices):
        voice_number = ordinals[str(voice_id)]
        aligned = align_notes(ref_notes, tgt_notes, check=check)
        for op in aligned:
            ref_info = (
                note_to_info(op.reference, ignore_articulations) if op.reference is not None else None
            )
            tgt_info = (
                note_to_info(op.target, ignore_articulations) if op.target is not None else None
            )
            if op.reference is not None:
                beat = ref_clock.beat(as_event(op.reference).offset)
            else:
                beat = tgt_clock.beat(as_event(op.target).offset)
            operation, attributes = op.operation, []
            if operation == "MATCH":
                attributes = attribute_changes(ref_info, tgt_info)
                operation = attributes[0] if attributes else operation
            note_diff = NoteDiff(
                measure_number=ref_id.bar,
                beat=beat,
                voice=voice_number,
                operation=operation,
                reference=ref_info,
                target=tgt_info,
                interval_error=_interval_error(op),
                measure_label=ref_id.label,
                target_measure_number=tgt_id.bar,
                target_measure_label=tgt_id.label,
                attribute_changes=attributes,
            )
            note_diffs.append(note_diff)
            if aligned_collector is not None:
                aligned_collector.append((note_diff, op))
    note_diffs.sort(key=lambda ndiff: (ndiff.voice, ndiff.beat))

    similarity = _note_score(note_diffs)

    ref_voice_count = len(ref_measure.voices) or 1
    tgt_voice_count = len(tgt_measure.voices) or 1

    return MeasureDiff(
        measure_number=ref_id.bar,
        similarity_score=similarity,
        voice_count_reference=ref_voice_count,
        voice_count_target=tgt_voice_count,
        note_diffs=note_diffs,
        measure_label=ref_id.label,
        reference_position=ref_id.position,
        target_position=tgt_id.position,
        target_measure_number=tgt_id.bar,
        target_measure_label=tgt_id.label,
    )


def _credit(note_diff: NoteDiff) -> float:
    """How much one aligned pair counts towards the note score (docs/architecture.md §5)."""
    operation = note_diff.operation
    if operation == "MATCH":
        return 1.0
    if operation in ATTRIBUTE_OPERATIONS:
        return _ATTRIBUTE_CHANGE_CREDIT
    if operation in _PARTIAL_MATCH_OPS:
        return _PARTIAL_MATCH_CREDIT
    if operation == "REST_CHANGE" and note_diff.reference.duration == note_diff.target.duration:
        return _PARTIAL_MATCH_CREDIT  # the rhythm is right, as for a pitch change
    return 0.0


def _note_score(note_diffs: list, unmatched_notes: int = 0) -> float:
    """Credit of the aligned notes over every note in scope (docs/architecture.md section 5).

    ``unmatched_notes`` are the notes and rests of measures or parts only one score has: each
    counts as a deletion or insertion, with no credit. With no note at all in scope there is
    nothing to disagree on, so the note term is 1.
    """
    total = len(note_diffs) + unmatched_notes
    if not total:
        return 1.0
    return sum(_credit(ndiff) for ndiff in note_diffs) / total


def _event_count(measure) -> int:
    """Notes, chords and rests in one measure, as the note aligner counts them."""
    return sum(len(events) for events in measure_events(measure).values())


class _PartOutcome(NamedTuple):
    diff: PartDiff
    unmatched_notes: int  # notes and rests of the part's missing and extra measures


class _Unmatched(NamedTuple):
    """In-scope measures and notes of a part that has no counterpart in the other score."""

    measures: int
    notes: int


def _unmatched_part(part, measure_range: MeasureRange) -> _Unmatched:
    in_scope = [
        measure
        for ref, measure in zip(MeasureIndex.from_music21(part), _measures_of(part))
        if measure_range.contains_bar(ref.bar)
    ]
    return _Unmatched(len(in_scope), sum(_event_count(measure) for measure in in_scope))


def _compare_part(
    ref_part,
    tgt_part,
    ref_info,
    tgt_info,
    pairs: list[MeasurePair],
    measures: Optional[tuple[int, int]] = None,
    ignore_articulations: bool = False,
    aligned_collector: Optional[list] = None,
    check: Check = no_limit,
) -> _PartOutcome:
    ref_measures = _measures_of(ref_part)
    tgt_measures = _measures_of(tgt_part)
    ref_meters = time_signatures_in_force(ref_measures)
    tgt_meters = time_signatures_in_force(tgt_measures)
    ref_index = MeasureIndex.from_music21(ref_part)
    tgt_index = MeasureIndex.from_music21(tgt_part)
    measure_range = MeasureRange(measures)
    measure_range.check(ref_index)
    measure_range.check(tgt_index)

    measure_diffs = []
    missing: list[MeasureRef] = []
    extra: list[MeasureRef] = []

    for pair in pairs:
        check()
        ref_id = ref_index[pair.reference] if pair.reference is not None else None
        tgt_id = tgt_index[pair.target] if pair.target is not None else None
        if not measure_range.contains(ref_id, tgt_id):
            continue
        if ref_id is None:
            extra.append(tgt_id)
        elif tgt_id is None:
            missing.append(ref_id)
        else:
            measure_diffs.append(
                _compare_measure(
                    ref_id,
                    tgt_id,
                    ref_measures[pair.reference],
                    tgt_measures[pair.target],
                    BeatClock(ref_measures[pair.reference], ref_meters[pair.reference]),
                    BeatClock(tgt_measures[pair.target], tgt_meters[pair.target]),
                    ignore_articulations,
                    aligned_collector,
                    check,
                )
            )

    all_note_diffs = [ndiff for md in measure_diffs for ndiff in md.note_diffs]
    unmatched_notes = sum(_event_count(ref_measures[ref.position]) for ref in missing) + sum(
        _event_count(tgt_measures[ref.position]) for ref in extra
    )
    note_score = _note_score(all_note_diffs, unmatched_notes)
    matched_measures = len(measure_diffs)
    ref_count = sum(1 for ref in ref_index if measure_range.contains_bar(ref.bar))
    tgt_count = sum(1 for ref in tgt_index if measure_range.contains_bar(ref.bar))
    total_measures = max(ref_count, tgt_count) or 1
    structure_score = matched_measures / total_measures
    similarity = _STRUCTURE_WEIGHT * structure_score + _NOTE_WEIGHT * note_score

    key_sig_diffs = compare_key_signatures(ref_part, tgt_part, pairs)
    time_sig_diffs = compare_time_signatures(ref_part, tgt_part, pairs)
    if measures:
        start, end = measures
        key_sig_diffs = [d for d in key_sig_diffs if start <= d.measure_number <= end]
        time_sig_diffs = [d for d in time_sig_diffs if start <= d.measure_number <= end]

    diff = PartDiff(
        part_name=ref_info.name or tgt_info.name or ref_info.id,
        reference_part_id=ref_info.id,
        target_part_id=tgt_info.id,
        similarity_score=similarity,
        key_sig_diffs=key_sig_diffs,
        time_sig_diffs=time_sig_diffs,
        measure_diffs=measure_diffs,
        measures_missing=[ref.bar for ref in missing],
        measures_extra=[ref.bar for ref in extra],
        measures_missing_labels=[ref.label for ref in missing],
        measures_extra_labels=[ref.label for ref in extra],
    )
    return _PartOutcome(diff, unmatched_notes)


def _measures_of(part) -> list:
    return list(part.getElementsByClass("Measure"))


def _measure_alignments(matched_pairs, check: Check = no_limit) -> list[list[MeasurePair]]:
    """For each matched part pair, which reference measure is compared with which target one."""

    def contents(part) -> list:
        found = []
        for measure in _measures_of(part):
            check()
            found.append(measure_content(measure))
        return found

    return align_parts([(contents(ref), contents(tgt)) for ref, tgt in matched_pairs], check)


def _quoted(info) -> str:
    return f"'{info.name}'" if info.name else info.id


def _part_match_warnings(match_result, info_of: dict) -> list[str]:
    """One warning per part pair matched by a guess (pitch range or position) rather than by name."""
    warnings = []
    for (ref, tgt), method in zip(match_result.matched, match_result.methods):
        if method in GUESSED:
            warnings.append(
                f"Reference part {_quoted(info_of[id(ref)])} was compared with target part "
                f"{_quoted(info_of[id(tgt)])} by {method}, not by name; check that they are the same part."
            )
    return warnings


def _build_summary(match_result, part_diffs: list, info_of: dict) -> ComparisonSummary:
    all_note_diffs = [ndiff for pd in part_diffs for md in pd.measure_diffs for ndiff in md.note_diffs]

    def _count(op):
        return sum(1 for ndiff in all_note_diffs if ndiff.operation == op)

    measures_missing = sum(len(pd.measures_missing) for pd in part_diffs)
    measures_extra = sum(len(pd.measures_extra) for pd in part_diffs)
    total_measures = sum(len(pd.measure_diffs) for pd in part_diffs) + measures_missing + measures_extra

    return ComparisonSummary(
        total_parts_reference=len(match_result.matched) + len(match_result.missing),
        total_parts_target=len(match_result.matched) + len(match_result.extra),
        parts_matched=len(match_result.matched),
        parts_missing=[_part_label(info_of[id(p)]) for p in match_result.missing],
        parts_extra=[_part_label(info_of[id(p)]) for p in match_result.extra],
        total_measures=total_measures,
        measures_missing=measures_missing,
        measures_extra=measures_extra,
        total_notes_compared=len(all_note_diffs),
        notes_identical=_count("MATCH"),
        notes_pitch_changed=_count("PITCH_CHANGE"),
        notes_duration_changed=_count("DURATION_CHANGE"),
        notes_substituted=_count("SUBSTITUTION"),
        notes_missing=_count("DELETION"),
        notes_extra=_count("INSERTION"),
        key_signature_diffs=sum(len(pd.key_sig_diffs) for pd in part_diffs),
        time_signature_diffs=sum(len(pd.time_sig_diffs) for pd in part_diffs),
        notes_lyric_changed=_count(LYRIC_CHANGE),
        notes_tie_changed=_count(TIE_CHANGE),
        notes_articulation_changed=_count(ARTICULATION_CHANGE),
        notes_spelling_changed=_count(SPELLING),
        notes_rest_changed=_count("REST_CHANGE"),
    )


def _overall_similarity(
    match_result, outcomes: list[_PartOutcome], unmatched_parts: list[_Unmatched]
) -> Optional[float]:
    """The weighted score of docs/architecture.md section 5, or None when nothing was in scope."""
    part_diffs = [outcome.diff for outcome in outcomes]
    total_parts = max(
        len(match_result.matched) + len(match_result.missing),
        len(match_result.matched) + len(match_result.extra),
    ) or 1
    part_structure_score = len(match_result.matched) / total_parts

    all_note_diffs = [ndiff for pd in part_diffs for md in pd.measure_diffs for ndiff in md.note_diffs]
    unmatched_notes = sum(outcome.unmatched_notes for outcome in outcomes) + sum(
        part.notes for part in unmatched_parts
    )
    note_score = _note_score(all_note_diffs, unmatched_notes)

    total_measure_positions = sum(
        len(pd.measure_diffs) + len(pd.measures_missing) + len(pd.measures_extra) for pd in part_diffs
    )
    matched_measure_positions = sum(len(pd.measure_diffs) for pd in part_diffs)
    measure_structure_score = (
        matched_measure_positions / total_measure_positions if total_measure_positions else 1.0
    )

    if not total_measure_positions and not any(part.measures for part in unmatched_parts):
        return None
    structure_score = part_structure_score * measure_structure_score
    return _STRUCTURE_WEIGHT * structure_score + _NOTE_WEIGHT * note_score


def _compare_scores(
    reference,
    target,
    options: Optional[dict] = None,
    aligned_collector: Optional[list] = None,
    check: Check = no_limit,
):
    """Returns (ComparisonResult, reference, target) — reference/target are
    returned because options.expand_repeats/normalize_pitch produce new
    Score objects (music21 does not transform in place); callers that need
    to act on the same notes that were actually compared (e.g. annotation)
    must use these, not the objects originally passed in. ``check`` may raise to stop the work."""
    check()
    reference, target, part_filter, measures, ignore_articulations = _apply_score_options(
        reference, target, options
    )
    check()

    # Stable MusicXML part IDs, never music21's part.id (docs/conventions.md, Part Selection)
    reference_parts = list(reference.parts)
    target_parts = list(target.parts)
    reference_infos = music21_part_infos(reference_parts)
    target_infos = music21_part_infos(target_parts)
    info_of = {
        id(part): info
        for part, info in [*zip(reference_parts, reference_infos), *zip(target_parts, target_infos)]
    }
    if part_filter:
        reference_parts, target_parts = _select_parts(
            part_filter, reference_parts, reference_infos, target_parts, target_infos
        )

    match_result = match_parts(
        reference_parts,
        target_parts,
        [info_of[id(p)] for p in reference_parts],
        [info_of[id(p)] for p in target_parts],
    )
    alignments = _measure_alignments(match_result.matched, check)
    outcomes = [
        _compare_part(
            ref, tgt, info_of[id(ref)], info_of[id(tgt)], pairs, measures, ignore_articulations,
            aligned_collector, check,
        )
        for (ref, tgt), pairs in zip(match_result.matched, alignments)
    ]
    part_diffs = [outcome.diff for outcome in outcomes]
    measure_range = MeasureRange(measures)
    unmatched_parts = [
        _unmatched_part(part, measure_range) for part in [*match_result.missing, *match_result.extra]
    ]
    similarity = _overall_similarity(match_result, outcomes, unmatched_parts)
    warnings = _part_match_warnings(match_result, info_of)
    if similarity is None:
        similarity = 0.0
        warnings.append(NOTHING_COMPARED_WARNING)

    result = ComparisonResult(
        similarity_score=similarity,
        summary=_build_summary(match_result, part_diffs, info_of),
        part_diffs=part_diffs,
        warnings=warnings,
    )
    return result, reference, target


def compare(reference_xml: str, target_xml: str, options: Optional[dict] = None) -> ComparisonResult:
    """Compare two MusicXML strings and return a full ComparisonResult.

    Raises ProcessingError PROCESSING_FAILED after ``COMPARER_MAX_SECONDS`` (deadline.py).
    """
    deadline = Deadline(max_seconds())
    reference, target = _parse_pair(reference_xml, target_xml, options, deadline.check)
    result, _, _ = _compare_scores(reference, target, options, check=deadline.check)
    return result


def compare_files(reference: str, target: str, options: Optional[dict] = None) -> ComparisonResult:
    """Compare two MusicXML files (.musicxml, .xml, or compressed .mxl) and
    return a full ComparisonResult."""
    ref_path = Path(reference)
    tgt_path = Path(target)

    if not ref_path.exists():
        raise ProcessingError(f"Reference file not found: {reference}", "FILE_NOT_FOUND")
    if not tgt_path.exists():
        raise ProcessingError(f"Target file not found: {target}", "FILE_NOT_FOUND")

    if ref_path.suffix.lower() not in _SUPPORTED_FILE_EXTENSIONS:
        raise ProcessingError(
            f"Unsupported file extension for reference file: {ref_path.suffix or '(none)'}. "
            f"Supported: {', '.join(sorted(_SUPPORTED_FILE_EXTENSIONS))}.",
            "UNSUPPORTED_FORMAT",
        )
    if tgt_path.suffix.lower() not in _SUPPORTED_FILE_EXTENSIONS:
        raise ProcessingError(
            f"Unsupported file extension for target file: {tgt_path.suffix or '(none)'}. "
            f"Supported: {', '.join(sorted(_SUPPORTED_FILE_EXTENSIONS))}.",
            "UNSUPPORTED_FORMAT",
        )

    deadline = Deadline(max_seconds())
    reference_score = _parse_score_from_path(ref_path)
    target_score = _parse_score_from_path(tgt_path)
    result, _, _ = _compare_scores(reference_score, target_score, options, check=deadline.check)
    return result


def compare_with_annotations(
    reference_xml: str, target_xml: str, options: Optional[dict] = None
):
    """Like compare(), but also returns the parsed (and, if options requested
    it, transformed) reference/target Score objects plus the raw
    (NoteDiff, AlignedNote) pairs produced during comparison — the building
    blocks comparer_mcp.annotator uses to color the actual note objects that
    were compared and re-serialize them to MusicXML.
    """
    deadline = Deadline(max_seconds())
    reference, target = _parse_pair(reference_xml, target_xml, options, deadline.check)
    aligned_collector: list = []
    result, reference, target = _compare_scores(
        reference, target, options, aligned_collector=aligned_collector, check=deadline.check
    )
    return result, reference, target, aligned_collector


_SMOKE_MUSICXML = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Test</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
      </attributes>
      <note>
        <pitch><step>C</step><octave>4</octave></pitch>
        <duration>4</duration>
        <type>whole</type>
      </note>
    </measure>
  </part>
</score-partwise>
"""


def health_check() -> dict:
    """Run a smoke test to verify all runtime dependencies are working.

    Returns:
        {
            "status": "ok" | "degraded",
            "checks": {
                "music21": {"ok": bool, "version": str | None, "error": str | None},
                "self_compare": {"ok": bool, "error": str | None},
            },
            "summary": "human-readable status string",
        }
    """
    result: dict = {"status": "ok", "checks": {}, "summary": ""}

    try:
        import music21
        result["checks"]["music21"] = {"ok": True, "version": music21.__version__}
    except ImportError as e:
        result["checks"]["music21"] = {"ok": False, "version": None, "error": str(e)}
        result["status"] = "degraded"

    if result["status"] == "ok":
        try:
            comparison = compare(_SMOKE_MUSICXML, _SMOKE_MUSICXML)
            if comparison.similarity_score != 1.0:
                raise ValueError(
                    f"Self-comparison similarity was {comparison.similarity_score}, expected 1.0"
                )
            result["checks"]["self_compare"] = {"ok": True}
        except Exception as e:
            result["checks"]["self_compare"] = {"ok": False, "error": str(e)}
            result["status"] = "degraded"

    if result["status"] == "ok":
        version = result["checks"]["music21"]["version"]
        result["summary"] = f"All systems operational. music21 {version} is working correctly."
    else:
        issues = [
            f"{k}: {v.get('error', 'failed')}"
            for k, v in result["checks"].items()
            if not v.get("ok")
        ]
        result["summary"] = "Server is degraded: " + "; ".join(issues)

    return result
