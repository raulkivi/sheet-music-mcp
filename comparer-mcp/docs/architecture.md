# MusicXML Comparer — Vision & Architecture

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

Created: 2026-03-26
Status: Implemented — Phases 1-4 complete (see `docs/HANDOVER.md`/`docs/PLAN.md` for current
state; this document is the original design vision and is annotated below where the
implementation diverged from it)
Parent research: [../../docs/musicxml-comparison-research.md](../../docs/musicxml-comparison-research.md)

---

## 1. Purpose

An independent MCP server (`comparer-mcp`) for **music-aware comparison** of two
MusicXML files. Like all servers in this project, it follows the conventions in
[../../docs/conventions.md](../../docs/conventions.md) and separates MCP protocol (`server.py`) from
business logic (`engine.py`). Its MCP Apps registry serves Diff Viewer and Setup Doctor from the
package's own assets; the Rehearsal Studio page is not served here (STU-1). It
provides a structured, multi-level diff report that answers:

- **Are these the same piece?** (global similarity score)
- **What is the scale of difference?** (missing parts, measures, voices)
- **Where exactly do they differ?** (per-note detail with measure/beat locations)

The client-side Studio Compare adapter reuses Diff Viewer's parsed `Change` model, category
derivation and `VerovioPanes` without embedding the Diff Viewer page. It maps each non-matching
change to `{part, bar: [start, end], category, before, after}` and stores only filter choices in
Studio preferences. `compare_scores(detail="full")` receives two host-owned score references,
using the counterpart as the freshness parent. The opaque `diff_id` then reaches
`get_diff_scores`; the adapter renders the returned annotated scores and links a selection to the
same inclusive bar range in both panes. Local paths are never page state or delivery locations.

### Primary use cases

| Use case | Description |
|----------|-------------|
| **Version / arrangement comparison** | Compare different versions of the same piece (e.g. simplified vs full arrangement, editor A vs editor B) to understand exactly what changed — added harmonies, removed voices, transposed sections, altered rhythms |
| **OMR quality evaluation** | Compare `omr-mcp` output against a known-good reference MusicXML to measure recognition accuracy |
| **Round-trip fidelity** | Verify MusicXML → ABC → MusicXML through `musicxml-abc-mcp` preserves music content |
| **Regression testing** | Detect regressions when OMR models or conversion logic change |
| **Score editing validation** | Confirm that LLM-driven edits (via ABC notation) only changed intended elements |
| **Choir rehearsal preparation** | A conductor compares two editions of a choral work to decide which to use, seeing at a glance which measures/voices differ |

---

## 2. High-Level Architecture

```mermaid
flowchart TD
  client["<b>MCP Client</b><br/>Claude Desktop / web app / test script"]
  server["<b>server.py</b><br/>compare_musicxml() → full diff JSON<br/>compare_musicxml_files() → full diff JSON<br/>quick_similarity() → score + summary<br/>list_changes() → filtered note diffs<br/>generate_comparison_report() → human-readable report<br/>export_annotated_musicxml() → colored MusicXML diff<br/>(inline, or paths: core deliver_score)<br/>describe_score() → score summary (core)<br/>health_check() → status<br/>list_capabilities() → server metadata"]
  inputs["<b>score_inputs.py</b><br/>reference/target pair schema + loading<br/>(inline text, or a path read by core load_score<br/>under the shared read policy)"]
  subgraph engine_sg["engine.py (no mcp imports, unit-testable)"]
    engine["compare(ref_xml, tgt_xml, options) → ComparisonResult<br/>compare_files(ref_path, tgt_path, options)<br/>compare_with_annotations(...) → (result, ref, tgt, pairs)"]
    matcher["1. PartMatcher<br/>part_matcher.py"]
    measure_aligner["2. MeasureAligner<br/>measure_aligner.py (by content)"]
    measures["3. MeasureComparator<br/>measure_comparator.py (signatures, voices, note events)"]
    aligner["4. NoteAligner<br/>note_aligner.py (onset-aware)"]
    engine -->|delegates to| matcher --> measure_aligner --> measures --> aligner
  end
  consumers["<b>report.py / annotator.py</b><br/>consume ComparisonResult downstream of engine.py<br/>(no mcp imports either)"]
  music21["<b>music21 library</b><br/>converter.parse() → Score → Part → Measure → Note<br/>A custom Wagner-Fischer edit-distance implementation in note_aligner.py<br/>is used, not the alpha-status alpha.analysis.aligner.StreamAligner<br/>(see §10 / PLAN.md)"]
  client -->|stdio JSON-RPC| server
  server --> inputs
  server --> engine_sg
  engine_sg -->|ComparisonResult| consumers
  engine_sg --> music21
```

