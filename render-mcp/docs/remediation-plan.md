# render-mcp remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Done 2026-12-21 (see [Outcome](#outcome)). Index: [docs/remediation/README.md](../../docs/remediation/README.md).

## Scope

Defects and shortcomings found in `render-mcp/` by the 2026-12-20 audit, run with libcairo and
Verovio 6.4.1, without MuseScore. Priorities and working rules are defined in the index.

## Goals

- PDF and PNG output is complete, printable and matches what the Score Viewer shows.
- No output file is ever replaced.
- A score that cannot be drawn is an error, not a blank page.

## Phase 1: wrong or lost output (P0)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| REN-1 | The tempo-mark note prints as a missing-glyph box in every PDF and PNG (`engine.py:223,411`). | Run the SMuFL text mapping on the SVG before cairosvg, or have Verovio emit the glyph as outlines. | Render a score with a metronome mark to PDF without mocks: extracted text has no private-use character. |
| REN-2 | Default output names have one-second resolution, so two calls return the same path and the second replaces the first (`utils.py:107-122`). | Use the core `new_output_path()` and the core committer (Core C2). | Two renders of different scores in the same second return different paths and both files keep their content. |
| REN-3 | A score Verovio cannot use renders as a blank page reported as success: `score-timewise`, empty part list, part without measures, namespaced root (`engine.py:210-215`). | Convert timewise to partwise or reject it; return `INVALID_INPUT` when the loaded score has no measures. | Each of the four inputs returns `INVALID_INPUT` from all three render tools. |

## Phase 2: common-flow failures (P1)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| REN-4 | `render_to_pdf` and `render_to_image` render on the event loop; a 27-page score blocks the server for 15.7 s (`server.py:325,360`). | Run both through `asyncio.to_thread`, as `get_pdf` does (Core C6). | A ticker task keeps running while a slow fake render is in progress. |
| REN-5 | PNG background is transparent (`engine.py:411`). | Render on white; consider a `background` parameter. | The corner pixel of a rendered PNG is opaque white. |
| REN-6 | PDF pages are 476 x 630 mm with varying height, and the title and composer are dropped (`engine.py:201-208`). | Lay out on A4 by default with fixed page height, keep the header, add a `page_size` parameter (A4, Letter). | All pages of a multi-page PDF are 595 x 842 pt and the title text is present. |
| REN-7 | Default outputs go to `/tmp/render-mcp-<uid>/` although the instructions promise the output root (`utils.py:14,111`). | Write under `<output root>/render/`; align requirements FR-3 and the instructions. | With `SHEET_MUSIC_OUTPUT_ROOT` set, a default render lands inside it. |
| REN-8 | Fixed: inline `musicxml` skipped `SHEET_MUSIC_MAX_SCORE_BYTES` in `render_to_*` and was parsed with the standard-library parser in every tool. | All four score tools now check inline text through the core (`load_score`, `check_score_text`): `FILE_TOO_LARGE` over the limit, defusedxml parse; `utils.validate_musicxml` removed. | Inline over the limit is `FILE_TOO_LARGE` in `render_to_pdf`, `render_to_image`, `render_page_svg` and `get_pdf`; an inline entity declaration is `INVALID_INPUT` like the same file. |

## Phase 3: robustness (P2)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| REN-9 | Generated PDFs and images are never deleted (`server.py:428-430`). | Delete on expiry (Core C3); reuse the file for the same score hash and options. | Eight `get_pdf` calls for one score leave one file; an expired entry leaves none. |
| REN-10 | High DPI is unbounded and fails with a raw cairo message on tall pages (`engine.py:410-413`). | Cap the pixel count; return `INVALID_PARAMETER` with the highest usable DPI. | 600 dpi on a 40-staff page returns `INVALID_PARAMETER` with a hint. |
| REN-11 | Inline input rejects a byte-order mark or a leading newline that path input accepts (`utils.py:47-53`). | Strip both before validation. | The same score inline and by path gives the same result. |
| REN-12 | The MuseScore branch activates silently when a binary is on the path, returns page 1 for an out-of-range page, and probes the wrong command (`engine.py:75,335`; `server.py:507`). From code. | Remove the branch, or gate it behind an explicit environment variable and fix both defects. | With a fake `mscore4` on the path and no variable set, the backend is Verovio. |
| REN-13 | The 16th-note tempo unit is missing from the SMuFL text map. | Add 16th and shorter units to the map and to the kit copy. | A 16th-note tempo mark with `text_font="system"` has no private-use character. |

## Improvements (P3)

- Server-side part selection and highlight for text-only clients (today only in the viewer).
- `measures` for `get_pdf`; orientation, staff size and margin parameters.
- All-pages PNG in one call (archive or page list).
- An app-only tool that returns the score behind a render, so the Score Viewer works with path
  input (MCP Apps plan, APP-1).
