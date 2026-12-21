# comparer-mcp

**Last changed:** 2026-11-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

<!-- mcp-name: io.github.raulkivi/comparer-mcp -->

MCP server for music-aware comparison of MusicXML files. Provides structured, multi-level diffs
that report what changed between two scores — from global similarity down to individual notes.

## What it does

- **Version / arrangement comparison** — Compare different editions, arrangements, or simplifications of the same piece
- **OMR quality evaluation** — Compare `omr-mcp` output against a known-good reference
- **Round-trip fidelity** — Verify MusicXML → ABC → MusicXML through `musicxml-abc-mcp`
- **Regression testing** — Detect regressions when OMR models or conversion logic change
- **Score editing validation** — Confirm LLM-driven edits only changed intended elements

## Installation

```bash
bash install.sh
```

See [SETUP.md](SETUP.md) for client config snippets (Claude Desktop, Cursor, Windsurf, Continue, Zed)
and [TROUBLESHOOTING.md](TROUBLESHOOTING.md) if something doesn't work.

## MCP Tools

| Tool | Description |
|------|-------------|
| `compare_scores` | **The comparison tool.** `detail`: `summary` (default: similarity + statistics), `changes` (adds note-level differences), `report` (adds the readable report) or `full` (adds the per-part, per-measure diff); `parts` and `measures` narrow it. Inline or by path → structured result with an `output_schema`. At most 500 changes come back (`total_changes`, `truncated` and a warning say when there were more) |
| `compare_musicxml` | Deprecated: use `compare_scores(detail="full")`. Full diff of two scores, inline or by path → structured `ComparisonResult` JSON |
| `compare_musicxml_files` | Deprecated: use `compare_scores(detail="full")`. Full diff of two MusicXML file paths (`.musicxml`, `.xml`, or `.mxl`) inside the allowed folders → structured `ComparisonResult` JSON |
| `quick_similarity` | Deprecated: use `compare_scores(detail="summary")`. Similarity score (0.0–1.0) + summary statistics only, no per-note detail; takes `options` |
| `list_changes` | Deprecated: use `compare_scores(detail="changes")`. Note-level diffs (operation != `MATCH`), optionally filtered by part name and/or measure range; takes `options` |
| `generate_comparison_report` | Deprecated: use `compare_scores(detail="report")`. Human-readable version comparison report — similarity headline, missing/extra parts and measures, key/time signature changes, note-level differences grouped by measure range (e.g. "transposed up 3 semitones in measures 17-24") |
| `export_annotated_musicxml` | MusicXML with per-note color annotations marking the diff. Small results come back inline (`reference_annotated_musicxml` + `target_annotated_musicxml`); large ones are written to files and returned as `*_path` fields plus a `score_summary` (`return`: `auto`/`path`/`inline`). Pass the paths to render-mcp's `render_to_pdf`/`render_to_image` as `musicxml_path` |
| `describe_score` | Title, key, time, tempo, parts (IDs, names, clefs, ranges), measures and duration of a score, without returning the score |
| `health_check` | Server status — verifies music21 is importable and runs a self-comparison smoke test |
| `list_capabilities` | Server metadata per project conventions |

In clients that support MCP Apps, `compare_scores` and the other compare tools open the Diff Viewer page
(`ui://comparer/diff-viewer`): both scores side by side with the differences colored. `compare_scores` adds a
`diff_id`; the page reads the scores through the app-only `get_diff_scores` and `export_diff_scores` tools,
which models do not see.

The shared Rehearsal Studio reuses the Diff Viewer's change model and two-pane score primitive
directly. It keeps category filters in Studio state, identifies each difference by part, bar range,
category and before/after values, and marks that range in both editions. Comparison inputs and
the `diff_id` stay behind opaque `StudioReference` and host-tool boundaries; the page receives no
filesystem path.

Each score can be passed inline (`reference_xml`, `target_xml`) or as a file path
(`reference_path`, `target_path`; `.musicxml`, `.xml` or `.mxl`), exactly one of each pair. Paths
save copying whole scores through the conversation. They must be inside the output folder
(`SHEET_MUSIC_OUTPUT_ROOT`, default a per-user data folder such as `~/.local/share/sheet-music-mcp`), one of the client's roots, or a folder
listed in `SHEET_MUSIC_INPUT_ROOTS`.

```json
// Similarity check (detail "summary" is the default)
{
  "tool": "compare_scores",
  "arguments": {
    "reference_xml": "<score-partwise>...</score-partwise>",
    "target_xml": "<score-partwise>...</score-partwise>"
  }
}
// -> {"similarity_score": 0.87, "summary": {...}}

// Compare two files and get the full diff
{
  "tool": "compare_scores",
  "arguments": {
    "reference_path": "/path/to/reference.musicxml",
    "target_path": "/path/to/omr_output.musicxml",
    "detail": "full"
  }
}

// Filtered changes, e.g. "what changed in the Alto, measures 17-24?"
{
  "tool": "compare_scores",
  "arguments": {
    "reference_xml": "<score-partwise>...</score-partwise>",
    "target_xml": "<score-partwise>...</score-partwise>",
    "detail": "changes",
    "parts": ["Alto"],
    "measures": [17, 24]
  }
}

// Human-readable report
{
  "tool": "compare_scores",
  "arguments": {
    "reference_xml": "<score-partwise>...</score-partwise>",
    "target_xml": "<score-partwise>...</score-partwise>",
    "detail": "report"
  }
}

// Colored MusicXML diff export — chain straight into render-mcp to visualize
{
  "tool": "export_annotated_musicxml",
  "arguments": {
    "reference_xml": "<score-partwise>...</score-partwise>",
    "target_xml": "<score-partwise>...</score-partwise>"
  }
}
// → {"reference_annotated_musicxml": "...", "target_annotated_musicxml": "...",
//    "similarity_score": 0.87, "legend": {"PITCH_CHANGE": "#FF8800", ...}}
// For scores over 8 KB (return: "auto", the default):
// → {"reference_annotated_musicxml_path": ".../scores/annotated-reference_annotated_musicxml-....musicxml",
//    "target_annotated_musicxml_path": "...", "similarity_score": 0.87, "legend": {...},
//    "score_summary": {"reference_annotated_musicxml": {...}, "target_annotated_musicxml": {...}}}
```