---

## 3. Comparison Pipeline — Layer by Layer

### Layer 1: Score-Level Comparison

Compares the top-level structure of both scores.

**Inputs:** Two `music21.stream.Score` objects.

**Compares:**
- Number and names of parts (Soprano, Alto, Tenor, Bass)
- Title, composer metadata
- Total measure count

**Part matching strategy:**
Match parts between scores using a priority cascade:
1. Exact part name match (case-insensitive)
2. MIDI program / instrument match
3. Positional order (first↔first, second↔second)
4. Best-effort by note range (soprano range → soprano)

**As implemented** (`part_matcher.py`): name or abbreviation; voice role through the core's
`voice_label` ("S" and "Soprano"); MusicXML part ID for parts unnamed on both sides; mutually
nearest median pitch (with two or more parts left on each side); position. Instrument matching is
not built. A pair made by pitch range or position adds a warning to `ComparisonResult.warnings`.

**Output:**
- List of matched part pairs: `[(part_a, part_b), ...]`
- Unmatched parts in A → "missing from target"
- Unmatched parts in B → "extra in target"

### Layer 2: Part-Level Comparison

For each matched part pair, compare structural attributes.

**Compares:**
- Key signatures and where they change
- Time signatures and where they change
- Clef assignments
- Measure count mismatch (part-local)

**Measure matching strategy:**
- Primary: Match by measure number
- Handle pickup measures (measure 0 or anacrusis)
- Handle repeat expansions / unrolling differences

**As implemented** (CMP-1, CMP-3): measures are identified by position with the core's
`MeasureIndex` (bar number and printed label kept for display), never keyed by number. Each part's
two measure sequences are aligned by content in `measure_aligner.py`: a Wagner-Fischer edit
distance where leaving a measure unpaired costs 1 and pairing two costs 0 when their contents
(`(voice, onset, note signature)` items) are equal, else one minus their shared share (at least
0.1). Each part is aligned on its own; where the joint alignment of all parts is as cheap for a
part, it is used instead, so an insertion lands at the same bar in every part. The search is
banded (24 measures beyond the length difference) and skipped when every measure is equal.
Key and time signatures are compared over this alignment at the change points of both sides
(carried forward on both; keys by sharps, modes only when both have one). Clef comparison is not
built. Repeats are expanded only with `options.expand_repeats`.

**Output per part:**
- Measures present in A but missing in B (and vice versa)
- Key/time/clef signature differences with measure locations

### Layer 3: Measure-Level Comparison

For each matched measure pair within a part, compare contents.

**Compares:**
- Number of voices
- Total sounding duration
- Presence of rests vs notes

**Voice matching strategy:**
- Match by voice number (most MusicXML uses voice 1, 2, ...)
- Fallback: match by pitch range centroid if voice numbers differ

**As implemented:** only the voice-number match and a positional fallback exist
(`measure_comparator.match_voices`, same cascade shape as `part_matcher.py`). The pitch-range
centroid fallback described above was judged not worth the complexity — voice numbers are reliable
in practice — see `docs/PLAN.md` "Changed decisions".

**Output per measure:**
- Voice count mismatch
- Duration mismatch
- Flag: structurally identical / minor differences / major differences

