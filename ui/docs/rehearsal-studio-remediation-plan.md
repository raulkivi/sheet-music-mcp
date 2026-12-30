# Rehearsal Studio remediation plan

**Last changed:** 2026-12-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** In progress: STU-1 and STU-2 done (2026-12-21); STU-6 host design approved, and its phase 1
(host core: server launch and discovery, `ui/packages/studio-host`) and phase 2 (the loopback page
server, `HttpStudioHost`, the session token and the Host and Origin checks) and phase 3 (View and
PDF export through the host: tool allow-list, reference store, upload, read and download) and
phase 4 (Practice and the Coach through the host, browser microphone only) and phase 5 (import
from scans, Edit and Compare), with the follow-ups (starting pitches, compressed `.mxl` uploads,
the library), done (2026-12-21). Phase 6 (the assistant) has not started.
Phase 7 (release) is in progress: the start command, the user guide
([run-rehearsal-studio.md](run-rehearsal-studio.md)) and the `studio-host` release-evidence suite
are done; the recorded run that closes STU-6 waits on the owner. STU-3 is done for the page the local host serves; the mock host part remains. STU-4
is in part done through the local host. Index: [docs/remediation/README.md](../../docs/remediation/README.md).
Design background: [rehearsal-studio-implementation-plan.md](../../docs/design/rehearsal-studio-implementation-plan.md)
and [rehearsal-studio-ux-plan.md](../../docs/design/rehearsal-studio-ux-plan.md).

## Scope

The packaged Rehearsal Studio page (`ui/apps/rehearsal-studio`) as shipped. The root `README.md`
already states that the production entry uses `UnavailableStudioHost`; this plan covers what that
means for users and what must change before the Studio can be called working.

## Current state

- Before STU-1, each of the six wheels shipped an 8.9 MB `rehearsal-studio.html` and listed it as
  a resource. No tool linked to it. Since STU-1 the page is built and tested in `ui/` only, and no
  server registers it.
- A host that opens it shows "Studio is not connected. Open Setup for details." with every
  workflow disabled.
- The score library and import, the versioned reference store, cross-server calls, read and
  deliver, and the assistant exist in `FakeStudioHost` and the Playwright studio host. The local
  Studio host (phases 3 and 4) carries score upload, a versioned reference store for one run, read,
  download, the View and PDF export calls to render-mcp, Practice audio from synth-mcp and the
  Coach on pitch-mcp with the browser microphone; phase 5 adds recognition, edit and compare. A
  library keeps scores between runs (scores only, in the per-user application data folder, at most
  2 GiB; the page lists, opens and deletes them). The assistant is not carried yet. The server microphone is not carried, by the owner's decision
  (below).
- The resource declares no permissions, while the mock host grants microphone and clipboard. The
  local Studio host (phase 2) serves the page with a `Permissions-Policy` that allows the
  microphone and clipboard writes for its own origin only.
- `StudioHost.ts` names a VS Code extension as an implementer; it is not in this repository.
- Before STU-2, `UnavailableStudioHost` rejected, while the interface says methods settle with an
  outcome; it now returns the unavailable outcomes.

## Decision needed first

Decided 2026-12-21: A now (STU-1 done) and C as the local Studio host
([design](rehearsal-studio-host-design.md)).

| Option | Meaning | Cost |
|--------|---------|------|
| A. Stop shipping until a host exists | Remove the page from the wheels and the resource lists; keep building and testing it in `ui/`. | Small. Saves about 53 MB across six wheels. |
| B. Single-server Studio | Each server's Studio exposes only the workflows that server can do alone, through the normal `HostBridge`. | Medium. No cross-server flow, but a real page. |
| C. Cross-server production host | Build the host that orchestrates all six servers (the Phase 2 web application or an extension). | Large. The intended product. |

Recommendation: A now, C as the planned Phase 2 work. B adds a second behavior to maintain and
does not serve the main use (photo to practice track needs three servers).

## Items

