# comparer-mcp — Agent Instructions

**Last changed:** 2026-12-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

Shared rules for all servers: [../AGENTS.md](../AGENTS.md).

## What This Server Does

Music-aware comparison of two MusicXML files. Provides structured, multi-level diffs
from global similarity score down to individual note differences. Primary use cases:
version/arrangement comparison, OMR quality evaluation, round-trip fidelity testing.

**Status:** Phase 4 (Advanced features) complete — all originally-scoped phases done.
- UX Wave 2 (score references) complete.
- UX Wave 3: `options.measure_range` renamed to `options.measures` (and `list_changes`'s `measure_range` to `measures`); old names kept as deprecated aliases.
- `compare_scores` (C24) consolidates the five compare tools (`detail`: summary, changes, report, full); the old names remain as deprecated aliases (still served).
- MCP Apps Diff Viewer done (`ui://comparer/diff-viewer`, `structuredContent`, output schemas, `diff_id`, three app-only tools: `get_diff_scores`, `get_diff_changes`, `export_diff_scores`; page in `ui/apps/diff-viewer/`); the Rehearsal Studio page is not served here (STU-1).
- Remediation CMP-1 and CMP-3 to CMP-14 and the P3 improvements done (`docs/remediation-plan.md`, Outcome).
- The default run excludes the integration tests (`-m integration`). `server.py` exposes `compare_scores`, the five deprecated aliases, `export_annotated_musicxml`, the three app-only Diff Viewer tools, `describe_score`, `health_check` and `list_capabilities`.
- `engine.py`, `models.py`, `part_matcher.py`, `measure_aligner.py`, `measure_selection.py`, `measure_comparator.py`, `events.py`, `pitches.py`, `beats.py`, `note_aligner.py`, `note_attributes.py`, `report.py`, `annotator.py` and `utils.py` are implemented and independently usable.

---

## Before You Write Any Code

Read these documents in order:
1. `docs/requirements.md` — functional and non-functional requirements
2. `docs/architecture.md` — full vision, 5-layer comparison pipeline, data model, similarity scoring
3. `docs/HANDOVER.md` and `docs/PLAN.md`, when present — local status and rationale; both are gitignored

---

## Running Tests

```bash
# From this directory
VIRTUAL_ENV= .venv/bin/pytest tests/ -v                 # unit tests
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration  # integration tests
```

Install dependencies: `uv sync --extra dev` (pytest is in the `dev` extra; plain `uv sync` removes it).

---

## Project Structure

```
comparer-mcp/
├── pyproject.toml
├── .python-version          # 3.11
├── src/comparer_mcp/
│   ├── server.py            # MCP tool definitions, dispatches to engine
│   ├── score_inputs.py      # Reference/target pair: schema and loading (inline or path)
│   ├── engine.py            # Comparison orchestration — NO mcp imports
│   ├── health.py            # health_check raw dict -> Setup Doctor report
│   ├── models.py            # Dataclasses: ComparisonResult, NoteDiff, etc.
│   ├── comparison_view.py   # compare_scores detail levels, filter folding — NO mcp imports
│   ├── presenter.py         # content + structuredContent + output schemas (Diff Viewer)
│   ├── diff_book.py         # DiffBook: scores of a result under an opaque diff_id — NO mcp imports
│   ├── result_schema.py     # JSON Schema generated from the models dataclasses
│   ├── part_matcher.py      # Part matching (name, voice role, ID, range, position)
│   ├── measure_aligner.py   # Measure sequences aligned by content, NO mcp imports
│   ├── measure_selection.py # options.measures as a filter over bar numbers
│   ├── measure_comparator.py # Key/time signatures, voices, note events per measure
│   ├── events.py            # Note events (tie chains merged, forward gaps as rests)
│   ├── pitches.py           # Pitch identity, unpitched notes included
│   ├── beats.py             # Beats from the time signature in force per measure
│   ├── deadline.py          # Time limit of one comparison
│   ├── note_aligner.py      # Onset-aware edit-distance note alignment
│   ├── note_attributes.py   # Lyric, tie, articulation and spelling differences
│   ├── report.py            # Human-readable comparison report (pure ComparisonResult -> str)
│   ├── annotator.py         # Colored MusicXML diff export
│   └── utils.py             # Validation, pitch names, duration formatting
├── tests/
│   ├── test_engine.py       # End-to-end comparison tests
│   ├── test_server.py       # Tool schemas, error propagation
│   ├── test_part_matcher.py # Part matching edge cases
│   ├── test_note_aligner.py # Alignment algorithm tests
│   ├── test_report.py
│   ├── test_compare_scores.py   # detail levels, output schema, deprecated aliases
│   ├── test_diff_viewer.py      # ui:// resource, linking, structuredContent, diff_id
│   ├── test_diff_viewer_tools.py # app-only get_diff_scores / get_diff_changes / export_diff_scores
│   ├── test_diff_book.py
│   ├── test_annotator.py
│   ├── test_score_references.py # Path inputs, read policy, return modes, describe_score
│   ├── test_utils.py
│   ├── test_known_edits.py  # One known edit to a repository fixture, exactly that edit reported
│   └── xmlbuild.py          # Hand-built MusicXML for engine tests
└── docs/
    ├── HANDOVER.md
    ├── PLAN.md
    ├── requirements.md
    └── architecture.md
```

---

## Key Files

| File | Purpose |
|------|---------|
| `src/comparer_mcp/server.py` | MCP tool definitions and handlers |
| `src/comparer_mcp/score_inputs.py` | Reference/target pair: schema and loading (inline or path) |
| `src/comparer_mcp/engine.py` | Comparison orchestration (no MCP imports) |
| `src/comparer_mcp/models.py` | Dataclasses: ComparisonResult, NoteDiff, etc. |
| `src/comparer_mcp/comparison_view.py` | `compare_scores`: detail levels, `view_of()`, filter folding, output schema (no MCP) |
| `src/comparer_mcp/presenter.py` | `content` (unchanged JSON text) + `structuredContent` and output schemas for the Diff Viewer |
| `src/comparer_mcp/diff_book.py` | `DiffBook`: the scores of each `compare_scores` result under an opaque `diff_id` (no MCP) |
| `src/comparer_mcp/result_schema.py` | JSON Schema generated from the `models.py` dataclasses |
| `src/comparer_mcp/part_matcher.py` | Part matching (name, voice role, ID, pitch range, position; warns on guesses) |
| `src/comparer_mcp/measure_aligner.py` | Measure sequences aligned by content (banded edit distance, joint across parts) |
| `src/comparer_mcp/measure_selection.py` | `options.measures` over bar numbers; ranges across numbering runs rejected |
| `src/comparer_mcp/events.py` | Note events: tie chains merged, `<forward>` gaps as rests |
| `src/comparer_mcp/note_aligner.py` | Onset-aware edit-distance note alignment |
| `src/comparer_mcp/note_attributes.py` | `LYRIC_CHANGE`, `TIE_CHANGE`, `ARTICULATION_CHANGE`, `SPELLING` |
| `src/comparer_mcp/measure_comparator.py` | Key/time signatures over the alignment, voices, note events |
| `src/comparer_mcp/report.py` | Human-readable comparison report (pure `ComparisonResult` -> str) |
| `src/comparer_mcp/annotator.py` | Colored MusicXML diff export |
| `src/comparer_mcp/utils.py` | Validation, pitch names, duration formatting |

---

## Implemented Tools

| Tool | Description |
|------|-------------|
| `compare_scores` | The comparison tool: `detail` summary/changes/report/full, `parts`, `measures`, `options`; `structuredContent` + `output_schema` |
| `compare_musicxml` | Deprecated alias (`detail="full"`): full diff of two scores (inline or by path) |
| `compare_musicxml_files` | Deprecated alias (`detail="full"`): full diff of two MusicXML file paths (read roots apply) |
| `quick_similarity` | Deprecated alias (`detail="summary"`): similarity score (0.0–1.0) + summary statistics |
| `list_changes` | Deprecated alias (`detail="changes"`): filtered note-level diffs (by `part`, `measures`) |
| `generate_comparison_report` | Deprecated alias (`detail="report"`): human-readable version comparison report |
| `export_annotated_musicxml` | Colored MusicXML diff export; paths for large results (`return`), feed them to render-mcp's `musicxml_path` |
| `get_diff_scores` | App-only (Diff Viewer): both scores of a `diff_id` with the differences colored |
| `get_diff_changes` | App-only (Diff Viewer): the `detail="changes"` view of a `diff_id`'s comparison, for a summary call (APP-6) |
| `export_diff_scores` | App-only (Diff Viewer): writes the annotated pair of a `diff_id`, returns paths |
| `describe_score` | Shared core tool: parts (IDs), key, time, range, measures |
| `health_check` | Server status and music21 version |
| `list_capabilities` | Server metadata per conventions |

MCP Apps Diff Viewer (`ui://comparer/diff-viewer`, `server.DIFF_VIEWER`): only `compare_scores` links
it (`_meta.ui.resourceUri`), and only when `comparer_mcp/ui/assets/diff-viewer.html` is packaged
(hatch `artifacts`; gitignored build output). The deprecated `compare_musicxml`,
`compare_musicxml_files` and `generate_comparison_report` are not linked (APP-5: no summary, change
list or `diff_id` for the viewer). The four tools return `structuredContent` (the full `ComparisonResult`, or `{report, similarity_score}`) and
declare an `output_schema`; `content` stays byte-identical (`tests/test_content_golden.py`).
Errors set `isError` and carry no `structuredContent`. When the HTML is packaged `compare_scores`
adds a `diff_id` (the pair and its change view are kept in `DiffBook`); the app-only
`get_diff_scores`, `get_diff_changes` and `export_diff_scores` take it, never a path.

Each score is given inline (`reference_xml`, `target_xml`) or by path (`reference_path`, `target_path`), exactly one of each pair.

Score references (UX Wave 2): every tool that took `reference_xml` / `target_xml` also takes `reference_path` / `target_path` (`score_inputs.py`, built on
`sheet_music_mcp_core.references`). Paths are confined to the read roots (`SHEET_MUSIC_OUTPUT_ROOT`,
client roots, `SHEET_MUSIC_INPUT_ROOTS`) — `compare_musicxml_files` too, so tests that read files
must set one of those to their tmp dir. Never open a score path yourself; use `load_pair()`.

Measure ranges (UX Wave 3): `options.measures` and `list_changes`'s `measures` are `[start, end]`
inclusive bar numbers (`MeasureRef.bar`: a suffixed `12a` is bar 12, a pickup bar 0; a range in two
numbering runs is `INVALID_PARAMETER`) (schema `sheet_music_mcp_core.measures.MEASURES_PROPERTY`, validated with
`parse_range`). Unlike the other servers they **filter** the differences, they do not cut the
scores. `measure_range` is a deprecated alias in both places (`params.aliased`): equal values are
accepted, different values are `INVALID_PARAMETER`, the old name alone logs one warning per process.
The aliases are still served; their removal is not scheduled.

Gotchas (remediation, 2026-12):
- Never key measures by `measure.number`: use positions and `MeasureIndex` (CMP-1); compared pairs
  come from `measure_aligner.align_parts` (CMP-3).
- The aligner and annotator work on `events.NoteEvent`s, not music21 notes: color `event.elements`.
- Do not read `note.beat` (a context search per note, most of the old run time); use `beats.BeatClock`.
- Blocking work in handlers goes through the core's `blocking.run_blocking` (Core C6).
- `compare_scores` caps changes at `comparison_view.MAX_CHANGES`; the deprecated aliases do not.
- The similarity note term counts the notes of missing and extra measures and parts (CMP-2); an
  empty compared set scores 0 with `engine.NOTHING_COMPARED_WARNING`, never 1.0.

---

## Environment

- **Core library:** `music21` — MusicXML parsing, score model, stream alignment
- **No system dependencies** required
- **`COMPARER_MAX_SECONDS`** (default 300): time limit of one comparison. A new loop whose length depends
  on the scores must call the `check` it is passed (`deadline.py`).
- **music21 import is slow** (~2s first time) — this is expected
- **Python 3.11+**; `asyncio_mode = "auto"` in pytest config
