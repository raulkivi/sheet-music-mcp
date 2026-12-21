# musicxml-abc-mcp Requirements

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Purpose

Convert between MusicXML and ABC notation. ABC is a compact, text-based music format that large language models can read and edit directly. This server enables AI-assisted score editing: MusicXML → ABC → Claude edits → ABC → MusicXML.

This server is a bridge tool rather than an end-user feature. It is used by the LLM client (Claude) to inspect and modify scores without handling verbose MusicXML directly.

---

## Functional Requirements

### FR-1 — MusicXML to ABC conversion

The server MUST convert a MusicXML document to ABC notation (standard v2.1).

- All parts MUST be included by default
- If a `part` filter is supplied (part ID, name or voice), only that part MUST appear in the output
- If the requested part matches no part, or several, the server MUST return `INVALID_PARAMETER` with the valid parts in `choices`
- Each staff of a multi-staff part MUST be its own tune, named by its staff ID (`P2-Staff1`); the
  score-part ID (`P2`) or the part's name MUST select all its staves (ABC-15)
- The output MUST be valid ABC that music21 can parse back to a score
- The output MUST start with `%abc-2.1` and MUST write an accidental wherever the pitch differs
  from what the key signature and the earlier notes of that letter in the bar imply (ABC-1)
- Several voices in one bar MUST be written as overlays (`&`), with `x` for a voice's gaps; notes
  that overlap inside one voice are dropped with a warning, never replaced by a rest (ABC-2)
- Grace notes MUST be written as grace groups (`{D}`, `{/D}` for slashed) (ABC-5)
- Modal keys MUST be written with their mode (`K:Ddor`); locrian is written by its signature (ABC-6)
- Ties MUST be written as `-`, on chords too (ABC-8)
- Meter, key and tempo changes MUST be written as inline fields at the start of their bar, repeat
  bar lines as `|:`, `:|`, `::`, and endings as `|1`, `:|2` (ABC-10)
- Each tune MUST carry `T:<title> - <part name>` when the score has a title (ABC-11)
- The K: line MUST carry the part's clef (`clef=treble`, `bass`, `alto`, `tenor`, `treble-8`,
  `alto1`, `bass3`, `perc`, ...) and its transposition in semitones (`transpose=-12`); a clef
  change MUST be written as `[K:clef=bass]` at the start of its bar (review: clefs and
  transposition)
- `Q:` MUST carry the beat unit of the score's tempo (`Q:3/8=60`) (ABC-12)

### FR-2 — ABC to MusicXML conversion

The server MUST convert an ABC notation string to a MusicXML document.

- The output MUST be valid MusicXML parseable by music21
- ABC 2.1 accidental rules MUST apply (an accidental carries to later notes of its letter in the
  bar, in every octave), whatever the input's version line (ABC-1)
- Several tunes MUST become parts that all start at offset 0 (ABC-3), named from their `T:` line
  (`Title - Soprano` gives title "Title", part "Soprano") with stable IDs `P1`..`Pn` (ABC-11)
- Measures MUST be numbered from 1, or from 0 when the first bar is shorter than the meter (ABC-4)
- Overlays (`&`), spacers (`x`), grace groups, chord ties, inline `[K:]`, `[M:]`, `[Q:]` fields
  and modal keys MUST be read (ABC-2, ABC-5, ABC-6, ABC-8, ABC-10)
- A tune header with neither `L:` nor `M:` MUST be read with `L:1/8` (ABC 2.1 3.1.7) (ABC-14)
- Clefs and `transpose=` of K: fields MUST be read without moving any note (music21 alone reads
  a bass-clef tune two octaves too low); without a clef, music21's guess is kept

### FR-3 — ABC validation

The server MUST accept an ABC string and return whether it is syntactically valid, along with any parse errors or warnings.