- Replace `os.getuid()` at import so the server can load on Windows.
- List `health_check` and the app-only tools in `list_capabilities`.

## Dependencies

- Core C2 for REN-2 and REN-7; Core C3 for REN-9; Core C6 for REN-4; Core C7 for REN-8.
- Release Q1: the integration fixtures are missing, so 7 integration tests fail today.

## Done when

- A test renders one real score to PDF, PNG and SVG without mocking Verovio or cairosvg and checks
  glyphs, background, page size and title.
- `docs/requirements.md`, `docs/architecture.md` and `AGENTS.md` state the output folder, naming,
  page size and the MuseScore decision.

## Outcome

| Item | Outcome | Commit subject |
|------|---------|----------------|
| REN-1 | Fixed. Text-font glyphs are drawn as outlines from Verovio's Leipzig data before cairosvg; proven on real PDF (no private-use character, glyph path drawn) and PNG. | render: draw text-font glyphs as outlines in PDF and PNG (REN-1) |
| REN-2 | Not reproduced: already fixed by core C2 (`new_output_path`, `OutputCommitter`). Pin tests added on real renders. | render: pin unique default names inside the output root on real renders (REN-2, REN-7) |
| REN-3 | Fixed. Timewise scores are converted; the other three inputs are `INVALID_INPUT` with a hint in all render tools; a page with no measure is `PROCESSING_FAILED`. | render: reject scores Verovio would draw blank or partial (REN-3) |
| REN-4 | Fixed. Both render tools run in `asyncio.to_thread` behind one lock. | render: render PDF and images off the event loop (REN-4) |
| REN-5 | Fixed. PNG pages are opaque white; new `background` parameter (`white`, `transparent`). | render: draw PNG pages on white, with a transparent option (REN-5) |
| REN-6 | Fixed. A4 (default) or Letter via `page_size`, header with title, lyricist, composer and arranger; a system taller than the paper is scaled down. | render: print on A4 or Letter pages with the title and creators (REN-6); render: shrink a system taller than the paper instead of cutting it off (REN-6) |
| REN-7 | Not reproduced: already fixed by core C2. Pinned with REN-2. | (shared with REN-2) |
| REN-8 | Done before this pass. | - |
| REN-9 | Fixed differently from the plan: `get_pdf` reuses the id and file for the same score, and default render outputs join the core retention sweep. "An expired entry leaves none" is not done: the core rule is that handle expiry never deletes a file; the sweep deletes it after the retention period. | render: reuse a score's PDF and sweep default outputs (REN-9) |
| REN-10 | Reproduced on the base (`CAIRO_STATUS_INVALID_SIZE`); fixed by REN-6's fixed paper size, so 600 DPI on a 40-staff page now succeeds on one A4 page instead of returning an error. Pin test added. | render: pin 600 dpi on a 40-staff page to the paper size (REN-10) |
| REN-11 | Fixed in the core (inline text is normalized as file text is) and pinned in render. | core: drop a leading BOM and blank lines from inline scores as from files; render: accept a leading BOM or blank lines inline as by path (REN-11) |
| REN-12 | Fixed. The MuseScore branch is removed; Verovio is the only backend. | render: remove the MuseScore branch; Verovio is the only backend (REN-12) |
| REN-13 | Fixed. Breve and 16th to 128th tempo units map to Unicode symbols, server and kit tables. | render: map breve and 16th to 128th tempo notes to Unicode symbols (REN-13) |
| P3 parts | Done: `parts` on `render_to_pdf` and `render_to_image`. Highlight for text-only clients deferred (it is a viewer interaction). | render: draw only the requested parts with a parts parameter (P3) |
| P3 capabilities | Done: every tool, the app-only ones, render parameters and paper sizes. | render: list every tool and render parameter in list_capabilities (P3) |
| P3 `os.getuid` | Not reproduced: no longer called (removed with core C2). | - |
| P3 deferred | `measures` for `get_pdf` (the viewer cuts the score itself), orientation, staff size and margin parameters, all-pages PNG, and APP-1 (MCP Apps plan). | - |
| Follow-up: error text | Open: the catch-all in `_render_pdf` and `_render_image` returns the raw exception text, which can hold a path; log it and return a fixed message. Found by the security review of the 0.4.0 pull request | - |
| Follow-up: score ids in SVG | Fixed. Reproduced: note, measure, accidental and tie-end ids reached the SVG `id` as written (quotes, markup, spaces, hidden Unicode, 5000 characters), and a tie-end id also a `class` token, so spaces added class names such as `measure`; a `'` in a part id or a `"` in a tied id aborted the process. Ids are rewritten before Verovio reads the score (`score_ids.py`, FR-3d). | render: give score ids a safe form before Verovio reads them |