`compare_scores` (and its deprecated aliases) and `export_annotated_musicxml` accept an optional `options` object:

```json
{
  "expand_repeats": false,        // unfold repeats before comparing (default: false — opt-in)
  "normalize_pitch": false,       // transpose transposing instruments to concert/sounding pitch
  "ignore_articulations": false,  // exclude articulations from NoteInfo/diffs
  "parts": ["Soprano"],           // compare only these parts: IDs, names or voices ("P1", "S");
                                  //   part_filter is a deprecated alias
  "measures": [1, 32]             // only differences in measures 1-32, inclusive (scores are not
                                  //   cut); measure_range is a deprecated alias
}
```

## How differences are reported

- Measures are compared by content, not by number: one inserted or deleted bar is one added or
  missing measure, and suffixed (`12a`), unnumbered or repeated numbers are all compared. Every
  difference names the measure's bar number and its printed label.
- Note kinds: `PITCH_CHANGE`, `DURATION_CHANGE`, `SUBSTITUTION`, `REST_CHANGE`, `INSERTION`,
  `DELETION`, and for notes equal in pitch and duration `LYRIC_CHANGE`, `TIE_CHANGE`,
  `ARTICULATION_CHANGE` and `SPELLING`. Tied notes inside a bar compare as one note; chord
  symbols are not notes; percussion notes compare by staff position.
- `interval_error` is signed (target minus reference, in semitones). Parts matched by pitch range
  or by position, rather than by name or voice, come with a warning.
- `similarity_score` counts the notes of missing or extra measures and parts as deleted or
  inserted, so a score missing three of four parts scores about 0.25. When nothing was compared
  (for example a `measures` range outside both scores) the score is 0 and a warning says so.

## Using the engine directly

The comparison engine (`src/comparer_mcp/engine.py`) has no MCP dependency and is fully usable as
a plain Python library, independent of the MCP server:

```bash
cd comparer-mcp
uv sync
```

```python
from comparer_mcp.engine import compare, compare_files

# Compare two MusicXML strings
result = compare(reference_xml, target_xml)

# Compare two files (.musicxml, .xml, or compressed .mxl)
result = compare_files("reference.musicxml", "omr_output.mxl")

print(result.similarity_score)   # float, 0.0-1.0
print(result.summary)            # ComparisonSummary: parts/measures/notes matched, missing, changed
print(result.part_diffs)         # list[PartDiff] -> list[MeasureDiff] -> list[NoteDiff]
```

Errors are raised as `comparer_mcp.engine.ProcessingError` (e.g. for a missing file or invalid
MusicXML), carrying a `.error_code` attribute (`FILE_NOT_FOUND`, `INVALID_INPUT`, etc.) matching
the format the MCP tools return.

## Testing

```bash
# Unit tests
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m "not integration"

# Integration tests (real .mxl SATB fixtures shared with omr-mcp)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration

# Install dependencies
uv sync
```

## Dependencies

- [music21](https://web.mit.edu/music21/) — MusicXML parsing, score object model, stream alignment
- [numpy](https://numpy.org/) — distance matrix for note alignment (transitive via music21)
- [mcp](https://github.com/modelcontextprotocol/python-sdk) — MCP protocol

## System requirements

- Python 3.11+
- No system libraries required

## Phase status

| Phase | Status |
|-------|--------|
| Phase 1 — Core comparison (MVP) | **Complete** — 45/45 tests passing (43 unit + 2 integration) |
| Phase 2 — Rich detail (key/time signature diffs, voice-aware alignment, articulations) | **Complete** — 67/67 tests passing (65 unit + 2 integration) |
| Phase 3 — MCP server & integration (`server.py`, all 6 tools, `install.sh`, `SETUP.md`, client config examples) | **Complete** — 94/94 tests passing (90 unit + 4 integration) |
| Phase 4 — Advanced features (`options` wiring, `generate_comparison_report`, `export_annotated_musicxml`) | **Complete** — 134/134 tests passing (127 unit + 7 integration) |
| UX Wave 2 — Score references (`reference_path`/`target_path`, `return` for the annotated export, `describe_score`) | **Complete** — 239 unit tests passing (+7 integration) |
| UX Wave 3 and MCP Apps — `measures`, `compare_scores`, Diff Viewer page (`diff_id`, app-only tools) | **Complete** — 413 unit tests passing (+7 integration) |
| Remediation CMP-1 to CMP-14 and P3: measures by position and aligned by content, notation differences, onset-aware alignment, bounded results, missing material counted in the similarity | **Complete**: 545 unit tests passing (+7 integration) |
