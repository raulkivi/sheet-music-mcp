# comparer-mcp remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Proposed. Index: [docs/remediation/README.md](../../docs/remediation/README.md).

## Scope

Defects and shortcomings found in `comparer-mcp/` by the 2026-12-20 audit, reproduced on small
hand-built MusicXML pairs against the MCP-free engine. Priorities and working rules are defined in
the index.

## Goals

- Every measure of both scores is compared or reported as missing or added.
- The similarity score falls when material is missing, and says so when nothing was compared.
- One inserted or deleted bar is reported as one change, not as a difference in every later bar.

## Phase 1: wrong comparison reported as success (P0)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| CMP-1 | Measures are keyed by integer number only, so suffixed (`1a`), implicit (`X1`) and duplicate numbers overwrite each other and are never compared (`engine.py:79-81`). | Key measures by position with the printed label kept for display, using the shared measure identity (Core C4). | Reference with 1, 1a, 2 and a changed measure 1 reports the change; a score with two measures numbered 2 compared with itself reports all measures. |
| CMP-2 | Notes in missing or extra parts and measures do not count, and an empty comparison scores 0.70 or 1.00 (`engine.py:223-225,266-277,330-349`). | Count unmatched notes as deletions and insertions in the note term; return an explicit "nothing compared" result with a warning when the compared set is empty. | SATB against soprano only scores about 0.25; disjoint measure numbers score 0; `measures=[10,12]` on a four-bar score returns a warning, not 1.00. |
| CMP-3 | Measures are matched by number, so an inserted bar or a pickup numbered differently makes every later bar a false difference (`engine.py:243-264`). | Add a `MeasureAligner` that aligns measure sequences by content (edit distance on measure signatures) before note alignment; treat an implicit first measure as the pickup. | One inserted bar yields one "measure added" and no pitch changes; pickup 0 against pickup 1 scores 1.00. |
| CMP-4 | Key and time signature differences are reported only from the reference side (`measure_comparator.py:47-65`). | Compare over the union of change points with carry-forward on both sides. | A key and meter change present only in the target is reported. |
| CMP-5 | Unpitched notes crash every comparison with a raw Python message (`utils.py:42-43,83`). | Represent unpitched notes by display step and octave, with no MIDI number. | A score with one percussion note compared with itself scores 1.00. |

## Phase 2: false or missing differences (P1)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| CMP-6 | A key with a mode and the same key without one are reported as different (`measure_comparator.py:15-29`). | Compare the number of sharps; compare the mode only when both sides have one. | One sharp with `major` against one sharp without a mode reports no difference. |
| CMP-7 | Lyrics, ties, articulations, enharmonic spelling and grace status are never compared, so `ignore_articulations` has no effect (`utils.py:72-84`; `note_aligner.py:25-35`). | Add attribute-level operations (`LYRIC_CHANGE`, `TIE_CHANGE`, `ARTICULATION_CHANGE`, `SPELLING`) for notes that match in pitch and duration; merge tie chains before aligning. | Different lyrics, a missing tie and a staccato are each reported; with `ignore_articulations` the staccato is not; tied halves against a whole note match. |
| CMP-8 | Note alignment ignores onset, so a stepwise transposition is reported as a mix of matches, insertions and deletions (`note_aligner.py:54,65`). | Make the alignment cost onset-aware, or align by offset first. | A melody transposed up a major second reports eight pitch changes of +2 and "transposed by 2 semitones". |
| CMP-9 | Chord symbols are compared as notes (`measure_comparator.py:92,100`). | Exclude harmony objects from note comparison; optionally report them as their own category. | Adding a chord symbol above an unchanged melody reports no note change. |
| CMP-10 | Report text is wrong: unsigned intervals called a transposition, one changed note called "transposed", a note replaced by a rest called a pitch change, chords judged by the lowest note, plurals like "note removeds" (`report.py:42-56`; `engine.py:89`). | Keep the sign, require several notes in one direction for "transposed", add a rest-replacement class, compare all chord notes, fix the plural helper. | Alternating down 2 and up 2 is not called a transposition; the plural reads "2 notes removed". |

## Phase 3: robustness (P2)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| CMP-11 | A non-numeric voice ID crashes the sort and violates the result schema (`measure_comparator.py:96-99`; `engine.py:207`). | Map voice IDs to stable ordinals. | A measure with voices `1` and `a` compared with itself scores 1.00 and validates against the schema. |
| CMP-12 | `compare()` runs on the event loop in six handlers; a large pair takes 7.4 s (`server.py:424-525`). | Run through `asyncio.to_thread` (Core C6). | A ticker keeps running during a slow fake comparison. |
| CMP-13 | `detail="full"` can return 9.5 MB, duplicated in text and structured content. | Omit matches by default, page the change list, or cap the text copy. | A large pair in full detail stays under a documented size and reports truncation. |
| CMP-14 | The Diff Viewer tools parse and compare both scores again on every call. | Cache the comparison by `diff_id`. | Two `get_diff_scores` calls for one `diff_id` run the comparison once. |

## Improvements (P3)

- Part matching: match abbreviations ("S" and "Soprano", "Alt" and "Alto") and by pitch range
  before falling back to position; warn when a match was positional.
- Let the `parts` filter resolve target parts through the shared resolver.
- Treat a `forward` and an explicit rest as equal in multi-voice staves.
- Reject `score-timewise` at validation, or convert it.
- Implement or remove the unbuilt layers in `docs/architecture.md` (clef comparison, total
  duration, structural flag) and correct the items marked done.
- Honor `options` in the deprecated aliases, or remove them.
- Return the change list with `detail="summary"` for the Diff Viewer (MCP Apps plan, APP-6).

## Dependencies

- Core C4 for CMP-1 and CMP-3; Core C6 for CMP-12.
- CMP-2 changes the meaning of `similarity_score`; note it as a behavior change in the release
  notes.

## Done when

- A test table of score pairs (inserted bar, missing part, pickup renumbering, transposition,
  lyrics, ties, chord symbols, percussion) passes in the default run.
- `docs/requirements.md`, `docs/architecture.md`, `README.md` and `AGENTS.md` match the behavior.
