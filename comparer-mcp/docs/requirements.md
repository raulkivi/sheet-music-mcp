# comparer-mcp — Requirements

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Functional requirements

### FR-1: Full comparison

Compare two MusicXML inputs (string or file path) and return a structured `ComparisonResult` containing:
- Global similarity score (0.0–1.0)
- Summary statistics (parts matched/missing, notes identical/changed/missing)
- Per-part diffs with per-measure and per-note detail

### FR-2: Part matching

Match parts between two scores using a priority cascade (`part_matcher.py`); each tier pairs
only what the earlier tiers left:
1. Same part name (case-insensitive) or abbreviation
2. Same voice role through the core's `voice_label` ("S" and "Soprano", "Alt" and "Alto",
   "S1" and "Soprano 1")
3. Same MusicXML part ID, for parts unnamed on both sides
4. Pitch range: with two or more parts left on each side, parts whose median pitches are each
   other's nearest
5. Positional order

A pair made by tier 4 or 5 is a guess: it adds a warning to `ComparisonResult.warnings` (and to
the report and the `compare_scores` view). Matched pairs are listed in reference order.
Instrument (MIDI program) matching is not implemented.

Report unmatched parts as missing (in reference only) or extra (in target only).

### FR-2a: Measure identity and alignment

Measures are identified by position (written order in their part), never by printed number, using
the core's `MeasureIndex`: suffixed (`1a`), implicit (`X1`) and duplicate numbers are all compared.
Every measure, note difference and missing or extra measure carries its bar number
(`measure_number`: the leading integer of the printed number, 0 for a pickup) and its printed
label (`measure_label`, `measures_missing_labels`, `measures_extra_labels`); a compared measure
also names its target measure (`target_measure_number`, `target_measure_label`, positions).

Before notes are compared, each part's two measure sequences are aligned by content
(`measure_aligner.py`: edit distance over measure contents), so one inserted or deleted bar is
one added or missing measure, and a pickup numbered 1 instead of 0 still compares bar by bar.
Each part is aligned on its own (a bar dropped from one part only does not shift the others) and
takes the joint alignment of all parts when that is as good, so an insertion is placed at the same
bar in every part. The search is banded: more than 24 measures deleted in one place and inserted
in another (beyond the length difference) are reported as changed measures.

Key and time signatures are compared at the change points of both scores (carried forward on
both sides over the measure alignment; a change only in the target is reported, with
`reference_value` null when the reference has none). Keys compare by number of sharps; the mode
counts only when both sides write one ("G major" equals "1 sharp").

### FR-3: Note-level alignment

Within matched measures, voice by voice, align note sequences using an onset-aware edit distance:
pairing two notes costs what differs (0.5 for pitch-only or duration-only, 1 for both) plus 0.5
when their onsets differ, so a transposed melody pairs note by note. Before aligning, tie chains
inside a measure are merged into one note event (tied halves match a whole note), chord symbols
are left out, and gaps in a voice (`<forward>`) become rests. Voice IDs that are not numbers are
reported as stable ordinals (numbers keep their value, names follow the highest number).

Each pair is classified as `MATCH`, `PITCH_CHANGE`, `DURATION_CHANGE`, `SUBSTITUTION`,
`REST_CHANGE` (a note replaced by a rest or the reverse), `INSERTION` or `DELETION`. A pair equal
in pitch and duration is then checked for notation differences, in this order:
`LYRIC_CHANGE`, `TIE_CHANGE`, `ARTICULATION_CHANGE` (skipped with `ignore_articulations`) and
`SPELLING` (enharmonic respelling); the first is the operation and all are listed in
`attribute_changes`. Unpitched (percussion) notes compare by display step and octave and have no
MIDI number. `interval_error` is the signed semitone distance from reference to target, set for a
chord only when every note moved by the same interval.

### FR-4: Similarity scoring

Weighted aggregate: 30% structure (parts + measures matched) + 70% note accuracy. In the note
term a match counts 1, a notation-only difference 0.75, a pitch-only or duration-only change (or a
rest change of the same length) 0.5, anything else 0.

