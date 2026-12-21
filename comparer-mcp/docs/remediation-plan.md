# comparer-mcp remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Done (see Outcome); APP-6 is left to the MCP Apps plan. Index: [docs/remediation/README.md](../../docs/remediation/README.md).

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

## Outcome

Each item was reproduced with a failing test first (unless noted), fixed, and proved with
unmocked comparisons of the repository fixtures (`tests/test_known_edits.py`: one pitch, one
duration, a deleted and an inserted measure, a dropped and reordered parts, a lyric, a removed tie,
the Tenor's notation transposed at the same sounding pitch; identical inputs report nothing; both
directions agree).

| Item | Outcome | Commit subject |
|------|---------|----------------|
| CMP-1 | Fixed. Measures by position (core `MeasureIndex`), bar number and printed label on every measure, note difference and missing/extra list; a `measures` range in two numbering runs is `INVALID_PARAMETER`. | comparer: compare measures by position and keep printed labels (CMP-1) |
| CMP-3 | Fixed. `measure_aligner.py` aligns measure sequences by content per part, joint where as good. The pickup test (0 against 1) already passed after CMP-1. | comparer: align measures by content before comparing notes (CMP-3) |
| CMP-4 | Fixed. Union of both sides' change points over the alignment; `reference_value` may be null. | comparer: compare key and time signatures at both scores' change points (CMP-4) |
| CMP-5 | Fixed. Unpitched notes by display step and octave, no MIDI number. | comparer: compare unpitched notes by display position (CMP-5) |
| CMP-6 | Fixed. Keys by sharps; modes only when both sides have one. | comparer: compare key signatures by sharps, modes only when both have one (CMP-6) |
| CMP-7 | Fixed. `LYRIC_CHANGE`, `TIE_CHANGE`, `ARTICULATION_CHANGE`, `SPELLING` with `attribute_changes`; tie chains merged into note events. Grace status is not compared beyond its zero duration. | comparer: compare lyrics, ties, articulations and spelling (CMP-7) |
| CMP-8 | Fixed. Onset-aware pairing costs. | comparer: make note alignment onset-aware (CMP-8) |
| CMP-9 | Fixed. Chord symbols left out; not reported as their own category. | comparer: leave chord symbols out of the note comparison (CMP-9) |
| CMP-10 | Fixed. Signed, chord-wide `interval_error`; "transposed up/down" needs three pitch changes with one interval; `REST_CHANGE`; plural wording. | comparer: signed intervals, rest changes and correct report wording (CMP-10) |
| CMP-11 | Fixed. `voice_ordinals`. | comparer: map voice IDs to stable whole numbers (CMP-11) |
| CMP-12 | Fixed. One `_off_loop` (`asyncio.to_thread`) call site; also beats computed per measure and a banded measure alignment (a 300-bar SATB pair: 13 s to 2 s). | comparer: run comparisons off the event loop (CMP-12); comparer: compute beats once per measure and band the measure alignment (CMP-12) |
| CMP-13 | Fixed. At most 500 changes with `total_changes`, `truncated` and a warning; `full` part_diffs without matches; text under 1.5 MB. Deprecated aliases unchanged. | comparer: bound the compare_scores change list and say when it is cut (CMP-13) |
| CMP-14 | Fixed. The annotated pair is computed once per `diff_id`. | comparer: keep the annotated comparison of each diff_id (CMP-14) |
| P3 part matching | Done. Voice role and pitch range tiers; warnings for range and position matches. | comparer: match parts by voice role and pitch range, warn on guesses (CMP-P3) |
| P3 `parts` on the target | Done. | comparer: find the selected parts in the target with the shared resolver (CMP-P3) |
| P3 `forward` | Done. Gaps become rests. | comparer: treat a forward gap like an explicit rest (CMP-P3) |
| P3 `score-timewise` | Rejected as `UNSUPPORTED_FORMAT` with a hint (not converted). | comparer: reject score-timewise MusicXML with a clear error (CMP-P3) |
| P3 architecture | Corrected: clef comparison, total duration and the structural flag are marked not built. | comparer: document the remediation (CMP-1 to CMP-14) |
| P3 alias options | Done for `quick_similarity` and `list_changes`. | comparer: honor options in quick_similarity and list_changes (CMP-P3) |
| P3 APP-6 | Not done here: the Diff Viewer page change belongs to the MCP Apps plan. | - |
| CMP-2 | Fixed, in its own commit (it changes what `similarity_score` means). Notes and rests of missing or extra measures and parts count as deletions and insertions in the note term; with nothing in scope the score is 0 with a "Nothing was compared" warning. The plan's "disjoint measure numbers" test no longer applies as written, because measures are aligned by content since CMP-3; it is covered by a target part with none of the reference's bars, which scores 0. | comparer: count missing material in the similarity score (CMP-2) |
| Follow-up: parse errors and bounds | Done: parse errors go through the core `public_message`, which replaces paths (`tests/test_error_messages.py`). One comparison stops after `COMPARER_MAX_SECONDS` (default 300) with `PROCESSING_FAILED`; the alignment tables are bounded before they are allocated and `expand_repeats` refuses a score that plays too many bars (both `INVALID_INPUT`). Parsing one score is not interrupted; the size limit bounds it. The core's size and entity checks are pinned at the tool boundary. Tested in `tests/test_comparison_limits.py` | comparer: limit the time and memory of one comparison |
