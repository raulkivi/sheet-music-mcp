# UI platform remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Proposed. Index: [docs/remediation/README.md](../../docs/remediation/README.md).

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
