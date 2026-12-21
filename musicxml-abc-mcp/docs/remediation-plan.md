# musicxml-abc-mcp remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** ABC-1 to ABC-15 done (2026-12-21); two P3 improvements done, three deferred.
Index: [docs/remediation/README.md](../../docs/remediation/README.md).

## Outcome

Every item was reproduced with a failing test before the fix. The commits are on top of
origin/main 790aa06 (wave 1).

| ID | Outcome | Commit |
|----|---------|--------|
| ABC-1 | Done | 1d17a0a musicxml-abc: read and write ABC under the 2.1 accidental rules (ABC-1) |
| ABC-2 | Done | 1cb3065 musicxml-abc: export and import voices on one staff as ABC overlays (ABC-2) |
| ABC-3 | Done | 592ad68 musicxml-abc: import the tunes of a multi-part ABC side by side (ABC-3) |
| ABC-4 | Done | 9d2c2fd musicxml-abc: number imported ABC bars from 1 unless the first is a pickup (ABC-4) |
| ABC-5 | Done; grace notes after a bar's last note are dropped with a warning | 79c62e1 musicxml-abc: write grace notes as ABC grace groups (ABC-5) |
| ABC-6 | Done; locrian written by its signature | 8a288a1 musicxml-abc: write modal keys with their ABC mode (ABC-6) |
| ABC-7 | Done | bf4c594 musicxml-abc: name every kind of marking the ABC export drops (ABC-7) |
| ABC-8 | Done | ec9072f musicxml-abc: write and read back ties, chord ties included (ABC-8) |
| ABC-9 | Done | 854507b musicxml-abc: keep the notations of notes an ABC edit leaves unchanged (ABC-9) |
| ABC-10 | Done | 3489247 musicxml-abc: write and read meter, key and tempo changes, repeats and endings (ABC-10) |
| ABC-11 | Done | 89df4c4 musicxml-abc: keep the title and part names of multi-part ABC (ABC-11) |
| ABC-12 | Done | 8503771 musicxml-abc: write the tempo with its beat unit (ABC-12) |
| ABC-13 | Done | 883e2be musicxml-abc: read a tuplet specifier as one token when splitting bars (ABC-13) |
| ABC-14 | Done | bca8631 musicxml-abc: check keys, note letters and bar lengths in validate_abc (ABC-14) |
| ABC-15 | Done | ed30a81 musicxml-abc: one part ID scheme for multi-staff parts in export and edit (ABC-15) |
| Corpus | Done | da42ae0 musicxml-abc: round-trip the shared SATB corpus in the default run |
| P3 `health_check` | Done | a663f06 musicxml-abc: health_check compares the notes of its round trip (ABC P3) |
| P3 `M:` in edits | Done | 1201883 musicxml-abc: keep the meter's default unit length when splitting edit bars (ABC P3) |
| P3 lyrics `w:` | Deferred: a new export and import feature (verses, hyphens, melisma), larger than a defect fix | - |
| P3 decorations | Deferred: needs music21 read-back checks per decoration; the losses are named in `warnings` meanwhile | - |
| P3 APP-10 `abc_id` | Done in the MCP Apps plan: `content` carries `abc_id`; `abc_to_musicxml` and `apply_abc_edit` take it | musicxml-abc-mcp: carry the export's abc_id into the edit (APP-10) |
| Follow-up: import size cap | Done: `abc_to_musicxml` refuses more than 65536 characters (`INVALID_PARAMETER`) and `validate_abc` reports them as an error, both before parsing; the limit is the edit tool's. Tested in `tests/test_abc_length_limit.py` | musicxml-abc: limit the length of imported ABC |
| Review: clefs and transposition (found after the merge: lost silently) | Done; TAB clefs, clef changes inside a bar, respelled and changing transpositions are named in warnings | cc8b62b musicxml-abc: write and read clefs and transposition (review: clefs and transposition) |

## Scope

Defects and shortcomings found in `musicxml-abc-mcp/` by the 2026-12-20 audit, run against the
MCP-free engine with music21 10.5.2. Priorities and working rules are defined in the index.

## Goals

- MusicXML to ABC to MusicXML keeps pitches, durations, bar structure and bar numbers.
- Everything the conversion drops is named in `warnings`.
- An unchanged export applied with `apply_abc_edit` leaves the score unchanged.

