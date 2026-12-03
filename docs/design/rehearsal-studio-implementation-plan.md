# Kannel Rehearsal Studio implementation plan

**Last changed:** 2026-12-03 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Purpose

Turn the Phase 2 mock-up in
`.github/extensions/kannel-rehearsal-studio/` into a real MCP Apps experience without
duplicating the existing Score Viewer, Practice Player, Practice Coach, Recognition Review,
ABC Workbench, Diff Viewer or Setup Doctor.

The mock-up demonstrates product flow and visual intent. Its local state reducer simulates
imports, recognition, coaching, editing, comparison, export and assistant actions. None of
those simulated actions is an implemented backend integration.

Visual intent is an acceptance criterion, not background: the production shell must be checked
side by side against the mock-up (Task 11). Tasks 1-10 verified behavior and accessibility only;
none compared the rendered page with the mock-up.

## Implementation status

Status is assessed against the repository on 2026-11-30.

| Area | Status | Evidence and consequence |
|---|---|---|
| Six independent MCP servers | Implemented | Reuse their tool and reference contracts through adapters. Do not introduce a seventh aggregate MCP server. |
| Seven focused MCP Apps plus Studio shell | Implemented | Reuse tested controllers, models and UI modules where their package boundaries permit it; the shell is an additional page, not a seventh server. |
| Phase 2 visual mock-up | Implemented prototype | The Copilot extension demonstrates navigation, responsive layout and a local reducer. Its actions are simulated. |
| Cross-server Studio host | Not started | Required for capability discovery, invocation, progress and reference hand-off. The production app intentionally remains degraded behind `UnavailableStudioHost` until this separate host exists. |
| Production Studio shell and typed state | Implemented behind StudioHost | `ui/apps/rehearsal-studio/` owns the responsive shell, accessible boundaries, strict runtime validation, safe preference migration and explicit persistence outcomes. Its production entry remains explicitly degraded because the cross-server host is unfinished. |
| Visual fidelity to the mock-up | Partial | Tasks 2 and 9 had behavior and accessibility acceptance only, so the first side-by-side review (2026-12-01) found the shell, library, heading and Kratt panel far from the mock-up. Those four areas were restyled on 2026-12-01; the remaining differences are tracked in Task 11. |
| Tasks 1-10 below | Implemented; release blocked | Tasks 1-2 are merged in #240 and #241. Tasks 3-9 are implemented and validated behind `StudioHost`; Task 10 is complete. The Studio is not release-ready until a separate production cross-server host replaces `UnavailableStudioHost`; the fixture host is evidence only. |

## Critical assessment

The plan correctly treats the Studio as a composition problem and protects the independently
deployable servers. Six changes are required before implementation begins:

| Finding | Risk or conflict | Resolution in this plan |
|---|---|---|
| The term “reuse” can be read as directly embedding existing app pages. | Nested iframes would fragment state, navigation, accessibility and host messaging. | Reuse controllers, pure models and view primitives. Build one Studio shell; adapters translate between `StudioHost` and existing domain models. |
| A configured server is not the same as a ready workflow capability. | A healthy process may lack a binary, resource or permission required by one action. | Model discovery, health and action-level capabilities separately. Disable only the affected action with an explicit reason. |
| The original dependency order allowed audio export to proceed without the synthesis workflow. | Export coordination can be built, but audio delivery still depends on the synth contract and job model. | Complete the format coordinator in Task 3; complete the synth adapter and audio acceptance in Task 5. |
| Accessibility and host-specific behavior were scheduled near the end. | Late accessibility work can require redesign of navigation and dialogs. | Establish keyboard, focus and live-region contracts in Task 2; Task 9 verifies and closes gaps on stable selectors. |
| A local mock state does not define persistence ownership. | Playhead, permission, upload, cancellation and generated URLs could be persisted accidentally. | The extension owns versioned persisted preferences and opaque references. Domain jobs and browser resources remain transient. |
| Assistant proposals could be mistaken for direct assistant tool authority. | This can apply stale or unauthorized changes without a verifiable host result. | Kratt proposes only. The coordinator validates context and capabilities; the user confirms; `StudioHost` executes and returns a result. |

## Current capability review

The six MCP servers are independently deployable. The Studio therefore needs a host-level
composition layer rather than a single server that assumes every tool is available.

| Studio workflow | Existing UI and server capability | Reuse decision |
|---|---|---|
| Library | No cross-server score library in the current UI kit | Add a Studio-owned library model and host persistence |
| View and render | Score Viewer and render-mcp, including PDF delivery and server-rendered fallback | Reuse renderer, paging and part-filter contracts |
| Practice | Practice Player and synth-mcp, including part mixes, tempo, count-in and looping | Reuse player controller and audio ports |
| Coach | Practice Coach and pitch-mcp, including microphone capture, pitch polling and take reports | Reuse coach controller and browser/server capture ports |
| Import and review | Recognition Review and omr-mcp, including preview, warnings and engine re-run | Reuse issue and advice view models |
| Edit | ABC Workbench and musicxml-abc-mcp, including selectable hunks and live ABC validation | Reuse hunk and validation state machines |
| Compare | Diff Viewer and comparer-mcp, including score-linked changes, filters and export | Reuse change model and two-pane selection behavior |
| Export | Score Viewer and domain-specific export tools in the existing servers | Add one Studio export coordinator over the existing references |
| Setup | Setup Doctor and the shared `health_check` wiring | Aggregate one result per configured server |
| Kratt assistant | The mock-up contains scripted conversation and suggestions only | Add a typed assistant-to-action protocol |