**As implemented:** `MeasureDiff` carries both voice counts and a similarity score; the total
duration comparison and the structural flag are not built. Voice IDs that are not numbers are
mapped to stable ordinals (`voice_ordinals`).

### Layer 4: Voice-Level Alignment

For each matched voice pair within a measure, align the note sequences.

**Core algorithm:** Edit-distance alignment (Levenshtein-style / Wagner-Fischer).

**As implemented:** a custom Wagner-Fischer implementation in `note_aligner.py`, not
`music21.alpha.analysis.aligner.StreamAligner` — the alpha API's interface didn't map cleanly onto
the MATCH/PITCH_CHANGE/DURATION_CHANGE/SUBSTITUTION/INSERTION/DELETION classification this project
needs, and alpha APIs may change without notice. See `docs/PLAN.md` "Changed decisions".

**Hash dimensions per note element:**
- MIDI pitch (integer)
- Duration in quarter lengths (float)
- Is rest (boolean)
- Is chord (boolean) — and if so, all pitches sorted

**As implemented:** the aligner compares note events (`events.py`), not raw notes: a tie chain
inside a measure is one event with the summed duration and its outside tie; chord symbols are
left out; gaps in a voice (`<forward>`) become rests; unpitched notes are identified by display
step and octave. The alignment is onset-aware: pairing costs 0.5 for a pitch-only or
duration-only change, 1 when both differ, plus 0.5 for different onsets; leaving a note unpaired
costs 1.

**Operations detected:**
| Operation | Meaning |
|-----------|---------|
| `MATCH` | Notes are identical |
| `PITCH_CHANGE` | Same position/duration, different pitch |
| `DURATION_CHANGE` | Same pitch, different duration |
| `SUBSTITUTION` | Both pitch and duration differ |
| `REST_CHANGE` | A note replaced by a rest, or a rest by a note |
| `INSERTION` | Note present in target but not reference |
| `DELETION` | Note present in reference but not target |
| `LYRIC_CHANGE` | Same pitch and duration, different lyric |
| `TIE_CHANGE` | Same pitch and duration, different tie |
| `ARTICULATION_CHANGE` | Same pitch and duration, different articulations |
| `SPELLING` | Same pitch and duration, different enharmonic spelling |

The last four (`note_attributes.py`) apply to pairs that would otherwise be `MATCH`; all that
apply are listed in `NoteDiff.attribute_changes` and the first is the operation.

### Layer 5: Note-Level Detail

For each non-matching note pair, produce a detailed diff.

**Compares (when both notes exist):**
- Pitch: MIDI number, enharmonic spelling, octave
- Duration: quarter-length value, notated type (eighth, quarter, etc.)
- Accidentals: explicit vs implied by key signature
- Ties: start/stop/continue
- Articulations: staccato, accent, fermata, etc.
- Dynamics: attached dynamic markings
- Lyrics: text syllables

**As implemented:** pitch (spelling via `SPELLING`), duration, ties, articulations and lyrics are
compared; accidentals as written, dynamics and grace status are not (a grace note has duration 0,
so a grace note against a normal note is a duration change).

**Output per note diff:**
```python
NoteDiff(
    measure_number=14,
    beat=2.5,
    voice=1,
    operation="PITCH_CHANGE",
    reference=NoteInfo(pitch="C#5", duration=0.5, midi=73),
    target=NoteInfo(pitch="D5", duration=0.5, midi=74),
    interval_error=1,  # signed semitones, reference to target
)
```

---

## 4. Data Model