- Validation MUST NOT require a MusicXML reference
- Errors MUST include line number where available. Static checks run before music21 and give
  `Line N:` messages: an unknown key in `K:` and a letter that is not a note are errors; a bar
  longer than its meter is a warning (ABC-14)

### FR-3a — Score references (UX Wave 2)

Scores MAY be passed and returned as file paths instead of inline text
([conventions: Score References](../../docs/conventions.md#score-references)).

- `musicxml_to_abc` MUST accept exactly one of `musicxml` (text) and `musicxml_path` (a `.musicxml`,
  `.xml` or `.mxl` file). Both or neither MUST return `INVALID_PARAMETER`.
- A path MUST be read only inside the read roots (`SHEET_MUSIC_OUTPUT_ROOT`, the client's MCP roots,
  `SHEET_MUSIC_INPUT_ROOTS`); a path outside them MUST return `INVALID_PARAMETER` without revealing
  whether the file exists or echoing any of its content.
- `abc_to_musicxml` MUST take `return: "auto" | "path" | "inline"` (default `auto`). `auto` returns
  the text when it is at most `SHEET_MUSIC_INLINE_MAX_BYTES` (default 8192) UTF-8 bytes and
  otherwise writes `<output root>/scores/from-abc-<timestamp>.musicxml`, returning `musicxml_path`
  and a `score_summary` instead of `musicxml`, plus a resource link to the file. Inline output MUST
  be byte-identical to the pre-Wave-2 output.
- The server MUST expose the shared `describe_score` tool (title, key, time, tempo, parts with
  `P1`… IDs, ranges, measures, duration) taking `musicxml` or `musicxml_path`.

### FR-3b — Measure ranges (UX Wave 3)

`musicxml_to_abc` MAY export only part of a score
([conventions: Measure Ranges](../../docs/conventions.md#measure-ranges)).

- `measures: [start, end]` MUST select the bars whose **printed** numbers are in the inclusive
  range (a pickup is 0, `"12a"` belongs to 12), in written order, in every part.
- The score MUST be cut with `sheet_music_mcp_core.measures.select_measures` before music21 parses
  it, so each tune's `K:`, `M:` and `Q:` are the key, time and tempo in force at `start`.
- A reversed range, a range outside the score or one holding no bar MUST return
  `INVALID_PARAMETER` with a `hint` naming the score's first and last bar numbers
  (`"This score has measures 1–32."`).
- Without `measures` the output MUST be unchanged.

### FR-3c — Bar edits merged into the score (C16, `apply_abc_edit`)

The server MUST replace a range of bars of one part with edited ABC and keep the rest of the score.

- Inputs: the score (`musicxml` or `musicxml_path`, read with `references.load_score`), `part`
  (the shared part resolver; MusicXML score-part IDs, and staff IDs `P2-Staff1` of a multi-staff
  part, as `musicxml_to_abc` returns them: such an edit replaces that staff only and keeps the
  others), `measures: [start, end]` (printed numbers,
  as FR-3b) and `abc` (one tune, one part). Output through `references.deliver_score`
  (`return: auto|path|inline`).
- Every other part MUST stay byte-identical, and so MUST the header (declaration, DOCTYPE,
  comments, part list) and the part's bars outside the range. The one exception: when an edited bar
  needs finer `divisions` (an eighth note in a part counted in quarters), the first untouched bar
  after it gets a `<divisions>` element restoring the part's own value.
- The ABC MUST be split at its own bar lines (music21 re-bars by meter), one ABC bar per measure in
  the range; any other count MUST return `INVALID_INPUT` with a `hint` giving the expected count.
- An edited bar MUST keep the original bar's shell: measure attributes (`number`, `width`,
  `implicit`), `<print>` layout, its leading `<attributes>` (key, time, clef changes), left and
  right bar lines, and tempo, rehearsal, segno and coda directions before its first note. Key,
  time, clef and tempo from the ABC header MUST NOT be written into the score.
- Durations MUST be rescaled to the part's `divisions`. A tie across an ABC bar line MUST keep its
  stop. Without `L:`, the unit length MUST be the one the tune's `M:` implies (L:1/16 below 3/4).
- A new note whose onset, pitch and duration equal an original note of the same bar MUST keep that
  note's ties, notations, lyrics and the directions before it; a tie, slur or hairpin end is kept
  only when its other end is kept or lies outside the range (ABC-9). An unchanged export applied
  again MUST leave the part's notations unchanged and give no warnings.
- The result MUST carry `warnings[]` in the shared contract
  ([conventions: Warnings](../../docs/conventions.md#warnings)): `DYNAMICS_DROPPED`,
  `LYRICS_DROPPED`, `ARTICULATION_DROPPED`, `TIES_DROPPED`, `SLURS_DROPPED` and `NOTATION_DROPPED`
  when an edited bar keeps fewer of them than it had (the message gives the count kept), also on
  the untouched bar holding a tie, slur or hairpin end whose partner the edit removed, and
  `MEASURE_DURATION_MISMATCH` when an edited bar's length differs from the original bar.
- A reversed or out-of-range `measures`, or an unknown or ambiguous part, MUST return
  `INVALID_PARAMETER` (with `hint` or `choices`). ABC that fails to parse, several tunes or voices,
  a missing `K:` line or a timewise score MUST return `INVALID_INPUT`. No file is written on error.
- A parse failure MUST return a fixed message (`Bar N of the ABC could not be parsed; check the bar
  syntax.`, `INVALID_INPUT`, with `hint`); music21's own text is logged, never returned.
- Limits: `abc` longer than `MAX_ABC_CHARS` (65536) or more than `MAX_EDIT_BARS` (64) bars in one
  edit MUST return `INVALID_PARAMETER` with a `hint` to split the edit, before any bar is parsed
  (each bar costs one music21 parse).

### FR-4 — Capability reporting

The server MUST expose a tool that returns:

- Server name and version
- Supported input and output formats
- Backend name and version
- ABC standard version (2.1)
- List of available tools

### FR-5 — Rehearsal Studio integration

The server MUST NOT serve or list the Rehearsal Studio page (`ui://abc/rehearsal-studio`),
even when a stale `rehearsal-studio.html` sits in its package assets (STU-1). The page needs
tools of several servers at once, so the local Studio host serves it
([design](../../ui/docs/rehearsal-studio-host-design.md)).

The Studio Edit workflow MUST reuse the ABC Workbench's hunk selection, full-text editor and live
`validate_abc` state. It MUST load the selected part and inclusive bar range with
`musicxml_to_abc`, merge accepted hunks and call `apply_abc_edit` with the opaque source reference
as the parent. The host MUST create an immutable successor reference; it MUST reject a stale
parent and MUST NOT expose `musicxml_path` or any local path to the page.

The acceptance control MUST be unavailable for invalid ABC or an empty hunk selection. Partial
acceptance MUST send only the merged text of the kept hunks while leaving the original reference
unchanged.

---

## Non-Functional Requirements

### NFR-1 — Round-trip fidelity

A MusicXML -> ABC -> MusicXML round-trip MUST preserve, per part, the part name, the bar count, the
printed bar numbers and, for every note, rest and chord, its pitches, duration, tie and voice. It
MUST also preserve the title, key, meter and tempo changes, repeats with endings, and each part's
clefs (sign, line, octave change, measure) and transposition (diatonic, chromatic, octave
change). The shared
SATB corpus is checked with `sheet_music_mcp_core.testing.assert_same_content`, and a second
round trip MUST give the same ABC.

The following are NOT required to survive a round-trip (not exported yet):
- Dynamic markings and hairpins
- Slurs, articulations, fermatas, ornaments, fingerings
- Lyrics
- Segno, coda, D.C./D.S., text directions and rehearsal marks

Each kind present MUST be named once in `warnings` ("... (first in measure N)"); the loss report
(`loss_report.py`) is the single place that lists them. Known, tested limits of what is kept:
grace notes come back slashed; hidden rests come back as gaps (`<forward>`); voices are
renumbered 1..n; locrian is written by its major signature; a K:/M:/Q: change in the middle of a
bar of user ABC applies from the start of that bar; music21 does not read `||` back; an ending
spanning several bars before `:|` is read only in the `|1 ... :|2` form; grace notes after the
last note of a bar are dropped with a warning. Clefs and transposition, each warned: a clef ABC
cannot write (TAB) is dropped; a clef change inside a bar is written at the start of the bar;
ABC `transpose=` holds semitones only, so a transposition comes back with the default spelling
of its interval (an augmented second down comes back as a minor third down); only the first
transposition of a part is written. A clef or `transpose=` on a `V:` line is not read.

### NFR-2 — Compactness

The ABC output for a typical 4-part SATB score MUST be substantially shorter than the MusicXML input. This is the key property that makes the format useful for LLM editing.

### NFR-3 — ABC standard

ABC output MUST conform to ABC standard v2.1 octave conventions:
- `C` (uppercase) = C4 (middle C)
- `c` (lowercase) = C5
- Apostrophe raises one octave: `c'` = C6
- Comma lowers one octave: `C,` = C3

### NFR-4 — No system dependencies

All conversion MUST use pure Python libraries. No external tools or processes are required.

### NFR-5 — Transport

The server MUST communicate via MCP stdio transport.

### NFR-6: Responsiveness

Conversions, validation, bar edits and the health check's round trip MUST run off the event loop
(the core's `run_blocking`, Core C6), so the server keeps answering during a slow one
(`tests/test_event_loop.py`).

---

## Interface Requirements

### IR-1 — MCP protocol

The server MUST implement MCP using `mcp.server.stdio.stdio_server()`.

### IR-1a — Tool metadata and server instructions

Every tool sets a human-readable `title` and an annotation preset from `sheet-music-mcp-core`
(see [conventions: Tool Annotations and Titles](../../docs/conventions.md#tool-annotations-and-titles)).
The per-tool table of titles and presets is `tests/test_tool_metadata.py`. The server sends
`instructions` at initialize ([conventions: Server Instructions](../../docs/conventions.md#server-instructions)).

### IR-2 — Tool: `musicxml_to_abc`

```
Input:
  musicxml       string  one of   MusicXML document as a string
  musicxml_path  string  one of   path to a .musicxml, .xml or .mxl file (preferred)
  part       string  optional  filter output to this part: ID, name or voice (e.g. "P1", "Soprano", "S")
  part_id    string  optional  deprecated alias of `part` (removed next minor)
  measures   [int, int]  optional  inclusive [start, end] printed bar numbers (pickup 0); omit for all

Output:
  abc              string        ABC notation string
  parts_included   list[string]  MusicXML score-part ids of the parts included (e.g. "P1")
  warnings         list[string]  one per kind of marking ABC does not carry, with its first measure
```

### IR-3 — Tool: `abc_to_musicxml`

```
Input:
  abc     string  required  ABC notation string
  return  string  optional  "auto" (default) | "path" | "inline"

Output (inline: "inline", or "auto" with at most 8192 bytes of MusicXML):
  musicxml  string        MusicXML document as a string
  warnings  list[string]

Output (path: "path", or "auto" above the limit):
  musicxml_path  string        absolute path of <output root>/scores/from-abc-<timestamp>.musicxml
  warnings       list[string]
  score_summary  object        {title, parts: [{id, name, range}], measures, key, time, tempo_bpm}
  content[1]     ResourceLink  the written file (application/vnd.recordare.musicxml+xml)
```

The annotation preset is `WRITES_FILE` (it writes in `auto` mode; plan decision W2-5).

`abc` longer than `MAX_ABC_CHARS` (65536 characters, as for `apply_abc_edit`) MUST return
`INVALID_PARAMETER` with a `hint` before it is parsed; `validate_abc` reports it as an error.

### IR-3a — Tool: `apply_abc_edit`

Title "Apply ABC edit", preset `WRITES_FILE` (it writes in `path` mode, or `auto` above the limit).

```
Input:
  musicxml       string      one of    MusicXML document as a string
  musicxml_path  string      one of    path to a .musicxml, .xml or .mxl file (preferred)
  abc_id         string      one of    abc_id of a musicxml_to_abc export of one part and a
                                       measure range: edits that export's score, part and bars
  part           string      with a score, not with abc_id: the part to edit (ID, name, voice)
  measures       [int, int]  with a score, not with abc_id: inclusive [start, end] printed bars
  abc            string      required  one ABC tune with one bar per measure in the range
  return         string      optional  "auto" (default) | "path" | "inline"

Output (inline):
  part               string        MusicXML part ID that was edited (e.g. "P2")
  measures           [int, int]    the range, as given
  measures_replaced  int           bars replaced
  warnings           list[object]  {code, severity, message, measure, part} (conventions: Warnings)
  musicxml           string        the whole edited score

Output (path): musicxml_path, score_summary and a ResourceLink replace musicxml, as in IR-3
(file stem `abc-edit`).
```

`structuredContent` (`EDIT_OUTPUT_SCHEMA`) holds `part`, `measures`, `measures_replaced`,
`warnings`, `delivery` and `musicxml_bytes`, never the score.

With `abc_id` (APP-10) the edit applies to the score text the export read, its one part and its
measure range, kept in the `AbcStore` with the export (never returned). Part or measures given
with `abc_id`, a score without part or measures, an unknown or expired id, or an export that was
not limited to one part and a range are `INVALID_PARAMETER`.

### IR-4 — Tool: `validate_abc`

```
Input:
  abc  string  required  ABC notation string to validate

Output:
  valid     boolean
  errors    list[string]  parse errors, "Line N: ..." for the static checks
  warnings  list[string]  non-fatal issues (e.g. a bar longer than its meter, with its line)
```

### IR-5 — Tool: `list_capabilities`

```
Output:
  server           string
  version          string
  input_formats    list[string]   ["musicxml", "mxl", "abc"]
  output_formats   list[string]   ["abc", "musicxml"]
  input_parameters list[string]   ["musicxml", "musicxml_path", "measures"]
  tools            list[string]   includes "describe_score" and "apply_abc_edit"
  backend          string         "music21"
  backend_version  string
  abc_standard     string         "2.1"
```

### IR-5a — Tool: `describe_score`

The shared tool from `sheet_music_mcp_core.references` (`READ_ONLY`, title "Describe score").

```
Input:
  musicxml       string  one of  MusicXML text
  musicxml_path  string  one of  path to a .musicxml, .xml or .mxl file

Output:
  title, composer, key, time, tempo_bpm,
  parts: [{id, name, abbreviation, clef, range: {low, high}}],
  measures, has_lyrics, duration_quarters, duration_seconds
```

### IR-5b — MCP Apps: ABC Workbench (`structuredContent`)

`musicxml_to_abc`, `abc_to_musicxml` and `validate_abc` declare an `output_schema` and return
`structuredContent` next to the unchanged `content` (`tests/test_content_golden.py` pins `content`).
Errors keep the `{error, error_code}` content, set `isError: true` and carry no `structuredContent`.
Shapes (`presenter.py`):

```
musicxml_to_abc (ABC_OUTPUT_SCHEMA):
  abc_id, abc, parts_included[], warnings[], applies_to_score
  abc_id is new on every call, even for identical input (AC-A2). Since APP-10 `content` carries
  it too, so the model can pass it on with its edit; applies_to_score (structured only) says
  whether apply_abc_edit accepts the id (one part and a measure range were exported).
abc_to_musicxml (CONVERSION_OUTPUT_SCHEMA):
  warnings[], delivery "inline"|"path", musicxml_bytes
  The score itself is never in structuredContent (proposal 6.3 rule 4): the model gets it in
  `content`, as before.
validate_abc (VALIDATION_OUTPUT_SCHEMA): the result `content` already carries
  valid, errors[], warnings[]
```

`musicxml_to_abc` and `abc_to_musicxml` link `ui://abc/workbench` (`_meta.ui.resourceUri`) only while
`src/musicxml_abc_mcp/ui/assets/abc-workbench.html` is packaged; otherwise they carry no `_meta.ui`
and the resource is not listed. `validate_abc` stays model-visible and is the call the app debounces.

**The page** is `ui/apps/abc-workbench/` (built to `abc-workbench.html`, registered in
`ui/apps.config.mjs`). It opens on the model's `abc_to_musicxml` call (the tool input `abc` is the
proposal; the original comes from `get_abc` with the call's `abc_id`, or without an id, the latest
export, when the model passed none) or on a
`musicxml_to_abc` result (the export, no proposal yet; the user edits in Edit mode). It shows the
changes as hunks (kit `abc/hunks.ts`), lets the user keep or drop each, and calls `validate_abc`
300 ms after the last change to the text that would be written, showing the server's own answer
and an error marker on the line the message names (AC-A3). Accept selected / Accept all call
`apply_abc_edit` with the export's `abc_id` when `applies_to_score` is true (the edited bars go back
into the whole score), otherwise `abc_to_musicxml`, both with `return: "auto"`, and show a file chip (path delivery) or a download
(inline delivery), then `ui/update-model-context`; Reject all sends only `ui/update-model-context`;
"Ask the assistant to revise" sends a fixed `ui/message` naming the rejected changes by number and
original line (never ABC text). Not built: the notation preview and the
fullscreen display mode.

**`get_abc`** (app-only, `_meta.ui.visibility: ["app"]`, listed only to clients that support MCP
Apps; `tools/call` still finds it). Input `{abc_id?}` and nothing else (no paths,
`additionalProperties: false`); omitted `abc_id` means the latest export. Output is
`ABC_OUTPUT_SCHEMA`. Ids live in an in-process `AbcStore` (32 entries, 1 h TTL, oldest evicted,
lost on restart); an unknown, expired or non-string id, or an empty store, is `INVALID_PARAMETER`
with a hint, and the id is not echoed. `content` is a one-line note, not the ABC.

`health_check` adds a "UI pages" row (`warn`, hint naming the pages and a copyable `cd ui && npm ci && npm run build && npm run copy-assets`) while any of the server's pages is not packaged (a source or git install, or a wheel built without the copy step), so the report is `degraded`; with every page packaged there is no such row. The server also logs one warning at startup naming the missing pages.

### IR-6 — Error response format

```json
{"error": "<human-readable message>", "error_code": "<CODE>"}
```

| Code | Condition |
|------|-----------|
| `INVALID_INPUT` | MusicXML parse error; ABC parse error; a score file that is not well-formed MusicXML or a bad `.mxl` |
| `INVALID_PARAMETER` | Requested part not found, or ambiguous (`choices` lists the parts); both or neither of `musicxml` / `musicxml_path`; a score path outside the read roots or with the wrong suffix; unknown `return` mode; `measures` reversed, malformed or outside the score (`hint` names the score's bars) |
| `FILE_NOT_FOUND` | `musicxml_path` inside the roots does not exist |
| `FILE_TOO_LARGE` | `musicxml_path` larger than `SHEET_MUSIC_MAX_SCORE_BYTES` (default 16 MiB) |
| `PROCESSING_FAILED` | music21 conversion failure |

---

## Constraints

- Language: Python 3.11+
- Package manager: uv; install dev extras with `uv sync --extra dev` (not `--group dev`)
- Score parsing and ABC→MusicXML: music21
- ABC output: custom serializer (music21 9.x has no ABC write support — `ConverterABC.registerOutputExtensions` is empty)
- Part IDs are the MusicXML `<score-part id>` (e.g. "P1"), never music21's `part.id` (which is the part name, repeated for same-named parts, or a per-parse integer for unnamed parts); see [conventions: Part Selection](../../docs/conventions.md#part-selection)

---

## Testing Requirements

### TR-1 — Unit tests

Unit tests MUST cover:

- MusicXML parse error path
- ABC parse error path
- Unknown part error with `choices`; selection by ID, name and voice, same-named and unnamed parts (`tests/test_part_selection.py`)
- `validate_abc` with valid and invalid ABC strings
- `list_capabilities` response schema
- ABC octave encoding (middle C = `C`)
- Score references (`tests/test_score_references.py`): path equals inline, `.mxl`, both/neither,
  paths outside the roots (no content leak), `return` modes of `abc_to_musicxml`, round trip of the
  written file, `describe_score`

- ABC Workbench (`tests/test_abc_workbench.py`, `tests/test_abc_store.py`,
  `tests/test_content_golden.py`): tool linking with and without a UI build, resource list/read,
  output schemas, no score in `structuredContent`, fresh `abc_id` per call, app-only `get_abc`
  visibility per client kind, no paths accepted, error envelope without `structuredContent`,
  store TTL and bound
- `apply_abc_edit` (`tests/test_abc_edit.py`, `tests/test_abc_bars.py`,
  `tests/test_apply_abc_edit_tool.py`, fixture `tests/edit_fixtures.py`): untouched parts identical
  both byte for byte and after C14N 2.0 canonicalisation, header and untouched bars byte-identical,
  bar shell kept, divisions rescaled and restored, ties across bar lines, warnings, every error
  path, no file written on error, ABC bar splitting (bar-line kinds, chords, quotes, inline fields,
  key and length changes)

Unit tests MUST mock music21 `converter.parse`.

### TR-2 — Integration tests

Integration tests MUST:

- Be marked `@pytest.mark.integration`
- Perform a real MusicXML → ABC → MusicXML round-trip on a simple fixture
- Assert note count in the output is within ±2% of the input
- Perform the same round-trip on a 4-part SATB fixture
- Assert all four parts appear in the output MusicXML
- Re-apply an unchanged `musicxml_to_abc` export of two bars of a SATB part with `apply_abc_edit`
  and assert the other parts are identical and the edited bars keep their pitches
- Assert the `warnings` field is populated when dynamic markings are present in the input

Default-run (no backend beyond music21) content checks:

- `tests/test_round_trip_corpus.py`: every score of the shared SATB corpus round-trips with
  `assert_same_content` (part names strict) and a second round trip gives the same ABC
- `tests/test_abc_fidelity.py`: one test class per ABC-1 to ABC-12 defect
- `tests/test_abc_edit_notations.py`: an unchanged export of bars 2-3 of every corpus part applied
  with `apply_abc_edit` keeps every notation count and gives no warnings
- `tests/test_multi_staff.py`: every ID one tool returns is accepted by the other (ABC-15)
- `tests/test_round_trip_corpus.py` also compares every clef and `<transpose>` of each corpus part
  (`tests/staff_setup.py`); `tests/test_clefs_transposition.py` covers each clef name, treble-8,
  a B-flat instrument, clef changes, the warnings and `apply_abc_edit`
- `tests/test_health_round_trip.py`: `health_check` is degraded when its round trip changes notes

### TR-3 — Test fixtures

A simple MusicXML fixture and a 4-part SATB MXL fixture MUST be committed to `tests/fixtures/`.
The content tests also use the shared corpus `../tests/fixtures/scores/` (12 SATB scores).
