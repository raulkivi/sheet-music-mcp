# Rehearsal Studio remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Proposed. Index: [docs/remediation/README.md](../../docs/remediation/README.md).
Design background: [rehearsal-studio-implementation-plan.md](../../docs/design/rehearsal-studio-implementation-plan.md)
and [rehearsal-studio-ux-plan.md](../../docs/design/rehearsal-studio-ux-plan.md).

## Scope

The packaged Rehearsal Studio page (`ui/apps/rehearsal-studio`) as shipped. The root `README.md`
already states that the production entry uses `UnavailableStudioHost`; this plan covers what that
means for users and what must change before the Studio can be called working.

## Current state

- Each of the six wheels ships an 8.9 MB `rehearsal-studio.html` and lists it as a resource. No
  tool links to it.
- A host that opens it shows "Studio is not connected. Open Setup for details." with every
  workflow disabled.
- The score library and import, the versioned reference store, cross-server calls, read and
  deliver, and the assistant exist only in `FakeStudioHost` and the Playwright studio host.
- The resource declares no permissions, while the mock host grants microphone and clipboard.
- `StudioHost.ts` names a VS Code extension as an implementer; it is not in this repository.
- `UnavailableStudioHost` rejects, while the interface says methods settle with an outcome.

## Decision needed first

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
| STU-1 | P1 | A disabled page ships in six wheels and appears in resource lists. | Per the decision: remove it from `copy-assets` and `rehearsal_studio_resource()`, or keep it behind an explicit build flag. | Packaging test: the wheel holds no Studio page unless the flag is set. |
| STU-2 | P1 | `UnavailableStudioHost` rejects against the interface contract. | Return the documented unavailable outcome from every method. | Vitest: each method resolves with the unavailable outcome. |
| STU-3 | P1 | The resource declares no permissions. | Declare microphone and clipboard-write to match what the workflows need; make the mock host grant only what is declared. | Playwright: with only declared permissions, capture and copy work in the test host. |
| STU-4 | P2 | Workflows are validated only against fixtures, so nothing proves they work with real tool results. | Drive the Playwright studio host from the same contract fixtures as the pages (UI platform UIP-2). | A changed presenter shape fails a Studio workflow test. |
| STU-5 | P2 | The Studio inherits the defects of the pages it embeds. | Finish the P0 and P1 items of the MCP Apps plan before any production host. | The Studio e2e suite includes the path-input, repeat and re-run cases. |
| STU-6 | P2 | The production host has no specification: transport, identity of the six servers, where the library and reference store live, how the assistant is reached. | Write the host specification as an architecture document before code, with the `StudioHost` interface as the contract. | Not a code item. Reviewed and merged document. |

Host design proposal for STU-6: [rehearsal-studio-host-design.md](rehearsal-studio-host-design.md).

## Dependencies

- MCP Apps plan phases 1 and 2.
- UI platform UIP-1, UIP-2 and UIP-8.
- Core C3 (cleanup): the Studio library needs a defined, cleaned storage location.

## Done when

- The decision is recorded in the root `README.md` and `ui/README.md`.
- Either no wheel ships a disabled page, or the shipped page performs at least one complete
  workflow in a real host and that run is recorded as release evidence.