## MCP server tool decisions

Do not add a Studio aggregate tool or duplicate cross-server workflows inside an MCP server.
Most Studio behavior belongs to the host, including library navigation, score-version
selection, workflow composition, assistant confirmation and export coordination.

| Surface | Current evidence | Decision |
|---|---|---|
| `health_check` and capability discovery | The six servers already expose health and/or capability tools used by focused apps. | Reuse; do not add a seventh setup tool. Task 1 standardizes their Studio projections. |
| Score input and delivery | Shared `references.load_score()` and `references.deliver_score()` conventions are already used across servers. | Reuse. Add a Studio reference envelope in the host, not new per-server file-path tools. |
| OMR progress | OMR emits elapsed-time MCP progress notifications for blocking recognition. | Required server change: recognition must expose a durable job identity, status and cancellation that can stop or reject the underlying work, not only hide the request in the UI. |
| Pitch sessions | Pitch already owns session, start/poll/stop workflows. | Reuse. Do not add a second Studio coaching session model to pitch-mcp. |
| Render, synthesis and comparison | Existing focused tools already return useful artifacts and structured results. | Keep request/response contracts unless Task 1 proves that a long operation cannot be canceled at the host boundary or an output lacks a reusable opaque reference. |
| Assistant actions | No server owns a Kratt action contract. | Host-only. The assistant proposes typed actions; it never gains a generic server or shell command tool. |

Add a server tool only when the host cannot provide the required behavior without inventing a
success result, leaking a path or leaving server-side work running after cancellation. Any
required change must be backward compatible, use the shared error envelope, keep generated
artifacts on the shared delivery path and be covered by a failing contract test before
implementation.

## Primary use cases

Actors and use cases are shown with Mermaid because the Studio is a host-level product rather
than a single server workflow.

```mermaid
flowchart LR
  singer([Choir singer])
  kratt([Kratt assistant])

  library([Build or choose score library])
  import([Import sheet music])
  review([Review recognition warnings])
  view([View and navigate score])
  practice([Practice with mix and loop])
  coach([Record and analyze a take])
  edit([Propose and validate edits])
  compare([Compare score editions])
  export([Export selected artifacts])
  setup([Check Studio setup])

  singer --> library
  singer --> import
  singer --> view
  singer --> practice
  singer --> coach
  singer --> edit
  singer --> compare
  singer --> export
  singer --> setup

  import -. includes .-> review
  review -. produces accepted version .-> library
  library --> view
  view -. selected part and bar .-> practice
  practice -. take and loop context .-> coach
  edit -. creates new version .-> compare
  compare -. supplies evidence .-> kratt
  coach -. supplies evidence .-> kratt
  kratt -. proposes confirmed action .-> practice
```

```mermaid
flowchart TB
  user([Singer])
  maintainer([Maintainer])
  host([MCP host])
  studio([Studio coordinator])

  select([Select active score and version])
  render([Render score])
  synth([Generate or play practice audio])
  analyze([Analyze pitch and position])
  recognize([Recognize sheet-music image])
  convert([Revise MusicXML through ABC])
  diff([Compare two editions])
  propose([Propose evidence-backed action])
  confirm([Preview and confirm change])
  deliver([Deliver opaque artifact reference])
  recover([Diagnose and recover capability])

  user --> select
  select --> render
  select --> synth
  select --> analyze
  user --> recognize
  user --> convert
  user --> diff

  recognize --> studio
  render --> studio
  synth --> studio
  analyze --> studio
  convert --> studio
  diff --> studio
  studio --> propose
  propose --> confirm
  confirm --> host
  host --> deliver

  maintainer --> recover
  recover --> host
  studio -. publishes capability result .-> recover
```

## Gaps

### Open release gap

- The production cross-server host is not implemented. It still needs to discover and invoke
  the six independently configured servers, propagate progress and cancellation, and hand
  opaque references between them. The production entry intentionally remains behind
  `UnavailableStudioHost`; the deterministic `FakeStudioHost` and Playwright host do not
  substitute for this missing integration.

- The production Studio does not yet match the mock-up's visual design in every workflow panel;
  see Task 11 for the remaining differences and decisions.

### Closed implementation gaps

- Tasks 2-9 added the shared shell, typed state, library, score continuity, versioned opaque
  references, durable recognition jobs, playback, coaching, editing, comparison, export,
  confirmed assistant proposals, setup degradation and responsive accessibility behavior.
- Public OMR job-control and UI-resource interfaces, plus the Studio integration notes for all
  six servers, are covered in the relevant component requirements and architecture documents.
- Simulated fixture success is isolated to tests. The production page contains neither the
  seeded query switch nor a fake host.

## Target architecture

### Boundaries

Keep four responsibilities separate:

1. **Workflow shell**
   - Navigates Library, Import, Review, View, Practice, Coach, Edit, Compare, Export and Setup.
   - Owns responsive layout and cross-workflow state.
2. **Studio coordinator**
   - Maps a workflow request to a configured server capability.
   - Resolves and hands off score references.
   - Tracks job progress, cancellation and recoverable errors.
3. **Existing domain adapters**
   - Reuse the controllers and pure models from the current apps.
   - Translate server results into their existing page models.