```python
@dataclass
class ComparisonResult:
    """Top-level result of comparing two MusicXML files."""
    similarity_score: float          # 0.0 (completely different) – 1.0 (identical)
    summary: ComparisonSummary
    part_diffs: list[PartDiff]
    warnings: list[str]              # e.g. parts matched by position

@dataclass
class ComparisonSummary:
    """Aggregate statistics."""
    total_parts_reference: int
    total_parts_target: int
    parts_matched: int
    parts_missing: list[str]         # in reference but not target
    parts_extra: list[str]           # in target but not reference
    total_measures: int
    measures_missing: int
    measures_extra: int
    total_notes_compared: int
    notes_identical: int
    notes_pitch_changed: int
    notes_duration_changed: int
    notes_substituted: int
    notes_missing: int               # in reference but not target
    notes_extra: int                 # in target but not reference
    key_signature_diffs: int
    time_signature_diffs: int
    notes_lyric_changed: int
    notes_tie_changed: int
    notes_articulation_changed: int
    notes_spelling_changed: int
    notes_rest_changed: int

@dataclass
class PartDiff:
    """Comparison result for one matched pair of parts."""
    part_name: str             # reference name, else target name, else reference ID
    reference_part_id: str     # MusicXML score-part id ("P1"), never music21's part.id
    target_part_id: str
    similarity_score: float
    key_sig_diffs: list[SignatureDiff]
    time_sig_diffs: list[SignatureDiff]
    measure_diffs: list[MeasureDiff]
    measures_missing: list[int]      # bar numbers of reference measures not in the target
    measures_extra: list[int]        # bar numbers of target measures not in the reference
    measures_missing_labels: list[str]  # their printed numbers ("12a")
    measures_extra_labels: list[str]

@dataclass
class MeasureDiff:
    """Comparison result for one matched pair of measures (identified by position)."""
    measure_number: int              # bar number of the reference measure (0 for a pickup)
    similarity_score: float
    voice_count_reference: int
    voice_count_target: int
    note_diffs: list[NoteDiff]
    measure_label: str               # printed number as written
    reference_position: int          # 0-based written order
    target_position: int
    target_measure_number: int | None
    target_measure_label: str | None

@dataclass
class NoteDiff:
    """Single note-level difference."""
    measure_number: int
    beat: float                      # beat position within measure
    voice: int
    operation: str                   # MATCH | PITCH_CHANGE | DURATION_CHANGE | ...
    reference: NoteInfo | None       # None for INSERTION
    target: NoteInfo | None          # None for DELETION
    interval_error: int | None       # signed semitones, reference to target
    measure_label: str
    target_measure_number: int | None
    target_measure_label: str | None
    attribute_changes: list[str]     # LYRIC_CHANGE, TIE_CHANGE, ARTICULATION_CHANGE, SPELLING

@dataclass
class NoteInfo:
    """Snapshot of a single note's properties."""
    pitch: str                       # e.g. "C#5", "rest"
    midi: int | None                 # MIDI number, None for rests
    duration: float                  # in quarter lengths
    duration_type: str               # "quarter", "eighth", etc.
    is_rest: bool
    is_chord: bool
    tie: str | None                  # "start" | "stop" | "continue" | None
    lyrics: str | None
    articulations: list[str]

@dataclass
class SignatureDiff:
    """Key or time signature that differs between reference and target."""
    measure_number: int
    reference_value: str | None      # e.g. "G major", "3/4"; None if missing
    target_value: str | None         # None if missing
```

---

## 5. Similarity Score Calculation

The global `similarity_score` is a weighted aggregate:

```
similarity = w_structure × structure_score + w_notes × note_score

where:
  structure_score = matched_parts / max(parts_ref, parts_tgt)
                  × matched_measures / max(measures_ref, measures_tgt)

  note_score = (notes_identical + 0.5 * partial_matches)
             / (total_notes_compared + unmatched_notes)

  unmatched_notes = notes and rests of missing and extra measures of matched parts, and of
                    missing and extra parts, within the selected measures (CMP-2): material only
                    one score has counts as deleted or inserted

  partial_matches = notes with only pitch OR only duration wrong
                    (as implemented also a rest change of the same length), and notes with only
                    a notation difference (lyric, tie, articulation, spelling) count 0.75

Default weights:
  w_structure = 0.3
  w_notes     = 0.7
```

