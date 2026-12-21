# omr-mcp remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Done for OMR-1 to OMR-14 (2026-12-21; see Outcome). Index: [docs/remediation/README.md](../../docs/remediation/README.md).

## Scope

Defects and shortcomings found in `omr-mcp/` by the 2026-12-20 audit. Evidence came from a fake
engine runner and a fake Audiveris binary; real oemer and Audiveris were not run. Priorities and
working rules are defined in the index.

## Goals

- A multi-page recognition never misplaces or silently drops music.
- A recognition job and its score stay reachable for as long as the job is reported.
- Errors carry the code the requirements promise.
- The server cleans up what it creates.

## Phase 1: wrong results and lost work (P0)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| OMR-1 | `_merge_musicxml_pages` matches parts by index only. Pages with different part counts append music at the wrong position or drop parts (`omr_engine.py:510-537`). | Extract a `PageMerger`: pad a missing part with whole-bar rests for that page, add parts that first appear on a later page (rest-padded backward), renumber by running count, and emit `MEASURE_COUNT_MISMATCH` when it pads. | Merge pages with 4, 2 and 4 parts: all four parts have equal measure counts and page 3 music starts at the same measure in every part; a warning is returned. |
| OMR-2 | `int(m.get("number"))` raises on `X1` and loses the finished batch (`omr_engine.py:531`). A pickup numbered 0 on a later page produces duplicate numbers. | Renumber sequentially in `PageMerger`; keep the original as `implicit` information, never parse it as an integer. | Merge a page that holds `number="X1"` and one that starts at 0: no exception, numbers strictly increase. |
| OMR-3 | A job expires one hour after it starts, also while running or queued (`recognition_jobs.py:88-92`). | Start the time to live at the terminal transition; never expire a queued or running job. | With a short test TTL, a running job is still known after the TTL; a finished job expires TTL after it finished. |
| OMR-4 | The 17th `start_recognition` evicts the oldest job, usually the running one (`recognition_jobs.py:110`). | Evict terminal jobs first; when none can be evicted, return a busy error with a hint. | Start 17 jobs with one running: the running job is still known and the 17th call returns the busy error. |
| OMR-5 | A `succeeded` job's score is evicted by sixteen later recognitions (`previews.py:75-99`). | Keep the score reference in the job record, or evict job and score together. | After 16 further recognitions, `get_recognized_score` for a job reported `succeeded` still returns the score. |
| OMR-6 | Fixed: without `output_path`, `recognize_sheet_to_file` wrote `<input>.musicxml` next to the input image, outside the output root and replacing any file there; an explicit `output_path` with a missing folder or a symlink at it was caught only after minutes of recognition, and the copy replaced or followed whatever was at the target by then. | The default is a new `<output root>/scores/<input stem>-<timestamp>.musicxml` (`new_output_path`); an explicit `output_path` is confined and checked (free, no symlink, existing writable folder) before recognition; the score and the source previews are published through the core `OutputCommitter`. | An existing `a.musicxml` next to `a.png` is unchanged; a taken, outside or folderless `output_path` fails without running the engine; a symlink planted at the target is not followed; no temporary file is left. |

## Phase 2: contract and common-flow failures (P1)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| OMR-7 | `recognize_sheets` reports every page error as `PROCESSING_FAILED` (`omr_engine.py:588-615`). | Validate the engine once before any page; carry each page's own `error_code` and a path-free reason. | Unknown engine returns `INVALID_PARAMETER`; a missing file `FILE_NOT_FOUND`; a `.gif` path `UNSUPPORTED_FORMAT`. |
| OMR-8 | `.mxl` as `output_path` receives plain XML. | Reject `.mxl`, or write a real compressed archive. | The written `.mxl` loads through `references.load_score()`, or the call returns `INVALID_PARAMETER`. |
| OMR-9 | A failed page adds a bogus `LOW_RESOLUTION` warning (`omr_engine.py:656,682`). | Keep page errors out of the plain-text warnings; report them only as `PAGE_RECOGNITION_FAILED`. | A two-page job with page 2 failing has exactly one warning, `PAGE_RECOGNITION_FAILED`. |
| OMR-10 | `partial` is set by any warning (`recognition_jobs.py:200-202`). | `partial` only when at least one page failed. | A job with all pages recognized and an info warning reports `succeeded`. |
| OMR-11 | Image paths skip the FR-5 checks; base64 detection misreads a missing path; non-PNG/JPEG base64 is accepted (`omr_engine.py:423-432`). | Run `validate_image_path` for paths, check the decoded format, and treat a string as base64 only when it decodes to an image. | A directory named `x.png`, a 60 MB file, a missing extension-less path and a base64 GIF each return the documented code. |

