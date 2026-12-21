# musicxml-abc-mcp — Technical Architecture

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Overview

musicxml-abc-mcp is a stateless MCP server that converts between MusicXML and ABC notation. It uses music21 to parse both formats and a custom ABC serializer to produce ABC output (music21 9.x has no built-in ABC writer). The primary use case is enabling an LLM (Claude) to read and edit scores without handling verbose MusicXML directly.

Its MCP Apps registry serves ABC Workbench and Setup Doctor from this server's own packaged
assets. The Rehearsal Studio page is not served here (STU-1); the local Studio host calls these
tools instead.

---

## Component Diagram

```mermaid
flowchart TD
  client["<b>MCP Client</b><br/>Claude / web app"]
  server["<b>server.py</b><br/>list_tools() → 8 tool definitions<br/>call_tool() → dispatches to engine / abc_edit<br/>load_score / deliver_score / describe_score (core)"]
  engine["<b>engine.py</b><br/>musicxml_to_abc(), abc_to_musicxml()<br/>validate_abc(), list_capabilities()<br/><i>Custom ABC serializer</i><br/>_part_to_abc_tune(), _pitch_to_abc()<br/>_duration_to_abc(), _key_to_abc()<br/>_note_to_abc_token(), _wrap_bars()<br/>_find_title(), _is_dynamic()<br/>ProcessingError"]
  abc_edit["<b>abc_edit.py</b><br/>apply_abc_edit() (bar edits)"]
  abc_bars["<b>abc_bars.py</b><br/>split_bars()"]
  utils["<b>utils.py</b><br/>validate_musicxml()<br/>validate_abc_str()"]
  music21["<b>music21</b><br/>converter.parseData()<br/>converter.toData()<br/>Note, Chord, Rest, Key,<br/>MetronomeMark, Dynamic, ..."]
  client -->|stdio JSON-RPC| server
  server --> engine
  server --> abc_edit
  abc_edit -->|"split_bars()"| abc_bars
  abc_edit -->|"abc_to_musicxml()"| engine
  engine --> utils
  engine --> music21
```

---

## Module Responsibilities

### `server.py`

MCP protocol layer. Contains no conversion logic.

- Registers eight tools (`get_abc` is app-only and hidden from clients without MCP Apps):
  `musicxml_to_abc`, `abc_to_musicxml`, `apply_abc_edit`, `validate_abc`, `list_capabilities`,
  `health_check`, the shared `describe_score` and `get_abc`
- Reads the score with `sheet_music_mcp_core.references.load_score` (`musicxml` text or a confined
  `musicxml_path`, `.mxl` included), then validates parameters (via `utils.py`) before calling engine
- Returns `abc_to_musicxml` and `apply_abc_edit` results with `deliver_score` (`return` = `auto` /
  `path` / `inline`): large scores go to `<output root>/scores/from-abc-<timestamp>.musicxml`
  (`abc-edit-<timestamp>.musicxml` for edits)
- Converts engine results and `ProcessingError` exceptions to `TextContent` JSON
- Wires the handlers with `make_handlers(..., pass_context=True)`, so `load_score` can ask the
  client for its MCP roots
- Entry point via `mcp.server.stdio.stdio_server()`

### `presenter.py`

Turns engine results into `(content, structured_content)` for the ABC Workbench tools. `content`
is what the tools always returned; the export's `content` and `structured_content` carry its `abc_id` (structured also
`applies_to_score`), and for
`abc_to_musicxml` only `{warnings, delivery, musicxml_bytes}` (never the score). Output schemas
live here. No engine logic.

### `abc_store.py`

`AbcStore` keeps recent `musicxml_to_abc` results behind random `abc_id`s (bounded, TTL, thread
safe, no MCP imports; a core `ExpiringTable` underneath, plus the latest id for `get_abc` without one). The app-only `get_abc` reads from it, so the workbench gets the "original"
side by id and never needs a path. An export of one part and a measure range also keeps its score text,
resolved part id and range (never returned), so `apply_abc_edit` can take the `abc_id` in place of
a score, part and measures (APP-10). `server.py` holds the module-level instance, replaced in tests.

### Rehearsal Studio Edit adapter

The server stays stateless and supplies the existing conversion primitives. The client-side
`ui/apps/rehearsal-studio/edit.ts` adapter composes ABC Workbench's pure `review.ts` hunk model
and `LiveValidator` state machine directly; it does not embed the Workbench page.