This ensures that a file with the right structure but many wrong notes still
scores lower than a file that gets most notes right but is missing a measure.

When no measure of either score is in scope (`engine._overall_similarity` returns None) the
result scores 0 and carries `NOTHING_COMPARED_WARNING`. A part's own `similarity_score` uses the
same note term over its matched, missing and extra measures; a measure's covers its aligned notes.

---

## 6. Public API

```python
from comparer_mcp.engine import compare, compare_files

# From file paths
result: ComparisonResult = compare_files(
    reference="reference.musicxml",
    target="omr_output.musicxml",
)

# From MusicXML strings
result: ComparisonResult = compare(
    reference_xml="<score-partwise>...</score-partwise>",
    target_xml="<score-partwise>...</score-partwise>",
)

# Quick similarity check
score = result.similarity_score          # 0.0 – 1.0

# Summary
print(result.summary.notes_missing)      # 3
print(result.summary.parts_missing)      # ["Alto"]

# Iterate note-level diffs
for part_diff in result.part_diffs:
    for measure_diff in part_diff.measure_diffs:
        for note_diff in measure_diff.note_diffs:
            if note_diff.operation != "MATCH":
                print(f"m{note_diff.measure_number} beat {note_diff.beat}: "
                      f"{note_diff.operation} "
                      f"{note_diff.reference} → {note_diff.target}")

# Structured export
import json
print(json.dumps(result.to_dict(), indent=2))
```

---

## 7. Module Layout

```
comparer-mcp/
├── pyproject.toml
├── .python-version              # 3.11
├── README.md
├── SETUP.md
├── TROUBLESHOOTING.md
├── install.sh
├── AGENTS.md                    # agent instructions
├── src/
│   └── comparer_mcp/
│       ├── __init__.py
│       ├── server.py            # MCP tool definitions, dispatches to engine
│       ├── score_inputs.py      # Reference/target pair: schema, load_pair() (inline or path)
│       ├── engine.py            # ScoreComparator — orchestrates the pipeline
│       │                        # (NO mcp imports — independently testable)
│       ├── part_matcher.py      # Part matching logic (name, voice role, ID, range, position)
│       ├── measure_aligner.py   # Measure sequences aligned by content (edit distance)
│       ├── measure_selection.py # options.measures as a filter over bar numbers
│       ├── measure_comparator.py # Key/time signatures, voices, note events per measure
│       ├── events.py            # Note events: tie chains merged, gaps filled with rests
│       ├── pitches.py           # Pitch identity of notes, chords, unpitched notes
│       ├── beats.py             # Beat positions from the time signature per measure
│       ├── note_aligner.py      # Voice/note alignment using onset-aware edit distance
│       ├── note_attributes.py   # Lyric, tie, articulation, spelling differences
│       ├── models.py            # Dataclasses: ComparisonResult, NoteDiff, etc.
│       ├── result_schema.py     # JSON Schema generated from the models dataclasses
│       ├── presenter.py         # content + structuredContent + output schemas (MCP Apps)
│       ├── report.py            # Phase 4: human-readable comparison report (pure ComparisonResult -> str)
│       ├── annotator.py         # Phase 4: colored MusicXML diff export (music21, no mcp import)
│       └── utils.py             # Validation, pitch names, duration formatting
├── tests/
│   ├── __init__.py
│   ├── test_engine.py           # End-to-end comparison tests (unit + integration)
│   ├── test_server.py           # Tool schemas, error propagation, list_capabilities
│   ├── test_part_matcher.py     # Part matching edge cases
│   ├── test_note_aligner.py     # Alignment algorithm tests
│   ├── test_measure_comparator.py # Key/time signature + voice matching tests
│   ├── test_report.py           # generate_comparison_report tests
│   ├── test_annotator.py        # export_annotated_musicxml tests
│   ├── test_score_references.py # Path inputs, read policy, return modes, describe_score
│   └── test_utils.py
│   # No static tests/fixtures/ directory: unit-test fixtures are built
│   # programmatically via music21 objects (see docs/PLAN.md "Changed decisions");
│   # the 7 @pytest.mark.integration tests instead read real compressed .mxl SATB
│   # samples from ../omr-mcp/test_samples/pdmx_satb_samples/mxl/, shared with omr-mcp.
├── examples/
│   ├── claude_desktop_config.json
│   ├── continue_config.json
│   ├── cursor_mcp.json
│   ├── windsurf_mcp.json
│   └── zed_settings.json
└── docs/
    ├── HANDOVER.md
    ├── PLAN.md
    ├── requirements.md
    └── architecture.md          # (this document)
```