## Phase 1: wrong music on round trip (P0)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| ABC-1 | Accidentals do not carry within a bar on import, because music21 needs the `%abc-2.1` directive (`engine.py:128,183`; `abc_bars.py:84`). | Prepend `%abc-2.1` in one shared parse function used by `abc_to_musicxml`, `validate_abc` and `apply_abc_edit`; emit it on export. | `^F2 F2 f2 F2` in C imports as F sharp for all four; B natural, B natural, B flat, B flat in E flat survives a round trip. |
| ABC-2 | A bar with two voices on one staff exports as a full-bar rest, with no warning (`engine.py:393-406`). | Read `measure.voices` and emit an overlay (`&`); if a case cannot be written, refuse and warn, never emit a rest. | A bar with voice 1 E5 D5 and voice 2 C4 exports all three notes and round-trips. |
| ABC-3 | Multi-part ABC is appended end to end, so a short excerpt is padded to four times its length (`engine.py:140-142`). | Insert every part at offset 0. | Four one-bar tunes import as four parts of one measure with no added rests. |
| ABC-4 | ABC with three or more bars is numbered from 0 (`engine.py:128-146`). | Renumber from 1 unless the first bar is shorter than the meter. | `C8 \| D8 \| E8 \|]` imports as measures 1, 2, 3; a real pickup stays 0. |
| ABC-5 | Grace notes export as eighth notes and shift every later bar (`engine.py:266-267`). | Emit grace syntax (`{D}`), or skip with a warning. | A bar with a grace note round-trips to the same number of measures. |
| ABC-6 | Modal keys are written as the major key of the tonic (`engine.py:285-290`). | Write the mode (`K:Ddor`) or derive the key from the number of sharps. | D dorian with D E F C round-trips without sharps. |

## Phase 2: silent loss (P1)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| ABC-7 | The promised lossy-conversion warnings are never produced; dynamics detection can never trigger (`engine.py:393-396,412-415`). | A `LossReport` that scans the part recursively for dynamics, lyrics, spanners, repeats, grace notes and tempo changes, and returns one warning per class. | A score with a dynamic and two verses returns a dynamics warning and a lyrics warning. |
| ABC-8 | Ties are not exported, although the module docstring says they are; `C4~C4` exports as two notes. | Emit `-` for a tie start. | A tied pair round-trips as tied. |
| ABC-9 | `apply_abc_edit` strips ties, slurs, fermatas, hairpins and text directions from an unchanged bar, with no warning, and leaves dangling starts and stops in the neighbors (`abc_edit.py:228-232,308`). | Carry notations over for notes whose pitch and duration are unchanged; add `TIES_DROPPED`, `SLURS_DROPPED` and `NOTATION_DROPPED`; warn on spanners that cross the range edge. | Export bar 2, apply it unchanged: element counts are identical. Edit one note: remaining notations are kept and the dropped ones are named. |
| ABC-10 | Mid-score meter, key and tempo changes, repeats and voltas are not written (`engine.py:347-371`). | Emit inline fields and repeat bar lines; `abc_bars.py` already reads them. | 4/4 then 3/4 round-trips with unchanged bar lengths; a repeat with two endings round-trips. |
| ABC-11 | Titles and part names are lost for multi-part ABC, so part names no longer resolve after an edit (`engine.py:139-143`). | Copy the title from the first tune; set the part name and a stable ID from each tune header. | A four-tune ABC imports with the title and parts named Soprano to Bass; `part="S"` resolves. |
| ABC-12 | The tempo beat unit is ignored (`engine.py:359-361,445-450`). | Write the referent in `Q:`, using the shared tempo map (Core C5). | Dotted quarter at 60 in 6/8 round-trips to the same quarter tempo. |

## Phase 3: validation and editing (P2)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| ABC-13 | `split_bars` treats the colon in a tuplet specifier as a bar line (`abc_bars.py:26,120-121`). | Consume the tuplet specifier as one token first. | `(3:2:3CDE F2 G4 \| C8 \|` splits into two bars. |
| ABC-14 | `validate_abc` accepts overfull bars, unknown keys and unknown note letters; errors have no line numbers; ABC without `L:` and `M:` is rejected. | Check bar durations against the meter, validate the key and note letters, add line numbers, apply the standard default unit length. | An overfull bar returns a warning with its line; `K:Zz` is invalid; a tune without `L:` is valid. |
| ABC-15 | Multi-staff part IDs differ between tools: `musicxml_to_abc` uses `P2-Staff1`, `apply_abc_edit` only `P2`. | Use the shared resolver in both. | Every ID that one tool returns is accepted by the other. |

## Improvements (P3)

- Lyrics: export and import `w:` lines (verses, hyphens, melisma, Estonian text). This is the
  largest capability gap for choir use.
- Export slurs, articulations, fermatas and dynamics with the ABC decorations.
- Make `health_check` compare the musical content of its round trip, not only that it parses.
- Keep the tune's `M:` in `apply_abc_edit` when the default unit length depends on it.
- Tie the "latest export" to an explicit `abc_id` (MCP Apps plan, APP-10).

## Dependencies

- Release Q1 (resolved: the shared corpus is committed and the six integration tests run): no
  MXL fixtures were committed, so all six integration tests skipped. ABC-1 to ABC-12
  need a committed corpus and a content-level round-trip comparison (Release Q2).
- Core C4 and C5 for ABC-4 and ABC-12.

## Done when

- A committed corpus of SATB scores round-trips with equal pitch, duration, tie, bar count and bar
  number, and the test runs in CI.
- The stale "naturals are lost" note in `AGENTS.md` is replaced by the current limits.
- `docs/requirements.md` (NFR-1, TR-2, TR-3), `docs/architecture.md` and
  `docs/round-trip-testing.md` match the behavior.
