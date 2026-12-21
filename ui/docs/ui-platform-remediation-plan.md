# UI platform remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Implemented 2026-12-21 (outcome below). Index: [docs/remediation/README.md](../../docs/remediation/README.md).

## Scope

The parts of `ui/` that every page shares: `packages/kit` (host bridge, score, audio), the mock
host and test setup, the build scripts and how built pages reach the Python wheels. Findings come
from the 2026-12-20 audit. Page-specific items are in the
[MCP Apps plan](mcp-apps-remediation-plan.md).

## Goals

- A defect that a real host would show also fails in the test host.
- Pages release the resources they hold when the host closes them.
- Every wheel is proven to contain its pages before it is published.

## Phase 1: tests that cannot catch real-host defects (P1)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| UIP-1 | The mock host answers any tool for any page, so a page calling a tool its own server lacks passes (`test/mock-host/tool-backends.ts:68`). | Scope the mock host to the tools of the page's server, taken from the server's tool list. | The Practice Coach scenario that calls `render_page_svg` fails until APP-4 is fixed. |
| UIP-2 | Nothing checks that the Python presenter output matches the TypeScript types; five mismatches were found by reading. | Generate JSON fixtures from each presenter in the Python tests and load them in Vitest; one contract test per linked tool. | A fixture from `analyze_recording` fails the Practice Coach model test until APP-5 is fixed. |
| UIP-3 | The mock host content security policy adds `blob:` for scripts and workers and grants same-origin to coach scenarios, which is looser than the code comments assume. Not verified against the specification. | Verify the specification default, then make the strict profile exact and run every page under it. | The AudioWorklet loads under the strict profile, or the page falls back with a visible notice. |
| UIP-4 | Playwright expects a Chromium revision that may not be installed; here 559 of 563 tests failed until the executable path was set. | Document `PLAYWRIGHT_CHROMIUM_EXECUTABLE` in `ui/README.md` and fail early with a clear message when the browser is missing. | The e2e start script exits with the hint when no browser is found. |

## Phase 2: host bridge and resources (P1 and P2)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| UIP-5 | The bridge handles only tool input, tool result and host context. Teardown, tool cancel and page hide are unused, so a closed coach keeps the server microphone open and a canceled call leaves pages loading (`packages/kit/src/host/ExtAppsBridge.ts:63-75`). Read. | Add `onTeardown` and `onToolCancelled` to the `HostBridge` interface; pages stop sessions and leave the loading state. | Vitest: teardown during listening calls `stop_monitoring`; a cancel shows the idle state. |
| UIP-6 | Six `innerHTML` sinks take SVG. No live injection was found (Verovio escapes lyric text), but host- or server-supplied SVG is trusted and inline handlers would run. | Pass SVG through one kit function that parses it and removes scripts, event attributes and foreign objects. | A crafted SVG with an event attribute is inserted without it. |
| UIP-7 | `ServerScoreRenderer` assumes the page's own server has `render_page_svg`; only render-mcp does. | Make the renderer a capability the page declares, checked at startup against the server's tools. | A page on a server without the tool gets no server renderer. |

## Phase 3: packaging (P2)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| UIP-8 | Only render-mcp has a wheel-content test, and it skips when the page is not built; the other five wheels are unverified. | A packaging test per server in the publish workflow that builds the wheel and asserts each page listed in `apps.config.mjs` is inside (Release Q5). | The publish job fails for a wheel built without `copy-assets`. |
| UIP-9 | A source or git install has no pages; the registry drops the UI links silently. | Log one line at startup naming the missing pages and how to build them; show it in `health_check` and the Setup Doctor. | `health_check` on a server without assets reports the pages as not built. |

## Improvements (P3)

- Share one accessibility check (labels, focus order, target size) across all pages in Playwright.
- Measure and budget page size per app in the build; fail the build above the budget.
- Keep the SMuFL text map in one place and generate the Python and kit copies from it.

## Design notes

- `HostBridge` stays the only way pages reach the host; new events are added to the interface, and
  the mock and real bridges both implement them, so pages remain testable without a host.