4. **Kratt adapter**
   - Sends bounded score/session context to the host.
   - Receives proposals containing explanation, evidence and typed actions.

The shell must not import MCP SDK types directly. Each adapter depends on interfaces, not the
concrete host transport. This preserves the existing MCP Apps architecture and keeps the
Studio testable without live servers.

### Architecture diagram

```mermaid
flowchart TB
  subgraph Host["Copilot host / Studio extension"]
    singer[Choir singer]
    shell["Workflow shell<br/>Library · Import · Review · View · Practice<br/>Coach · Edit · Compare · Export · Setup"]
    coordinator["Studio coordinator<br/>capabilities · jobs · cancellation · confirmation"]
    state["Validated Studio state<br/>opaque references · versions · preferences"]
    kratt["Kratt adapter<br/>bounded context and typed proposals"]
    hostApi["StudioHost interface<br/>invoke · progress · cancel · deliver · ask assistant"]
  end

  subgraph UI["Reusable UI modules"]
    viewers["Score Viewer and Diff Viewer"]
    players["Practice Player and Practice Coach"]
    reviews["Recognition Review and ABC Workbench"]
    setup["Setup Doctor and shared UI kit"]
  end

  subgraph Adapters["Domain adapters"]
    renderAdapter["Render adapter"]
    synthAdapter["Synthesis adapter"]
    pitchAdapter["Pitch adapter"]
    omrAdapter["OMR adapter"]
    abcAdapter["ABC adapter"]
    compareAdapter["Comparison adapter"]
  end

  subgraph Servers["Independent MCP servers"]
    render["render-mcp"]
    synth["synth-mcp"]
    pitch["pitch-mcp"]
    omr["omr-mcp"]
    abc["musicxml-abc-mcp"]
    compare["comparer-mcp"]
  end

  refs["Opaque score and artifact references<br/>immutable source and derived versions"]
  persistence["Host-scoped persistence<br/>preferences · recent references · bounded assistant history"]

  singer --> shell
  shell --> coordinator
  shell --> state
  shell --> kratt
  shell -. "mount controllers and views" .-> viewers
  shell -. "mount controllers and views" .-> players
  shell -. "mount controllers and views" .-> reviews
  shell -. "mount diagnostics" .-> setup

  coordinator --> hostApi
  kratt --> hostApi
  hostApi --> renderAdapter
  hostApi --> synthAdapter
  hostApi --> pitchAdapter
  hostApi --> omrAdapter
  hostApi --> abcAdapter
  hostApi --> compareAdapter

  renderAdapter --> render
  synthAdapter --> synth
  pitchAdapter --> pitch
  omrAdapter --> omr
  abcAdapter --> abc
  compareAdapter --> compare

  coordinator <--> refs
  state --> persistence
  refs --> persistence
  render --> refs
  synth --> refs
  pitch --> refs
  omr --> refs
  abc --> refs
  compare --> refs
```

The Studio shell owns navigation, but it does not own raw score files or server processes.
`StudioHost` is the only boundary across which the shell requests server work. Existing app
pages are not nested in the Studio; stable controllers and pure models are reused directly.
If an app does not expose a suitable package boundary, extract the smallest reusable model or
controller into `ui/packages/` before sharing it.

### Shared Studio state

Use a versioned state schema:

- Active score reference and edition reference.
- Score identity, title, page count and selected part.
- Playback state: progress, tempo, loop and selected mix.
- Coach state: listening status, current note, latest take and analysis.
- Recognition state: source references, selected issue and unresolved warnings.
- Edit state: selected hunks, validation result and target version.
- Comparison state: counterpart reference, filters and selected difference.
- Export jobs and delivered references.
- Server capability and setup results.
- Assistant messages, proposals and evidence references.
- UI preferences: theme, viewport and assistant visibility.

Validate persisted state at the boundary and migrate only declared schema versions. Never
persist raw filesystem paths, microphone data, PCM chunks or short-lived object URLs.
Persist only opaque references whose access lifetime and owning server are known. Late results
from a superseded job must not replace the active version or restart capture.

### Score-reference hand-off

All modules use the shared score-reference conventions:

- Load scores through the shared reference loader.
- Deliver generated scores through the shared score-delivery helper.
- Represent a source, recognized output, accepted edit, rendered artifact and comparison
  counterpart with distinct references.
- Keep provenance on generated references: source reference, producing tool and version.

Generated references form an append-only version graph. Accepting recognition or an edit creates
a new version; it never mutates the source reference. A caller supplies the expected parent
version, and an adapter rejects a stale write before delivery.

### Capability and failure model

Use three distinct states:

1. **Server availability:** reachable, unreachable or not configured.
2. **Workflow capability:** supported, unsupported or unknown for a specific action.
3. **Job state:** queued, running, succeeded, partial, failed or canceled.

This distinction avoids treating a healthy process as permission to show an action, and avoids
turning a tool error into a server-wide failure. The UI receives a structured disabled reason
for unavailable capabilities and a recoverable error for failed jobs.

## Plan

### Task 1: Freeze the cross-server contracts

