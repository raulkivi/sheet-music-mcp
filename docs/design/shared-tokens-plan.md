# Shared Kannel tokens plan

**Last changed:** 2026-12-04 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Implemented in PR #287, except T20 (republishing the Design canvas, a maintainer step after merge).

## Purpose

Make every UI page (the seven MCP Apps and the Rehearsal Studio) load one token stylesheet and one
chrome stylesheet, so color, type size, touch target, score paper and the tricolor cannot drift
between apps. Bring the design references (the `interactive/` MCP App mockups and the Copilot
Canvas) up to date with these rules and with the Coach redesign (COACH-01 to -18).

## Problem

- [tokens.css](tokens.css) is documentation only. No page loads it.
- Each app copies the tokens it needs into its own `style.css`:
  - Practice Player and Practice Coach redeclare `--kannel-*` blocks.
  - Score Viewer and Practice Coach redeclare `--kannel-flag-white` as `#101217` in dark (the
    tricolor's third band follows the theme). `tokens.css` keeps `#ffffff`.
  - ABC Workbench uses `--abc-add/del/warn` and `--mono`; Setup Doctor uses
    `--ok-*/--warn-*/--fail-*` through `light-dark()`. The values equal the Kannel status
    tokens under other names.
  - The Rehearsal Studio declares none and relies on inline fallbacks such as
    `var(--kannel-marker, #b7850f)`. Fallbacks are light values, so in dark mode the gold marker
    stays `#b7850f` instead of `#f2c14e` and the tricolor's third band stays white.
  - The Studio hard-codes the danger tone (`.tone-danger`, `.coach-* li[data-tone="danger"]`).
- Only Score Viewer and Practice Coach show the tricolor bar (design system §7 asks for every app).
- Several MCP Apps use 32 to 36 px controls; nothing reads `deviceCapabilities.touch` (§5).
- Font sizes 11, 13, 15 and 18 px are off the 12, 14, 16, 20, 24, 32 scale (§4).
- In dark mode the Studio draws scores on white paper; the Score Viewer draws them in the theme.
- Tests check `theme.ts` against `tokens.css`, not the stylesheets the pages ship.
- The design references are behind the code:
  - The 8 `interactive/*.dc.html` boards hard-code 7 to 27 hex colors each, use no `--kannel-*`
    token and show no tricolor. They were last changed on 2026-11-30, before the Coach redesign.
  - The Copilot Canvas (`studio.html`, `state.mjs`) loads `/design-tokens.css` but uses off-scale
    sizes (15 px brand name) and predates the Coach redesign (Library tab, two assistants,
    repeated action groups, cents-first summary).

## Target state

- `ui/packages/kit/src/tokens.css` is the single source of truth, exported as
  `@sheet-music-mcp/ui-kit/tokens.css`. `ui/packages/kit/src/chrome.css` holds the shared
  `.kannel-tricolor` rule, exported as `@sheet-music-mcp/ui-kit/chrome.css`.
- Every app entry imports `tokens.css`, then `chrome.css`, then its own `./style.css`. Vite
  inlines them into the single-file page, so no network request and no CSP change.
- App stylesheets use tokens without literal fallbacks, declare no `--kannel-*` property and set
  no literal color, font size or control target.
- Host colors still win: `applyTheme()` sets the host's `--color-*` values inline on `<html>`,
  which overrides the `:root` rules in `tokens.css`. `--kannel-*` follow `data-theme`.
- Every score is drawn on white paper with dark ink in both themes. Marks inside the paper use the
  light-theme values, so they keep their contrast on white.
- Controls are 40 px on touch hosts and at widths up to 480 px, 32 px otherwise.
- A guard test fails on any new local token copy, literal color, literal font size or missing
  import.
- The mockups and the Canvas follow the same rules and are checked by tests, so a design reference
  cannot fall behind the kit unnoticed.
- `PracticeCoach.dc.html` shows the standalone Coach as shipped; the Canvas shows the Studio Coach
  as shipped.

## Decisions

| # | Decision | Choice |
|---|---|---|
| D1 | Where the tokens live | In the kit (code owns it). Delete `docs/design/tokens.css`; docs link to the kit file. The Copilot Canvas server serves the kit file at the same `/design-tokens.css` URL. |
| D2 | Tricolor third band in dark | New token `--kannel-tricolor-white`: `#ffffff` light, `#101217` dark. `--kannel-flag-white` stays the flag reference (`#ffffff` in both). |
| D3 | Score paper | White paper everywhere, both themes, no edge: `--kannel-paper: #ffffff` and `--kannel-paper-ink: #15171c` in every block. The `.kannel-paper` scope in `tokens.css` sets `color-scheme: light`, `background: var(--kannel-paper)`, `color: var(--kannel-paper-ink)` and redeclares the light values of `--kannel-marker`, `--kannel-accent*`, `--kannel-tint` and the status tokens, so a gold playhead or a diff mark stays readable on white in dark mode. |
| D4 | Type scale | Tokens `--font-size-xs` 12, `-sm` 14, `-md` 16, `-lg` 20, `-xl` 24, `-2xl` 32 px. Off-scale sizes round toward body: 11 and 13 to 12, 15 to 14, 18 to 16. If the MCP Apps spec defines host font-size variables, use those names instead (checked in T1). |
| D5 | Touch targets | Token `--kannel-target-min`: 32 px; 40 px under `:root[data-touch="true"]` and `@media (max-width: 480px)`. The kit sets `data-touch` from `hostContext.deviceCapabilities.touch`. |
| D6 | Tricolor element | `<div class="kannel-tricolor" aria-hidden="true">` first in every app's body, styled only by `chrome.css`. Replaces `.tricolor` and the Studio's header gradient. |
| D7 | `theme.ts` `FALLBACK_VARIABLES` | Keep. `applyTheme()` resets every key on a theme change; `brand-tokens.test.ts` keeps it equal to the stylesheet. |
| D8 | Studio `--studio-*` aliases | Keep the names (domain vocabulary); declare them once in `:root` without fallbacks and delete the dark duplicate block. |
| D9 | Delivery | One branch and one PR (`feat/shared-tokens`), one commit per task. Guard tests can be red mid-branch; main only sees the green result. |
| D10 | Tokens in the mockups | The boards must open from disk and in the published Design canvas, so they cannot link the kit file. Each board embeds a copy in `<style id="kannel-tokens">`, written by `ui/scripts/sync-mockup-tokens.mjs` from the kit `tokens.css` and `chrome.css`. A test fails when a copy differs (same pattern as the embedded fixtures). |
| D11 | Fallbacks in the Canvas | Keep literal `var()` fallbacks: design system §8 item 5 requires them for prototype shells. A test checks each fallback equals the kit's light value, instead of rejecting fallbacks as the app guard does. |
| D12 | Which Coach changes go where | `PracticeCoach.dc.html`: only changes that landed in `ui/apps/practice-coach/` (COACH-06, -07, -11, -15, -18). The Canvas: all Studio-facing Coach decisions (COACH-01 to -18 and the 2026-12-04 decisions in [coach-after-take-review.md](coach-after-take-review.md)). |
| D13 | Republishing the Design canvas | A maintainer step after merge, with approval: the published canvas is the live copy of `interactive/`. |

## Deviations

As built, the implementation differs from the decisions above in these points:

- `--kannel-target-min` is declared once, in the light `:root` block, plus the touch and 480 px rules;
  the dark blocks inherit it (D5).
- `tokens.css` also declares the MCP Apps host names `--font-text-xs-size` to `--font-text-lg-size`
  at 12, 14, 16 and 20 px (D4).
- The mockups embed frame-scoped copies of the tokens under `[data-theme="light"]`,
  `[data-theme="dark"]` and `[data-touch="true"]`, all generated by the sync script (D10).
- The Copilot Canvas serves `/design-tokens.css` and `/design-chrome.css` from the kit and keeps
  literal fallbacks equal to the kit's light values (D1, D11).
- The Studio re-points its `--studio-*` aliases inside `.kannel-paper` (D3, D8).
- Finding-title links in the Studio Coach are allowlisted from the target-size check, because a tap on
  the row picks the finding (D5).

## Tasks

Tasks that edit the same stylesheets run in order (T5 to T11); setup6 runs one task at a time.
The design-reference tasks (T13 to T18) start after T1 and run beside T2 to T11; T15 and T17 copy
the Coach as shipped, so they start after the Coach code is final on `main`.

| Task | What | Complexity | Model |
|---|---|---|---|
| T1 | Kit `tokens.css` (moved, new tokens, `.kannel-paper`) and `chrome.css` | medium | Sonnet |
| T2 | Kit `device.ts`: `data-touch` from host context | low | setup6 |
| T3 | Guard tests and token-aware contrast helper | medium | Sonnet |
| T4 | Wire every app: imports and `applyDeviceCapabilities()` | low | Haiku |
| T5 | Player, Coach, Score Viewer: drop local token blocks | low | setup6 |
| T6 | ABC Workbench, Setup Doctor: local aliases to Kannel tokens | low | setup6 |
| T7 | Rehearsal Studio: aliases, danger tone, dark-mode fix | medium | Sonnet |
| T8 | Tricolor on every app | low | Haiku |
| T9 | Score paper in every score-drawing app | medium | Sonnet |
| T10 | Touch targets | medium | Sonnet |
| T11 | Type scale | medium | Sonnet |
| T12 | Copilot Canvas serves the kit tokens | low | Haiku |
| T13 | Mockup token sync script and test | low | setup6 |
| T14 | Mockups: tokens, tricolor, paper, targets, type scale | medium | Sonnet |
| T15 | `PracticeCoach.dc.html` and its fixture: shipped Coach changes | medium | Sonnet |
| T16 | Canvas: new rules and fallback test | medium | Sonnet |
| T17 | Canvas: Coach redesign | high | Opus |
| T18 | Browser check of mockups and Canvas | low | Sonnet |
| T19 | Docs | low | Haiku |
| T20 | Republish the Design canvas (after merge, with approval) | low | maintainer |

### T1: Kit tokens and chrome

Test first: point `brand-tokens.test.ts` and `studio-danger.test.ts` at
`ui/packages/kit/src/tokens.css`; add coverage cases for every new token in both themes; replace
the "staff lines on page" pair with `--kannel-paper-ink` on `--kannel-paper`; add marker, accent
and status pairs inside `.kannel-paper` on `--kannel-paper` (3:1 marks, 4.5:1 text). Then:

- `git mv docs/design/tokens.css ui/packages/kit/src/tokens.css`; update its header comment.
- Add to all three blocks: `--kannel-tricolor-white`, `--kannel-paper`, `--kannel-paper-ink`,
  `--font-size-*`, `--kannel-target-min`.
- Add the `.kannel-paper` scope, the `:root[data-touch="true"]` rule and the 480 px media rule.
- New `chrome.css`: `.kannel-tricolor { height: 3px; background: linear-gradient(var(--kannel-flag-blue) 0 33.33%, var(--kannel-flag-black) 33.33% 66.66%, var(--kannel-tricolor-white) 66.66% 100%); }`.
- Add both files to the kit `exports`; update the path in the `theme.ts` comment.
- Check the `@modelcontextprotocol/ext-apps` style variable list for font-size names (D4).

### T2: Kit device capabilities (setup6)

Exact spec for the brief: new `ui/packages/kit/src/device.ts`, exported as
`@sheet-music-mcp/ui-kit/device`:

```ts
export interface DeviceInput { deviceCapabilities?: { touch?: boolean } }
export function applyDeviceCapabilities(target: { dataset: Record<string, string | undefined> }, input: DeviceInput): void
```

Sets `target.dataset.touch` to `"true"` when `touch` is `true`, otherwise deletes it.
Hidden acceptance test: `device.test.ts` (true, false, missing, true then false).

### T3: Guard tests and contrast helper

New `ui/test/theme/shared-tokens.test.ts`:

1. Each app in `apps.config.mjs` has an entry (`main.ts`, or `mount.ts` for the Studio) that imports
   `@sheet-music-mcp/ui-kit/tokens.css`, then `chrome.css`, then `./style.css`.
2. No `apps/*/style.css` declares a `--kannel-*` property or the retired aliases `--abc-*`,
   `--ok-*`, `--warn-*`, `--fail-*`, `--mono`.
3. No `apps/*/style.css` contains `var(--kannel-…, <fallback>)` or `light-dark(`.
4. No hex color literal in `apps/*/style.css`. Selectors such as `#abc-text` are not colors.
5. No `font-size` in `apps/*/style.css` other than `var(--font-size-*)` or `inherit`.
6. No `apps/*/style.css` declares `.tricolor` or a tricolor gradient.
7. Each app's `index.html` has `class="kannel-tricolor"` as the first element in `body`.

Also: `css-vars.ts` gains `tokenVariables(theme)`, the `tokens.css` declarations for `:root` or
`:root[data-theme="dark"]`. `theme-contrast.test.ts` resolves `var()` against
`{ ...tokenVariables(theme), ...themeVariables(hostSet) }`, drops its tricolor filter (line 98)
and checks score ink on paper.

### T4: Wire every app

In the 8 entry files, import `@sheet-music-mcp/ui-kit/tokens.css` and `chrome.css` before
`./style.css`. In each `dom.ts`, call `applyDeviceCapabilities(documentElement, context)` next to
`applyTheme()`. Guard case 1 passes.

### T5: Player, Coach and Score Viewer (setup6)

Exact spec for the brief: in `practice-player/style.css`, `practice-coach/style.css` and
`score-viewer/style.css`, delete every `--kannel-*` declaration and any `:root` or
`:root[data-theme="dark"]` rule left empty; update each header comment (tokens come from the kit).
Leave the tricolor rule to T8.
Hidden acceptance tests: guard cases 2 to 4, `theme-contrast.test.ts`, `brand-tokens.test.ts`,
`practice-player/e2e/u4-themes-sizes-keyboard.spec.ts`.

### T6: ABC Workbench and Setup Doctor (setup6)

Replace and delete the local declarations:

| Old | New |
|---|---|
| `--abc-add` | `--kannel-success-text` |
| `--abc-del` | `--kannel-danger-text` |
| `--abc-warn` | `--kannel-warning-text` |
| `--mono` | `--font-mono` |
| `--ok-bg` / `--ok-fg` | `--kannel-success-tint` / `--kannel-success-text` |
| `--warn-bg` / `--warn-fg` | `--kannel-warning-tint` / `--kannel-warning-text` |
| `--fail-bg` / `--fail-fg` | `--kannel-danger-tint` / `--kannel-danger-text` |

Hidden acceptance tests: guard cases 2 to 4, the Vitest suite,
`abc-workbench/e2e/themes-and-sizes.spec.ts` and the Setup Doctor e2e specs.

### T7: Rehearsal Studio

Test first: a Playwright spec at 1280 px in the Claude dark host set asserting the computed
`--kannel-marker` on `<html>` is `#f2c14e` and `.tone-danger` uses `#f09a94` on `#3a1c1a`; the
light set asserts the light values. Then in `rehearsal-studio/style.css`:

- One `:root` block: `--studio-accent: var(--kannel-accent);` and so on, no fallbacks; delete the
  `:root[data-theme="dark"]` alias block.
- Drop the literal fallback from every direct `var(--kannel-*, …)`, `var(--color-*, …)` and
  `var(--border-radius-md, …)`.
- `.tone-danger`: `background: var(--kannel-danger-tint); color: var(--studio-danger);`; delete the
  dark override. `li[data-tone="danger"]`: `border-inline-start-color: var(--studio-danger)`.
- Update `studio-danger.test.ts`: `--studio-danger` is `var(--kannel-danger-text)`.

### T8: Tricolor on every app

Test first: rename the class in `score-viewer/e2e/t41-kannel-chrome.spec.ts` to
`.kannel-tricolor` and run its two tricolor cases for all 8 pages. Then add the element (D6) to
every `index.html` (the Studio adds it above its header), delete `.tricolor` from Coach and Score
Viewer and the header gradient from the Studio. Guard cases 6 and 7 pass.

### T9: Score paper

Score containers: Score Viewer `#score`, Practice Player score panel, Practice Coach score stage,
Recognition Review recognized-score pane, Diff Viewer panes, Studio `.studio-score` and
`.compare-pane`. Test first: an e2e case per app in the dark host set asserting the container's
computed background is `rgb(255, 255, 255)`, its color is `rgb(21, 23, 28)`, and (Player and
Coach) the playhead or current-note mark uses `#b7850f`. Then add `class="kannel-paper"` to each
container and delete its local background, color and the Studio's literal `#ffffff` and
`#15171c`. Score Viewer's `#score svg.definition-scale` color becomes `var(--kannel-paper-ink)`.

### T10: Touch targets

Test first: an e2e case per app at 390 px, and at 1280 px with a mock host that sends
`deviceCapabilities.touch: true`, asserting every visible control is at least 40 x 40 px; at
1280 px without touch, 32 px. Add a `touch` option to the mock host if it has none. Then replace
the control `min-height` and `min-width` values (32, 36 px; Studio 40 px) with
`var(--kannel-target-min)`. Non-control sizes (panels, chart heights) stay literal.

### T11: Type scale

Replace every `font-size` per D4: 11, 12, 13 px to `--font-size-xs`; 14, 15 px to `-sm`; 16, 18 px
to `-md`; 20 to `-lg`; 24 to `-xl`; 32 to `-2xl`. Guard case 5 passes. Run the Coach layout
specs (COACH-12 to -15, height budget) and the Studio tab-bar spec; the rounding is toward body to
keep them in budget.

### T12: Copilot Canvas

Test first: `design-system.test.mjs` expects `server.mjs` to read
`ui/packages/kit/src/tokens.css`. Then change `DESIGN_TOKENS_URL` in `server.mjs`. The served URL
`/design-tokens.css` stays.

### T13: Mockup token sync (setup6)

Exact spec for the brief: new `ui/scripts/sync-mockup-tokens.mjs`. For each
`docs/design/interactive/*.dc.html`, replace the contents of `<style id="kannel-tokens">` with the
kit `tokens.css` followed by `chrome.css`; insert the element as the first child of `<head>` when
absent. `--check` writes nothing and exits 1 listing the boards whose copy differs. Add
`"sync:mockups": "node scripts/sync-mockup-tokens.mjs"` to `ui/package.json`.
Hidden acceptance test: `ui/test/design/mockup-tokens.test.ts` (inserts, replaces, idempotent,
`--check` exit codes, on temporary copies of two boards).

### T14: Mockups follow the rules

Test first: extend `mockup-tokens.test.ts` over the real boards: the embedded copy equals the kit
files; outside `#kannel-tokens` and the `#fixture` block there is no hex color and no `font-size`
other than `var(--font-size-*)`; each board's app frame starts with `class="kannel-tricolor"`;
every staff drawing sits inside `class="kannel-paper"`. Then run `npm run sync:mockups` and
convert each board:

- Hex colors to tokens (`#0072ce` to `--kannel-accent`, `#15171c` to `--color-text-primary`, the
  status pairs to `--kannel-success/warning/danger-*`, and so on). A color with no token is a
  finding: report it instead of adding a token.
- Tricolor element at the top of each app frame (D6); score drawings in `.kannel-paper` (D3).
- Phone artboards (360 px) set `data-touch="true"` on their frame so controls show at 40 px (D5).
- Font sizes per D4.
- `Main.dc.html` follows the same rules.

### T15: Practice Coach mockup (shipped Coach changes)

Source: the diffs of COACH-06, -07, -11, -15 and -18 in `ui/apps/practice-coach/` (`git log --
ui/apps/practice-coach`), not the Studio overrides. Update `PracticeCoach.dc.html`:

- Report leads with the share of notes on pitch; cents appear only per bar and per finding, each
  labeled (COACH-01, -15).
- Heat chips show the bar label and the result as two parts (COACH-06).
- Findings are marked on the score and the active part is emphasized (COACH-07).
- No "Ask Claude for tips" entry when the host offers no assistant (COACH-11).
- View-model wording, nearest pitch, labeled speed and the note-based histogram (COACH-18).

Update `fixtures/practice-coach.json` to the current `structuredContent` shape from pitch-mcp
and copy it into the board's `#fixture` block. Test first: a fixture test asserting the board's
`#fixture` block equals the fixture file and the fixture validates against the pitch-mcp output
schema.

### T16: Canvas follows the rules

Test first in `design-system.test.mjs`: every `var(--kannel-*|--color-*, <fallback>)` fallback
equals the kit's light value (D11); no `font-size` other than `var(--font-size-*, <px>)`; the page
has one `.kannel-tricolor`; score panes use `.kannel-paper`; controls use
`var(--kannel-target-min, 32px)` and the phone frame sets `data-touch`. Then update `studio.html`
(brand name 15 px to `--font-size-sm`, 13 px to `-xs`, 18 px to `-md`, header gradient to the
shared tricolor).

### T17: Canvas Coach redesign

Bring the Canvas Coach to the shipped Studio Coach, from
[coach-after-take-review.md](coach-after-take-review.md) and the Studio's e2e specs (COACH-03,
-07, -08/09, -12 to -14, -17, T12). Test first in `state.test.mjs` for reducer behavior and
`design-system.test.mjs` for markup:

- Tab bar without a Library tab; one "Add scores" button (COACH-17).
- One part picker (COACH-10); Kratt is the only assistant, opened from the header or a finding
  row with a prefilled question (COACH-11, T12).
- Summary order: coverage ("graded N of M bars", stopped early, bars not reached), share on
  pitch, "Where to work", bars, notes by result (COACH-01, -03, -12 to -14).
- One Loop, Slow and Ask Kratt set per finding; the main button is the next step; exactly one
  filled button per state (COACH-08, -09).
- Tempo label "65 % of quarter = 90"; tentative findings below the evidence minimum; "possibly
  wrong note" at 50 cents or more; library name as title with the printed title as subtitle only
  when it differs (decisions 1 to 6).
- Singer wording in the status line and banners (COACH-16); number formats per COACH-15.

Reuse the wording from `rehearsal-studio/coachView.ts` verbatim; the Canvas must not invent copy.

### T18: Browser check

Open every board and the Canvas (`node server.mjs`) in Playwright, light and dark: desktop
1280 px, 1024 x 768 and 390 px. Check design system §10 "Prototype validation" items 1 to 7, the
tricolor, the white paper in dark, 40 px targets on the phone frames and no console errors. Save
screenshots under the session scratchpad, not the repo; report findings, fix them in T14 to T17.

### T19: Docs

- `design-system.md`: file table and every `tokens.css` link to the kit path; §3.1 adds the paper
  and tricolor tokens; §3.2 states the paper rule; §4 lists the size tokens; §5 the target token
  and `data-touch`; §7 the shared tricolor; §8 step 3 says every page loads the kit stylesheets
  and the mockups embed a synced copy; §11 notes the Coach board shows the shipped Coach; §12
  records D1 to D6 and D10 to D13.
- `interactive/README.md`: the embedded token block, `npm run sync:mockups`, and that the board
  copy must not be edited by hand.
- `ui/README.md`: new paths; kit row lists `tokens.css`, `chrome.css` and `device.ts`; spec table
  adds the new e2e cases and the mockup test.

### T20: Republish the Design canvas (maintainer, after merge)

With approval, republish `docs/design/interactive/` to the published Design canvas, then open the
live copy and spot-check the Coach board and one other board in both themes.

## Validation

From `ui/`: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e`; from
`.github/extensions/kannel-rehearsal-studio/`: `node --test`; from `ui/`:
`npm run sync:mockups -- --check`. Page size grows by about 4 KB per page, far below the 13 MB
budget in `perf-budget.json`. T18's browser check covers the design references.