## Phase 3: robustness and resources (P2)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| OMR-12 | Engine temp directories and preview images are never deleted (`omr_engine.py:227,310`; `previews.py:46`). | Remove the engine directory after the result is read; delete previews on discard, cancel and expiry (Core C3). | After a run, no `oemer_*` or `audiveris_*` directory remains; after discard, the preview file is gone. |
| OMR-13 | An Audiveris timeout sends SIGTERM only and returns the command line in the error (`omr_engine.py:341-344`). | Escalate to SIGKILL as the cancel branch does; return a path-free message. | A fake binary that ignores SIGTERM has no live process after the timeout; the message holds no path. |
| OMR-14 | `list_capabilities` reports oemer `ok` without checking; grand-staff scores always trigger `PARTS_FEWER_THAN_STAVES`; structured warnings drop `part` and the page prefix. | Report the real import status; count staves, not parts; keep `part` and `page` in structured warnings. | Capabilities with a failing oemer import report the failure; a one-part two-staff result has no staff-count warning; `EMPTY_MEASURE` carries `part`. |

## Improvements (P3)

- Done 2026-12-21: image and PDF paths are confined to the read roots (owner decision W2-3: enforce
  now, with a clear error). See the Outcome table.
- Reconcile FR-1 timing (30 seconds per page) with measured timing (3 to 5 minutes), and add an
  oemer timeout.
- Emit the remaining contract warning codes that can be derived from the score.
- Show all pages in the Recognition Review (see the MCP Apps plan, APP-12).
- Use `os.killpg` only where it exists, so the server can run on Windows.

## Dependencies

- Core C2 for OMR-6 and OMR-8.
- Core C3 (cleanup hook) for OMR-12.
- Core C4 (measure identity) for OMR-1 and OMR-2.

## Done when

- All items have tests in the default run and the suite passes.
- One integration run with real oemer and one with real Audiveris on a multi-page SATB score is
  recorded as release evidence.
- `docs/requirements.md`, `docs/architecture.md` and `AGENTS.md` describe the new job lifetime,
  merge rules and error codes.

## Outcome

Recorded 2026-12-21. Every item was reproduced with a failing test before its fix, against fake
engine runners and a fake Audiveris script; real oemer and Audiveris were not run (the "Done when"
release evidence is still open). Default suite: 517 passed, 152 skipped.