- Contract fixtures are data, not code: Python writes them, TypeScript reads them, and neither
  imports the other.

## Done when

- The default e2e run uses the strict profile and the scoped mock host.
- Each linked tool has a contract fixture.
- `ui/README.md` describes the test host rules, the browser requirement and the packaging check.

## Outcome

| ID | Outcome | Commit subject |
|----|---------|----------------|
| UIP-1 | Done. The mock host answers only the tools of the page's own server (inventory through `apps.config.mjs`; several servers = the tools all share; the Studio is unscoped). The Practice Coach's server-renderer call failed under it. | ui: scope the mock host to the page's server and make the server renderer a declared capability (UIP-1, UIP-7) |
| UIP-2 | Done for the pitch, comparer, abc and render tools; the other linked tools are listed with the reason (OMR and synth need engines; artifact reads and file exports vary per run). Python writes fixtures through `check_ui_contract`, Vitest reads them. The analyze and deprecated comparison fixtures fail the pages as expected failures that name APP-5. After merging main the pitch fixtures failed on real new fields, as intended. | ui: record real tool results as fixtures that the page tests read (UIP-2); ui: refresh the pitch fixtures for the merged octave and per-note fields (UIP-2) |
| UIP-3 | Done. The specification default was verified (no `blob:`, no worker rule); `spec` is now exact, `spec-wasm` adds only the WebAssembly keyword, `spec-wasm-blob` names the looser host. Under the exact default the worklet cannot load and the coach falls back with a notice. Every page's specs pass under `spec-wasm`. The coach-same-origin sandbox was left as it is: the specification requires `allow-same-origin` on the sandbox proxy, so it is not looser than a host. | ui: make the mock host's strict policy exactly the specification default (UIP-3) |
| UIP-4 | Done. `npm run test:e2e` stops first with the install command and the variable to set. The README already named the variable. | ui: stop the e2e run early when no browser is installed (UIP-4) |
| UIP-5 | Done in the kit (both events, both bridges) and the Practice Coach (stops its session on teardown, leaves loading on cancel). Other pages are not wired yet (Practice Player audio, loading states): page work for the MCP Apps plan. | ui: let pages react when the host closes or cancels them (UIP-5) |
| UIP-6 | Done. One kit function (`setSvg`, `sanitizeSvg`) for all six sinks; no DOM needed. After three review rounds each found a gap in the block-lists, it became an allow-list design (see UIP-6 allow-lists below). The sanitizer keeps `id` and `class` as text, so hostile score ids (and the in-page Verovio's throw on quotes in them) are handled before Verovio reads the score: `withSafeIds` in `ScoreView.load`, as render-mcp's `score_ids.py` does on the server. | ui: pass every score SVG through one sanitizing kit function (UIP-6); ui: keep only allow-listed SVG elements, attributes and CSS in score SVG (UIP-6); Give every score safe ids before the in-page Verovio reads it |
| UIP-7 | Done with UIP-1: `serverRendererFactory(bridge, server)` refuses to start where the server has no `render_page_svg`. | (same commit as UIP-1) |
| UIP-8 | Covered by the release plan's wheel check (Q5) that main gained meanwhile; an interim check written here was removed after the merge. | ui: check every wheel holds its UI pages before it is published (UIP-8); ui: drop the interim wheel page check; the release plan's wheel check covers it (UIP-8) |
| UIP-9 | Done. The core registry names the missing pages; each of the six servers adds a `UI pages` warning to `health_check` (so the Setup Doctor shows it) and logs one warning at startup. Needs the next core release before servers raise their core minimum. | ui: report pages that are not built in health_check and at startup (UIP-9) |
| P3 | Page size budget in the build (`size-budget.json`) and a sync script for the SMuFL map. The shared accessibility check already exists (`axe.ts`, `touch-targets.ts`, `focus.ts`); left as it is. | ui: budget each page's size in the build and sync the SMuFL map from one source (UIP P3) |

### UIP-6 allow-lists

`sanitizeSvg` keeps only what is known to be safe; anything else is dropped. The lists come from
what Verovio writes (in the page and in render-mcp, text font replaced or embedded), checked by
`test/sanitize-svg-fixtures.test.ts`, which sanitizes the pages of every MusicXML fixture in the
repository and the SVG the test hosts hand out and requires the same elements, attributes, values,
text and style rules afterwards.

- **Elements** (`svgAllowList.ts`): `svg`, `g`, `defs`, `symbol`, `use`, `path`, `rect`, `circle`,
  `ellipse`, `line`, `polyline`, `polygon`, `text`, `tspan`, `title`, `desc`, `style`, `clipPath`,
  `mask`, `linearGradient`, `radialGradient`, `stop`, `image` and `a`. Verovio uses `svg`, `g`,
  `defs`, `desc`, `title`, `style`, `path`, `use`, `ellipse`, `text` and `tspan`; the rest are inert
  drawing elements, and `a` stays because its links are limited like every other link. Any other
  element (script, foreignObject, animate, set, math, HTML elements, prefixed names) goes with its
  content. Names are matched without regard to case and written in their SVG spelling.
- **Attributes**: `id`, `class`, `lang`, `xml:lang`, `xml:space`, `version`, `type`, `role`, `xmlns`,
  `xmlns:*`, `aria-*` and `data-*` as text; geometry attributes and presentation attributes (the
  CSS properties below) only with a safe CSS value; `href` and `xlink:href` only to `#id`, or to
  inline PNG, JPEG, GIF or WebP data on `image`; `style` with its allowed declarations. No event,
  animation or other attribute passes.
- **CSS** (`cssAllowList.ts`): properties for paint, stroke, opacity, color, font, text layout,
  visibility, clipping, masking, markers and transforms. A value may hold letters, digits, spaces and
  `# . , % + - _ ( ) ' " / !` only (no colon, backslash, at sign, braces, semicolon or angle
  bracket), closed strings, and the functions `rgb`, `rgba`, `hsl`, `hsla`, `translate*`, `scale*`,
  `rotate`, `matrix`, `skewX`, `skewY` and `url(#id)`. Style elements are kept, because Verovio's
  rules give paths their stroke color (staff lines, stems and bar lines carry only a stroke width)
  and text its weight and style; they keep plain rules whose selectors use only listed characters,
  and `@font-face` only with a font inline as data (render-mcp's default text font). A rule is kept
  only when every selector in its list starts with `#<id>` of a root `svg` of the same document,
  followed by whitespace or the end, as Verovio writes them (the ids are collected over the whole
  document, so a style element before the svg works; only plain CSS names count). A sibling
  combinator right after the id is refused. Each kept selector is written as `svg#<id> ...`, so it
  matches only inside an svg with that id, never a page element that shares the id. Other at-rules,
  comments and text with a backslash are dropped. Tags inside a style element are dropped with their
  content; the rules keep their order.
- **Kept from before**: `<` and `>` escaped in every attribute value, values re-quoted, comments,
  doctypes and processing instructions dropped, CDATA kept as escaped text, character references
  decoded before any check.

Known limits: a scoped rule can still reach another svg on the page with the same id (another score
page); `id` values are kept as they are, so a score could reuse an id the page itself uses; and the
root svg keeps Verovio's `overflow="visible"` and may carry a transform, so score content can be
drawn beyond its own box. Every page that shows a score clips its container (`overflow: auto`, or
`overflow-x: auto`, which makes the other axis `auto` too): Score Viewer and Practice Player on
`#score`, Practice Coach on `.score-wrap`, Diff Viewer and Recognition Review on `.pane-body`, and
the Rehearsal Studio on `.studio-score`. Under
the MCP Apps default policy (no server declares `_meta.ui.csp`: `default-src 'none'`, `img-src 'self'
data:`, `connect-src 'none'`, no `font-src`) and the Studio host's policy, a fetch from CSS to another
origin would be blocked anyway; the allow-list does not rely on it.