---

## 8. MCP Server — Tools

`comparer-mcp` is a full MCP server, deployed identically to the other servers
(stdio transport, `uv run comparer-mcp`). All tool handlers are `async def`.
All error responses use `{"error": "...", "error_code": "..."}` per conventions.

| Tool | Input | Output |
|------|-------|--------|
| `compare_scores` | reference, target, `detail` (`summary`/`changes`/`report`/`full`), optional `parts`, `measures`, `options` | Cumulative view built by `comparison_view.view_of()`: `{detail, similarity_score, summary[, changes, count][, report][, part_diffs]}`. Thin dispatcher over `engine.compare()` |
| `compare_musicxml` | reference, target, optional `options` | Deprecated alias (`detail="full"`). Full `ComparisonResult` JSON |
| `compare_musicxml_files` | `reference_path` (string), `target_path` (string), optional `options` | Deprecated alias (`detail="full"`). Full `ComparisonResult` JSON |
| `quick_similarity` | reference, target | Deprecated alias (`detail="summary"`). `{ "similarity_score": 0.87, "summary": {...} }` |
| `list_changes` | reference, target, optional `part` filter, optional `measures` (deprecated alias `measure_range`) | Deprecated alias (`detail="changes"`). Filtered list of `NoteDiff` entries (for targeted queries) |
| `generate_comparison_report` | reference, target, optional `options` | Deprecated alias (`detail="report"`). `{ "report": "...", "similarity_score": 0.87 }` — human-readable summary |
| `export_annotated_musicxml` | reference, target, optional `options`, `return` (`auto`/`path`/`inline`) | `{ "reference_annotated_musicxml": "...", "target_annotated_musicxml": "...", "similarity_score": ..., "legend": {...} }`; for large scores (or `return: "path"`) the two texts become `*_path` fields plus `score_summary`, with two `ResourceLink`s |
| `get_diff_scores` | `diff_id` (app-only) | `{diff_id, reference_musicxml, target_musicxml, legend}`: both scores with the differences colored |
| `get_diff_changes` | `diff_id` (app-only) | the `detail="changes"` view plus `diff_id` (APP-6) |
| `export_diff_scores` | `diff_id` (app-only) | Paths of the annotated pair under the output root |
| `describe_score` | `musicxml` or `musicxml_path` | Shared core tool: title, key, time, tempo, parts (ID, name, clef, range), measures, duration |
| `health_check` | — | `{ "status": "ok", "music21_version": "..."}` |
| `list_capabilities` | — | Server metadata per conventions |

MCP Apps (Diff Viewer): `server.py` registers `ui://comparer/diff-viewer` in a `UiRegistry` over
`PackageAssetSource("comparer_mcp")`. `call_tool_result()` returns `CallToolResult`: the three linked
tools via `presenter.py` (`content` = the original JSON text, `structuredContent` = the same data,
`output_schema` from `result_schema.json_schema_for(ComparisonResult)`), every failure as
`isError` without `structuredContent`. `call_tool()` keeps returning the content blocks.
`compare_scores` also keeps the two scores in `diff_book.DiffBook` under an opaque `diff_id` (only
when the viewer HTML is packaged), with the `detail="changes"` view of the comparison; the app-only
`get_diff_scores` and `export_diff_scores` read it, annotate with `annotator.annotate()` in a worker
thread and return the colored pair or its file paths, and `get_diff_changes` returns the kept change
view, so a summary call still gives the viewer its list (APP-6).

