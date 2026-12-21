# omr-mcp remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Proposed. Index: [docs/remediation/README.md](../../docs/remediation/README.md).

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

- Confine image paths to the read roots, or document the open decision W2-3 in `SECURITY.md`.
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
