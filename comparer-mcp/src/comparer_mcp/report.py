"""Human-readable comparison report generation for comparer-mcp.

Pure function of ComparisonResult (docs/PLAN.md Phase 4): no MCP SDK
imports, no music21 imports — same isolation level as models.py. Groups
consecutive same-operation NoteDiffs per part into measure-range runs and
describes each run in plain English. When at least three PITCH_CHANGEs in a
run all share the same signed interval_error (already computed per note by
engine.py), the run is reported as "transposed up/down N semitones" rather
than a count: a claim grounded in data already on the NoteDiff, not inferred.

Deliberately does not attempt deeper semantic analysis (e.g. detecting
"added a descant") — see docs/PLAN.md "Changed decisions".
"""

from comparer_mcp.models import ComparisonResult, PartDiff

# (singular, plural) wording of each operation's count.
_OP_LABELS = {
    "PITCH_CHANGE": ("pitch change", "pitch changes"),
    "DURATION_CHANGE": ("rhythm change", "rhythm changes"),
    "SUBSTITUTION": ("note substituted", "notes substituted"),
    "INSERTION": ("note added", "notes added"),
    "DELETION": ("note removed", "notes removed"),
    "LYRIC_CHANGE": ("lyric change", "lyric changes"),
    "TIE_CHANGE": ("tie change", "tie changes"),
    "ARTICULATION_CHANGE": ("articulation change", "articulation changes"),
    "SPELLING": ("spelling change", "spelling changes"),
}
_REST_LABELS = {
    "note": ("note replaced by a rest", "notes replaced by rests"),
    "rest": ("rest replaced by a note", "rests replaced by notes"),
    "mixed": ("note or rest replaced", "notes and rests replaced"),
}
_GENERIC = ("change", "changes")
# A run is called a transposition only when this many pitch changes share one signed interval.
MIN_TRANSPOSED_NOTES = 3


def _headline(result: ComparisonResult) -> str:
    pct = round(result.similarity_score * 100)
    if pct >= 98:
        verdict = "nearly identical"
    elif pct >= 85:
        verdict = "minor differences"
    elif pct >= 60:
        verdict = "moderate differences"
    else:
        verdict = "substantial differences"
    return f"Overall similarity: {pct}% ({verdict})"


def _span(start: str, end: str) -> str:
    return f"measure {start}" if start == end else f"measures {start}–{end}"


def _label(note_diff) -> str:
    """The printed number of the reference measure, or its bar number when it has none."""
    return note_diff.measure_label or str(note_diff.measure_number)


def _counted(count: int, forms: tuple[str, str]) -> str:
    return f"{count} {forms[0] if count == 1 else forms[1]}"


def _transposition(items: list):
    """The shared signed interval of a run of pitch changes, if it reads as a transposition."""
    errors = {ndiff.interval_error for ndiff in items}
    if len(items) < MIN_TRANSPOSED_NOTES or len(errors) != 1:
        return None
    (semitones,) = errors
    return semitones or None


def _rest_forms(items: list) -> tuple[str, str]:
    kinds = {"rest" if ndiff.reference.is_rest else "note" for ndiff in items}
    return _REST_LABELS[kinds.pop() if len(kinds) == 1 else "mixed"]


def _describe_run(operation: str, items: list) -> str:
    count = len(items)
    span = _span(_label(items[0]), _label(items[-1]))

    if operation == "PITCH_CHANGE":
        semitones = _transposition(items)
        if semitones is not None:
            direction = "up" if semitones > 0 else "down"
            size = abs(semitones)
            return f"transposed {direction} {_counted(size, ('semitone', 'semitones'))} in {span}"
    if operation == "REST_CHANGE":
        return f"{_counted(count, _rest_forms(items))} in {span}"

    return f"{_counted(count, _OP_LABELS.get(operation, _GENERIC))} in {span}"


def _group_runs(measure_diffs: list) -> list:
    """Consecutive same-operation changes, in written order; a run may span adjacent measures."""
    non_match = sorted(
        (
            (md.reference_position, ndiff)
            for md in measure_diffs
            for ndiff in md.note_diffs
            if ndiff.operation != "MATCH"
        ),
        key=lambda item: (item[0], item[1].beat),
    )
    runs = []
    for position, ndiff in non_match:
        if runs and runs[-1]["operation"] == ndiff.operation and position - runs[-1]["end"] <= 1:
            runs[-1]["end"] = position
            runs[-1]["items"].append(ndiff)
        else:
            runs.append({"operation": ndiff.operation, "end": position, "items": [ndiff]})
    return runs


def _describe_part(part_diff: PartDiff) -> list:
    lines = []

    for number in _labels(part_diff.measures_missing_labels, part_diff.measures_missing):
        lines.append(f"measure {number} missing from target")
    for number in _labels(part_diff.measures_extra_labels, part_diff.measures_extra):
        lines.append(f"measure {number} added in target (not in reference)")

    for diff in part_diff.key_sig_diffs:
        lines.append(
            f"key signature at measure {diff.measure_number}: {_value(diff.reference_value)} → {_value(diff.target_value)}"
        )

    for diff in part_diff.time_sig_diffs:
        lines.append(
            f"time signature at measure {diff.measure_number}: {_value(diff.reference_value)} → {_value(diff.target_value)}"
        )

    for run in _group_runs(part_diff.measure_diffs):
        lines.append(_describe_run(run["operation"], run["items"]))

    return lines


def _value(value) -> str:
    return value if value is not None else "(missing)"


def _labels(labels: list, numbers: list) -> list:
    """Printed measure numbers, falling back to bar numbers where a label is blank or absent."""
    if len(labels) != len(numbers):
        return [str(number) for number in numbers]
    return [label or str(number) for label, number in zip(labels, numbers)]


def generate_report(result: ComparisonResult) -> str:
    """Build a human-readable multi-line summary of a ComparisonResult."""
    lines = [_headline(result)]
    lines.extend(f"Note: {warning}" for warning in getattr(result, "warnings", []))

    if result.summary.parts_missing:
        lines.append(f"Missing from target: {', '.join(result.summary.parts_missing)}")
    if result.summary.parts_extra:
        lines.append(f"Added in target: {', '.join(result.summary.parts_extra)}")

    for part_diff in result.part_diffs:
        part_lines = _describe_part(part_diff)
        if part_lines:
            lines.append(f"\n{part_diff.part_name}:")
            lines.extend(f"  - {line}" for line in part_lines)

    return "\n".join(lines)