1. `musicxml_to_abc` receives the active `StudioReference` through the host's `refs.musicxml`,
   plus one part and inclusive `measures`.
2. Full-text edits are diffed into hunks. Every selection change is validated as merged ABC.
3. `apply_abc_edit` receives `refs.musicxml` and the same reference as `parent`, always requesting
   inline delivery.
4. `StudioHost` mints a score reference in the parent's lineage on success. A superseded parent
   returns `STALE_REFERENCE` before a second version is published.

The adapter has no MCP SDK dependency and never accepts a server path. The resulting reference is
then owned by the Studio reducer and library; the ABC server continues to own only conversion and
bar-splicing behavior.

### `engine.py`

All conversion and serialization logic. No MCP imports.

**High-level functions:**

| Function | Description |
|----------|-------------|
| `musicxml_to_abc(musicxml_str, part_id, measures)` | Cut to `measures` (core `select_measures`); parse MusicXML; resolve the part (ID, name or voice; a multi-staff part's ID or name selects all its staves, `_chosen_parts`); serialize each part to an ABC tune; `LossReport` names what ABC drops |
| `abc_to_musicxml(abc_str)` | `parse_abc`, then place overlays, apply inline fields and chord ties, name and number the parts and measures; export to MusicXML (hidden rests become `<forward>`) |
| `validate_abc(abc_str)` | `abc_check.check_abc` static checks ("Line N:"), then a music21 parse |
| `parse_abc(abc_str)` | The one ABC parse: `%abc-2.1` in the first 100 characters, `L:1/8` when a header has neither `L:` nor `M:`, `prepare_abc` marks |
| `health_check()` | Smoke round trip of a two-bar score; compares pitches, durations and ties per measure |

**ABC serializer (private functions):**

| Function | Description |
|----------|-------------|
| `_part_to_abc_tune(part, tune_num, score, part_name)` | Serialize one music21 Part to an ABC tune string |
| `_layers(measure)` / `_layer_tokens(...)` | A bar's voices, each as tokens; gaps as `x`, overlapping notes dropped with a warning |
| `_grace_group(graces, accidentals)` | `{D}` / `{/D}` before the note the graces lead to |
| `_Accidentals` | The ABC 2.1 bar state: writes an accidental (`^`, `_`, `=`) whenever the reader would get another pitch |
| `_note_to_abc_token(element, accidentals)` | Note, Chord or Rest to an ABC token, `-` on a tie start |
| `_pitch_to_abc(pitch, accidentals)` | music21 Pitch to ABC pitch (octave + accidental) |
| `_duration_to_abc(quarter_length)` | Quarter-note duration to an ABC duration suffix |
| `_key_to_abc(key_sig)` | Key or KeySignature to a K: value, with its mode (`Ddor`) |
| `_Changes` | Mid-score meter, key and tempo changes as inline `[M:]`, `[K:]`, `[Q:]` |
| `_bar_lines(measures, part)` | Repeat bar lines and volta numbers between bars |
| `_wrap_bars(bars, separators, lead)` | Join bars with their bar lines, wrap at 78 chars |
| `_tempo_field(mark)` | `Q:` with its beat unit (`3/8=60`), from the shown or the sounding tempo |
| `_find_title(part, score)` | Title from the score metadata (`title`, else `movementName`) |

**ABC import (private functions):** `_place_overlays` / `_add_voice` (overlays as voices 2, 3, ...),
`_hide_spacers` and `_hidden_rests_as_forward` (`x`), `_end_voices_together`, `_apply_fields`
(inline fields as key, time and tempo objects at their bar), `_tie_chords` / `_join_overlay_ties`,
`_name_parts` / `_identify` / `_set_title` (`T:` title and part name, IDs `P1`..), `_number_measures`
(from 1, or 0 for a pickup).

### `abc_prepare.py`

`prepare_abc(abc)` takes out of the ABC text what music21 ignores or misreads and returns the
remaining text with `Marks`: overlays (`&`) as separate streams, spacer (`x`) positions, grace
groups, chord ties, inline fields (moved to field lines, with their bar), modal keys.
`default_unit_length(meter)` is the ABC 2.1 default `L:`. No music21, no MCP.

### `abc_check.py`

`check_abc(abc)` returns `(errors, warnings)` with "Line N:" for each: an unknown key in `K:`, a
letter that is not a note (errors), a bar longer than its meter (warning; tuplets, chords, graces
and overlays are counted as ABC 2.1 defines them). No music21, no MCP.

### `loss_report.py`

`LossReport` scans each exported part with the `DETECTORS` list (one `Detector` per kind:
dynamics, hairpins, lyrics, slurs, articulations, fermatas and ornaments, jumps, text directions,
clefs ABC cannot write, clef changes inside a bar, respelled transpositions, transposition
changes) and returns one warning per kind, naming the first measure (and, through the detector's
`describe`, the clef or interval).

### `abc_clef.py`

ABC 2.1 clef names and `transpose=` on K: fields, as plain text: `read_clef` (name to `ClefSpec`
sign, line, octave change), `clef_name` (the reverse, None for a clef ABC cannot write) and
`split_key_field` (a K: value as key, clef, semitones). `abc_prepare` removes clef and
transposition from every K: field before music21 sees it (a body K: holding only a clef becomes a
`%` line, so the key in force is kept) and records them in `Marks.clefs` / `Marks.transpose`; the
engine's `_apply_clefs` and `_apply_transposition` set them after parsing. No music21, no MCP. The single list of what ABC export
does not carry.

### `abc_edit.py`

`apply_abc_edit(musicxml_str, part, measures, abc)` (C16). No MCP imports. Works on the score text,
not a re-serialised tree, so everything outside the edited bars keeps its bytes:

1. `select_measures` checks the range (same errors and hints as `musicxml_to_abc`); `parse_score`
   (defusedxml) parses the score; partwise only.
2. The part is resolved from the part list (`resolve_part`, score-part IDs plus `P2-Staff1`..
   for every staff of a multi-staff part); positions come from the first part's printed numbers
   (`printed_numbers`), as in `select_measures`.
3. `abc_bars.split_bars` cuts the ABC at its bar lines; the count must equal the range length
   before any bar is converted. Each bar is converted alone with `abc_to_musicxml`, under a 64/4
   meter so music21 never re-bars it, and ties across bar lines get their stop back.
4. Each edited bar is the original bar's shell (attributes, `<print>`, leading `<attributes>`,
   bar lines, tempo/rehearsal/segno/coda directions) around the ABC bar's notes, with ABC
   `attributes`, `print`, `barline` and tempo dropped. Durations are rescaled to the part's
   divisions; when they do not fit, the bar gets finer divisions and the next untouched bar gets
   the part's own value back. For a staff ID, `abc_staff.with_other_staves` puts the new notes on
   that staff and appends the other staves' notes and directions at their onsets.