"Reference, target" means each score is given inline or by path: `reference_xml` or
`reference_path`, and `target_xml` or `target_path`, exactly one of each (`allOf` of two
`oneOf`s, built by `score_inputs.pair_schema()`). `score_inputs.load_pair()` loads both through
the core's `load_score` (read roots, suffix, size, `.mxl`) and keeps the inline
`reference_xml: ...` / `target_xml: ...` checks. `compare_musicxml_files` loads its two paths the
same way and runs the text `compare()`; `engine.compare_files()` gives the same result for the same
files (checked in `tests/test_score_references.py`) and stays as the engine's unconfined API for
direct Python use.

### Options object

```json
{
  "expand_repeats": false,        // unfold repeats before comparing (default: false — opt-in, see docs/PLAN.md)
  "normalize_pitch": false,       // transpose to concert pitch (default: false)
  "ignore_articulations": false,  // skip articulation comparison (default: false)
  "parts": ["Soprano"],           // compare only these parts: IDs, names or voices (default: all);
                                  //   resolved against the reference; part_filter = deprecated alias
  "measures": [1, 32]             // only differences in measures 1–32 (default: all); a filter,
                                  //   the scores are not cut; measure_range = deprecated alias
}
```

### Engine reuse

`engine.py` contains all comparison logic with no MCP imports, so it can also be
imported directly by other servers or test scripts:

```python
from comparer_mcp.engine import compare, compare_files
result = compare_files("version_a.musicxml", "version_b.musicxml")
```

---

## 9. Dependencies