| ID | Priority | Defect | Fix | First failing test |
|----|----------|--------|-----|--------------------|
| STU-1 (done) | P1 | A disabled page ships in six wheels and appears in resource lists. | Per the decision: remove it from `copy-assets` and `rehearsal_studio_resource()`, or keep it behind an explicit build flag. | Packaging test: the wheel holds no Studio page unless the flag is set. |
| STU-2 (done) | P1 | `UnavailableStudioHost` rejects against the interface contract. | Return the documented unavailable outcome from every method. | Vitest: each method resolves with the unavailable outcome. |
| STU-3 (part done) | P1 | The resource declares no permissions. Done for the local host's page (`Permissions-Policy`, `ui/packages/studio-host/src/http/responseHeaders.ts`); the mock host still grants both without a declaration. | Declare microphone and clipboard-write to match what the workflows need; make the mock host grant only what is declared. | Playwright: with only declared permissions, capture and copy work in the test host. |
| STU-4 (part done) | P2 | Workflows are validated only against fixtures, so nothing proves they work with real tool results. Done for View, PDF export, Practice and the Coach through the local host: render-mcp's recorded `render_page_svg` result replays through the host (`ui/packages/studio-host/src/host.test.ts`), and browser tests run View and PDF export against the real render-mcp and Practice and a Coach take against the real synth-mcp and pitch-mcp (`ui/apps/rehearsal-studio/e2e/local-host.spec.ts`, each skipped without its environment). The Playwright studio host still uses its own fixtures. | Drive the Playwright studio host from the same contract fixtures as the pages (UI platform UIP-2). | A changed presenter shape fails a Studio workflow test. |
| STU-5 (part done) | P2 | The Studio inherits the defects of the pages it embeds. Done for the local host (design phases 4 and 5): Practice, the Coach, Import through recognition, Edit and Compare run through it, and `ui/apps/rehearsal-studio/e2e/local-host.spec.ts` covers path-free import, repeat and re-run, cancel, an ABC edit and a comparison with no path on the wire. Open: the MCP Apps plan items this row depends on are tracked there, not checked here. | Finish the P0 and P1 items of the MCP Apps plan before any production host. | The Studio e2e suite includes the path-input, repeat and re-run cases. |
| STU-6 (part done) | P2 | The production host has no specification: transport, identity of the six servers, where the library and reference store live, how the assistant is reached. | Write the host specification as an architecture document before code, with the `StudioHost` interface as the contract. Then build it (design phases 1 to 7). Done: the design, phases 1 to 5, and in phase 7 the start command, the user guide and the release-evidence suite `studio-host`. Open: the owner's recorded run of one complete workflow in the real host. | `release-evidence check --suite studio-host` is blocked while no run is recorded (`tools/release-evidence/tests/test_cli.py` "TestStudioHost"). |

Host design for STU-6 (approved, option C): [rehearsal-studio-host-design.md](rehearsal-studio-host-design.md).
Phases 1 to 5 of its delivery plan are done; phase 7 is in progress (the recorded run waits on the
owner); phase 6 remains.

## Owner decisions after the design (2026-12-21)

- Coach microphone: browser microphone only. The server-microphone fallback is dropped; when the
  browser refuses the microphone, the page explains how to allow it, and the host keeps refusing
  any other source (`FEATURE_UNAVAILABLE`).
- Distribution of the first release: checkout only. No npm package and no publishing workflow;
  the release is gated by the owner running `release-evidence check --suite studio-host`.
- Library: scores only (uploaded, recognized and edited, with versions, label and provenance), in
  the per-user application data folder (`sheet-music-studio/library`), private to the user, at
  most 2 GiB; when full, new scores are refused and the page offers delete. `--library DIR` moves
  it and `--no-library` turns it off. Audio, PDFs, images and previews are never kept. One Studio
  at a time holds the library through a lock file; a second Studio over the same folder runs
  without a library and says so on the console and the page. Built; see the design's section 5,
  "The Studio library".

## Dependencies

- MCP Apps plan phases 1 and 2.
- UI platform UIP-1, UIP-2 and UIP-8.
- Core C3 (cleanup): server output folders need a defined, cleaned storage location. The Studio
  library has its own folder, which is never cleaned automatically.

## Done when

- The decision is recorded in the root `README.md` and `ui/README.md`.
- Either no wheel ships a disabled page, or the shipped page performs at least one complete
  workflow in a real host and that run is recorded as release evidence.

State of "Done when" (2026-12-21): the decision is recorded in both READMEs, and no wheel ships the
page (STU-1). For the local Studio host, the complete workflow is written down as the `studio-host`
checklist (rows SH1 to SH8) and the checker blocks it until the owner records a run; no run is
recorded yet.
