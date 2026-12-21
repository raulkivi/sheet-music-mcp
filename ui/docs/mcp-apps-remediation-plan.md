# MCP Apps pages remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Proposed. Index: [docs/remediation/README.md](../../docs/remediation/README.md).

## Scope

The seven host-rendered pages in `ui/apps/` (Score Viewer, Practice Player, Diff Viewer, ABC
Workbench, Practice Coach, Recognition Review, Setup Doctor) and the tool contracts they depend
on. Findings come from the 2026-12-20 audit. "Read" means both sides of a contract were read and
disagree; "run" means reproduced. The shared kit, build and test host are in the
[UI platform plan](ui-platform-remediation-plan.md); the Studio is in the
[Rehearsal Studio plan](rehearsal-studio-remediation-plan.md).

## Goals

- Every tool that opens a page gives that page what it needs to show the result.
- What the user accepts or sees in a page is what the model works with afterward.
- Pages behave the same in a real host as in the mock host.

## Phase 1: page shows nothing or the wrong thing (P0)

| ID | Page | Defect | Fix | First failing test |
|----|------|--------|-----|--------------------|
| APP-1 | Score Viewer | Draws only for inline `musicxml`. For `musicxml_path`, which render-mcp's instructions prefer, it shows a notice and no score; the Diff Viewer's "Open in Score Viewer" always ends there (`score-viewer/messages.ts:17-23`). Read. | Return a score reference in the render result and add an app-only tool that returns the score for it, as synth's `get_score_xml` does. | Playwright: a render call with a path shows page 1 of the score. |
| APP-2 | Recognition Review | After "try the other engine", Accept tells the model the new result was accepted, but the model still holds the first engine's score (`recognition-review/reviewer.ts:98-148`). Read. | Put the re-run's delivered score path, or a model-visible handle, in the accept message. | Vitest: the accept message after a re-run names the second result's score reference. |
| APP-3 | Practice Player | The playhead breaks on written repeats: second-pass IDs end in `-rend2`, are not in the SVG and map to page 1; bar labels are wrong afterward (`practice-player/playhead.ts:26-41`). Run. | Strip the `-rendN` suffix before lookup; derive bar labels from the measure ID. | Vitest with a real Verovio timemap of a repeated section: highlight and label are correct on the second pass. |
| APP-4 | Practice Coach | The fallback without WebAssembly calls `render_page_svg`, which pitch-mcp does not have; the mock host answers it (`practice-coach/main.ts:22`). Read. | Remove the fallback and show a clear notice, or add a page tool to pitch-mcp. | Playwright with a mock host that serves only pitch-mcp tools: the page shows the notice and no failed call. |
| APP-5 | Practice Coach, Diff Viewer | Tools are linked to pages that cannot read their results: `analyze_recording` has no session, the deprecated compare tools lack `summary`, `changes` or `diff_id`. Read. | Unlink those tools, or return the fields and teach the pages the shapes. | Contract test: for every tool with a UI link, the page accepts a real result of that tool. |

## Phase 2: state and contract errors (P1)

| ID | Page | Defect | Fix | First failing test |
|----|------|--------|-----|--------------------|
| APP-6 | Diff Viewer | `compare_scores` defaults to a summary, so the page opens without a change list and cannot fetch it. | Return the change list for the page, or let the page fetch it by `diff_id`. | Playwright: a default compare call shows the change list. |
| APP-7 | Practice Player | Play or pause during a mix re-render leaves the page and the audio out of step (`practice-player/player.ts:471-485`). Run. | Read the playing state after the new audio is attached, or route transport through the work queue. | Vitest: pause during the download leaves audio paused; play leaves it playing. |
| APP-8 | Practice Player | The count-in length is guessed from the first tempo mark anywhere in the file, unlike the server (`practice-player/tempo.ts:48-66`). Read, not run. | Use `count_in_seconds` from the synth result (synth plan, improvements). | Vitest: a score whose first mark is in bar 9 uses the server value. |
| APP-9 | Score Viewer | Ignores `measures` and `page` of the opening call; "Download PDF" differs from the file the tool wrote (`score-viewer/viewer.ts:163-172,235`). Read. | Read both arguments and pass `measures` on. | Playwright: `page=3` opens page 3; `measures=[5,8]` shows four bars. |
| APP-10 | ABC Workbench | Review is advisory: the conversion already ran, Reject only informs the model, Accept converts again; the diff uses the server's latest export, and Accept on an excerpt yields a standalone excerpt (`abc-workbench/workbench.ts:205-262`). Read. | Carry `abc_id` in the proposal and route Accept through `apply_abc_edit`. | Vitest: after a second export, the diff still uses the proposal's own original; Accept calls `apply_abc_edit`. |
| APP-11 | Practice Coach | Browser-microphone chunks queue without limit when a round trip takes longer than a chunk; Stop waits for the whole backlog (`practice-coach/coach.ts:445-470`). Read. | Cap the queue by merging or dropping chunks; do not drain on Stop. | Vitest with a slow bridge: queue length stays bounded and Stop resolves promptly. |

## Phase 3: robustness and usability (P2)

| ID | Page | Defect | Fix | First failing test |
|----|------|--------|-----|--------------------|
| APP-12 | Recognition Review | Shows page 1 only (documented). | Page through all source images and score pages. | Playwright: a three-page job shows a page selector with three pages. |
| APP-13 | Score Viewer | Arrow keys turn the page while a select has focus (`score-viewer/dom.ts:103-106`). Read. | Ignore the keys when the target is a form control. | Vitest: an arrow key on the part filter does not change the page. |
| APP-14 | Practice Player, Diff Viewer | The mixer can show a mix that was never rendered; a failing second result leaves stale content on screen (`practice-player/player.ts:455-494`). Read. | Snapshot the mix that was rendered; clear or mark stale content on a failed result. | Vitest: after a failed render the mixer shows the last rendered mix; a failed result clears the panes. |

## Improvements (P3)

- Reuse the rendered WAV for an unchanged mix; every mixer change writes a new file today.
- Notation without WebAssembly in the Practice Player, Diff Viewer and Recognition Review, once
  each server can serve page images.
- Reduce page size (about 8.6 MB of HTML per notation page), for example by loading the Verovio
  module once per host session if the host allows it.
- Setup Doctor: show the output root in use and the cleanup state (Core C3).

## Dependencies

- render-mcp: score reference in results (APP-1, APP-9).
- synth-mcp: `count_in_seconds` and tempo map (APP-8).
- pitch-mcp: session reference from `analyze_recording` (APP-5).
- UI platform: contract tests and a strict mock host (UIP-1, UIP-2), so these defects fail in CI.

## Done when

- Each item has a Vitest or Playwright test, as `ui/README.md` requires, before any manual host
  check.
- One manual pass in a real MCP Apps host covers the seven pages with path input.
- `ui/README.md` and the server `AGENTS.md` files list the changed tool contracts.