4a. `abc_carry.carry_notations` gives each new note whose onset, pitch and duration match an
   original note of the bar (on the edited staff) that note's ties, notations, lyrics and the
   directions before it. Tie, slur and hairpin ends are paired first; an end is kept only when
   its partner is kept or lies outside the range. What each bar lost is counted per kind.
5. `expat` finds the byte span of each `<measure>` of the part; the new bars are spliced in, in
   the indentation of the line they replace. A non-UTF-8 encoding declaration becomes UTF-8.

Warnings (conventions: Warnings) report, per bar and kind, the dynamics, lyrics, articulations,
ties, slurs and other notations the edited bars lost (`*_DROPPED`, with the count kept), tie and
slur ends outside the range whose partner was removed, and bars whose length changed.

### `abc_bars.py`

`split_bars(abc)`: one standalone tune per bar (`X:1`, `M:64/4`, the `L:` and `K:` in force, the bar
body; without `L:`, the unit length the header's `M:` implies). Tuplet specifiers (`(3:2:3`) are
one token; inline `[M:]` and `[Q:]` are dropped (the score keeps its own). Handles `|`, `||`, `|]`, `[|`, `|:`, `:|`, `::`, volta numbers and `[1`; does not split inside
chords `[...]`, inline fields `[K:...]`, quoted annotations or `!...!` decorations. Drops comments
and `w:` lines; rejects several tunes (`X:`), voices (`V:`) and ABC without `K:`. No music21.

### `abc_staff.py`

One staff of a multi-staff part in `apply_abc_edit`: `STAFF_ID` (`P2-Staff1`), `on_staff`,
`with_other_staves`. Staff-less elements count as staff 1. No MCP imports.

### `utils.py`

Minimal input validation.

| Function | Description |
|----------|-------------|
| `validate_musicxml(xml)` | Non-empty; contains `<score-partwise>` or `<score-timewise>` |
| `validate_abc_str(abc)` | Non-empty string check |

---

## Data Flow

### MusicXML → ABC

```
call_tool("musicxml_to_abc", {musicxml | musicxml_path, part: "Soprano", measures: [3, 4]})
                                                            (part_id: deprecated alias)
  │
  ├─ core: load_score   inline text size-checked and safely parsed, or the path confined to the read roots and read
  │                     (.mxl unzipped); INVALID_PARAMETER / FILE_NOT_FOUND / FILE_TOO_LARGE / INVALID_INPUT
  ├─ utils: validate_musicxml
  │
  └─ engine: musicxml_to_abc(musicxml, part_id="Soprano", measures=[3, 4])
        │
        ├─ if measures given:
        │     musicxml = select_measures(musicxml, [3, 4])   core, before music21 sees the score
        │     keeps printed bars 3–4 (pickup = 0) in every part; the first kept bar gets the
        │     divisions, key, time, clefs and tempo (<sound tempo>) in force before it
        │     MeasureRangeError (INVALID_PARAMETER, hint "This score has measures 1–6.") if
        │     reversed, malformed or outside the score
        │
        ├─ score = music21.converter.parseData(musicxml, format="musicxml")
        │
        ├─ infos = music21_part_infos(score.parts)   stable IDs "P1"…, never music21's part.id
        ├─ if part_id given:
        │     resolve_part("Soprano", infos) → "P1"   (ID, name or voice)
        │     PartSelectionError with choices if unknown or ambiguous
        │     parts = [soprano_part]                  selected by position
        │
        ├─ for i, (part, info) in enumerate(parts):
        │     (tune_str, warnings) = _part_to_abc_tune(part, i+1, score, info.name or info.id)
        │
        ├─ join tune strings with "\n\n"
        └─ return {abc: str, parts_included: ["P1", ...], warnings: [...]}
```

### ABC → MusicXML

```
call_tool("abc_to_musicxml", {abc, return: "auto"})
  │
  ├─ engine: abc_to_musicxml(abc_str)
        │
        |- parse_abc: %abc-2.1, default L:, prepare_abc -> (text, marks)
        |- stream = music21.converter.parseData(text, format="abc")
        |- overlays parsed as their own streams, placed as voices 2, 3, ...
        |- marks applied: inline fields, chord ties, hidden spacers
        │
        ├─ if isinstance(stream, Opus):    ← multiple X: tunes
        |     every tune's part inserted at offset 0, named from T: ("Title - Soprano"), ID P1..
        |- measures numbered from 1 (0 for a pickup); voices end together
        │
        ├─ musicxml_str = music21.converter.toData(score, fmt="musicxml")
        |- hidden rests (x) rewritten as <forward>
        `- return {musicxml: str, warnings: [...]}
  │
  └─ core: deliver_score(result, field="musicxml", mode=return, stem="from-abc")
        ├─ inline (or auto ≤ SHEET_MUSIC_INLINE_MAX_BYTES, 8192): json.dumps(result, indent=2)
        └─ path (or auto above it): write <output root>/scores/from-abc-<ts>.musicxml,
              content[0] = {musicxml_path, warnings, score_summary}, content[1] = ResourceLink
```

---

## ABC Serializer

### Why a custom serializer?

music21 9.x removed ABC output support (`ConverterABC.registerOutputExtensions` is an empty tuple). A custom serializer was written that walks the music21 object model directly.

### ABC Tune Structure

Each part becomes one ABC tune. The header fields are:

```
%abc-2.1            <- first line of the export: accidentals carry in a bar (ABC 2.1)
X:1                 ← tune reference number (sequential)
T:Title - Soprano   <- title and part name (part name alone without a title)
M:4/4               ← time signature (from first TimeSignature in part)
L:1/8               ← default note length = eighth note
Q:3/8=60            <- tempo with its beat unit (first MetronomeMark, else the sounding
                      tempo from a bare <sound tempo>, else 1/4=120)
K:Ddor clef=treble-8 transpose=-12
                    <- key with its mode, the clef at the first bar, the transposition in
                       semitones of the first transposing instrument; a later clef is written
                       as [K:clef=bass] at the start of its bar
```

### Pitch Encoding

ABC v2.1 octave convention (uppercase C = C4 = middle C; music21 parses ABC the same way,
so ABC → MusicXML → ABC round-trips keep every note in its octave):

```
Octave 6:  c'  d'  e'  f'  g'  a'  b'
Octave 5:  c   d   e   f   g   a   b
Octave 4:  C   D   E   F   G   A   B     ← middle C
Octave 3:  C,  D,  E,  F,  G,  A,  B,
```

Accidentals:
- `^` = sharp, `^^` = double sharp
- `_` = flat, `__` = double flat
- `=` = natural

`_Accidentals` keeps the bar's state: an accidental is written whenever the pitch differs from
what an ABC 2.1 reader (accidentals carry to later notes of the letter in every octave) and an
ABC 1.x reader (same octave only) would both read without it.

Implementation in `_pitch_to_abc(pitch)`:
```python
name = pitch.step          # "C", "D", ... "B"
octave = pitch.octave      # integer
accidental = pitch.accidental

if octave >= 5:
    base = name.lower()
    ticks = "'" * (octave - 5)
else:
    base = name.upper()
    ticks = "," * (4 - octave)

return accidental_prefix + base + ticks
```

### Duration Encoding

Base length is L:1/8 (one eighth note = 1 unit). Quarter note = 2 units.

```python
def _duration_to_abc(quarter_length):
    units = Fraction(quarter_length * 2).limit_denominator(64)
    if units == 1:
        return ""          # e.g. eighth note → "c" (no suffix)
    if units.denominator == 1:
        return str(units.numerator)   # e.g. quarter → "c2"
    return f"{units.numerator}/{units.denominator}"   # e.g. dotted → "c3/2"
```

### Note Token Formats

| Music | Token | Description |
|-------|-------|-------------|
| Single note (C4, quarter) | `c2` | pitch + duration |
| Chord (C4+E4, quarter) | `[ce]2` | `[pitches]duration` |
| Rest (quarter) | `z2` | `z` + duration |
| Single note (E4, eighth) | `e` | no duration suffix for 1 unit |

### Dropped markings

Dynamics, hairpins, lyrics, slurs, articulations, fermatas, ornaments, jumps and text directions
are not written. `loss_report.LossReport` adds one warning per kind present, e.g.
`Dynamics (pp, mf, ff, etc.) are not written in ABC and were dropped (first in measure 3).`

### Bar Line Wrapping

Measures are serialized as bar strings (a series of note tokens). Multiple bars are joined with `|` separators and lines are wrapped at 78 characters to keep ABC files readable:

```
|: C2 D2 E2 F2 | [M:3/4] G2 A2 B2 |1 c6 :|2 C6 |]
```

Repeat bar lines (`|:`, `:|`, `::`), volta numbers, `||` and `|]` come from the measures' bar
lines (`_bar_lines`); meter, key and tempo changes are written as inline fields at the start of
their bar.

---

## ABC Validation

`validate_abc(abc_str)` performs two stages:

1. **Header check** (lightweight, before music21):
   - `X:` field present (required)
   - `K:` field present (required)
   - `T:` field present (warning if missing, not an error)
   - `abc_check.check_abc`: unknown keys and note letters (errors), bars longer than the meter
     (warnings), each with "Line N:"; an error makes the result invalid without a music21 parse

2. **Parse check** (music21):
   - `music21.converter.parseData(abc_str, format="abc")`
   - Any exception → `errors` list
   - Returns `{valid: bool, errors: [...], warnings: [...]}`

---

## Error Handling

```json
{"error": "<message>", "error_code": "<CODE>"}
```

| Scenario | Code |
|----------|------|
| MusicXML parse failure | `INVALID_INPUT` |
| ABC parse failure | `INVALID_INPUT` |
| Requested part name not found | `INVALID_PARAMETER` |
| `measures` reversed, malformed or outside the score (`hint` names the score's bars) | `INVALID_PARAMETER` |
| `apply_abc_edit`: ABC bar count differs from the range, several tunes or voices, no `K:`, timewise score | `INVALID_INPUT` |
| Both or neither of `musicxml` / `musicxml_path`; path outside the read roots | `INVALID_PARAMETER` |
| Score file missing / too large | `FILE_NOT_FOUND` / `FILE_TOO_LARGE` |
| music21 conversion failure | `PROCESSING_FAILED` |

---

## Key Dependencies

| Package | Role |
|---------|------|
| `music21` ≥9.0 | MusicXML parsing, ABC parsing, MusicXML export |
| `fractions.Fraction` | Duration arithmetic (stdlib) |
| `mcp` | MCP protocol SDK |
| `sheet-music-mcp-core>=0.3.3,<0.4.0` | Shared error envelope, `ProcessingError`, handler wiring, score references and MCP Apps UI resources; see [docs/conventions.md](../../docs/conventions.md#shared-core-library) |

No system libraries required. Pure Python.

---

## Known Limitations

| Limitation | Detail |
|-----------|--------|
| Markings not exported | Dynamics, hairpins, lyrics, slurs, articulations, fermatas, ornaments, jumps and text directions are not written (one warning per kind); `w:` lyrics and decorations are planned (P3) |
| Grace notes | Come back slashed (music21 sets `slash` when it is missing); graces after the last note of a bar are dropped with a warning |
| Voices | Renumbered 1..n; hidden rests come back as `<forward>`; overlapping notes inside one voice are dropped with a warning |
| Keys | Locrian is written by its major signature |
| Clefs and transposition | TAB clefs are dropped; a clef change inside a bar is written at the bar start; `transpose=` holds semitones only (the interval comes back with its default spelling) and only a part's first transposition is written; clef and `transpose=` on `V:` lines are not read (each export case warned) |
| User ABC | A K:/M:/Q: change in the middle of a bar applies from the bar start; `\|\|` is not read back; an ending over several bars before `:\|` is read only as `\|1 ... :\|2` |
| `apply_abc_edit` replaces a bar's music | Notations of notes whose onset, pitch or duration changed are lost (warned per kind and bar); ABC `w:` lyrics and key/time/clef changes in the ABC are not applied |

What round-trips is checked on the shared SATB corpus with `assert_same_content`
(`tests/test_round_trip_corpus.py`).

---

## File Layout

```
musicxml-abc-mcp/
├── pyproject.toml
├── src/
│   └── musicxml_abc_mcp/
│       ├── __init__.py
│       ├── server.py     ← MCP layer (tool registration, dispatch)
│       ├── presenter.py  ← structuredContent + output schemas (ABC Workbench)
│       ├── abc_store.py  ← abc_id handles to musicxml_to_abc results
│       ├── engine.py     ← Conversion logic + custom ABC serializer
|       |-- abc_prepare.py <- ABC text music21 cannot read, as marks
|       |-- abc_check.py  <- validate_abc static checks with line numbers
|       |-- loss_report.py <- one warning per kind of marking ABC drops
│       ├── abc_edit.py   ← apply_abc_edit: splice edited bars into the score text
|       |-- abc_carry.py  <- apply_abc_edit: keep notations of unchanged notes
|       |-- abc_staff.py  <- apply_abc_edit: edit one staff of a multi-staff part
|       |-- abc_clef.py   <- clef names and transpose= on K: fields
│       ├── abc_bars.py   ← split ABC at its bar lines, one tune per bar
│       ├── health.py     ← health_check report
│       └── utils.py      ← Minimal input validation
└── tests/
    ├── test_server.py
    ├── test_score_references.py  ← musicxml_path, return modes, describe_score
    ├── test_measures.py  ← measures ranges (Wave 3): cut bars, carried K:/M:/Q:, errors
    ├── test_abc_workbench.py  ← ui:// resource, linking, structuredContent, get_abc
    ├── test_abc_store.py
    ├── test_part_selection.py
    ├── test_abc_edit_hardening.py  ← apply_abc_edit edge cases
    ├── test_content_golden.py  ← content byte-identical (golden/abc_content.json)
    ├── test_engine.py
    |-- test_abc_fidelity.py  <- ABC-1..12, one class per defect
    |-- test_round_trip_corpus.py  <- shared SATB corpus round trip (assert_same_content)
    |-- test_abc_edit_notations.py  <- apply_abc_edit keeps notations (ABC-9)
    |-- test_abc_prepare.py
    |-- test_validate_abc.py  <- ABC-14 static checks
    |-- test_multi_staff.py  <- ABC-15 staff IDs
    |-- test_clefs_transposition.py  <- clefs and transposition round trip
    |-- staff_setup.py  <- clefs and <transpose> per part, for the corpus comparison
    |-- test_health_round_trip.py
    ├── test_abc_edit.py  ← apply_abc_edit engine (other parts identical, shell, divisions, warnings)
    ├── test_abc_bars.py  ← ABC bar splitting
    ├── test_apply_abc_edit_tool.py  ← apply_abc_edit tool: schema, paths, return modes, errors
    ├── edit_fixtures.py  ← three-part score and helpers for the edit tests
    ├── test_utils.py
    └── fixtures/
        ├── simple.musicxml
        ├── satb.musicxml
        └── simple.abc
```