**Complexity:** High · **Model:** MAI Code 2
**Status:** Implemented (merged in #240)

Write contract tests before implementation.

1. Inventory each server's tool name, inputs, structured results, app-only tools, error envelope
   and resource delivery behavior.
2. Define a `StudioHost` interface for:
   - capability discovery;
   - tool invocation;
   - progress and cancellation;
   - score and artifact references;
   - assistant requests.
3. Map every Phase 2 action to an existing tool, a host-only action or a missing capability.
4. Classify missing capabilities as:
   - required for the Phase 2 release;
   - degraded/unavailable with an explained disabled state;
   - follow-up work outside Phase 2.
5. Identify which existing app controllers and models can be imported directly; extract only
   the missing stable seams into `ui/packages/`.
6. Add a deterministic fake host that records calls and returns versioned fixtures.

**Acceptance:** Every visible control has a tested contract outcome or an explicit unsupported
state. No UI code imports server implementation modules or nests existing app pages.

### Task 2: Create the Studio shell and typed state

**Complexity:** Medium · **Model:** MAI Code 2
**Status:** Implemented (merged in #241)

1. Create `ui/apps/rehearsal-studio/`.
2. Register it in `apps.config.mjs`.
3. Implement desktop and mobile shells using the Kannel tokens and accessible workflow tabs.
4. Extract the mock-up's state into typed models and a pure reducer.
5. Add state-schema migration and persistence tests.
6. Separate persisted preferences from transient job, playback and microphone state.
7. Define accessible tab, dialog, focus and live-status primitives before workflow pages use
   them.
8. Reject late and duplicate job results in the reducer.

**Acceptance:** The shell opens in every mock-up mode; the reducer rejects unknown actions and
invalid state; no simulated server call reports success; keyboard and screen-reader contracts
are testable at the shell boundary.

The implementation is in `ui/apps/rehearsal-studio/`. Its reducer tests cover schema migration,
safe preference serialization, invalid state and unknown actions, and stale or duplicate job
results. Focused Playwright coverage verifies every tab, keyboard navigation, dialog focus,
live-region semantics, Claude themes, 360 px layout and axe.

### Task 3: Integrate score library, viewer and export

**Complexity:** Medium · **Model:** MAI Code 2
**Status:** Implemented

1. Add score library selection and recently used state.
2. Reuse Score Viewer rendering, paging, zoom, part filtering and fallback behavior.
3. Preserve the current score and part while switching workflows.
4. Add a typed export coordinator for score PDF, MusicXML, annotated comparison and audio.
5. Use shared delivery APIs for downloads and never expose raw local paths.
6. Test empty libraries, failed rendering, stale references, unavailable downloads and
   unsupported export formats.

**Acceptance:** A score can move from selection to rendering to a delivered export without a
filesystem-path dependency in the Studio UI. The export matrix records the exact prerequisite
capability for each format; audio export is completed with Task 5's synthesis adapter.

The implementation is in `ui/apps/rehearsal-studio/`. The shell owns opaque score references,
bounded recent history and the active part. A Studio-only score controller reuses the Score
Viewer's renderer interface, `openScore` fallback, paging, zoom and part-filter modules without
embedding the focused page. The typed export coordinator delivers PDF, MusicXML and annotated
comparison references through `StudioHost`; Task 5 supplies the audio adapter and now completes
the audio format. Vitest coverage includes empty state, renderer fallback and failure, stale
references, unavailable delivery and unsupported formats.

### Task 4: Integrate import and recognition review

**Complexity:** Medium · **Model:** MAI Code 2
**Status:** Implemented

1. Replace simulated import progress with an actual OMR job state.
2. Support queued, processing, partial-success, failed and canceled states.
3. Reuse Recognition Review for source preview, warnings, issue selection and engine changes.
4. Require explicit acceptance after unresolved warnings are reviewed.
5. Preserve the original request when an engine re-run changes the result.
6. Add a backward-compatible OMR job-control surface for durable job identity, status and
   cancellation. Task 1 freezes the exact tool and input names; the surface must stop or reject
   recognition work rather than only remove it from the Studio view.
7. Add tests for multiple pages, no recognized parts, engine fallback, cancellation, stale
   completion and reload during a job.

**Acceptance:** A recognized score reaches Practice only after an explicit acceptance and a
validated score reference has been delivered. Canceling or superseding recognition prevents
the canceled job from publishing or delivering a result.

**Evidence:** `StudioRecognition` composes Recognition Review's pure result, warning and advice
models without an iframe. It preserves opaque page references for engine reruns, records the
durable OMR job in the shell state and session storage, and rejects canceled or stale polling
results. omr-mcp now exposes `start_recognition`, `get_recognition_job` and
`cancel_recognition`; its thread-safe job table supports queued/running/partial/failed/canceled
states, terminates Audiveris and publication-blocks late oemer output. A host-minted score reference
is validated for recognized parts before the user can accept it, and acceptance alone adds it to
the library and opens Practice.

Validation on 2026-11-30 after the review fixes: the full default OMR suite `435 passed,
102 skipped`; the full UI Vitest suite `1258 passed`; `npm run typecheck` passed; `npm run build`
built all eight self-contained pages and passed AC-R1; the full Playwright suite `397 passed`.

### Task 5: Integrate practice playback and coaching

**Complexity:** High · **Model:** MAI Code 2
**Status:** Implemented

1. Reuse the Practice Player mixer, tempo, playhead, count-in and loop logic.
2. Synchronize playhead bar selection with the score view.
3. Reuse Practice Coach capture, polling and report modules.
4. Translate coaching observations into structured findings with part, bar range, deviation
   and confidence.
5. Make assistant proposals build on the same playback and loop state model.
6. Handle microphone denial, unsupported capture, hidden tabs, interrupted streams and stale
   analysis.

**Acceptance:** Starting, seeking, looping, switching parts and analyzing a take remain
predictable across workflow changes and host display modes.

The Studio composes the existing Practice Player and Practice Coach controllers behind
`StudioHostBridge`, so no focused app page is embedded and every synth/pitch call passes through
`StudioHost`. The player owns the local mixer, tempo, playhead, count-in and loop state while score
selection and part changes re-resolve the same opaque reference. The coach reuses AudioWorklet
capture, adaptive hidden-tab-aware polling and stop/report modules; interrupted browser streams
fall back to server capture and late position replies are discarded after Stop. Reports produce
part/bar findings with signed cents and confidence. Practice state remains intact while assistant
tips are requested. Audio export now runs `synthesize` with the current practice settings, receives
an opaque audio reference and delivers it through `StudioHost`.

Evidence: Vitest covers the host adapter, audio preparation/delivery, player composition,
structured findings, hidden tabs, stream interruption and stale replies. Contract tests pin the
synth and pitch tool inventories, including structured `stop_monitoring` summaries. Focused
Playwright coverage runs playback, part selection, coaching, report findings, assistant failure and
audio delivery in the packaged Studio against the protocol mock host.

Validation evidence (2026-11-30):

- `ui`: `npm test` — 89 files passed, 1258 tests passed.
- `ui`: `npm run typecheck` — passed.
- `ui`: `npm run build` — passed for all eight registered apps with AC-R1 self-containment checks.
- `ui`: `npm run test:e2e` — 397 Playwright tests passed.
- `synth-mcp`: `VIRTUAL_ENV= .venv/bin/pytest tests/ -q`
  — 503 passed and 21 integration tests deselected.
- `pitch-mcp`: `VIRTUAL_ENV= .venv/bin/pytest tests/ -q`
  — 514 passed and 18 integration/manual tests skipped.

### Task 6: Integrate editing and comparison

**Complexity:** Medium · **Model:** MAI Code 2
**Status:** Implemented

1. Reuse ABC Workbench hunk selection, full-text mode and validation.
2. Create a new score version when selected hunks are accepted.
3. Reuse Diff Viewer change models and score-linked selection.
4. Link each difference to the part, bar or bar range, category and before/after values.
5. Keep comparison filters in Studio state while score panes own their local render state.
6. Add tests for invalid edits, partial acceptance, identical editions and stale counterparts.

**Acceptance:** Selecting a difference highlights the relevant bar in both score panes; accepted
edits create a version without mutating the original reference.

**Evidence:** `StudioEditor` composes ABC Workbench hunk and validation modules, while
`StudioComparison` composes Diff Viewer changes and panes without an iframe. The host mints a
new score lineage version only for accepted edits and rejects stale parents/counterparts. Focused
Vitest covers partial and invalid edits, no-path calls, identical editions, filtering and stale
references; Playwright covers partial acceptance, version creation, invalid input, linked
two-pane ranges and stale-counterpart rejection.

Validation on 2026-11-30: full UI Vitest `1258 passed`; `npm run typecheck` passed; `npm run build`
produced all eight self-contained pages and passed AC-R1; full Playwright `397 passed`; ABC unit
tests `315 passed, 6 deselected`; comparer unit
tests `415 passed, 7 deselected`.

### Task 7: Implement Kratt proposals

**Complexity:** High · **Model:** MAI Code 2
**Status:** Implemented behind `StudioHost`; production cross-server wiring pending

1. Define a proposal schema containing:
   - title and explanation;
   - evidence references;
   - typed actions;
   - required capabilities;
   - expiration or context version.
2. Validate proposed actions against the active score, score version and available server
   capabilities.
3. Show a confirmation preview before applying playback, loop, part, edit or export actions.
4. Preserve the user's existing settings when a proposal is rejected.
5. Bound conversation retention and identify messages by session.
6. Test stale proposals, unavailable tools, malformed actions, partial application and repeated
   application.

**Acceptance:** The assistant never invokes an unknown action, changes an unrelated score or
claims a setup/playback change without a corresponding host result.

**Evidence:** `StudioHost` now defines one strict, versioned proposal schema with bounded session
and context identifiers, opaque evidence references, exact capability requirements and a closed
typed-action union. The Studio rejects unknown fields and actions at runtime, revalidates the
active score/version, evidence, part IDs, expiry, session, context and every `PHASE2_ACTIONS`
outcome before opening its confirmation dialog. The dialog lists exact ordered playback, loop,
part, edit and export effects. Rejection makes no workflow call; confirmation applies through
existing Studio ports and the `StudioHost.ask`/server methods exposed by the seam, stops on the
first failure, restores the complete practice checkpoint or reports the exact rollback failure,
and reports partial host delivery explicitly. These paths are implemented and tested against the
deterministic and Playwright test hosts. The production entry still constructs
`UnavailableStudioHost`; no fixture or fake success is bundled into production, and Task 7 is not
released until the separate cross-server host is connected.
Conversation history, proposal counts and settled IDs are bounded in transient state and never
persisted.

Coach and comparison adapters contribute score references plus their current finding/change
summary to the assistant request. A repeated, expired, malformed, unavailable, stale-score or
foreign-session proposal cannot run. Applied edit actions must be last because they mint a score
version, and export actions must prepare through `StudioHost` before delivery.

Validation on 2026-11-30: full UI Vitest
`1258 passed`; `npm run typecheck` passed; `npm run build` produced all eight self-contained pages
and passed AC-R1; full Playwright `397 passed`, including production-degradation and test-host
proposal coverage. No Python contract changed.

### Task 8: Add Setup and capability degradation

**Complexity:** Medium · **Model:** MAI Code 2
**Status:** Implemented behind `StudioHost`; production cross-server wiring pending

1. Reuse Setup Doctor models for each server's `health_check`.
2. Aggregate six independent reports without hiding which server failed.
3. Disable only workflows that depend on an unavailable capability.
4. Preserve access to View for an already delivered score when synthesis or pitch services are
   unavailable.
5. Include copyable diagnostics and links to the existing repair guidance.
6. Test mixed readiness, total host failure, empty health reports and capability recovery.

**Acceptance:** One failed server produces a precise degraded state; it never makes unrelated
workflows unusable.

The Studio now invokes each configured server's `health_check` independently and reuses Setup
Doctor's strict report parser, status presentation, plain-text diagnostics and repair links.
Health readiness is carried beside discovery availability, so workflow capability resolution
blocks only actions backed by a failed server. A score already delivered by the host remains
renderable when synthesis or pitch health is unavailable. The Setup panel preserves the server
name for every report, provides copyable combined diagnostics and rechecks all six servers so
recovered capabilities become usable without reloading. Empty reports are explicit and do not
invent failures; a total host failure leaves zero reports rather than claiming six successful
checks, while its zero-report diagnostic remains copyable. Rechecks leave unchanged practice and
coach contexts in place; only recovered capabilities reopen their context. A pitch capability
loss stops the active capture and server session. Host or server blocking applies to start and new
operations while safe playback pause and existing stop controls remain available.

Evidence: `setup.test.ts` covers mixed readiness, total host failure, empty reports, copied repair
guidance and capability recovery. Rehearsal Studio Playwright coverage verifies that synthesis and
pitch failures do not hide an already delivered score, while unrelated comparison remains
available, that unchanged setup checks preserve active sessions, that capability recovery reopens
only the recovered context, that pause and safe shutdown remain available, that active pitch is
stopped on loss, and that total-host zero-report diagnostics can be copied.

Validation on 2026-11-30: full UI Vitest `1265 passed`; `npm run typecheck` passed;
`npm run build` built all eight self-contained pages and passed AC-R1; the complete Studio
Playwright spec `32 passed`. Production still constructs `UnavailableStudioHost`; no fixture or
fake health success is bundled into the production entry.

### Task 9: Complete responsive and accessibility behavior

**Complexity:** Low · **Model:** MAI Code 2
**Status:** Implemented on 2026-11-30

Run this as a local-model task only after the exact selectors and tests exist.
It closes cross-workflow accessibility gaps; it must not be the point at which accessibility
is first introduced.

1. Implement the mobile Kratt dialog/drawer with focus containment and restoration.
2. Preserve enough score context to keep a selected passage visible.
3. Add keyboard navigation for mode tabs, score controls, issue/change lists and assistant
   actions.
4. Use live regions for job progress, errors and completed actions.
5. Verify reduced motion, minimum target size, color contrast and no sideways scrolling.
6. Test desktop, 360 px mobile and fullscreen host modes.

**Acceptance:** The existing U8 browser standards pass for the Studio in light and dark hosts.

**Validation:** 154 focused Studio Vitest tests and 37 Studio Playwright tests pass. The browser
coverage includes 1280 px, 360 px, Claude light and dark, fullscreen, mobile drawer focus
containment and return, passage-context preservation, directional keyboard controls, live-region
contracts, reduced motion, 40 px targets, axe contrast and no sideways scrolling. The production
page still uses `UnavailableStudioHost`; the Playwright host remains test-only.

### Task 10: Document and validate the release

**Complexity:** Medium · **Model:** MAI Code 2
**Status:** Implemented on 2026-11-30; production release blocked by the missing cross-server host

1. Update this plan as gaps close; keep unresolved decisions visible.
2. Update component requirements when Studio integration changes a public interface.
3. Update component architecture when new cross-server modules or algorithms are introduced.
4. Update component `AGENTS.md` files only for new status, commands or environment facts.
5. Update the root README for user-visible Studio behavior.
6. Update `[Unreleased]` when the repository has a changelog.
7. Run focused Vitest, type-check, build, Playwright and affected Python tests.

**Acceptance:** Documentation names the implemented surface and remaining blocker, exact
validation commands pass, and no simulated Phase 2 behavior is presented as live.

**Evidence:** The plan, `ui/README.md`, component requirements/architecture and root
`README.md` now distinguish packaged Studio resource availability from production orchestration.
The component requirements and architecture already document the public Studio resource URIs and
the OMR, render, synthesis, pitch, edit and comparison adapters; Tasks 8-9 introduced no new
server interface, Python module or AGENTS command/environment fact requiring another component
document change. There is no tracked `CHANGELOG.md`.

Validation on 2026-11-30:

- `ui`: `npm test -- apps/rehearsal-studio packages/kit/src/studio` — 19 files and 284 tests passed.
- `ui`: `npm run typecheck` — passed.
- `ui`: `npm run build` — all eight apps built and all AC-R1 checks passed.
- `ui`: `npm run test:e2e -- apps/rehearsal-studio/e2e/studio.spec.ts` — 37 passed.
- `omr-mcp`: `VIRTUAL_ENV= .venv/bin/pytest -q tests/test_recognition_review.py tests/test_recognition_jobs.py` — 88 passed.
- `render-mcp`: `VIRTUAL_ENV= .venv/bin/pytest -q tests/test_score_viewer.py` — 23 passed.
- `synth-mcp`: `VIRTUAL_ENV= .venv/bin/pytest -q tests/test_practice_player.py` — 63 passed.
- `musicxml-abc-mcp`: `VIRTUAL_ENV= .venv/bin/pytest -q tests/test_abc_workbench.py` — 41 passed.
- `pitch-mcp`: `VIRTUAL_ENV= .venv/bin/pytest -q tests/test_practice_coach.py` — 49 passed.
- `comparer-mcp`: `VIRTUAL_ENV= .venv/bin/pytest -q tests/test_diff_viewer.py tests/test_diff_viewer_tools.py` — 51 passed.

These checks validate the Studio shell, adapters and packaged server resources. They do not
validate live six-server orchestration because that production host is still unresolved.

### Task 11: Match the mock-up's visual design

**Complexity:** Medium · **Model:** MAI Code 2
**Status:** Partial. Shell, library sidebar, heading, Kratt panel and panel density restyled on 2026-12-01; per-panel layouts and the decisions below remain open.

Added after a side-by-side review showed that Tasks 1-10 never compared the production page with
the mock-up. Selectors, state and behavior stay unchanged; this task is styling and layout.

**Done on 2026-12-01** (`ui/apps/rehearsal-studio/`):

- Three-column desktop layout (236 px library, workspace, 316 px Kratt) from 1100 px; the library
  stacks above the workspace from 901 to 1099 px; Kratt remains a drawer at 900 px and below.
- Library sidebar with the score list and "Recently used"; the Library tab keeps the intro and
  "Add scores".
- Heading with inline title and summary, plus an active-score chip.
- Kratt header, message thread, proposal area and composer styled after the mock-up.
- Workflow panels compacted to the mock-up's card density: smaller padding, no decorative panel
  icons, lighter shadow and heading sizes.
- Library items show a score glyph; the active-score chip turns green when a score is selected.
- No viewport-height-based heights: hosts that size the iframe to its content (including the
  mock host) would otherwise grow the page to the initial iframe height.

**Remaining differences, with a proposed decision for each** (confirm before building):

| Mock-up element | Proposed decision |
|---|---|
| Top-bar section links (Home, Import, Setup) | Needs decision. The workflow tabs already cover navigation; add links only if the mock-up's top-level grouping is wanted. |
| Sidebar quick buttons (Home, Import, Export, Setup) | Needs decision, same reasoning as above. |
| Sidebar "Recent activity" list | Required if a host event source exists; otherwise dropped. No such source is defined today. |
| Theme toggle | Needs decision. The shared state schema lists theme as a persisted UI preference, but the Studio only follows the host theme. A toggle would override the host. |
| Profile button | Needs decision. No document in the repository defines it or rules it out. |
| Desktop and phone preview switch | Needs decision. The shared state schema lists viewport as a persisted UI preference, but the Studio only follows the real window width. |
| Scripted Kratt conversation and "Suggested next step" card | Dropped. The plan states the mock-up has scripted conversation and suggestions only and replaces them with typed proposals (Task 7); their card is styled like the mock-up's. |
| Quick-prompt chips under the composer | Needs decision. Each chip would need a typed assistant action. |
| Card density of each workflow panel | Done on 2026-12-01. |
| Per-panel layout (Import drop zone with source-type column and step pills; Practice mix cards, passage controls and score above the controls; Coach score beside live pitch and last-take bars) | Required. Each panel's content comes from its focused app adapter, so these are separate per-panel changes; record per-panel gaps here as they are reviewed. |
| Mock-up's five score tabs plus separate library, import, export and setup views | Needs decision. The Studio uses one flat tab list of ten workflows; splitting it changes the tested keyboard contract. |
| Score glyph on library items and the mock-up's status chip colors | Done on 2026-12-01. |

**Acceptance:**

- Side-by-side screenshots of the mock-up and the production Studio at 1440, 1000 and 360 px, in
  light and dark, are reviewed and every remaining difference is either fixed or listed above as
  dropped with a reason.
- A focused Playwright test asserts the layout contract at 1440 px (library beside the workspace,
  Kratt composer on screen).
- The existing Studio Playwright suite, axe checks, touch-target and reduced-motion checks still
  pass.

## Dependency order

```text
Task 1
  |
  +-- Task 2
  |     |
  |     +-- Task 3
  |     +-- Task 4
  |     +-- Task 5
  |     +-- Task 6
  |             |
  |             +-- Task 7
  +-- Task 8

Tasks 2–8 -> Task 9 -> Task 10
Tasks 2–9 -> Task 11 (can run in parallel with Task 10)
```

Tasks 3–6 should share the Studio shell from Task 2 but can be implemented independently once
their tool contracts are frozen. Task 7 depends on the action models from Practice and Edit,
plus the comparison evidence shape. Task 9 starts only after selectors and behavior are stable.
Task 8 begins after Task 1 and can run in parallel with Tasks 2–6. Task 9 also consumes any
accessibility failure found while implementing Tasks 2–8 rather than deferring those fixes.

### Implementation Gantt

This chart reflects the known state on 2026-12-01. Completed entries show the delivery date;
future entries remain an indicative sequence, not a delivery commitment.

```mermaid
gantt
  title Studio implementation state and indicative sequence
  dateFormat YYYY-MM-DD
  axisFormat %d %b

  section Verified baseline
  Focused MCP apps and six servers available  :milestone, baseline, 2026-11-30, 0d
  Phase 2 visual mock-up complete             :milestone, prototype, 2026-11-30, 0d

  section Delivered foundation
  Task 1 - Cross-server contracts (#240)       :done, crit, t1, 2026-11-30, 1d
  Task 2 - Studio shell and state (#241)       :done, t2, 2026-11-30, 1d
  Task 3 - Library, viewer and export           :done, t3, 2026-11-30, 1d

  section Domain workflows
  Task 4 - Import and recognition              :done, crit, t4, 2026-11-30, 1d
  Task 5 - Playback and coaching               :done, crit, t5, 2026-11-30, 1d
  Task 6 - Editing and comparison              :done, t6, 2026-11-30, 1d
  Task 7 - Kratt proposals [behind host]      :done, crit, t7, 2026-11-30, 1d
  Task 8 - Capability degradation [behind host] :done, crit, t8, 2026-11-30, 1d

  section Release hardening
  Task 9 - Responsive and accessibility       :done, t9, 2026-11-30, 1d
  Task 10 - Documentation and validation      :done, t10, 2026-11-30, 1d
  Task 11 - Match mock-up visual design       :active, t11, 2026-12-01, 1d
```

Tasks 3-9 are implemented behind `StudioHost`, and Task 10 is complete. Tasks 3-9 remain
unreleased while the separate production cross-server wiring is pending. Tasks 1-2 are already
merged.

## Test strategy

Use TDD for each behavior:

1. Add a failing reducer, adapter or browser contract test.
2. Implement the smallest production path that satisfies it.
3. Refactor behind the tested interface.
4. Run the focused test set.
5. Run the wider UI suite when a shared kit interface changes.

### Unit tests

- Versioned state validation and migration.
- Pure action reducers and capability guards.
- Score-reference provenance and version selection.
- Practice tempo, loop and playhead coordination.
- Recognition issue and acceptance state.
- Edit hunk selection and validation.
- Comparison filtering and score-linked selection.
- Assistant proposal validation and application.
- Setup-report aggregation.

### Contract tests

- Exact tool inputs and outputs per adapter.
- Shared error-envelope handling.
- App-only tool visibility.
- Cancellation and late-result rejection.
- Progress callbacks and retry behavior.
- Artifact and score-reference hand-off across servers.

### Playwright tests

The Studio smoke path covers:

1. Select a score.
2. Render and page through it.
3. Select a part and start practice.
4. Change tempo and apply a bar loop.
5. Analyze a take.
6. Apply a confirmed assistant proposal.
7. Open an edition comparison.
8. Select a difference and inspect its linked score range.
9. Export the selected format.

Additional scenarios cover:

- Recognition with unresolved warnings.
- Invalid or rejected ABC edits.
- Identical editions and comparison errors.
- Microphone denial and unsupported capture.
- Missing server capabilities and recovery.
- Desktop, 360 px mobile and fullscreen hosts.
- Keyboard-only navigation, visible focus, reduced motion and live status.
- Light and dark host themes with no sideways scrolling.

## Release gates

- No prototype simulation is reachable in the production Studio.
- Every visible command has an implemented adapter, a disabled reason or a tested error path.
- All score-changing operations require explicit confirmation and produce a new version.
- Raw filesystem paths are absent from UI results and persisted state.
- A server failure degrades only dependent workflows.
- Assistant actions are typed, validated, previewed and evidenced.
- Unit, type-check, build and focused browser suites pass.
- Task 11's side-by-side visual review is complete and every difference from the mock-up is
  fixed or recorded as intentionally dropped.
- The full affected UI suite passes whenever a shared kit API changes.
- Required architecture and public documentation is updated with the release.
- The Gantt chart and task statuses are updated at each delivery checkpoint.
- No task is labeled implemented only because the Phase 2 mock-up demonstrates it.
- The production cross-server `StudioHost` must replace `UnavailableStudioHost` before Phase 2
  can be released. A fake, seeded or Playwright host cannot satisfy this gate.

## Phase boundaries

### Phase 2 release

- Unified Library, View, Practice, Coach, Review, Edit, Compare, Export and Setup flow.
- Real tool integration through a tested Studio host contract.
- Cross-workflow score and part continuity.
- Evidence-aware Kratt proposals with confirmation.
- Responsive and accessible desktop/mobile behavior.

### Follow-up candidates

- Multi-user session synchronization.
- Cloud score-library storage.
- Rich score annotation authoring.
- Long-running server-managed rehearsal sessions.
- Historical analytics across takes and sessions.
- Automated visual regression baselines for the Studio chrome (manual side-by-side review is
  Task 11 and is required for Phase 2).
- UX improvements from the 2026-12-03 review, including omr-mcp PDF pages and render-mcp's
  system text font: [rehearsal-studio-ux-plan.md](rehearsal-studio-ux-plan.md).

These candidates do not block the Phase 2 release unless a server contract requires one of
them.
