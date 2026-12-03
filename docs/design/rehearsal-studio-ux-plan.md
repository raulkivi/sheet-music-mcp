# Rehearsal Studio UX improvement plan

**Last changed:** 2026-12-03 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Implemented 2026-12-03 (PRs #252 to #269). Follows the UX review of 2026-12-03 (every Studio tab and the seven focused
pages, in the mock host at 1360, 1024 and 390 px, light and dark).
**Scope:** `ui/apps/rehearsal-studio/`, `ui/packages/kit/`, and two server changes
(omr-mcp PDF pages, render-mcp system text font). Everything else stays host-side, per the
[implementation plan's tool decisions](rehearsal-studio-implementation-plan.md#mcp-server-tool-decisions).

## Review findings

| # | Finding | Where | Effect on the singer |
|---|---|---|---|
| F1 | The active part is only settable in View; Coach refuses with "Choose a score part" and has no selector; Practice's "My part" does not set it | `score.ts`, `coach.ts`, `practice.ts` | Dead end on the main loop |
| F2 | Header says "6 servers ready. No workflow operation has run." after every operation | `dom.ts:1346` | Status is not trusted |
| F3 | Disabled primary buttons render as enabled (Coach "Start listening"); after Stop there is no way to start another take | `style.css`, `coachUi.ts` | Clicks do nothing |
| F4 | Import ends with "Review them before acceptance" and no link to Review | `recognition.ts`, `dom.ts` | Hunt for the next tab |
| F5 | Compare with the old version fails with "Version 1 ... has been superseded." and no way forward | `comparison.ts` | Feature looks broken |
| F6 | Compare shows two identical panes until a change is clicked; selected rows have no visual state | `comparison.ts`, `style.css` | Differences are invisible |
| F7 | Tempo note glyph missing ("= 90") in every render under the spec CSP: Verovio's text font is a `data:` font and `default-src 'none'` blocks it | `render-mcp/engine.py`, `kit/score/ScoreView.ts` | Notation is wrong |
| F8 | 1024 px: library stacks full-width above the workspace (design D8 says remove the rail); tabs clip with no scroll affordance | `style.css` | Workspace below the fold |
| F9 | 390 px: page is 6092 px tall; the Kratt sheet covers the header toggle | `style.css`, `a11y.ts` | Lost on the phone |
| F10 | Proposal dialog shows the session UUID, "Required capabilities: set_tempo, set_loop", a US-format expiry and two Reject buttons; "2 confirmed actions" appears before confirmation | `dom.ts`, `assistant.ts` | Developer vocabulary |
| F11 | "Ask Claude for tips" (Coach) vs "Kratt" elsewhere; Coach header part differs from the findings' part | `coachUi.ts`, `practice-coach/tips.ts` | Two assistants? |
| F12 | Edit after "Load ABC" shows no text in "Review hunks" mode, only "Valid ABC" | `edit.ts`, `dom.ts` | Nothing to do |
| F13 | "Studio capabilities" dialog duplicates the Setup tab with less detail | `dom.ts` | Noise |
| F14 | Practice renders the score as a thumbnail beside a large mixer | `style.css` | Score is not the hero |
| F15 | Choir handouts are PDFs; Import accepts PNG and JPEG only (`pdf-import` gap) | omr-mcp, `capabilityMap.ts` | First-run blocker |

## Server changes

Only two findings need a server. Both are backward compatible, use the shared error envelope and
keep delivery on the shared path.

| Finding | Server | Change | Why the host cannot do it |
|---|---|---|---|
| F15 | omr-mcp | Accept PDF files in `images` for `recognize_sheets` and `start_recognition`; rasterize each page server-side | The page is sandboxed with `connect-src 'none'` and no PDF rasterizer; omr-mcp owns the image files and the job |
| F7 | render-mcp | `render_page_svg` input `text_font: "embedded" \| "system"` (default `embedded`); `system` drops the `@font-face` block and maps SMuFL text glyphs to Unicode musical symbols | The server SVG path is the fallback for hosts that refuse WASM; the WASM path gets the same mapping in the kit |

Not needed, checked against the servers: pitch-mcp highlights already carry `measures: [first, last]`
and `direction` (`aligner.py`), so "Loop bar 2" from a finding is host wiring; comparer-mcp
`NoteDiff` already carries `measure_number` and `beat`, and the host maps bars to Verovio ids.

## Tasks

Complexity and model follow the planning rule: Haiku for mechanical edits, Sonnet for typical
feature work, Opus for cross-cutting design, setup6 (local) for tasks with about three files, an
exact spec and hidden acceptance tests. Every task starts with a failing test.

### Wave 1: defects

#### T1: Studio-wide active part

**Complexity:** Medium · **Model:** Sonnet · **Fixes:** F1, F11 (part mismatch)

- `model.ts`: one `activePart` (part id) in the shell state, persisted with the score reference.
- `score.ts` Part select, `practice.ts` "My part" and a new Part select in the Coach toolbar all
  read and write `activePart`.
- Coach's "Choose a score part" status becomes "Choose your part" beside the selector; the
  disabled state is explained in the same sentence.
- Tests: `model.test.ts` reducer cases; `studio.spec.ts`: set the part in Practice, open Coach,
  Start is enabled; reload keeps it.

#### T2: Honest status and disabled states

**Complexity:** Low · **Model:** setup6 · **Fixes:** F2, F3

- `dom.ts`: the connection line shows the last operation and outcome ("Recognition finished with
  2 warnings", "Export ready: PDF"). Source of truth: the existing `status` reducer events.
- `style.css`: `button:disabled` at 45 % opacity and `cursor: not-allowed`; applies to primary
  buttons too.
- `coachUi.ts`: after Stop, "Start listening" is enabled again and starts a new take with the
  same part and bars.
- Tests: `dom.test.ts` for the status line; `studio.spec.ts` asserts the opacity and the second
  take.

#### T3: Workflow hand-offs

**Complexity:** Low · **Model:** Sonnet · **Fixes:** F4

- After recognition: a "Review now" button in the Import status; after acceptance: "Practice this
  score"; after a comparison: "Open bar N in Practice" on each change; after an accepted edit:
  "Compare with version N-1".
- Each is a `selectWorkflow` action with a payload (bar range, part), no new state kinds.
- Tests: one Playwright case per hand-off.

#### T4: Compare copy and change marks

**Complexity:** Medium · **Model:** Sonnet · **Fixes:** F5, F6

- Superseded counterpart: offer the newer version in the status ("Version 1 was replaced by
  version 2. Compare with version 2?") with a button.
- Mark every change's bar range in both panes as soon as the result arrives (dashed for the
  comparison, solid for the reference, per the design system); selecting a row raises its mark.
- Rows get `aria-selected` and a cornflower background.
- Tests: `comparison.test.ts` for the status model; `studio.spec.ts` asserts the marks.

#### T5: Tempo glyph under CSP (render-mcp + kit)

**Complexity:** Medium · **Model:** Sonnet · **Fixes:** F7 · **Depends on:** S2

- `kit/score/smuflText.ts` (pure): a table from SMuFL text codepoints (U+E1D5 quarter,
  U+E1D7 eighth, U+E1D3 half, U+E1D2 whole, U+E1E7 dot) to Unicode (U+2669, U+266A, U+1D15E,
  U+1D15D, "."). `layout-cases.json` style: the same table is a JSON fixture shared with
  render-mcp's tests.
- `ScoreView.ts`: after `renderToSVG`, rewrite `<text>` runs that use the SMuFL text font to the
  system font with the mapped characters and remove the `@font-face` rule.
- `ServerScoreRenderer.ts`: pass `text_font: "system"`.
- Tests: `smuflText.test.ts`; `score-viewer` e2e asserts "♩ = 90" renders without a console CSP
  error.

#### T6: Shell at 1024 and 390 px

**Complexity:** Medium · **Model:** Sonnet · **Fixes:** F8, F9

- 901 to 1099 px: library becomes a "Scores" dropdown in the workspace heading (D8), no stacked
  list.
- Tab strip: horizontal scroll with fade edges and `scroll-snap`; the selected tab scrolls into
  view.
- Phone: Kratt is a bottom sheet at 60 % height with a grab handle; the header stays reachable;
  the library is the same dropdown; the page height is the workspace only.
- Tests: `studio.spec.ts` layout cases at 1024 and 390 (existing `SIZES`), no page-level sideways
  scroll, Play above the fold at 1024 × 768.

### Wave 2: flow

#### T7: Context bar

**Complexity:** Medium · **Model:** Opus (design) then Sonnet · **Fixes:** F1 root cause · **Status:** Done (context bar in the workspace heading; `contextBar.ts`)

- Replace the heading's active-score chip with "Score · Part · Bars", each editable in place.
- Every workflow reads the bar range from it: Practice loop, Coach `measures`, Edit first/last
  bar, Export.
- Tests: reducer cases; one Playwright flow across Practice, Coach and Edit.

#### T8: Findings become actions

**Complexity:** Low · **Model:** Sonnet · **Depends on:** T7

- Each Coach highlight row gets "Loop these bars" and "Slow to 65 %" buttons that set the context
  bar and open Practice. Kratt's proposal for the same finding is unchanged.
- Tests: `findings.test.ts` maps a highlight (`measures`, `direction`) to the two actions.

#### T9: Proposal card for humans

**Complexity:** Low · **Model:** setup6 · **Fixes:** F10, F13

- `dom.ts`: proposal dialog shows title, effects, "Based on" evidence and Apply / Not now; the
  session id, capability names and expiry move under a "Details" disclosure; one Reject button;
  the card label reads "2 proposed changes" until applied; dates use `Intl.DateTimeFormat` with
  the host locale.
- Remove the "Studio capabilities" dialog; the header button opens the Setup tab.
- Tests: `dom.test.ts` snapshot of the dialog text; the proposal Playwright cases still pass.

#### T10: Edit panel first state

**Complexity:** Low · **Model:** setup6 · **Fixes:** F12

- After "Load ABC" the panel switches to "Full text" with the loaded ABC; "Review hunks" is
  enabled once the text differs from the loaded version.
- Tests: `edit.test.ts` state machine; one Playwright case.

#### T11: Practice layout and part highlight

**Complexity:** Medium · **Model:** Sonnet · **Fixes:** F14

- Score full width with the playhead; mixer as a collapsible drawer below; the active part's
  staff in gold and the others dimmed (`parts.ts`).
- Tests: Playwright layout case at 1360 and 390; axe unchanged.

#### T12: Library resume and Kratt placement

**Complexity:** Medium · **Model:** Sonnet

- Library items show last part, tempo and last take average; "Continue" opens Practice at that
  state; drop "Recently used".
- Kratt starts closed; the header button and finding rows open it with a prefilled suggestion.
- Tests: `model.test.ts` persistence cases; Playwright reload case.

### Wave 3: PDF import (server first)

#### S1: omr-mcp PDF pages

**Complexity:** Medium · **Model:** Sonnet · **Fixes:** F15 · **Server:** `omr-mcp/`

Steps, test first:

1. `pyproject.toml`: optional extra `pdf = ["pypdfium2>=4"]` (bundled pdfium, no system poppler,
   permissive license). `uv sync --extra dev --extra pdf`.
2. `tests/test_utils.py`: `rasterize_pdf(path, dpi=300)` writes one PNG per page to an owned
   temporary folder and returns the paths in page order; a 3-page fixture PDF under
   `test_samples/`; an encrypted or empty PDF raises `ProcessingError("UNSUPPORTED_FORMAT")`;
   without the extra it raises `ProcessingError("PDF_SUPPORT_MISSING")` with a hint naming the
   extra.
3. `utils.py`: implement `rasterize_pdf`; `SUPPORTED_IMAGE_FORMATS` unchanged;
   `SUPPORTED_SOURCE_FORMATS = SUPPORTED_IMAGE_FORMATS | {".pdf"}`; `validate_image_path` accepts
   `.pdf` only when the rasterizer imports.
4. `tests/test_server.py`: `recognize_sheets` with `images: ["handout.pdf"]` expands to the
   page PNGs in order, recognizes them, and the result carries
   `page_sources: [{"file": "handout.pdf", "page": 1}, ...]`; `start_recognition` does the same
   and the job owns the page files until it is deleted; `get_source_preview` serves a rasterized
   page; mixed lists (`["a.pdf", "b.png"]`) keep order; a PDF without the extra answers
   `PDF_SUPPORT_MISSING`.
5. `server.py`: `_resolve_images` expands PDFs through `rasterize_pdf`, adds the page files to
   `owned_paths`, and records `page_sources`; `_cleanup_owned_paths` is unchanged. Job cleanup
   removes the pages with the job.
6. `tests/test_health_mapping.py`: a "PDF pages (optional)" row: `ok` with the pypdfium2
   version, or `warn` with the install hint.
7. `health.py`: add the row. `list_capabilities` and `list_supported_formats` list `pdf` under
   `input_formats` only when available.
8. Docs: `omr-mcp/docs/requirements.md` (inputs, `page_sources`, error codes),
   `omr-mcp/docs/architecture.md` (rasterizer module), `omr-mcp/AGENTS.md` (extra and gotcha:
   300 DPI, A4 page ≈ 2480 × 3508 px, about 2 s per page), `omr-mcp/README.md`.
9. Integration test (`@pytest.mark.integration`): the fixture PDF through oemer.

Acceptance: default test run green; `uv sync` without the extra still serves image recognition;
the Unicode guard and codespell pass.

#### S2: render-mcp system text font

**Complexity:** Low · **Model:** Sonnet · **Fixes:** F7 · **Server:** `render-mcp/`

Steps, test first:

1. `tests/test_page_svg.py`: `render(..., text_font="system")` returns SVG without `@font-face`,
   with "♩ = 90" as text in `font-family: system-ui, serif`; `text_font="embedded"` and the
   default are byte-identical to today's output (`TestTextFont` extended, not replaced); an
   unknown value raises `INVALID_PARAMETER`.
2. `engine.py`: `SvgPageRenderer.render(..., text_font="embedded")`; for `system`, a pure
   `smufl_text.py` rewrites the SMuFL text runs and strips the `@font-face` rule. The mapping
   table is the JSON fixture shared with `ui/packages/kit` (T5), loaded like
   `layout-cases.json`.
3. `tests/test_server.py`: `render_page_svg` schema has `text_font` with the enum and default;
   the result is unchanged when omitted.
4. `server.py`: parse and pass `text_font`; tool description names both values.
5. Docs: `render-mcp/docs/requirements.md` (input, decision: why no font mode works under the spec
   CSP), `render-mcp/docs/architecture.md` (`smufl_text.py`), `render-mcp/AGENTS.md`.

Acceptance: default test run green; `TestTextFont.test_keeps_verovio_embedding_its_text_font`
still passes unchanged.

#### T13: Studio PDF import

**Complexity:** Low · **Model:** Sonnet · **Depends on:** S1

- `serverInventory.ts`: `recognize_sheets` and `start_recognition` list `pdf` as an input format
  behind the `pdf` feature; `capabilityMap.ts`: `pdf` import becomes
  `{ kind: "tool", feature: { server: "omr-mcp", feature: "pdf" } }` and the `pdf-import` gap is
  removed; `test/studio-contracts.test.ts` checks it against omr-mcp's `list_capabilities`.
- `recognition.ts`: the file picker accepts `pdf`; the status reads "Page 3 of handout.pdf" from
  `page_sources`.
- Setup tab: the "PDF pages" health row shows with its hint when missing; the Import panel says
  "PDF import needs the omr-mcp `pdf` extra" with the same hint.
- Tests: `recognition.test.ts`; `studio.spec.ts` with a PDF fixture in the mock host's
  `omr-tools.ts`.

## Dependency order

1. Wave 1: T1, T2, T3, T4, T6 are independent; T5 after S2.
2. Wave 2: T7 first, then T8; T9, T10, T11, T12 independent.
3. Wave 3: S1, S2 in parallel with Wave 1; T13 after S1.

setup6 tasks (T2, T9, T10) each touch at most three files and are verified by acceptance tests the
local agent never sees; after two failures the task goes to Sonnet.

## Release gate additions

- [x] Playwright: the main loop (choose score, set part in Practice, start Coach, open a finding in
  Practice, export) in one spec at 1360 and 390 px (`e2e/main-loop.spec.ts`).
- [x] Visual check: "♩ = 90" visible in Score Viewer and Studio View under `csp=spec-wasm`
  (`score-viewer.spec.ts` and the F7 case in `studio.spec.ts`; `spec-wasm` is the mock host default).
- [x] `studio-contracts.test.ts` green against the six servers, PDF feature included
  (`test/studio-contracts.test.ts`, `pdf` feature cases).
