"""The ``compare_scores`` result: one engine result cut to a detail level.

Pure data, no MCP imports. The levels are cumulative, so a lower level is a subset of ``full``.

The result is bounded (CMP-13): at most ``MAX_CHANGES`` changes are returned, in score order,
with ``total_changes`` and ``truncated`` saying how many there were and a warning naming the
cut. In ``full``, ``part_diffs`` list only the measures with returned changes and only those
changes (no MATCH entries), so the text stays under ``MAX_FULL_TEXT_BYTES`` whatever the score
size. The full engine result, matches included, is still available from the Python API.
"""

from __future__ import annotations

import json

from sheet_music_mcp_core.errors import ProcessingError
from sheet_music_mcp_core.measures import parse_range
from sheet_music_mcp_core.params import aliased

from .models import ComparisonResult, ComparisonSummary, NoteDiff, PartDiff
from .report import generate_report
from .result_schema import json_schema_for

DETAILS = ("summary", "changes", "report", "full")
DEFAULT_DETAIL = "summary"

MAX_CHANGES = 500
# Documented bound of a full result's JSON text at MAX_CHANGES (each change appears twice, about
# 1 kB per copy, plus the report and summary). tests/test_result_size.py holds it to this.
MAX_FULL_TEXT_BYTES = 1_500_000

# The kinds a change can have: NoteDiff.operation without MATCH, which is not a change.
CHANGE_KINDS = [
    "PITCH_CHANGE", "DURATION_CHANGE", "SUBSTITUTION", "REST_CHANGE", "INSERTION", "DELETION",
    "LYRIC_CHANGE", "TIE_CHANGE", "ARTICULATION_CHANGE", "SPELLING",
]


def merged_options(arguments: dict) -> dict | None:
    """``options`` with the top-level ``parts`` and ``measures`` folded in.

    The same filter given in both places must agree. Raises ProcessingError(INVALID_PARAMETER).
    """
    options = dict(arguments.get("options") or {})
    parts = arguments.get("parts")
    measures = parse_range(arguments.get("measures"))
    if parts is not None:
        _fold(options, "parts", parts, aliased(options, "parts", "part_filter"))
        options.pop("part_filter", None)
    if measures is not None:
        existing = parse_range(aliased(options, "measures", "measure_range"), param="options.measures")
        _fold(options, "measures", list(measures), list(existing) if existing else None)
        options.pop("measure_range", None)
    return options or None


def _fold(options: dict, name: str, value, existing) -> None:
    if existing is not None and existing != value:
        raise ProcessingError(
            f"'{name}' and 'options.{name}' were both given with different values.",
            "INVALID_PARAMETER",
            hint=f"Pass only '{name}'.",
        )
    options[name] = value


def changes_of(result: ComparisonResult) -> list[dict]:
    """Every note-level difference (operation != MATCH) with the name of its part."""
    changes = []
    for part_diff in result.part_diffs:
        for measure_diff in part_diff.measure_diffs:
            for note_diff in measure_diff.note_diffs:
                if note_diff.operation == "MATCH":
                    continue
                entry = note_diff.to_dict()
                entry["part_name"] = part_diff.part_name
                changes.append(entry)
    return changes


def _cut_part_diffs(result: ComparisonResult, budget: int) -> list[dict]:
    """``part_diffs`` with only the first ``budget`` changes, and only the measures holding them."""
    part_dicts = []
    for part_diff in result.part_diffs:
        data = part_diff.to_dict()
        measures = []
        for measure_diff in part_diff.measure_diffs:
            kept = [ndiff.to_dict() for ndiff in measure_diff.note_diffs if ndiff.operation != "MATCH"][: max(budget, 0)]
            budget -= len(kept)
            if kept:
                measure = measure_diff.to_dict()
                measure["note_diffs"] = kept
                measures.append(measure)
        data["measure_diffs"] = measures
        part_dicts.append(data)
    return part_dicts


def _truncation_warning(returned: int, total: int) -> str:
    return (
        f"Showing the first {returned} of {total} changes. Narrow the comparison with parts or "
        "measures to see the rest."
    )


def view_of(result: ComparisonResult, detail: str, max_changes: int = MAX_CHANGES) -> dict:
    """``result`` as the ``compare_scores`` payload for ``detail`` (one of DETAILS)."""
    view = {
        "detail": detail,
        "similarity_score": result.similarity_score,
        "summary": result.summary.to_dict(),
    }
    warnings: list[str] = list(result.warnings)
    if detail in ("changes", "full"):
        changes = changes_of(result)
        returned = changes[:max_changes]
        view["changes"] = returned
        view["count"] = len(returned)
        view["total_changes"] = len(changes)
        view["truncated"] = len(returned) < len(changes)
        if view["truncated"]:
            warnings.append(_truncation_warning(len(returned), len(changes)))
    if detail in ("report", "full"):
        view["report"] = generate_report(result)
    if detail == "full":
        view["part_diffs"] = _cut_part_diffs(result, max_changes)
    if warnings:
        view["warnings"] = warnings
    return view


def _change_schema() -> dict:
    schema = json_schema_for(NoteDiff)
    schema["properties"]["operation"] = {"type": "string", "enum": CHANGE_KINDS}
    schema["properties"]["part_name"] = {"type": "string"}
    schema["required"] = [*schema["required"], "part_name"]
    return schema


def _diff_changes_schema() -> dict:
    """``get_diff_changes``: the ``changes`` view of compare_scores, with its diff_id."""
    schema = json.loads(json.dumps(COMPARE_SCORES_OUTPUT_SCHEMA))
    for name in ("report", "part_diffs"):
        schema["properties"].pop(name)
    schema["required"] = [*schema["required"], "diff_id", "changes", "count", "total_changes", "truncated"]
    return schema


COMPARE_SCORES_OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "detail": {"type": "string", "enum": list(DETAILS)},
        "similarity_score": {"type": "number", "minimum": 0, "maximum": 1},
        "summary": json_schema_for(ComparisonSummary),
        "changes": {"type": "array", "items": _change_schema()},
        "count": {"type": "integer", "minimum": 0, "description": "Number of changes returned"},
        "total_changes": {"type": "integer", "minimum": 0, "description": "Number of changes found"},
        "truncated": {
            "type": "boolean",
            "description": f"True when only the first {MAX_CHANGES} changes are returned",
        },
        "warnings": {"type": "array", "items": {"type": "string"}},
        "report": {"type": "string", "description": "Human-readable comparison report"},
        "part_diffs": {
            "type": "array",
            "items": json_schema_for(PartDiff),
            "description": "Per part and measure: only the measures with returned changes, no MATCH entries",
        },
        "diff_id": {
            "type": "string",
            "description": "Opaque id of this comparison's scores, present when the Diff Viewer is available",
        },
    },
    "required": ["detail", "similarity_score", "summary"],
}


DIFF_CHANGES_OUTPUT_SCHEMA = _diff_changes_schema()