| Package | Purpose | License |
|---------|---------|---------|
| `mcp>=2.2.0,<3.0.0` | MCP server framework | MIT |
| `sheet-music-mcp-core>=0.3.3,<0.4.0` | Shared error envelope, `ProcessingError`, handler wiring, score references and MCP Apps UI resources; see [docs/conventions.md](../../docs/conventions.md#shared-core-library) | MIT |
| `music21` | MusicXML parsing, score object model, stream alignment | BSD-3 |
| `numpy` | Distance matrix in alignment (transitive via music21) | BSD-3 |

Dev dependencies: `pytest`, `pytest-asyncio` (per conventions).

---

## 10. Edge Cases & Design Decisions

| Edge case | Decision |
|-----------|----------|
| Different `<divisions>` values | music21 normalizes these on parse — no special handling needed |
| Enharmonic spelling (C# vs Db) | Compare by MIDI pitch number; a spelling difference is `SPELLING` |
| Pickup measures (anacrusis) | Measures are aligned by content, so a pickup numbered 1 instead of 0 still compares bar by bar; an implicit first measure is bar 0 for `measures` |
| Inserted or deleted bar | One added or missing measure; later bars are still compared with their counterparts |
| Suffixed, implicit or duplicate measure numbers | Identified by position; reported with bar number and printed label |
| Transposed scores | Compare as-written by default; option to normalize to concert pitch |
| Repeat signs expanded vs collapsed | Pre-process: use music21's `expandRepeats()` on both before comparing |
| Grace notes | Included in alignment with duration 0 (not flagged separately in `NoteInfo`) |
| Chord notes | Hash all pitches sorted ascending; compare as sets |
| Missing voice numbers | Fall back to positional matching between voices; non-numeric IDs become ordinals |
| Unpitched (percussion) notes | Compared by display step and octave, no MIDI number |
| Chord symbols | Not notes: left out of the comparison |
| `<forward>` gaps in a voice | Equal to an explicit rest of the same length |
| `score-timewise` input | Rejected as `UNSUPPORTED_FORMAT` (music21 reads only partwise) |
| Empty measures (multi-rest) | Treat as a single whole-rest; match structurally |
| Same piece, different arrangement | Works naturally — parts/voices added or removed show as missing/extra; note changes show as substitutions |
| Simplified vs full score | Part matcher handles unequal part counts; unmatched parts listed separately |
| Different editions / publishers | music21 normalizes formatting; comparison focuses on musical content not layout |

---

## 11. Implementation Phases

### Phase 1 — Core comparison (MVP) — COMPLETE

- [x] Parse two MusicXML files via music21
- [x] Match parts by name
- [x] Compare measure counts per part
- [x] Align notes within matched measures (pitch + duration)
- [x] Produce `ComparisonResult` with summary + similarity score
- [x] Unit tests with simple SATB fixtures

### Phase 2 — Rich detail — COMPLETE

- [x] Key/time signature comparison
- [x] Voice-aware alignment (multi-voice measures)
- [x] Detailed `NoteDiff` with beat positions
- [x] Articulation and tie comparison (until CMP-7 only recorded in `NoteInfo`, not compared)
- [x] `to_dict()` / JSON export
- [ ] Clef comparison, total measure duration and the structural flag of Layers 2 and 3: not built

### Phase 3 — MCP server & integration — COMPLETE

- [x] `server.py` with all 6 tools (compare, compare_files, quick_similarity, list_changes, health_check, list_capabilities)
- [x] `test_server.py` — tool schemas, error propagation
- [x] Integration tests with real MusicXML fixtures (`@pytest.mark.integration`)
- [x] `install.sh`, `SETUP.md`, `TROUBLESHOOTING.md`, client config examples
- [ ] Integration with omr-mcp test suite (import engine directly) — deferred, not part of the Phase 3 scope in docs/PLAN.md
- [ ] Batch comparison CLI for evaluating OMR across sample sets — not part of Phase 3 or Phase 4's
      scope in docs/PLAN.md; remains a stretch item (see docs/HANDOVER.md "Next steps (beyond Phase 4)")

### Phase 4 — Advanced features — COMPLETE

- [x] `options` dict wired up (`parts`, formerly `part_filter`, `measures`, formerly `measure_range`,
      `ignore_articulations`, `normalize_pitch`, `expand_repeats`)
- [x] Version comparison report: human-readable summary (`report.py`, `generate_comparison_report`
      tool) — grounded in computed diff data (measure-range grouping, constant-`interval_error`
      transposition detection), not full semantic/arrangement-intent inference
- [x] Diff export to MusicXML with colored annotations (`annotator.py`, `export_annotated_musicxml`
      tool) — chainable directly into render-mcp's `render_to_pdf`/`render_to_image` for
      visualization, without comparer-mcp calling render-mcp directly (see §2: independent servers)

### UX Wave 2 — Score references — COMPLETE

See [ux-wave2-plan.md](../../docs/research/ux-wave2-plan.md).

- [x] `reference_path` / `target_path` siblings for the five inline-pair tools (`score_inputs.py`)
- [x] `compare_musicxml_files` reads through the shared read policy (decision W2-2)
- [x] `export_annotated_musicxml` takes `return` and writes both annotated scores for large results
      (C25); annotation preset `WRITES_FILE` (decision W2-5)
- [x] Shared `describe_score` tool (C18); `list_capabilities` lists it, `mxl` and the input parameters
- [x] `make_handlers(..., pass_context=True)` so `load_score` can ask the client for its roots

### Remediation (2026-12): CMP-1 to CMP-14

See [remediation-plan.md](remediation-plan.md) for the outcome of each item: measures by
position and aligned by content, signatures from both sides, unpitched notes, notation
differences, onset-aware alignment, chord symbols, report wording, voice ordinals, off-loop
comparisons, bounded `compare_scores` results, the annotated pair cached per `diff_id`, and the
P3 improvements (part matching tiers, target parts through the shared resolver, `<forward>` gaps,
`score-timewise` rejected, options on all aliases).
