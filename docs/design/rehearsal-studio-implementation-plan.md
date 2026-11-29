# Kannel Rehearsal Studio implementation plan

**Last changed:** 2026-11-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Purpose

Turn the Phase 2 mock-up in
`.github/extensions/kannel-rehearsal-studio/` into a real MCP Apps experience without
duplicating the existing Score Viewer, Practice Player, Practice Coach, Recognition Review,
ABC Workbench, Diff Viewer or Setup Doctor.

The mock-up demonstrates product flow and visual intent. Its local state reducer simulates
imports, recognition, coaching, editing, comparison, export and assistant actions. None of
those simulated actions is an implemented backend integration.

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

## Gaps

### Cross-server composition

- There is no common UI shell that owns navigation across the seven existing apps.
- There is no host-level registry for the six configured servers and their capabilities.
- A tool result from one server does not automatically become the active reference in another.
- The mock-up assumes a shared score, edition, voice and session when the current apps mostly
  own one focused result.

### Persistent Studio state

- The product needs a score library and recent-session history.
- Working outputs need versioned references so edits, recognition and comparisons do not
  overwrite the source silently.
- UI preferences can persist locally, but running audio, microphone capture, uploads and
  cancellable jobs must remain transient.
- The assistant thread must be bounded and associated with a score and session.

### Assistant actions

- Natural-language answers cannot be applied directly to the UI.
- Assistant suggestions need typed evidence, proposed settings and allowed actions.
- Every applied proposal needs a preview and an explicit user confirmation.
- Unsupported or stale actions must fail visibly rather than become no-ops.

### Operational behavior

- The prototype does not represent queued, canceled, partial-success or retry states.
- It does not define how the Studio behaves when one of six servers is unavailable.
- Export currently assumes every requested format is possible.
- Microphone permission, downloads and iframe capabilities depend on the host.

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

### Score-reference hand-off

All modules use the shared score-reference conventions:

- Load scores through the shared reference loader.
- Deliver generated scores through the shared score-delivery helper.
- Represent a source, recognized output, accepted edit, rendered artifact and comparison
  counterpart with distinct references.
- Keep provenance on generated references: source reference, producing tool and version.

## Plan

### Task 1: Freeze the cross-server contracts

**Complexity:** High · **Model:** Opus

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
5. Add a deterministic fake host that records calls and returns versioned fixtures.

**Acceptance:** Every visible control has a tested contract outcome or an explicit unsupported
state. No UI code imports server implementation modules.

### Task 2: Create the Studio shell and typed state

**Complexity:** Medium · **Model:** Sonnet

1. Create `ui/apps/rehearsal-studio/`.
2. Register it in `apps.config.mjs`.
3. Implement desktop and mobile shells using the Kannel tokens and accessible workflow tabs.
4. Extract the mock-up's state into typed models and a pure reducer.
5. Add state-schema migration and persistence tests.
6. Separate persisted preferences from transient job, playback and microphone state.

**Acceptance:** The shell opens in every mock-up mode; the reducer rejects unknown actions and
invalid state; no simulated server call reports success.

### Task 3: Integrate score library, viewer and export

**Complexity:** Medium · **Model:** Sonnet

1. Add score library selection and recently used state.
2. Reuse Score Viewer rendering, paging, zoom, part filtering and fallback behavior.
3. Preserve the current score and part while switching workflows.
4. Add a typed export coordinator for score PDF, MusicXML, annotated comparison and audio.
5. Use shared delivery APIs for downloads and never expose raw local paths.
6. Test empty libraries, failed rendering, stale references, unavailable downloads and
   unsupported export formats.

**Acceptance:** A score can move from selection to rendering to a delivered export without a
filesystem-path dependency in the Studio UI.

### Task 4: Integrate import and recognition review

**Complexity:** Medium · **Model:** Sonnet

1. Replace simulated import progress with an actual OMR job state.
2. Support queued, processing, partial-success, failed and canceled states.
3. Reuse Recognition Review for source preview, warnings, issue selection and engine changes.
4. Require explicit acceptance after unresolved warnings are reviewed.
5. Preserve the original request when an engine re-run changes the result.
6. Add tests for multiple pages, no recognized parts, engine fallback and reload during a job.

**Acceptance:** A recognized score reaches Practice only after an explicit acceptance and a
validated score reference has been delivered.

### Task 5: Integrate practice playback and coaching

**Complexity:** High · **Model:** Opus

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

### Task 6: Integrate editing and comparison

**Complexity:** Medium · **Model:** Sonnet

1. Reuse ABC Workbench hunk selection, full-text mode and validation.
2. Create a new score version when selected hunks are accepted.
3. Reuse Diff Viewer change models and score-linked selection.
4. Link each difference to the part, bar or bar range, category and before/after values.
5. Keep comparison filters in Studio state while score panes own their local render state.
6. Add tests for invalid edits, partial acceptance, identical editions and stale counterparts.

**Acceptance:** Selecting a difference highlights the relevant bar in both score panes; accepted
edits create a version without mutating the original reference.

### Task 7: Implement Kratt proposals

**Complexity:** High · **Model:** Opus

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

### Task 8: Add Setup and capability degradation

**Complexity:** Medium · **Model:** Sonnet

1. Reuse Setup Doctor models for each server's `health_check`.
2. Aggregate six independent reports without hiding which server failed.
3. Disable only workflows that depend on an unavailable capability.
4. Preserve access to View for an already delivered score when synthesis or pitch services are
   unavailable.
5. Include copyable diagnostics and links to the existing repair guidance.
6. Test mixed readiness, total host failure, empty health reports and capability recovery.

**Acceptance:** One failed server produces a precise degraded state; it never makes unrelated
workflows unusable.

### Task 9: Complete responsive and accessibility behavior

**Complexity:** Low · **Model:** setup6

Run this as a local-model task only after the exact selectors and tests exist.

1. Implement the mobile Kratt dialog/drawer with focus containment and restoration.
2. Preserve enough score context to keep a selected passage visible.
3. Add keyboard navigation for mode tabs, score controls, issue/change lists and assistant
   actions.
4. Use live regions for job progress, errors and completed actions.
5. Verify reduced motion, minimum target size, color contrast and no sideways scrolling.
6. Test desktop, 360 px mobile and fullscreen host modes.

**Acceptance:** The existing U8 browser standards pass for the Studio in light and dark hosts.

### Task 10: Document and validate the release

**Complexity:** Medium · **Model:** Sonnet

1. Update this plan as gaps close; keep unresolved decisions visible.
2. Update component requirements when Studio integration changes a public interface.
3. Update component architecture when new cross-server modules or algorithms are introduced.
4. Update component `AGENTS.md` files only for new status, commands or environment facts.
5. Update the root README for user-visible Studio behavior.
6. Update `[Unreleased]` when the repository has a changelog.
7. Run focused Vitest, type-check, build, Playwright and affected Python tests.

**Acceptance:** Documentation names the shipped surface, exact validation commands pass, and no
simulated Phase 2 behavior is presented as live.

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
```

Tasks 3–6 should share the Studio shell from Task 2 but can be implemented independently once
their tool contracts are frozen. Task 7 depends on the action models from Practice and Edit,
plus the comparison evidence shape. Task 9 starts only after selectors and behavior are stable.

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
- The full affected UI suite passes whenever a shared kit API changes.
- Required architecture and public documentation is updated with the release.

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
- Visual regression baselines for the Studio chrome.

These candidates do not block the Phase 2 release unless a server contract requires one of
them.