The note term covers every note and rest in scope on either side (CMP-2): those of measures and
parts that only one score has count as deletions or insertions, with no credit, so a score that
lacks three of four parts scores about 0.25, not 0.78. When nothing is in scope (no measure of
either score in the selected parts and measures, for example `measures=[10,12]` on a four-bar
score) the score is 0 and `warnings` says nothing was compared; it is never a silent 1.00.

### FR-5: Filtering

Support filtering comparison by, via `options` on `compare()`/`compare_files()`:
- `parts` (deprecated alias `part_filter`): part IDs, names or voices, resolved against the
  reference score and applied before part matching; target parts are picked by the selected
  parts' names (by ID when unnamed). An unknown part is `INVALID_PARAMETER` with `choices`.
- `list_changes.part`: one part ID, name or voice, resolved against the compared parts
- The selected reference parts are found in the target with the same shared resolver: by name,
  abbreviation or voice role ("Soprano" finds "S"), by ID for unnamed parts; one the target lacks
  is reported missing
- Part IDs in results are MusicXML score-part ids (`"P1"`), never music21's `part.id`; unnamed
  parts are reported by ID in `part_name`, `parts_missing` and `parts_extra`
- `measures` (deprecated alias `measure_range`, one minor release): `[start, end]` inclusive bar
  numbers, applied to measures and key/time signature diffs. A compared pair is in range by its
  reference measure, an added measure by its own; a suffixed measure (`12a`) is in the range of its
  bar, a pickup is bar 0. A range printed in more than one numbering run (numbers that restart) is
  `INVALID_PARAMETER`; a range outside one score is not an error. A filter: the scores are not cut
  (unlike the other servers' `measures`). Validated by the core's
  `measures.parse_range(..., param="options.measures")`: a reversed or malformed range is
  `INVALID_PARAMETER` with a hint; both names with different values is `INVALID_PARAMETER`
  (`params.aliased`), and the old name alone logs one deprecation warning per process
- `ignore_articulations`: blanks `NoteInfo.articulations`
- `normalize_pitch`: transposes transposing instruments to concert/sounding pitch (`Score.toSoundingPitch()`) before comparing
- `expand_repeats`: unfolds repeat structure (`Score.expandRepeats()`) before comparing; **default `false`** (opt-in — see `docs/PLAN.md` "Changed decisions"); a malformed repeat structure raises `ProcessingError("PROCESSING_FAILED")` rather than crashing, and a score whose repeats would play more than the core's limit (`repeats.check_played_length`) is `INVALID_INPUT` before it is expanded

**Limits.** One comparison MUST stop with `PROCESSING_FAILED` and a hint after `COMPARER_MAX_SECONDS`
(default 300; an invalid or non-positive value falls back to it with a warning). The limit is checked
between steps and in the alignment loops (`deadline.py`); parsing one score is not interrupted. More
than 9 million note pairs in one voice of a bar, or 25 million bar pairs in a part, is `INVALID_INPUT`.

`list_changes`'s `part`/`measures` arguments remain a separate, server.py-side post-filter of
an already-computed result (unrelated to `options`, unchanged since Phase 3). Its `measures` has the
same deprecated alias `measure_range` and the same validation (`parse_range`, `param="measures"`).

### FR-6: Quick similarity

Return only the similarity score and summary statistics (no note-level detail) for fast queries.

### FR-7: MCP tools

Expose as MCP server with tools: `compare_scores`, `compare_musicxml`, `compare_musicxml_files`, `quick_similarity`, `list_changes`, `generate_comparison_report`, `export_annotated_musicxml`, `describe_score`, `health_check`, `list_capabilities`.

`compare_scores` (UX C24) is the one comparison tool:
`compare_scores(reference_xml | reference_path, target_xml | target_path, detail, parts?, measures?, options?)`
with `detail` `summary` (default), `changes`, `report` or `full`. The levels are cumulative:
summary = `{detail, similarity_score, summary}`; changes adds `changes[]` (note diffs with `part_name`;
`operation` is one of PITCH_CHANGE, DURATION_CHANGE, SUBSTITUTION, INSERTION, DELETION) and `count`;
report adds `report`; full adds all of them plus `part_diffs`. Top-level `parts` and `measures` are folded
into `options` (same value in both places is fine, different values are `INVALID_PARAMETER`). Unlike the
old `list_changes.part`, `parts` narrows the comparison, so the similarity covers those parts only.

The view is bounded (CMP-13): at most 500 changes (`MAX_CHANGES`) are returned in score order;
`changes` and `full` add `total_changes` (all changes found) and `truncated`, and a cut adds a
`warnings` entry. In `full`, `part_diffs` list only the measures with returned changes and only
those changes (no `MATCH` entries), so the JSON text stays under 1.5 MB (`MAX_FULL_TEXT_BYTES`)
whatever the size of the scores. `warnings` (present only when not empty) also carries the
result's own warnings (parts matched by pitch range or position). The deprecated aliases are not
bounded and include matches. `quick_similarity` and `list_changes` take `options` like the other
aliases.
The five older tools stay for one minor release as deprecated aliases: same output shapes, a
"Deprecated: use compare_scores(detail=…)" description and one log warning per process.

`describe_score` is the shared tool from `sheet-music-mcp-core` (UX Wave 2, C18): title, composer,
key, time, tempo, parts (MusicXML part ID, name, clef, range), measures, lyrics and duration as small
JSON, from `musicxml` or `musicxml_path`.

### FR-8: Human-readable comparison report

`generate_comparison_report` returns a multi-line text summary of a `ComparisonResult`: overall
similarity headline, missing/extra parts, missing/extra measures, key/time signature changes, and
note-level differences grouped into runs of adjacent measures, named by printed measure number
(e.g. "8 pitch changes in measures 17-24", "2 notes removed in measure 3", "1 note replaced by a
rest in measure 5", "2 lyric changes in measure 1"). A run of at least three pitch changes that
all share one signed `interval_error` reads "transposed up 3 semitones in measures 17-24" (or
down). The result's warnings come first, as "Note: ..." lines.

### FR-9: Annotated MusicXML diff export

`export_annotated_musicxml` produces two MusicXML documents — the annotated reference and the
annotated target — with per-note `color` attributes marking the diff operation
(`PITCH_CHANGE`, `DURATION_CHANGE`, `SUBSTITUTION`, `REST_CHANGE`, `INSERTION`, `DELETION`,
`LYRIC_CHANGE`, `TIE_CHANGE`, `ARTICULATION_CHANGE`, `SPELLING`; `MATCH` left uncolored; every note
of a merged tie chain is colored). Both documents are valid standalone MusicXML. Structural-only diffs (a whole
measure/part missing or extra on one side) are not colored.

How they are returned depends on `return` (UX Wave 2, C25; `deliver_score` from the core):

| `return` | Result |
|---|---|
| `inline` | `reference_annotated_musicxml` and `target_annotated_musicxml` as text, as before Wave 2 |
| `path` | Both written to `<output root>/scores/annotated-<field>-<timestamp>.musicxml`; the result has `reference_annotated_musicxml_path`, `target_annotated_musicxml_path` and `score_summary` keyed by field (`reference_annotated_musicxml`, `target_annotated_musicxml`), followed by one `ResourceLink` per file |
| `auto` (default) | `inline` when both documents are at most `SHEET_MUSIC_INLINE_MAX_BYTES` (8192 bytes); otherwise `path` for both |

`similarity_score` and `legend` are always present. Feed the returned paths to render-mcp's
`render_to_pdf`/`render_to_image` as `musicxml_path` to visualize the diff. Because the tool may
write files, its annotation preset is `WRITES_FILE`.

---

## Non-functional requirements

### NFR-1: No MCP dependency in engine

`engine.py` must not import from `mcp` — keeps comparison logic independently testable and reusable by other servers.

### NFR-2: Error format

All tool errors return `{"error": "human description", "error_code": "SCREAMING_SNAKE"}`.

Standard error codes: `FILE_NOT_FOUND`, `FILE_TOO_LARGE`, `INVALID_INPUT`, `UNSUPPORTED_FORMAT`, `PROCESSING_FAILED`, `INVALID_PARAMETER`.

### NFR-3: Performance

- Simple SATB comparison (4 parts, 30 measures): < 5 seconds
- 4 parts, 300 measures, every note different: about 2 seconds (beats are computed once per
  measure; the measure alignment is banded and skipped when every measure is equal)
- Large orchestral score: best-effort, no hard timeout
- Every comparison and annotation runs in a worker thread (the core's `run_blocking`, a shared
  bounded pool; Core C6), so the server keeps answering during a slow one

### NFR-4: Test coverage

- Unit tests for all modules (target: 30+ for Phase 1)
- Integration tests marked `@pytest.mark.integration`
- Integration tests must not run in default `pytest` invocation

---

## Interfaces

### Tool metadata and server instructions

Every tool sets a human-readable `title` and an annotation preset from `sheet-music-mcp-core`
(see [conventions: Tool Annotations and Titles](../../docs/conventions.md#tool-annotations-and-titles)).
The per-tool table of titles and presets is `tests/test_tool_metadata.py`. The server sends
`instructions` at initialize ([conventions: Server Instructions](../../docs/conventions.md#server-instructions)).

### MCP Apps: Diff Viewer

`ui://comparer/diff-viewer` (proposal 5.4). `compare_scores` (`structuredContent` = the same view as `content`, schema `COMPARE_SCORES_OUTPUT_SCHEMA`) links it through `_meta.ui.resourceUri` when the HTML is packaged;
without a UI build the resource is unlisted and the tool carries no `_meta.ui`. The deprecated
`compare_musicxml`, `compare_musicxml_files` and `generate_comparison_report` are not linked: their
results have no summary, change list or `diff_id`, so the viewer could not show them (MCP Apps
plan, APP-5). They also
return `structuredContent` and declare an `output_schema`: the full `ComparisonResult` (schema
generated from `models.py`, AC-C1) or `{report, similarity_score}`. `content` is unchanged text
(golden test). Failures stay `{error, error_code}` with `isError: true` and no `structuredContent`.
Open: AC-C2 (size-bounded `content`, proposal P7) is not implemented.

How the scores reach the page: the viewer cannot read paths, and `compare_scores` returns only the
differences. When the HTML is packaged, `compare_scores` stores the pair and its options in a
`DiffBook` (`diff_book.py`, an `ExpiringTable`: 1 hour, 16 entries) and adds an opaque `diff_id` to
`structuredContent` (and the `content` text). Three app-only tools (`_meta.ui.visibility: ["app"]`,
listed only to clients that support MCP Apps) take that id and never a path; an unknown or expired
id is `INVALID_PARAMETER` without echoing the id:

- `get_diff_scores(diff_id)` returns `{diff_id, reference_musicxml, target_musicxml, legend}`: both
  scores annotated as `export_annotated_musicxml` does, so Verovio draws the changed notes in the
  legend colors. The annotated pair is computed on first use and kept with the id's record, so
  repeated fetches and `export_diff_scores` reuse one comparison (CMP-14).
- `get_diff_changes(diff_id)` returns the `detail="changes"` view of that comparison (`changes`,
  `count`, `total_changes`, `truncated`, `summary`, `similarity_score`, `warnings`) plus `diff_id`,
  whatever `detail` the call asked for. `compare_scores` defaults to a summary, so this is how the
  Diff Viewer gets its change list (MCP Apps plan, APP-6). The view is kept with the record when
  `compare_scores` runs, so nothing is compared again. The text block is one line.
- `export_diff_scores(diff_id)` writes the two annotated scores under the output root (`return: path`)
  and returns `{reference_annotated_musicxml_path, target_annotated_musicxml_path, ...}` plus
  resource links. It stands in for `export_annotated_musicxml`, which needs the original scores or
  paths the page does not have.

The page (`ui/apps/diff-viewer/`): change list and kind filters derived from the operations
present, two score panes that both scroll to the selected change's bar (AC-C3), a Report tab, and
"Open in Score Viewer", which posts one fixed `ui/message` naming the saved files so the model
chains to render-mcp (an app cannot call another server).

`health_check` adds a "UI pages" row (`warn`, hint naming the pages and a copyable `cd ui && npm ci && npm run build && npm run copy-assets`) while any of the server's pages is not packaged (a source or git install, or a wheel built without the copy step), so the report is `degraded`; with every page packaged there is no such row. The server also logs one warning at startup naming the missing pages.

### Rehearsal Studio integration

The server MUST NOT serve or list the Rehearsal Studio page (`ui://comparer/rehearsal-studio`),
even when a stale `rehearsal-studio.html` sits in its package assets (STU-1). The page needs
tools of several servers at once, so the local Studio host serves it
([design](../../ui/docs/rehearsal-studio-host-design.md)). The Studio annotated-comparison export MUST run `compare_scores` and
`get_diff_scores`, retain the resulting opaque score references, and deliver those references
through the host. The UI MUST NOT expose `diff_id`, generated paths or inline tool output as a
download location.

For the Studio Compare workflow, `compare_scores(detail="full")` MUST be called with opaque
reference and target score references. The UI MUST reuse the Diff Viewer's change model and keep
category filters in validated Studio state. Each displayed difference MUST identify its part,
inclusive bar range, category, before value and after value. Selecting it MUST mark that range in
both score panes.

An identical result MUST be successful and show no differences. A superseded counterpart MUST
fail with `STALE_REFERENCE`; a counterpart that exists but cannot yield both score panes MUST be
reported as unavailable rather than showing a partial comparison. No generated path or inline
server artifact is a Studio download location.

### Input formats

- MusicXML string (`<score-partwise>`); `<score-timewise>` is rejected as `UNSUPPORTED_FORMAT`
  with a hint to convert it (music21 reads only partwise)
- MusicXML file path (`.musicxml`, `.xml`, `.mxl`)

### Score inputs (UX Wave 2)

`compare_musicxml`, `quick_similarity`, `list_changes`, `generate_comparison_report` and
`export_annotated_musicxml` take each score inline or as a path
([conventions: Score References](../../docs/conventions.md#score-references)):

| Side | Inline | Path |
|---|---|---|
| Reference | `reference_xml` | `reference_path` |
| Target | `target_xml` | `target_path` |

Exactly one of each pair is required (`"allOf": [oneOf reference, oneOf target]`); the sides can
mix, e.g. `reference_path` with `target_xml`. Both or neither of a pair is `INVALID_PARAMETER`.
Paths are read by the core's `load_score`: inside the read roots (output root
`SHEET_MUSIC_OUTPUT_ROOT`, the client's MCP roots, `SHEET_MUSIC_INPUT_ROOTS`), `.musicxml`/`.xml`/
`.mxl`, at most `SHEET_MUSIC_MAX_SCORE_BYTES`, well-formed MusicXML. A path outside the roots or
with another suffix is `INVALID_PARAMETER`; a missing file `FILE_NOT_FOUND`; too large
`FILE_TOO_LARGE`; not MusicXML `INVALID_INPUT` (prefixed with the parameter name). Errors never
contain file contents. Inline text keeps its `reference_xml: ...` / `target_xml: ...` checks, and
an inline call returns exactly what it did before Wave 2.

`compare_musicxml_files` keeps its schema (`reference_path` and `target_path`, both required) and
reads both files through the same policy, then runs the text comparison. Since Wave 2 (plan
decision W2-2) a file outside the read roots is rejected (`INVALID_PARAMETER`) and a wrong suffix
is `INVALID_PARAMETER` instead of `UNSUPPORTED_FORMAT`; add other folders with
`SHEET_MUSIC_INPUT_ROOTS`.

`list_capabilities` reports `input_formats: ["musicxml", "mxl"]` and
`input_parameters: ["reference_xml", "reference_path", "target_xml", "target_path"]`.

### Output format

JSON-serializable `ComparisonResult` — see `docs/architecture.md` §4 for full data model.