| Item | Outcome | Commit subject |
|------|---------|----------------|
| OMR-1 | Fixed. `page_merge.PageMerger` matches parts by name, else by order; rest-pads missing, late and short parts; warns `MEASURE_COUNT_MISMATCH` (also for a by-order match with a different part count). A page with no parts in a batch is a failed page. Shares a commit with OMR-2 (one merger). | omr: align parts across pages and renumber measures by position (OMR-1, OMR-2) |
| OMR-2 | Fixed. Measures renumbered by position through the core `MeasureIndex` (from 0 after a pickup); `implicit` kept; `metadata.measures` counts the longest part by position. | omr: align parts across pages and renumber measures by position (OMR-1, OMR-2) |
| OMR-3 | Fixed. Own job table: TTL starts at the terminal transition; queued and running jobs never expire. Shares a commit with OMR-4 (same table). | omr: keep active jobs and refuse a start when every slot is busy (OMR-3, OMR-4) |
| OMR-4 | Fixed. The oldest finished job makes room; with every slot active, `start_recognition` answers `PROCESSING_FAILED` with a hint (no dedicated busy code exists in the conventions). | omr: keep active jobs and refuse a start when every slot is busy (OMR-3, OMR-4) |
| OMR-5 | Fixed. A job's score is kept in `ReviewJobs` until the job goes; a preview id the artifact store dropped is stored again from its file. | omr: keep a reported job's score and previews as long as the job (OMR-5) |
| OMR-6 | Done earlier (see the row above). | (earlier) |
| OMR-7 | Fixed. Engine checked once (`INVALID_PARAMETER` with `choices`); the first failing page's own code; path-free per-page reasons. | omr: report each failed page's own error code in recognize_sheets (OMR-7) |
| OMR-8 | Fixed by writing a real `.mxl` archive (not by rejecting the suffix). | omr: write a real compressed archive for an .mxl output_path (OMR-8) |
| OMR-9 | Fixed. | omr: report a failed page only as PAGE_RECOGNITION_FAILED (OMR-9) |
| OMR-10 | Fixed. | omr: report partial only when a page failed (OMR-10) |
| OMR-11 | Fixed. `utils.check_image_file` on every path and decoded image; raw base64 only when it decodes to image or PDF bytes. | omr: run the FR-5 input checks on every path and inline image (OMR-11) |
| OMR-12 | Engine folders: fixed (per-recognition workspace). Previews: not changed; the core C3 decision keeps generated files for the retention period and never deletes on handle expiry. | omr: remove engine working folders once the result is read (OMR-12) |
| OMR-13 | Fixed for both the cancellable and the plain path (one process loop). | omr: kill the Audiveris process group on timeout, path-free errors (OMR-13) |
| OMR-14 | Fixed: real oemer import status; staves counted per part `<staves>`; job warnings keep `part` and the `Page N: ` prefix. | omr: real oemer status, staves not parts, job warnings keep part and page (OMR-14) |
| P3: `os.killpg` only where it exists | Done within OMR-13; pinned by a test. | omr: pin the divisions hand-back and stopping without process groups |
| P3: image-path confinement (W2-3) | Done. Every caller image or PDF path of `recognize_sheet`, `recognize_sheet_to_file`, `recognize_sheets` and `start_recognition` goes through the core `paths.confine_input_path` (new) before anything is decoded, rasterized or started; outside the read roots is `INVALID_PARAMETER` with a hint naming `SHEET_MUSIC_INPUT_ROOTS`. Tested per tool in `tests/test_image_roots.py`. | omr: read image and PDF paths only inside the read roots |
| Follow-up: check-then-open gap | Done: every caller image or PDF path is opened once through the core `paths.open_confined_input` (no symlink followed, open file verified against the checked path) and copied into a private temporary folder with the size limit enforced while copying; the engines and the rasterizer read only the copy. Codes unchanged; page errors stay per page. Tested in `tests/test_image_open_once.py`. | core, omr, pitch: open confined inputs once, without following a swapped symlink |
| Follow-up: copies left by a stopped server | Done: a server stopped or killed mid-call or mid-job left its `omr-src-*`, `omr-pdf-*`, `omr-pdf-src-*` and `omr-engine-*` folders (copies of the user's sheet music) in the temporary folder. The next start removes those that are real, private, user-owned directories older than 24 hours whose tagged process is not running (`stale_temp.py`); new folders carry the process id. Tested in `tests/test_stale_temp.py`. | omr: sweep private temporary folders left by a stopped server |
| P3: other improvements | Not started: FR-1 timing and an oemer timeout, the remaining warning codes and the multi-page Review (APP-12) are separate work. | - |
| Follow-up: engine output size cap | Done: the score in the Audiveris `.mxl` is read through the core `read_score_file` with the `SHEET_MUSIC_MAX_SCORE_BYTES` limit; over it is `FILE_TOO_LARGE`. Tested in `tests/test_engine_output_limit.py` | omr: read the Audiveris export with the score size limit |
