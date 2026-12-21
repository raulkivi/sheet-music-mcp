# Rehearsal Studio cross-server host: design proposal

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Approved by the owner on 2026-12-21 (option C). Phases 0 to 5 are done; phase 6 has
not started. Phase 7 is in progress: the start command, the user guide
([run-rehearsal-studio.md](run-rehearsal-studio.md)) and the release-evidence suite are done; the
recorded run in a real browser waits on the owner, so the host is not released. The host is in
`ui/packages/studio-host` (sections 7 and 8).

This document closes the design part of STU-6 in the
[Rehearsal Studio remediation plan](rehearsal-studio-remediation-plan.md). It proposes how to
build the production host that the Studio page needs, compares four architectures and records the
owner's decisions (section 6). It contains no product code.

Claims about the repository carry a `path:line` reference. Claims that depend on the MCP Apps
specification, on what real chat hosts allow, or on browser behavior that was not tested here are
marked **unverified**.

## 1. Problem

The Rehearsal Studio is one page that combines the work of several servers: load or recognize a
score (omr-mcp), draw it (render-mcp), play practice audio (synth-mcp), listen to the singer and
grade pitch (pitch-mcp), edit (musicxml-abc-mcp) and compare (comparer-mcp). The page and its
workflows are built and tested, but no production host can run them.

Why it is disabled today:

1. **An MCP App can call tools of its own server only.** The repository records this as the
   MCP Apps rule in `docs/research/mcp-apps-ux-proposal.md:85` ("A UI can call only tools on its
   own server") and acted on it twice: decision DA5 made the Setup Doctor per server
   (`docs/research/mcp-apps-improvement-plan.md:334`) and cross-server flows go through the model
   with `ui/message` (`docs/research/mcp-apps-ux-proposal.md:805-806`). The rule itself was not
   re-checked against the current ext-apps specification for this document (**unverified**).
2. **The production entry constructs a host that cannot do anything.** `ui/apps/rehearsal-studio/main.ts:4`
   passes `new UnavailableStudioHost()` to `bootstrapStudio`. Every method of that class
   (`ui/apps/rehearsal-studio/studio.ts:1869-1893`) calls `unavailable()`, which throws
   "Studio workflows are not connected to a host in this shell build."
   (`ui/apps/rehearsal-studio/studio.ts:1865-1867`), although the interface promises that every
   method settles with an outcome instead of throwing (`ui/packages/kit/src/studio/StudioHost.ts:232-235`).
   That contract breach is STU-2.
3. **The working host exists only in tests.** The test entry swaps in `PlaywrightStudioHost`
   (`ui/test/mock-host/studio-main.ts:1-4`), which answers from fixtures
   (`ui/test/mock-host/playwright-studio-host.ts:31-32`). The implementation plan states that a
   fake, seeded or Playwright host cannot satisfy the release gate
   (`docs/design/rehearsal-studio-implementation-plan.md:863-864`).
4. **The page ships anyway.** `ui/apps.config.mjs:19-28` copies it to all six servers, and each
   server registers `rehearsal_studio_resource(...)` (for example `render-mcp/src/render_mcp/server.py:89,94`).
   The resource declares no permissions (`sheet-music-mcp-core/src/sheet_music_mcp_core/ui.py:139-144`),
   although Coach needs the microphone; the mock host grants it anyway
   (`ui/test/mock-host/host-page.ts:86-93`). These are STU-1 and STU-3
   (`ui/docs/rehearsal-studio-remediation-plan.md:42-44`).
5. **No host has been specified.** `StudioHost.ts:3` names "the VS Code extension" as an
   implementer, but none is in the repository (`ui/docs/rehearsal-studio-remediation-plan.md:24`).
   The only related code is the Copilot Canvas mock-up, whose actions are simulated
   (`docs/design/rehearsal-studio-implementation-plan.md:28`).

The seam is ready: `StudioHost` (`ui/packages/kit/src/studio/StudioHost.ts:236-249`) has six
methods (`discover`, `invoke`, `read`, `deliver`, `importFiles`, `ask`) and the Studio depends on
nothing else. Any host that implements it faithfully turns the page on.

## 2. Requirements

### 2.1 Functional: what the host must carry

The action-to-tool map is already in code: `PHASE2_ACTIONS`
(`ui/packages/kit/src/studio/capabilityMap.ts:184`). Tool contracts are in `SERVER_INVENTORY`
(`ui/packages/kit/src/studio/serverInventory.ts:113`). The host must serve these workflows:

| Workflow | Server and tools, in order | Data between steps |
|----------|----------------------------|--------------------|
| Discover / Setup | every server: `list_tools`, `health_check` | tool names, readiness, features such as `pdf` or `engine:audiveris` (`StudioHost.ts:13-30`) |
| Import MusicXML | host only: `importFiles` | file bytes become a score reference |
| Import photo or PDF | omr-mcp: `start_recognition`, `get_recognition_job`, `get_recognized_score`, `get_source_preview` (`capabilityMap.ts:170-182`) | image bytes in; job id; recognized MusicXML out; progress and cancel (`StudioHost.ts:76-87`) |
| View / save | render-mcp: `render_page_svg`; PDF export `get_pdf`, `read_pdf_chunk` (`capabilityMap.ts:216,248`) | score text in; SVG text; PDF as an artifact id read in 1 MiB chunks |
| Practice | synth-mcp: `synthesize`, `read_audio_chunk` (`capabilityMap.ts:169`) | score text plus mix (`part_gains`, `preset`, `tempo_factor`); WAV as `audio_id` read in chunks (`serverInventory.ts:311-333`) |
| Coach | pitch-mcp: `start_practice`, `start_monitoring` (source `pushed`), `push_audio_chunk` many times, `stop_monitoring` (`capabilityMap.ts:257-275`) | score text and part in; session id; about 100 ms of 16 kHz mono PCM per push, each answered with a position snapshot (`pitch-mcp/docs/requirements.md:57-66`) |
| Edit | musicxml-abc-mcp: `musicxml_to_abc`, `validate_abc`, `apply_abc_edit` (`capabilityMap.ts:287-295`) | score text and ABC hunks; new score version |
| Compare | comparer-mcp: `compare_scores`, `get_diff_scores` (`capabilityMap.ts:246,251`) | two score versions; change list; annotated scores |
| Deliver | host only: `deliver` | a reference becomes a user file |
| Kratt | host only: `ask` | bounded context and typed proposals with no server or tool field (`StudioHost.ts:150-197`) |

Two rules from the existing contract shape every option:

- **The page never sees a path or a server artifact id.** It holds opaque, versioned
  `StudioReference`s (`ui/packages/kit/src/studio/references.ts:60-72`); `ToolCall.refs` lets the
  host supply a score's content (`StudioHost.ts:89-103`). The host owns the reference store and
  the version graph, and returns `STALE_REFERENCE` for an outdated parent (`StudioHost.ts:98-101`).
- **Artifact ids expire.** Server artifacts live 3600 s (`serverInventory.ts:92`,
  `docs/conventions.md:494`), so anything the library keeps must be copied out by the host.

The typical Coach data flow, which sets the hardest constraint:

```mermaid
sequenceDiagram
  participant B as Browser page
  participant H as Studio host
  participant R as render-mcp
  participant S as synth-mcp
  participant P as pitch-mcp
  B->>H: invoke render_page_svg with refs.musicxml
  H->>R: tools/call with the score text
  R-->>H: SVG
  H-->>B: SVG reference and data
  B->>H: invoke synthesize, then read the audio reference
  H->>S: synthesize, read_audio_chunk in 1 MiB chunks
  S-->>H: WAV bytes
  H-->>B: audio reference content
  B->>H: invoke start_practice and start_monitoring with source pushed
  H->>P: start_practice, start_monitoring
  loop about every 100 ms while singing
    B->>H: push_audio_chunk with PCM
    H->>P: push_audio_chunk
    P-->>H: position snapshot
    H-->>B: snapshot drives the cursor and meter
  end
  B->>H: stop_monitoring
  H->>P: stop_monitoring
```

### 2.2 Non-functional

| Need | Requirement and source |
|------|------------------------|
| Live pitch latency | Sung note to reported pitch under 500 ms (`pitch-mcp/docs/requirements.md:206-208`). Pushes at up to 25 per second, at most 1.25 s each (`pitch-mcp/docs/requirements.md:60-61`). The host hop must add little; target below 50 ms at the 95th percentile on loopback (to be measured, not yet known). |
| Large payloads | Studio page about 8.9 MB of HTML (`rehearsal-studio-remediation-plan.md:17`); WAV and PDF in 1 MiB chunks (`docs/conventions.md:494`); scores up to 16 MiB (`docs/conventions.md:406`). |
| Local and private | Pushed audio must not be written anywhere and is dropped after analysis (`pitch-mcp/docs/requirements.md:62-63`). Never persist raw paths, microphone data or PCM (`docs/design/rehearsal-studio-implementation-plan.md:318-319`). No cloud service is needed for any workflow except, optionally, Kratt. |
| Server isolation | Six servers deploy independently and each owns its Python environment (`AGENTS.md:24`); "Never share virtual environments between servers" (`AGENTS.md:43`). A server failure degrades only dependent workflows (`docs/design/rehearsal-studio-implementation-plan.md:856`). |
| Path and output-root rules | Servers read only inside the output root, the client's MCP roots, or `SHEET_MUSIC_INPUT_ROOTS` (`docs/conventions.md:392-399`). Each server writes under its own `SHEET_MUSIC_OUTPUT_ROOT`. The host must never forward a path the page supplied (`serverInventory.ts:694-702` identifies path inputs). |
| Assistant safety | Proposals are typed, bounded and applied only by the user (`StudioHost.ts:150-197`, `docs/design/rehearsal-studio-implementation-plan.md:46`). |
| Prior architecture decision | The implementation plan says "Do not introduce a seventh aggregate MCP server" and "Do not add a Studio aggregate tool" (`docs/design/rehearsal-studio-implementation-plan.md:26,68`). README Phase 2 is "a separate web application orchestrating the MCP servers" (`README.md:111`). An option that contradicts these needs an explicit owner decision. |

## 3. Candidate architectures

### Option A: aggregating MCP server

A seventh package, `studio-mcp`, is installed in the chat host like any server. It launches the
six servers as child processes over stdio (each from its own environment, so no venv is shared),
re-exposes the tools the Studio needs as app-only tools, and serves `ui://studio/rehearsal-studio`.
The page calls only its own server, which satisfies the MCP Apps rule. A page-side
`AppStudioHost` maps `StudioHost` onto `callServerTool`.

```mermaid
flowchart LR
  singer([Singer]) --> chat[Chat host]
  chat -->|"iframe"| page["Studio page<br/>AppStudioHost"]
  page -->|"tools/call through the host"| agg["studio-mcp<br/>own venv: mcp + core"]
  chat -->|"stdio"| agg
  agg -->|"stdio child"| omr["omr-mcp venv"]
  agg -->|"stdio child"| render["render-mcp venv"]
  agg -->|"stdio child"| synth["synth-mcp venv"]
  agg -->|"stdio child"| abc["musicxml-abc-mcp venv"]
  agg -->|"stdio child"| pitch["pitch-mcp venv"]
  agg -->|"stdio child"| comparer["comparer-mcp venv"]
```

### Option B: host-mediated through the model

The page stays per server. To use another server it posts `ui/message` ("Play the alto part") and
the model calls the other server's tool. This is the pattern the repository uses for coarse
hand-offs today (`docs/research/mcp-apps-improvement-plan.md:337`, decision DA8).

```mermaid
sequenceDiagram
  participant P as Studio page in render-mcp
  participant H as Chat host
  participant M as Model
  participant S as synth-mcp
  P->>H: ui/message Play the alto part
  H->>M: user turn
  M->>S: tools/call synthesize
  S-->>H: result, opens synth-mcp's own page
  Note over P,H: Whether the result can reach the already open Studio page is unverified
```

What the protocol does and does not allow, as recorded in this repository
(`docs/research/mcp-apps-ux-proposal.md:85-92`): a page can send `ui/message` and
`ui/update-model-context`; it receives `tool-input` and `tool-result` for the call that opened it.
Nothing recorded lets a page receive the result of a different tool call, so the page cannot read
the WAV, SVG or pitch snapshot it asked for (**unverified** for any specific host).

### Option C: standalone local web application

A local host process starts the six servers as stdio children (each from its own environment),
serves the production Studio page on the loopback interface, and implements `StudioHost` over
HTTP and a WebSocket. The browser page uses an `HttpStudioHost` that speaks to it. The page is no
longer an MCP App, so it is not in any wheel. This is the README's Phase 2 web application
(`README.md:111`), and the Copilot Canvas mock-up already starts a local HTTP server in the same
way (`.github/extensions/kannel-rehearsal-studio/extension.mjs:36-43`).

```mermaid
flowchart LR
  singer([Singer]) --> browser["Browser tab<br/>Studio page + HttpStudioHost"]
  browser -->|"HTTP and WebSocket on 127.0.0.1, launch token"| host["Studio host process<br/>reference store, allowlist, library"]
  host -->|"stdio"| omr["omr-mcp venv"]
  host -->|"stdio"| render["render-mcp venv"]
  host -->|"stdio"| synth["synth-mcp venv"]
  host -->|"stdio"| abc["musicxml-abc-mcp venv"]
  host -->|"stdio"| pitch["pitch-mcp venv"]
  host -->|"stdio"| comparer["comparer-mcp venv"]
  host --> lib[("Library folder<br/>kept score versions")]
  host -.->|"optional, owner decision"| kratt["Assistant endpoint"]
```

### Option D: one studio server that imports the engines

Engines are MCP-free (`AGENTS.md:44`), so a `studio-mcp` could depend on the six packages and
call their engine functions in one process, serving the page as an MCP App. This is the
all-in-one idea A3 (`docs/research/ux-architecture-and-tool-improvements.md:161-187`).

```mermaid
flowchart LR
  chat[Chat host] -->|"iframe"| page[Studio page]
  page -->|"tools/call"| studio["studio-mcp<br/>one venv, Python 3.12+"]
  studio -->|"import"| e1["omr engine<br/>oemer, onnxruntime, opencv"]
  studio -->|"import"| e2["render engine<br/>verovio"]
  studio -->|"import"| e3["synth engine<br/>pyfluidsynth"]
  studio -->|"import"| e4["pitch engine<br/>librosa, sounddevice"]
  studio -->|"import"| e5["abc and comparer engines"]
```

### Variant considered: a Copilot or VS Code extension host

`StudioHost.ts:3` expects one. It is option C with a different shell: the extension starts the same
host core and shows the page in a canvas, and might reach an assistant through the editor session.
The Copilot SDK surface used by the mock-up (`createCanvas`, `joinSession`,
`.github/extensions/kannel-rehearsal-studio/extension.mjs:1`) was not checked for tool or model
access (**unverified**). Treat it as a later shell over the option C core, not a separate design.

### Comparison

| Criterion | A. Aggregating server | B. Through the model | C. Local web app | D. Engines in one server |
|-----------|----------------------|----------------------|------------------|--------------------------|
| Meets the workflows in 2.1 | Yes, if the chat host passes app tool calls quickly enough | No: the page cannot read cross-server results; Coach impossible | Yes | Yes |
| Live pitch latency | Two extra hops (host iframe bridge and child stdio); chat host overhead **unverified** | Seconds per chunk through the model; fails NFR-2 | One loopback hop plus child stdio; measurable in CI | Best: in-process |
| What must be built | Proxy server, child launcher, reference store, app-only tool set, `AppStudioHost`, permissions metadata | Message templates only | Host process, `HttpStudioHost`, reference store, allowlist, launcher, library, page entry | New server, adapters to six engine APIs, combined dependency set |
| Independent deployment | Kept: children run from their own environments; one more package to release | Kept | Kept: no server changes; one more artifact | Lost in practice: one environment pins all six |
| Per-server venvs | Kept (children are processes) | Kept | Kept (children are processes) | Merged into one environment; contradicts the rule's intent |
| Dependency weight for the host | Light (mcp, core); heavy deps stay in children | None | Light (Node and the MCP client already in `ui/`, `ui/test/mock-host/mcp-relay.ts:7-8`) | Heavy: oemer, onnxruntime, opencv (`omr-mcp/pyproject.toml:25-47`), Python 3.12 floor (`pitch-mcp/pyproject.toml:21`) |
| Security | Page can reach every allowlisted tool through one server; chat host sandbox and CSP apply; microphone depends on host honoring `permissions` (**unverified**) | Prompt-injection surface through `ui/message` (`docs/research/mcp-apps-ux-proposal.md:875`) | Loopback HTTP server: needs a token, Origin and Host checks; otherwise fully under our control, including CSP and microphone | Same as A, plus one process holding microphone, files and ML models |
| Verovio WASM | Blocked by the default MCP Apps CSP; needs the server renderer (`ui/README.md:92-94`) | Same | Allowed: the host sets its own CSP | Same as A |
| Kratt assistant | The chat model is right there, but returning typed proposals to the page is **unverified** | Natural, but untyped | Needs its own assistant endpoint or stays `not_configured` (`StudioHost.ts:9,27`) | Same as A |
| Testability | Vitest for `AppStudioHost`, pytest for proxy; Playwright via the mock host works, but real chat host behavior stays manual | Mock host only; real behavior manual | Vitest for `HttpStudioHost`; Node tests for the host with fake servers; Playwright against the real host process with real render and synth, as `mcp-relay.ts` already does | Unit tests easy; combined dependency install hard in CI |
| Contradicts recorded decisions | Yes: "no seventh aggregate MCP server" (`rehearsal-studio-implementation-plan.md:26`) | No | No; it is the README Phase 2 plan | Yes, and A3 was deferred (`ux-architecture-and-tool-improvements.md:476`) |
| Main risks and unknowns | Chat hosts' limits on app tool call rate, payload size and microphone; app-only tool visibility for 30+ re-exposed tools | Does not work for the main use | Users must run a second program; assistant has no home; browser microphone on `http://127.0.0.1` relies on loopback being a secure context (**unverified** per browser) | Dependency conflicts, Python floor, install size, ML deps loaded for every user |
| Effort | L: proxy and tool set, reference store, permissions, chat host trials | S, but does not deliver the product | L overall; M for a first release with View, Practice and Coach | L+: engine adapters, packaging, CI matrix |

## 4. Recommendation

**Build option C: a local Studio host as a standalone web application, written in TypeScript in
the `ui/` workspace, that launches each server as a stdio child from its own environment and
implements `StudioHost` for the production page served from the loopback interface.**

Reasons:

1. It is the only option that meets every workflow, including live pitch feedback, without
   depending on behavior of chat hosts that this repository cannot verify or test.
2. It changes no server and keeps every server's environment separate, and it matches the recorded
   plan (README Phase 2, `rehearsal-studio-implementation-plan.md:26,68`).
3. The contract, the inventory and the capability map are TypeScript already
   (`ui/packages/kit/src/studio/`), so a Node host imports them instead of copying them; the stdio
   client pattern exists in `ui/test/mock-host/mcp-relay.ts:22-31`.
4. Serving the page ourselves removes the CSP limit on Verovio WASM and makes microphone permission
   a normal browser prompt.
5. The host core is transport-neutral, so a later extension shell (the variant above) or a later
   option A can reuse it.

What would change the recommendation:

- If the owner requires the Studio **inside a chat host** (no second program), choose option A and
  first run a spike in one real host that measures app tool-call latency, payload limits and
  microphone grant. Option C's host core can become A's proxy.
- If the MCP Apps specification gains sanctioned cross-server calls from a page, re-evaluate A and B
  with that mechanism.
- If the owner decides the **assistant must be the chat model**, A gains weight, because C has no
  assistant without a separate endpoint (decision 4).
- If the owner later approves the all-in-one distribution A3 for other reasons, D becomes cheaper,
  but it still merges environments.

## 5. Delivery plan for option C

Each phase is one pull request (or a small group), test first. The Status column says what each
phase holds today.

```mermaid
flowchart LR
  p0["Phase 0<br/>contract hygiene"] --> p1["Phase 1<br/>host skeleton, discover"]
  p1 --> p2["Phase 2<br/>browser transport, security"]
  p2 --> p3["Phase 3<br/>invoke, references, read, deliver"]
  p3 --> p4["Phase 4<br/>Practice and Coach"]
  p4 --> p5["Phase 5<br/>import, edit, compare"]
  p5 --> p6["Phase 6<br/>assistant"]
  p4 --> p7["Phase 7<br/>release and evidence"]
  p6 --> p7
```

| Phase | Increment | First failing test | Done when | Closes | Status |
|-------|-----------|--------------------|-----------|--------|--------|
| 0 | `UnavailableStudioHost` settles with outcomes; stop shipping the page in the six wheels (remove it from `apps.config.mjs` targets and the six `rehearsal_studio_resource` registrations); keep building it in `ui/`. | Vitest: each `UnavailableStudioHost` method resolves with `SERVER_UNAVAILABLE` or `ASSISTANT_UNAVAILABLE`. Packaging test: no wheel contains `rehearsal-studio.html`. | Page still passes its e2e suite with the test host; README and `ui/README.md` record the decision. | STU-1, STU-2; part of UIP-8 for this page | Done |
| 1 | `ui/packages/studio-host`: launch config (one entry per server: command, args, cwd, env, output root), child launcher over stdio, `discover` from `list_tools` and `health_check`. | Node test with a fake stdio server script: `discover` reports it `reachable` with its tools; a missing command reports `not_configured`; a crashed child reports `unreachable`. | Real render-mcp discovered in an integration test (skipped by default, like `mcp-relay.ts`). | Part of STU-6 (spec becomes code) | Done 2026-12-21; see the notes below the table |
| 2 | Loopback HTTP server that serves the production page with a host CSP; `HttpStudioHost` in the kit; WebSocket for progress, cancel and pushes; launch token, Origin and Host checks. | Vitest: `HttpStudioHost` maps each method to the wire format and settles every failure as an outcome. Node test: a request without the token, with a foreign Origin or a rebinding Host header is refused. | Playwright opens the page from the real host process and the Setup tab shows the fake servers. | STU-3 (microphone and clipboard declared by the host page) | Done 2026-12-21; see the notes below the table |
| 3 | `invoke` with a tool allowlist derived from `PHASE2_ACTIONS`; reference store and version graph; `read` through chunk tools; `deliver` as a browser download; `importFiles` as browser upload into the library. | Node test: `invoke` of a tool not in the allowlist fails `TOOL_UNAVAILABLE`; a call whose `args` carry a path input fails `PATH_REJECTED`; an outdated `parent` fails `STALE_REFERENCE`. | Contract fixtures from the Python presenters (UIP-2) replay through the host; View and Export work with real render-mcp in Playwright. | STU-4, uses UIP-2 | Done 2026-12-21 for View and PDF export; see the notes below the table |
| 4 | Practice (synth audio) and Coach (pushed microphone) end to end. | Node test with a fake pitch server: 100 pushes of 100 ms keep the host's added round trip under the agreed budget at the 95th percentile, and no PCM is written to disk. | Playwright with fake microphone input and real pitch-mcp grades a sung tone; latency recorded. | Part of STU-5 (needs APP-3, APP-7, APP-11, UIP-5 fixed first) | Done 2026-12-21 with the browser microphone only; see the notes below the table |
| 5 | Import and recognition (long jobs, progress, cancel), Edit, Compare. | Node test: aborting a recognition calls `cancel_recognition` and discards the late result. | Studio e2e covers path-free import, repeat and re-run cases. | Rest of STU-5 | Done 2026-12-21; see the notes below the table |
| 6 | Assistant per decision 4 (first release: `not_configured`, shown as such). | Vitest: with no assistant configured, `discover` reports `assistant: "not_configured"` and Kratt shows the reason. | Proposal flow tested against the chosen endpoint, or recorded as not configured. | none | Not started (phase 1 already reports `not_configured`) |
| 7 | Release: package and start command, docs, one complete workflow in the real host recorded as release evidence. | Release-evidence check fails while no recorded run exists. | `rehearsal-studio-remediation-plan.md` "Done when" met. | STU-6 fully | In progress: start command, guide and evidence suite done; the recorded run waits on the owner (see the notes below the table) |

Phase 1 as built (2026-12-21), and where it differs from the row above:

- The launch config names only where a server comes from (`uvx` with an optional version, or a
  checkout folder), not a command, arguments or environment. The command and arguments are fixed
  templates in `launchConfig.ts`, so neither a config file nor a request can start anything else
  (section 8). The output root is per run; each server writes under `<output root>/<server>`.
- The host declares MCP Apps support in `initialize`. Without it the servers hide their app-only
  tools (`sheet-music-mcp-core/src/sheet_music_mcp_core/wiring.py:68-76`), and discovery would
  report `render_page_svg`, `read_audio_chunk` and the other Studio tools as missing.
- `discover` reads `list_tools` and `health_check`. `readiness` is the report's status, or
  `unavailable` when the report is an error or cannot be read (the published render-mcp on PyPI
  still answers `health_check` with plain text). `features` stays unset (unknown) until phase 5
  maps omr-mcp's health rows to `pdf` and `engine:audiveris`.
- `invoke` exists for `health_check` only, which the Setup tab calls through `invoke`
  (`apps/rehearsal-studio/setup.ts`). Everything else in `invoke`, and `read`, `deliver`,
  `importFiles` and `ask`, settles with the documented unavailable outcomes.
- No port was opened in phase 1: the checkout script ran discovery once and stopped. That run is
  now `npm run studio-host -- --check` (section 7).

Phase 2 as built (2026-12-21), and where it differs from the row above:

- `ui/packages/studio-host/src/http/` holds the listener, one module per concern: `loopback.ts`
  (the bind address), `hostHeader.ts`, `originHeader.ts`, `sessionToken.ts`, `requestBody.ts`,
  `pageDocument.ts` (the token in the page, the script hashes), `responseHeaders.ts`,
  `webSocket.ts` (RFC 6455 on Node's own modules, text messages only), `liveChannel.ts` (the live
  socket's protocol), `routes.ts` (the HTTP API) and `server.ts` (`startStudioServer`, which takes
  any `StudioHost`). The host core (`host.ts`, `pool.ts`, `connection.ts`) has no HTTP in it.
- Wire format: `discover`, `read`, `deliver`, `importFiles` and `ask` are `POST /api/discover`,
  `/api/read`, `/api/deliver`, `/api/import` and `/api/ask` with JSON bodies; each answers the
  method's outcome. `invoke` runs on the live WebSocket `/api/live`: the page sends
  `{type: "invoke", id, call}` and `{type: "cancel", id}`, the host answers `{type: "progress", id,
  event}` and `{type: "outcome", id, outcome}`. This differs from the row above, which names the
  WebSocket for progress, cancel and pushes only: one channel per call keeps progress and cancel
  with the call they belong to. Phase 4 adds the Coach's pushes to the same socket.
- `HttpStudioHost` is `ui/packages/kit/src/studio/HttpStudioHost.ts`, with the wire constants
  (`STUDIO_WIRE`) the host imports. Every failure (network, refused session, malformed answer,
  dropped socket) settles as an outcome; `discover` then reports every server `unreachable`.
- The production page (`apps/rehearsal-studio/main.ts`) uses `HttpStudioHost` and a plain browser
  tab bridge (`localHost.ts`) when the document carries the host's session token, and keeps
  `UnavailableStudioHost` everywhere else, so the mock host specs are unchanged.
- "Done when" is met by `apps/rehearsal-studio/e2e/local-host.spec.ts`: Playwright opens the built
  page from `startStudioServer` with the fake stdio servers behind `LocalStudioHost`. The fixed
  launch templates cannot start the fake servers, so the spec builds the host in the test process
  instead of running the checkout script. The checkout script was run by hand against the six real
  servers (2026-12-21): the Setup tab listed all six with their health, and no process was left
  after Ctrl+C.
- STU-3 is closed for the host page only: the page's `Permissions-Policy` allows the microphone
  and clipboard writes for its own origin and nothing else. The mock host still grants both
  without a declaration; that half of STU-3 stays open.
- The server-reported `features` and the wider tool allow-list stay as in phase 1 (phases 3 and 5).

Phase 3 as built (2026-12-21), and where it differs from the row above:

- Allow-list (`allowlist.ts`): `health_check` on every server, plus the tools that
  `PHASE2_ACTIONS` names for the workflows this phase carries (`HOST_WORKFLOWS`: View's
  `save_score` and the PDF variant of `prepare_export`). On render-mcp that is `render_page_svg`,
  `get_pdf` and its chunk tool `read_pdf_chunk`. The row above derives the list from all of
  `PHASE2_ACTIONS`; this phase takes only the View and Export part, and phases 4 and 5 add their
  workflows' tools to `HOST_WORKFLOWS`. The page cannot call a chunk tool: the host reads chunks
  itself and the page reads through `read`.
- `callPlan.ts` checks a call before any server starts: a known server and an allowed tool
  (`TOOL_UNAVAILABLE`); an input named like a path (`*_path`, or one the inventory lists as a path
  input) or any argument value that names a local file (`PATH_REJECTED`); inputs the tool does not
  have, given twice or missing; `refs` only for the score input, to a score reference this host
  issued (`RESOURCE_NOT_FOUND` otherwise); a `parent` this host issued and not outdated
  (`STALE_REFERENCE`).
- Servers never receive a path from the host: a score reference is replaced by the score's text
  in the tool's `musicxml` input. This is a narrower rule than "paths inside the run folder only".
- Reference store (`referenceStore.ts`): metadata in memory, content in `<run folder>/references`
  (mode 0700, files mode 0600, created exclusively) under ids the host chooses (`ref-` and 32 hex
  digits). A product of a call with a `parent` continues the parent's lineage at the next version;
  an older version is then stale. The store lives for one run and is removed at the stop with the
  run folder. Decision 5's library folder that outlives a run came later (section 5, "The Studio
  library"): the store adopts the kept scores at the start and reads their content from there.
- Artifacts (`artifactCopy.ts`): when a tool answers an artifact id (`get_pdf`'s `pdf_id`), the host
  reads it at once through the chunk tool, 1 MiB at a time, checks every chunk (offset, base64,
  length, end), keeps it in the store and hands the page a reference in place of the server's id.
  Artifacts are bounded to 64 MiB.
- `read` answers a reference's content (text for scores, SVG and comparisons; base64 otherwise).
  `deliver` names the file (the requested base name, the kind's extension) and writes nothing:
  `HttpStudioHost.deliver` reads the content and the page offers it as a browser download
  (`apps/rehearsal-studio/browserFiles.ts`).
- `importFiles`: the page opens the browser's file picker and sends each file to
  `POST /api/import` as `application/octet-stream`, with the kind and the URL-encoded name in the
  `x-studio-file-kind` and `x-studio-file-name` headers. This replaces the JSON `/api/import` route
  of phase 2. The host accepts scores only in this phase: uncompressed MusicXML (UTF-8, a
  `score-partwise` or `score-timewise` root) of at most 16 MiB. The file name only becomes a label
  (base name, no control characters, at most 100 characters); it is never used as a path. The
  host's own `importFiles` settles `FEATURE_UNAVAILABLE`, because the host has no picker.
- Compressed MusicXML (`.mxl`) was refused in this phase; the follow-ups below unpack it.
- Contract fixtures: render-mcp's recorded `render_page_svg` result replays through the host
  (`host.test.ts`). `get_pdf` and `read_pdf_chunk` have no recorded fixture yet (they are in the
  recorder's not-recorded list), so their replay is covered by the real render-mcp tests instead:
  `smoke.integration.test.ts` and the "with the real render-mcp" case of
  `apps/rehearsal-studio/e2e/local-host.spec.ts`, which picks a score in the browser, shows it in View
  and downloads its PDF export.
- Known limit: the page sends a filtered (single-part) score and the server-side page render as
  inline MusicXML in `args`, which stay bounded to 64 KiB, and a live message to 256 KiB. A filtered
  PDF or a server render of a larger score is refused as too large. The full-score PDF uses `refs`
  and has no such limit; View renders with Verovio in the page first.
- Carry-over fixes from the phase 2 review: the page scan lowercases ASCII letters only, so offsets
  stay right; a commented-out `<head>` never receives the token (an unterminated comment fails
  closed); the process-group kill after exit is sent only while the group still has members; a
  refused session answers the page with its own code, `UNAUTHORIZED`, instead of
  `SERVER_UNAVAILABLE`; `script-src` keeps `blob:` (section 8.2).

Phase 4 as built (2026-12-21), and where it differs from the row above:

- Allow-list: `HOST_WORKFLOWS` adds Practice's `set_playing` (synth-mcp's `synthesize` and its
  chunk tool `read_audio_chunk`) and the Coach's `toggle_coaching` (pitch-mcp's
  `start_monitoring`, `push_audio_chunk`, `stop_monitoring`). The page's Practice and Coach
  adapters call a few tools the action map does not name; `ADAPTER_TOOLS` lists each with the page
  source that calls it (a test checks the source still names it): synth-mcp's `get_score_xml`
  and pitch-mcp's `load_score`, `list_sessions` and `get_score_for_session`. Left out on purpose:
  `start_practice` and `get_current_position` (they open or poll the server microphone).
  `starting_pitches` was left out in this phase too, because it answered its clip only as a file
  path; since synth-mcp 0.5.0 it answers an `audio_id`, and the follow-ups below allow it.
- Practice audio: `synthesize`'s `audio_id` is copied at once through `read_audio_chunk`, as
  `get_pdf`'s PDF is (1 MiB chunks, 64 MiB cap), and the page gets an audio reference in its place.
  The page's player pages the track through `read_audio_chunk`; on the local host the Studio's
  bridge (`apps/rehearsal-studio/hostBridge.ts`) answers those reads from one `read` of the
  reference instead, so the page never calls a chunk tool. It keeps the last two tracks.
- Server artifact ids as inputs: `get_score_xml` takes `audio_id`. The page passes the audio
  reference; the host checks it issued that reference for an artifact of the same server and sends
  the server its own id (`callPlan.ts`, `referenceStore.ts` `artifactReference`). The answer's
  `audio_id` becomes the reference again. A raw server id or another server's reference fails
  `RESOURCE_NOT_FOUND`.
- synth-mcp needs a soundfont to render. The host passes `SYNTH_SOUNDFONT_PATH` from its own
  environment to synth-mcp only (`launchConfig.ts` `SERVER_ENV`); no other server gets it.
- Coach, browser microphone only. `start_monitoring` is refused (`FEATURE_UNAVAILABLE`) unless
  `source` is `"pushed"`, and the Studio page on the local host disables the "this computer's
  microphone" choice and, when the browser microphone fails, says so and explains how to allow it
  instead of falling back (`practice-coach/coach.ts` `serverMicrophone: false`). Decision 10 first
  named pitch-mcp's server microphone as a fallback; the owner dropped that fallback on 2026-12-21,
  so none is built and none is planned.
- Sessions belong to a live socket (`coachSessions.ts` `CoachScope`): pitch-mcp's session tools
  run only on the live WebSocket, never through a plain `invoke`; a socket holds at most one
  session, and opening a second stops the first; a socket can use only the session it opened, and
  `list_sessions` shows it only that one. When the socket closes the host calls `stop_monitoring`
  for its session, also for a `load_score` still running at the close (`load_score` runs to its
  end, so its session can be stopped). A stop that fails (pitch-mcp busy or restarting) is
  retried by the host with backoff, whatever page is connected (`coachStopRetry.ts`
  `COACH_STOP_RETRY`: after 1, 2, 4, 8 and 16 seconds, about 31 seconds in all). The session keeps
  its place in the host-wide cap until the stop is confirmed (or pitch-mcp answers
  `SESSION_NOT_FOUND`), the pitch-mcp process it lived in has exited (no retry), or the retries are
  exhausted (one console line, with no session id). Retries stop at once when the host stops, and
  their timers never keep the process alive. A page sees nothing of this except the cap refusal.
- Pushes: before forwarding, the host checks each push's shape (integer sample rate 8 to 48 kHz,
  canonical base64, an even byte count, at most 1.25 s of audio), lets one push per socket run at
  a time and at most 25 per second (`SERVER_UNAVAILABLE` beyond), and at most 30 minutes of audio
  per session (`INVALID_INPUT` beyond). These match pitch-mcp's own limits, which still apply. A
  push also stays within the 64 KiB argument bound, which at 48 kHz is about 0.68 s. Pushed audio
  is held in memory only; nothing is written to the run folder.
- Latency of the host hop, measured on this computer (2026-12-21): with the fake pitch server
  (`coachLatency.test.ts`, 100 pushes of 100 ms at 16 kHz, budget 50 ms at the 95th percentile)
  about 2 ms at the median and under 3 ms at the 95th percentile; with the real pitch-mcp, 300
  pushes straight over stdio against the same pushes through the host and its WebSocket, the host
  added 0.7 ms at the median and 0.9 ms at the 95th percentile (7.0 ms against 6.3 ms, 8.7 ms
  against 7.8 ms).
- "Done when" is met by `apps/rehearsal-studio/e2e/local-host.spec.ts`: with the fake servers, the
  page plays the track the host copied and the Coach grades Chromium's fake microphone through the
  host; "with the real synth-mcp and pitch-mcp" (skipped without their environments or a soundfont)
  synthesizes a part, plays it and grades a 587 Hz tone fed as the fake microphone.
- Known limits: copied tracks stay in the run folder until the stop (each up to 64 MiB; uploads and
  copied results together are capped at 1 GiB a run, after which imports and exports are refused
  until the host is restarted); `read` answers a whole track in one response; when the browser microphone fails after
  `start_monitoring`, the server session stays open until the page stops it or the socket closes.

Phase 5 as built (2026-12-21), and where it differs from the row above:

- Allow-list: `HOST_WORKFLOWS` adds Edit's `apply_edit` (musicxml-abc-mcp's `musicxml_to_abc`,
  `validate_abc`, `apply_abc_edit`), Compare's `open_report` and the annotated variant of
  `prepare_export` (comparer-mcp's `compare_scores`, `get_diff_scores`), and Import's `run_import`
  (photo and PDF) and `rerun_recognition` (oemer and Audiveris): omr-mcp's `start_recognition`,
  `get_recognition_job`, `get_recognized_score` and `get_source_preview`. `ADAPTER_TOOLS` adds
  omr-mcp's `cancel_recognition` (`apps/rehearsal-studio/recognition.ts`). Left out on purpose:
  `recognize_sheet_to_file` and `export_diff_scores` (they write files and answer paths), and
  `recognize_sheet`, `recognize_sheets` and `abc_to_musicxml`, which no Studio workflow calls.
  `get_source_preview` is a chunk tool the page may name: the host reads the whole preview itself
  (at most 4 MiB, JPEG or PNG only) and answers an image reference, never a chunk.
- No paths, not even run-folder paths. The task allowed the host to pass omr-mcp paths of files it
  wrote in its own run folder, with omr-mcp's input root set to that folder. That was not needed:
  `start_recognition` takes base64 data URLs for images and `data:application/pdf;base64` for
  PDFs, so the page names its uploaded pages as references in `refs.images` (1 to 20 of them, 32
  MiB together) and the host sends their bytes as data URLs. No server receives a path from the
  host, and no input-root setting changed. A path-like value from the page still fails
  `PATH_REJECTED`.
- Uploads (`uploads.ts`): besides scores, the upload route takes `source-image` (PNG or JPEG) and
  `pdf`, checked by their first bytes (PNG and JPEG signatures, `%PDF-`). The kind asked for must
  match the content; SVG, HTML, GIF, WebP and anything else are refused (`UNSUPPORTED_FORMAT`),
  whatever the name. Pages are stored like scores (host-chosen names, mode 0600, created
  exclusively), bounded to 16 MiB each and counted against the run's 1 GiB cap. The page picks
  the `pdf` kind for a file named `.pdf` or typed `application/pdf`.
- Recognition jobs (`recognitionJobs.ts`): the job tools run on the live socket only
  (`FEATURE_UNAVAILABLE` otherwise). The page gets the host's own job id (`job-` and 32 hex
  digits), never omr-mcp's; another socket cannot name it (`RESOURCE_NOT_FOUND`). A socket runs
  one job at a time and at most 2 run host-wide (`MAX_LIVE_RECOGNITIONS`); a job runs for at most
  60 minutes. The host calls `cancel_recognition` when the page cancels, when the start's request
  is aborted, when the job runs out of time and for every job of a socket that closes, also a
  start still running at the close. After that the host answers the job's polls itself (`canceled`,
  or `failed` with "took longer than 60 minutes") and refuses its score (`CANCELED`), so a late
  result never reaches the page. Status answers carry only the known keys (state, progress, total,
  message, error, metadata, pages, warnings, page sources); a value that holds a local path is
  dropped, and a message or error that holds one is replaced by a plain one.
- Results: `get_recognized_score`'s MusicXML becomes a score reference (labeled after the first
  page, once per job) and leaves the data; the preview becomes a `source-image` reference.
  `discover` maps omr-mcp's health rows "Audiveris (optional)" and "PDF pages (optional)" to the
  `engine:audiveris` and `pdf` features when the row is `ok`; omr-mcp reports Audiveris `ok` also
  when it is not installed yet, because it downloads itself on first use. A reload ends the page's job: the new socket cannot name
  it, so the page forgets it (`RESOURCE_NOT_FOUND`).
- Edit: `musicxml_to_abc` takes the score reference; its `abc_id` is dropped from the answer, and
  `apply_abc_edit` refuses an `abc_id` input (it would name another export on the server).
  `apply_abc_edit` always runs with `return: "inline"` (another mode is refused), and its score
  becomes the next version of the parent's lineage, so the older version turns stale. A result
  that names a file (`*_path`) or holds no MusicXML is refused and nothing is kept.
  musicxml-abc-mcp puts a summary in the structured content and the score only in the text
  block's JSON; the host reads both for this tool only (`toolRules.ts` `scoreInText`).
- Compare: `compare_scores` takes both scores as references (`reference_xml`, `target_xml`). Its
  `diff_id` becomes a comparison reference (the comparison's JSON, without the id), and
  `get_diff_scores` takes that reference back; its two annotated scores come back as text (the
  comparison panes need it) and as score references. comparer-mcp names a `diff_id` only when its
  Diff Viewer page is packaged; from a checkout that has not run `npm run copy-assets`, the
  comparison comes back as data only, and the page shows the changes without annotated scores.
- Rules per tool live in one data table (`toolRules.ts`: reference inputs, score result fields,
  forced inline return, refused inputs, dropped results, id results), read by comparison of fixed
  keys; nothing is looked up from a request value and called.
- "Done when" is met by `apps/rehearsal-studio/e2e/local-host.spec.ts` "Import, Edit and Compare
  through the host (phase 5)", with fake omr-mcp, musicxml-abc-mcp and comparer-mcp over stdio: a
  page image is uploaded, recognized, recognized again (repeat), re-run with Audiveris and
  accepted; a recognition is canceled, and closing the page cancels a running one on omr-mcp; an
  ABC edit becomes the next version and two scores are compared. Every test checks that no local
  path, data URL or server id crosses the wire. The row's Node test is `recognition.test.ts`
  "calls cancel_recognition when the page cancels, and discards a late status and the score".
- Real run (2026-12-21, through `npm run studio-host` and the kit's `HttpStudioHost`): a 1240 x 1754
  PNG of `ui/test/fixtures/satb-4bars.musicxml` rendered by render-mcp was uploaded and recognized
  by oemer in about 195 s into a score reference with its preview; a second job was canceled; an
  ABC edit of the Soprano became version 2 and the old version was refused as stale; the two
  versions were compared, with annotated scores after `npm run copy-assets` and as data only
  before. No path crossed the wire.
- Fixed on the way: the page enabled "Cancel recognition" by matching words in the status text,
  so omr-mcp's own messages ("Recognition started.", "Processed 1 of 2 pages.") disabled it while
  the job ran. The recognition controller now says when a job is active.
- Known limits: recognition is slow on a CPU (minutes a page with oemer); a reload ends the
  running job instead of resuming it; at most 2 jobs run host-wide, so a start on a third socket
  is refused with `SERVER_UNAVAILABLE` until one ends; uploaded pages, previews and recognized
  scores stay in the run folder until the stop.

Phase 7 as built so far (2026-12-21), and what waits on the owner:

- Start command (decision 7: a script run from a checkout). `npm run studio-host` runs
  `packages/studio-host/bin/studio-host.mjs`, a plain JavaScript launcher, so that an older Node can
  still say what is wrong: it needs Node 22.18 or later (23.6 or later on the 23 line), the first
  versions that run the TypeScript source without a flag, and explains a missing `npm ci`. It then
  loads `cli.ts`. Before anything listens or starts, `preflight.ts` checks the configured servers:
  `uv` (and `uvx` for published servers) must be on `PATH`, or the start stops with how to install
  it; a checkout server without an environment, a folder that holds no server and a missing or
  wrong `SYNTH_SOUNDFONT_PATH` (Practice unavailable) are printed as notes and the host starts
  anyway. These messages go to the console only, never to the page. No runtime dependency was
  added, and no npm package is built or published.
- User guide: [run-rehearsal-studio.md](run-rehearsal-studio.md) (prerequisites, start and stop,
  what works, what does not yet, the security notes a user needs). It says the Studio is not
  released yet.
- Release evidence: the `studio-host` suite in `tools/release-evidence` is a checklist of one
  complete workflow in the real host (start, Setup, upload, View, PDF export, Practice, the Coach
  with the browser microphone, a stop that leaves nothing running; rows SH1 to SH8).
  `release-evidence check --suite studio-host <commit>` is blocked (`missing-note`) until a run is
  recorded on that commit (`tools/release-evidence/tests/test_cli.py` "TestStudioHost").
  `release-evidence suite-for studio-host` names the suite for whatever releases the host. The
  Studio host has no tag and no publishing workflow, so nothing in CI runs this gate: the first
  release is from a checkout only (decision 7) and is gated by the owner running the check. Should
  a publishing workflow ever be added, it must call the check as `publish.yml` does for the
  servers. No server release and no ordinary CI job needs this evidence.
- Coach hardening from the phase 4 security review: a session is forgotten only once pitch-mcp
  confirmed its stop (or answered `SESSION_NOT_FOUND`). A session that a new `load_score` replaces
  is no longer usable but stays owed: the host stops it before opening the next one, opens nothing
  while it is still owed (`SERVER_UNAVAILABLE`, "The previous Coach session could not be stopped
  yet."), and closing the socket stops every owed session. Across all sockets at most
  `MAX_LIVE_COACH_SESSIONS` (4) hold a Coach session at once; beyond that `load_score` is refused
  before pitch-mcp is called, and a place frees when a socket's session stops, or, after the socket
  closes, when the stop is confirmed or given up (bounded retries, above).
- Waits on the owner: recording the `studio-host` run on the release commit and pushing the note;
  phase 6, which the first release scope (decision 8) does not need. Distribution is decided
  (decision 7): checkout only, with no npm package and no publishing workflow. The `studio-host` evidence suite does not yet
  cover Import, Edit or Compare (phase 5).

Follow-ups after phase 5 (2026-12-21):

- Starting pitches: synth-mcp 0.5.0's `starting_pitches` answers its clip as `audio_id` and
  `byte_length` in the structured content (no path there), read with `read_audio_chunk` like a
  `synthesize` track. `ADAPTER_TOOLS` allows it (called from `practice-player/player.ts`). The
  host copies the clip at once into an audio reference and hands the page the reference's id as
  the `audio_id`, as for a track; `output_path` and `musicxml_path` are refused with
  `PATH_REJECTED` before synth-mcp is called. Without a clip (`audio_unavailable`, no
  `audio_id`) the answer passes as data and the page shows the note names only. The Studio's
  bridge keeps the latest clip apart from the two tracks it keeps, so asking for the starting
  pitches never drops a playing track; the player reads the clip through the bridge (one `read`
  of the reference) and plays it from a `data:` URL.
- Compressed MusicXML (`.mxl`) uploads (`mxl.ts`, `uploads.ts` `prepareUpload`): a score upload
  whose first bytes are `PK\x03\x04` is unpacked by the host, with no new dependency (a minimal
  ZIP reader on `node:zlib`). Only the contained score is kept, as a normal score reference; the
  archive is never passed to a server or kept. The upload is bounded by the 16 MiB upload limit
  and the inflated score by the same 16 MiB score limit. The reader takes the central directory
  only from an archive on one disk, without ZIP64, with at most 64 entries, none encrypted, each
  stored or deflated; an entry with a data descriptor is read with the directory's size and
  CRC-32. The score is the first `rootfile` `full-path` of `META-INF/container.xml` (read by a
  bounded, linear scan of at most 64 KiB, no XML parser), else the single top-level `.musicxml`
  or `.xml` entry outside `META-INF/`. An entry name is only looked up in the directory, never
  used as a path; an archive with a name that climbs (`..`), starts with `/`, holds a backslash or
  NUL, or names one entry twice is refused as a whole. Inflating stops at the declared size (at
  most the score limit), so an archive that inflates to more allocates no more than that; the
  size and the CRC-32 must match. The score then passes the same checks as a plain upload (UTF-8,
  no NUL, the safe DOCTYPE, a score root); an archive inside the archive is not unpacked. Every
  refusal has a fixed message (`UNSUPPORTED_FORMAT`, or `FILE_TOO_LARGE` for a score over the
  limit), with nothing from the archive in it. The page's file picker accepts `.mxl`; the page
  has no drop zone.
- The library (`library.ts`, `libraryLocation.ts`; owner decisions of 2026-12-21): scores kept
  between runs. See "The Studio library" below.

The Studio library (follow-up after phase 5):

- Where: the operating system's per-user application data folder, in
  `sheet-music-studio/library` (Linux and other Unix systems: `$XDG_DATA_HOME` when it is an
  absolute path, else `~/.local/share`; macOS: `~/Library/Application Support`; Windows:
  `%LOCALAPPDATA%`, else the profile's `AppData\Local`). `--library DIR` moves it and
  `--no-library` turns it off (they cannot be combined); `--check` runs keep nothing. The location
  is launch configuration only: no request can read, set or change it, and the page never learns
  it. The script prints it on its own console (`Library: <folder>` or `Library: off`).
- What: scores only. A score the page uploads (plain or `.mxl`), the score an ABC edit produces
  (`apply_abc_edit`) and a recognized score (`get_recognized_score`) are kept with their id,
  lineage, version, label, kind, provenance, size and the time they were kept (`toolRules.ts`
  `KEPT_SCORES`). Audio, PDFs, page images, previews and comparisons are never kept; they are made
  again when needed. A kept score keeps its reference id in later runs, so the page's stored
  recent scores and resume data still work after a restart.
- How: the folder must be a real directory (not a symbolic link) owned by the current user and
  not writable by the group or others (POSIX); the host creates it with mode 0700 when it is
  missing, and refuses it otherwise (with `--library` the start stops; for the default folder the
  run keeps nothing and says why on the console). Each score is one file under a random name the
  host chooses, created exclusively with mode 0600 and `O_NOFOLLOW`; it is read through an
  `lstat` check and an `O_NOFOLLOW` open, and must still be the same regular file of the recorded
  size. `index.json` is written atomically (a new temporary file, then a rename). On load every
  entry is checked: unknown keys are dropped, the id must have the host's format (`ref-` and 32
  hex digits), the file name the host's own format, the file must be a regular file in the folder
  with the recorded size, and its content must pass the score check (`checkScoreText`) again. A
  corrupt, linked or oversized (over 16 MiB) index is ignored with a note on the console; it never
  stops the host.
- One Studio at a time (`libraryLock.ts`): after the folder checks, and before the index is read or
  the folder swept, the host takes the folder's lock, `library.lock`, created exclusively
  (`O_CREAT|O_EXCL|O_NOFOLLOW`, mode 0600) and holding small JSON: the host's pid, a random
  instance id, the start time and the computer's host name (`os.hostname()`; left out when it is
  not 1 to 255 plain visible ASCII characters). A second host over the same folder, whether the default folder
  or one `--library` names, starts and serves everything but has no library: it never sweeps,
  writes the index or writes a score there, keeps nothing after the run, prints `Library: in use
  by another Studio on this computer; scores are not kept after this run.` and exits as usual
  (this is not an error; an unusable folder still stops a `--library` start with exit code 2).
  A pid means something only on the computer (and pid namespace) that wrote it, so a lock that
  names another host name is held whatever its pid: it is never stale and never moved aside, and
  the host runs without a library as for a live holder on this computer. A lock that names no host
  name (written before locks named one) is checked by its pid as before, so an upgrade strands no
  one. The host name is an optional field of lock version 1 rather than a version 2: an older
  Studio still reads a new lock as a lock instead of replacing it after 5 seconds as content it
  does not know. A host field that is present but not a string of 1 to 255 plain visible ASCII
  characters makes the content not a lock. The host name never reaches the page or the API.
  A lock on this computer whose pid is not a running process (signal 0; "not permitted" counts as
  running), or whose content is not a lock and that is older than 5 seconds, is stale: it is moved aside
  under a unique name, checked to be the same stale content and removed, and the lock is created
  again exclusively. After writing its lock the host reads it back and goes on only when it names
  its own instance id, so two hosts replacing one stale lock at the same moment end with one
  holder. Every write to the library checks the lock is still the host's; that check is best
  effort, since a moment passes between checking the lock and writing, as in any advisory lock. A
  lock path that is a
  link, a folder or another user's file is never followed or touched; the run then keeps nothing
  and says why on the console. The lock is released (removed only while it still names this
  instance) when the host stops, Ctrl+C and SIGTERM included; a crash leaves a stale lock, which
  the next start replaces. `--check` and `--no-library` runs take no lock. The lock file is never
  listed, swept, counted toward the cap or named by the index.
- Caps: at most 2 GiB together, and one score at most the 16 MiB score limit, both checked before
  anything is written; the run folder's own 1 GiB cap stays separate. When the library is full a
  new score is refused (`FILE_TOO_LARGE`, "The Studio library is full (2 GiB), so this score
  cannot be kept.", with the hint to delete scores from the Library list) and nothing of it is
  kept, in the library or in the run. Nothing is ever removed from the library automatically; the
  run folder is still swept at stop and start as before.
- The API: two routes behind the same token, Host and Origin checks as every other,
  `/api/library` (`listLibrary`: the kept scores newest first, the bytes used, the cap and whether
  it is full; `available: false` when the run keeps nothing, with `reason: "in_use"` when another
  Studio holds the library, and never a path, pid or instance id) and `/api/library/delete`
  (`deleteFromLibrary`: one version, or every version of its lineage with `wholeLineage`). A
  deleted, forged or never issued id answers `RESOURCE_NOT_FOUND`. The kit declares them in
  `StudioLibrary.ts`, an optional port beside `StudioHost`.
- The page: a "Library" list (`apps/rehearsal-studio/hostLibrary.ts`, `hostLibraryDom.ts`) above
  the workflow tabs, shown only when the host keeps scores. Each row shows the label, version and
  date, with Open, Delete and, for a score with more than one kept version, Delete all versions;
  every delete asks for confirmation. It shows the space used and, when the library is full, says
  so and asks to delete scores. Kept scores are also added to the page's own score list. When
  another Studio holds the library the list shows "not kept this run" and a short notice that
  another Studio on this computer is using the library and scores from this session are not kept;
  with `--no-library` it stays hidden.
- Known limits: one Studio host per library folder at a time, held by the lock above. A pid
  reused by an unrelated process can make a stale lock look held; that only makes the next host
  run without a library. A lock written on another computer (a library folder on a network share
  or a bind mount shared by containers) is never taken over automatically, even after that
  computer's Studio crashed. To recover, close every other Studio, on this computer and on any
  other that uses the folder; if none is running anywhere, delete `library.lock` in the library
  folder and start the Studio again. Two computers or containers with the same host name over one
  folder are told apart by pid only, and an older Studio still checks a new lock by its pid only.
  The per-write lock check is best effort (see above). The lock relies on exclusive
  create, which some network file systems do not honor; Windows has no `O_NOFOLLOW` (an `lstat`
  check stands in) and its signal-0 check is Node's emulation. Only the library folder itself is checked, not the folders above
  it; a file the index does not name (left by a host killed between writing the file and the
  index) and a leftover index temporary are removed when the library opens, only if they are
  regular files directly in the folder with the host's own name formats and the index could be
  read (an unreadable index removes no score file); kept scores are stored unencrypted and
  outlive the run, so anyone who can read the user's files can read them; when a score cannot be written to the library it is refused, not kept for
  the run only; the page uses the same reference ids across runs, so anyone who learns an id from
  an earlier run's page can use it in a later run of the same host (it still needs the run's
  token).

Dependencies outside this plan: Core C3 cleanup for generated files
(`sheet-music-mcp-core/docs/remediation-plan.md:25`) and the MCP Apps plan phases 1 and 2
(`ui/docs/rehearsal-studio-remediation-plan.md:51-53`).

## 6. Decisions

The owner answered the open questions on 2026-12-21 and approved option C. Where the owner was not asked individually,
the suggested default was taken; the owner may revise those.

| # | Question | Decision | Decided by |
|---|----------|----------|------------|
| 1 | Architecture: A, B, C or D | **C**, the local Studio host; an extension shell may follow later | Owner |
| 2 | Host language and location | TypeScript in `ui/packages/studio-host`, because the contract types live in `ui/` and the stdio client is already used there | Default taken, owner may revise |
| 3 | How servers are launched | Both, from one config file: `uvx <server>` for published packages, `uv run --directory <server>` for local checkouts | Default taken, owner may revise |
| 4 | Assistant (Kratt) | No assistant in the first release (`assistant: "not_configured"`); revisit after coaching works | Owner |
| 5 | Library location and retention | Generated server outputs follow the 30-day rule (`SHEET_MUSIC_OUTPUT_RETENTION_DAYS`, being added to the core). The host's library keeps scores only, in the per-user application data folder (`sheet-music-studio/library`), private to the user, at most 2 GiB, kept until the user deletes them; `--library DIR` moves it and `--no-library` turns it off (decided 2026-12-21; section 5, "The Studio library") | Owner |
| 6 | Stop shipping the Studio page in the six wheels (STU-1 option A) | Yes, in phase 0 (saves about 53 MB across six wheels, `rehearsal-studio-remediation-plan.md:31`) | Default taken, owner may revise |
| 7 | Distribution of the host | The first release is checkout only: a script run from a checkout of this repository, with no npm package and no publishing workflow (decided 2026-12-21; earlier default: an npm package once phase 7 passes) | Owner |
| 8 | First release scope | View, Practice and Coach (phases 0 to 4); import, edit and compare later | Owner |
| 9 | Network exposure | Loopback only; LAN access would need its own security review | Owner |
| 10 | Microphone source in Coach | Browser microphone pushed through the host, only. The server-microphone fallback is dropped (decided 2026-12-21; earlier default: pitch-mcp's server microphone as the fallback the Practice Coach has). When the browser refuses the microphone, the page explains how to allow it; `start_monitoring` with any other source stays refused (`FEATURE_UNAVAILABLE`) | Owner |

## 7. Run it

The host is a checkout script; the user guide is [run-rehearsal-studio.md](run-rehearsal-studio.md).
From `ui/`, after `npm ci` and `npm run build` (Node 22.18 or later, which runs the TypeScript source
directly; `uv` on `PATH`; for checkout servers, `uv sync --frozen` in each server folder first, or
the first start does it; `SYNTH_SOUNDFONT_PATH` set to an SF2 file for Practice):

```bash
npm run studio-host                                   # serve the Studio; all six servers from this checkout
npm run studio-host -- --port 4180                    # a fixed port on 127.0.0.1 (default: a free one)
npm run studio-host -- --config studio-host.json      # per server: uvx or a checkout folder
npm run studio-host -- --server-logs                  # also show the servers' own logs
npm run studio-host -- --library ~/choir-scores       # keep scores between runs in this folder
npm run studio-host -- --no-library                   # keep no scores after the run stops
npm run studio-host -- --check                        # print each server's health once, then stop
```

A config file names only the source of each server it lists; a server it leaves out is not
configured. Checkout folders are relative to the config file:

```json
{
  "servers": {
    "render-mcp": { "source": "checkout", "directory": "../render-mcp" },
    "synth-mcp": { "source": "uvx", "version": "0.4.0" }
  }
}
```

Before it starts anything the script checks these prerequisites (phase 7 notes in section 5): a
Node that is too old, packages that are not installed, a page that is not built or `uv` missing
from `PATH` stop it with one line that says what to do; a server without its environment and a
missing soundfont are printed as notes, and it starts anyway.

By default the script serves the page and prints the address to open; the address holds no token.
Servers start when the page first asks for them (opening the page runs discovery):

```text
Rehearsal Studio: http://127.0.0.1:41873/
Open this address in a browser on this computer. Servers start when the page first asks for them; a first start can take minutes while uv installs them.
Press Ctrl+C to stop the Studio and every server.
```

The Setup tab then shows each server's health report. Refused requests are logged on stderr, one
line each with the method, the route and the reason, never a token or a body. Ctrl+C or SIGTERM
stops the page and every server and exits with status 130 or 143.

With `--check` the script starts the servers (a first start can take minutes while uv installs
them), prints one row per server and stops them all:

```text
Starting 6 servers. A first start can take minutes while uv installs them. Press Ctrl+C to stop.

Server            Availability  Health     Tools
omr-mcp           reachable     degraded   11
render-mcp        reachable     ready      8
synth-mcp         reachable     not ready  8
musicxml-abc-mcp  reachable     ready      8
pitch-mcp         reachable     degraded   12
comparer-mcp      reachable     ready      12
Assistant: not configured (no assistant in this release)
Stopped all servers.
```

The health column is each server's own `health_check` status on this computer; the server's
Setup Doctor report says why a server is degraded or not ready. Ctrl+C at any point stops every server, including ones still starting, and exits
with status 130. In both modes each run gets a new temporary folder, removed afterwards, that holds
the host's references (uploads and copied results). Server output goes there too, unless
`--output-root` names another folder; folders left by runs that were killed hard are removed at the
next start (section 8). Scores kept in the library (section 5, "The Studio library") live outside
the run folder and are never removed by a stop or a start.

## 8. Security model

The host runs on the user's computer and reaches only that computer (decision 9). Each measure has
a test in `ui/packages/studio-host/src/` (paths below are relative to it) or in the kit, and the
test fails when the measure is removed.

### 8.1 Servers and the host core

| Measure | Test |
|---------|------|
| Only the six known servers start, each with a fixed command and argument list (`uv run --frozen --directory <folder> <server>` or `uvx <server>[==<version>]`), never through a shell. A config with another server name, a `command`, `args` or any other field, or a version that is not a plain version string, is refused. No request can set or change the config: it is read once at start, and the API has no route for it. | `launchConfig.test.ts`; `host.test.ts` "builds launches from the config"; `http/routes.test.ts` "offers the StudioHost methods only" |
| Children receive a fixed set of environment variables (path, home, locale, temporary folder, uv cache, certificate settings) plus their own output root, and synth-mcp its `SYNTH_SOUNDFONT_PATH`; nothing else from the host's environment, and no `VIRTUAL_ENV`. Proxy variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and the lower-case forms) reach servers started with uvx only, never checkout servers. | `launchConfig.test.ts` "passes only a fixed set of variables", "passes proxy settings to published packages only", "passes synth-mcp its soundfont setting, and no other server" |
| The host calls only tools on a per-server allow-list: `health_check` everywhere, the tools the Studio's action map names for View, PDF export, Practice, the Coach, Edit, Compare and Import, and the few the adapters call besides (`cancel_recognition` among them), each listed with the page source that calls it. No allowed tool writes a server file, returns a path or needs one; the server-microphone tools (`start_practice`, `get_current_position`), `recognize_sheet_to_file` and `export_diff_scores` are left out; chunk tools are for the host's own reads, never the page's, except `get_source_preview`, which the host reads whole and answers as an image reference. An unknown server or a tool outside the list is refused (`TOOL_UNAVAILABLE`) before any server is started or called. | `allowlist.test.ts` (including "leaves out the tools that open the server microphone, write a file or read a path", "lists, for each adapter tool, the page source that calls it"); `callPlan.test.ts` "refuses an unknown server, a tool outside the allow-list and a chunk tool"; `host.test.ts` "refuses an unknown server", "refuses a tool outside the allow-list", "refuses the page a chunk read" |
| Recognition jobs belong to one live socket: the job tools run on the live socket only; the page holds the host's job id, never omr-mcp's, and another socket cannot name it; one job per socket and at most 2 host-wide; at most 60 minutes a job. The host calls `cancel_recognition` when the page cancels, when the start is aborted, when the time runs out and for every job of a closed socket (also a start still running at the close); after that it answers the job's status itself and refuses its score, so a late result never reaches the page. Status answers carry only known keys, and none that holds a local path. | `recognition.test.ts` "runs on a live socket only", "keeps another socket from naming the job", "calls cancel_recognition when the page cancels, and discards a late status and the score", "cancels a job whose start the page aborted", "cancels every running job when its socket closes", "cancels a job that runs longer than the bound", "runs one job per socket and at most 2 across sockets", "polls with the server's id, and shows the page only the known status keys, with no path", "RecognitionScope"; `e2e/local-host.spec.ts` "canceling a recognition cancels the job on omr-mcp, and closing the page cancels a running one" |
| Server ids that name something on the server never reach the page: `musicxml_to_abc`'s `abc_id` is dropped and `apply_abc_edit` refuses one; `compare_scores`' `diff_id` becomes a comparison reference that `get_diff_scores` takes back for that server only. Scores in results (`apply_abc_edit`, forced to `return: "inline"`; `get_recognized_score`; `get_diff_scores`) become score references; a result that names a file instead (`*_path`) or holds no MusicXML is refused and nothing is kept. | `editCompare.test.ts` "never hands the page the server's abc_id", "refuses an abc_id input", "asks for the score inline even when the page names no return mode, and refuses any other mode", "refuses a result that names a file instead of carrying the score", "hands the page a comparison reference in place of the server's diff_id", "answers get_diff_scores for the comparison reference only"; `recognition.test.ts` "refuses a recognized score that is not MusicXML, and a preview that is not an image"; `e2e/local-host.spec.ts` phase 5 (no server id on the wire) |
| A server's artifact id (`synthesize`'s and `starting_pitches`' `audio_id`) is copied at once and never reaches the page; where a tool takes one back (`get_score_xml`), the page passes the reference and the host sends the id only for a reference it issued for that server's artifact. | `referenceStore.test.ts` "remembers a server's artifact id for that server only"; `callPlan.test.ts` "takes an artifact input only as a reference this host issued", "refuses a server's own artifact id"; `host.test.ts` "copies synthesize's WAV through read_audio_chunk", "LocalStudioHost starting pitches" (the clip copied, no clip, `output_path` refused), "answers get_score_xml for an audio reference it issued", "refuses get_score_xml for an id it did not issue" |
| The server microphone is never turned on from the page: `start_monitoring` is refused unless its source is the pushed browser audio. | `coachSessions.test.ts` "refuses start_monitoring unless the source is the pushed browser audio"; `host.test.ts` "never turns on the server microphone from a page request"; `apps/practice-coach/coach.test.ts` and `e2e/local-host.spec.ts` (the choice is disabled; only `"pushed"` is sent) |
| Coach sessions belong to one live socket: session tools run on the live socket only; one usable session per socket (a new one stops the old); a socket uses and lists only its own session; the session is stopped on pitch-mcp when the socket closes, also one that opens after the close. A session is forgotten only once pitch-mcp confirmed its stop: a replaced session whose stop failed stays owed, no new session opens while it is owed, and the close stops every owed session. A stop that fails after the close is retried with bounded backoff and the session keeps its place in the cap until the stop is confirmed, the pitch-mcp process has exited or the retries ran out. At most 4 sockets hold a Coach session at once, host-wide (`MAX_LIVE_COACH_SESSIONS`). | `coachSessions.test.ts` "CoachScope", "CoachSessionCap"; `host.test.ts` "runs the Coach's session tools on a live socket only", "opens a session, forwards the pushes for it only, and stops it when the socket closes", "keeps a socket from using another socket's session", "holds one session per socket", "stops a session that opens after its socket has closed", "keeps the session a new load_score replaces while pitch-mcp is unreachable", "opens no new session while the one it replaces has not stopped", "holds at most 4 Coach sessions across live sockets"; `coachStopRetry.test.ts`; `host.test.ts` "LocalStudioHost Coach stop retries"; `http/server.test.ts` "gives each live socket its own scope"; `coachLatency.test.ts` (a real stdio server sees the stop) |
| Microphone pushes are checked before they are forwarded: 16-bit mono PCM, integer rate 8 to 48 kHz, canonical base64, at most 1.25 s each; one at a time per socket, at most 25 per second and 30 minutes per session. Pushed audio is never written to disk. | `coachSessions.test.ts` "checkPush", "lets one push run at a time", "bounds the push rate", "bounds the audio pushed into one session"; `host.test.ts` "refuses a malformed push"; `coachLatency.test.ts` (no file appears in the run folder) |
| Tool arguments are bounded to 64 KiB; a single message from a server to 32 MiB. Inputs the tool does not have, inputs given twice and missing required inputs are refused. | `host.test.ts` "refuses arguments larger than the request bound"; `callPlan.test.ts` "refuses an input the tool does not have", "refuses arguments that are not a plain object or larger than 64 KiB" |
| Servers never receive a path from the page or the host: an input named like a path, or any argument value that names a local file, is refused with `PATH_REJECTED`; a score reference is replaced by the score's text, and uploaded page images and PDFs (`refs.images` of `start_recognition`, 1 to 20 references, 32 MiB together) by base64 data URLs. No server's input root was widened. | `callPlan.test.ts` "refuses a path input by name", "refuses any argument value that names a local file", "puts a score reference's text where the tool takes the score"; `recognition.test.ts` "sends the pages to omr-mcp as data URLs", "refuses images given as values, paths or other references"; `e2e/local-host.spec.ts` phase 5 (no path or data URL on the wire); `host.test.ts` "refuses a path input and an outdated parent before calling the server" |
| References handed to the page are opaque ids (`ref-` and 32 random hex digits), never paths, and labels never read as paths. Only a reference this host issued, matched exactly (id, lineage, version, kind), is accepted; an outdated `parent` fails `STALE_REFERENCE`. A server's artifact id never reaches the page. | `referenceStore.test.ts` "hands out opaque, unguessable ids", "refuses a label that would read as a path", "finds only the exact reference it issued", "continues a lineage"; `callPlan.test.ts` "refuses a reference this host did not issue", "refuses a parent it did not issue, and an outdated parent"; `host.test.ts` "copies get_pdf's artifact through read_pdf_chunk and hands the page a PDF reference in place of the server's id" |
| Reference content lives only in `<run folder>/references` (mode 0700), in files mode 0600 created exclusively (never through an existing file or link), under names the host chooses; the folder is removed at the stop. | `referenceStore.test.ts` "keeps content in its own folder", "never writes through a file or link that is already there", "refuses to open an existing folder"; `cli.test.ts` "keeps references in its own run folder, removed at the stop" |
| Uploads: MusicXML scores (UTF-8, no NUL, a `score-partwise` or `score-timewise` root), PNG or JPEG page images and PDFs, each checked by its content (signature bytes; the kind asked for must match; SVG, HTML and anything else refused), at most 16 MiB each; the client's file name becomes only a label (base name, control characters removed, at most 100 characters). Server artifacts the host copies are bounded to 64 MiB and checked chunk by chunk; a refused or aborted copy keeps nothing. | `uploads.test.ts` (including "refuses SVG, HTML, other images and anything else, whatever the name or the kind asked for", "prepareUpload: compressed MusicXML (.mxl)"); `recognition.test.ts` "keeps page images and PDFs under names it chooses, typed by their content"; `artifactCopy.test.ts`; `host.test.ts` "stores an uploaded score in its own folder under a name it chooses", "refuses content that is not a score, a kind it does not import, and a file over the bound", "refuses an artifact larger than the bound and keeps nothing of it", "discards the product of a call aborted while its artifact is read" |
| Compressed MusicXML (`.mxl`) is unpacked by the host and only the contained score is kept; the archive reaches no server and is not stored. Recognized by its first bytes; one disk, no ZIP64, at most 64 entries, no encryption, stored or deflate only; the score found through `META-INF/container.xml` (a bounded linear scan) or as the single top-level score; entry names never used as paths, and an archive with a climbing, rooted, backslash or NUL name or a repeated name refused; inflating stops at the declared size, at most 16 MiB, and the size and CRC-32 must match; the score then passes the plain upload's checks. No new runtime dependency. | `mxl.test.ts` (each limit: "refuses more than 64 entries", "refuses encrypted entries", "refuses ZIP64 and multi-disk archives", "refuses compression methods other than stored and deflate", "refuses entry names that climb, start at the root, use backslashes or hold NUL, wherever they are", "stops inflating at the cap", "refuses a CRC-32 or a size that does not match the content"); `uploads.test.ts` "checks the contained score exactly as a plain upload"; `host.test.ts` "unpacks a compressed MusicXML (.mxl) upload and keeps only the contained score, never the archive"; `e2e/local-host.spec.ts` ".mxl file picked in the browser" |
| The library's location is launch configuration only (`--library`, `--no-library` or the per-user default): no request can read, set or change it, and neither the listing, an error nor anything else sent to the page names it. The API has a list route and a delete route only. | `libraryLocation.test.ts`; `cli.test.ts` "moves the library with --library and turns it off with --no-library", "keeps its library in the folder --library names, prints it to the console only and never removes it"; `http/routes.test.ts` "offers the StudioHost methods only"; `libraryHost.test.ts` (no path in any answer); `e2e/local-host.spec.ts` "a score kept in the library is found again after the host restarts" (no path on the wire) |
| The library folder must be a real directory owned by the current user and not writable by the group or others (POSIX); the host creates it with mode 0700. Scores are files mode 0600 under host-chosen random names, created exclusively without following a link, and read only while they are the same regular file. | `library.test.ts` "creates its folder privately", "never writes through a file or link that is already at the chosen name", "reads a kept score only while it is the same regular file"; `cli.test.ts` "refuses an unsafe --library" |
| One host at a time keeps scores in a library folder: the lock (`library.lock`, exclusive create, `O_NOFOLLOW`, mode 0600) is taken after the folder checks and before the index is read or the folder swept; a host without it never sweeps, writes the index or writes a score. A stale lock (dead pid, or not a lock and older than 5 s) is replaced and confirmed by instance id; a lock path that is a link or not a regular file is never followed and leaves the run without a library. The page learns only `reason: "in_use"`, never the path, pid or instance id. | `libraryLock.test.ts`; `library.test.ts` "one host at a time"; `libraryHost.test.ts` "keeps nothing in a second host over a library another host holds"; `http/routes.test.ts` "answers that the library is in use"; `cli.test.ts` "runs a second Studio over a library another Studio holds without the library", "takes no library lock in a --check run"; `e2e/local-host.spec.ts` "a second host over a library another host holds says so" |
| The library index is written atomically and checked entry by entry on load (unknown keys dropped; id and file name in the host's formats; a regular file in the folder with the recorded size; content passing the score check again); a corrupt, linked or oversized index is ignored with a note and never stops the host. | `library.test.ts` "checks every index entry", "ignores a corrupt, linked or oversized index with a note, and never throws"; `libraryHost.test.ts` "does not offer a kept score whose file was changed behind the host's back" |
| The library keeps scores only, at most 2 GiB together and one score at most 16 MiB, both checked before writing; a score that does not fit is refused with a message that names no path, and nothing of it is kept. A deleted or forged id is `RESOURCE_NOT_FOUND`; deleting one version keeps the others unless the whole lineage is asked for. Nothing is removed automatically. | `library.test.ts` "enforces the total cap and the per-score cap before writing anything", "removes one version and keeps the others, or the whole lineage when asked"; `libraryHost.test.ts` "keeps scores only", "refuses a new score when the library is full", "deletes one version and keeps the others; a deleted or forged id is then not found", "deletes a whole lineage when asked", "finds uploaded and edited scores again in a new run"; `http/server.test.ts` "is required on every API request" (the library routes included) |
| `deliver` writes nothing on the computer: it names the file, and the page offers the content as a browser download. | `host.test.ts` "names a delivery from the base name it was given, with the kind's extension, and writes nothing"; kit `HttpStudioHost.test.ts` "never reports a delivery it cannot offer"; `apps/rehearsal-studio/browserFiles.test.ts` |
| At most 12 tool calls run at once and 48 wait; more are refused as busy. Every tool call, discovery's included, has a timeout (120 s) and is aborted when it runs out. | `callLimiter.test.ts`; `host.test.ts` "gives every tool call a timeout", "bounds the number of tool calls running at once" |
| Errors returned to the page carry no absolute path (POSIX, home, Windows, UNC or `file:` URL) and at most 500 characters, including the reason a server did not start. A host method that throws reaches the page as a fixed message, never its text or stack. | `publicMessage.test.ts`; `host.test.ts` "strips absolute paths"; `pool.test.ts` "keeps absolute paths out of the reason"; `http/server.test.ts` "keeps a host failure's message, paths and stack out of the answer" |
| Each server child is the leader of its own process group (POSIX). Stopping closes stdin, then sends SIGTERM to the group, then SIGKILL to the group, so `uv` and the Python server it started both end; when the leader exits, whatever is left in its group is killed, but only while the group still has members, so a reused group id never receives a signal. On SIGINT and SIGTERM the host stops every child, including starts in flight. | `processTransport.test.ts`; `connection.test.ts` "ends a server that ignores the polite stop together with its child process" and "ends a child that outlives a server which stopped politely" (a real two-level process tree whose child ignores SIGTERM), "kills a child that ignores the end of stdin and SIGTERM"; `pool.test.ts`; `host.test.ts` "stops every child"; `shutdown.test.ts`; `smoke.integration.test.ts` |
| Each run writes under a new temporary folder (`sheet-music-studio-*`, mode 0700) holding the owner's process id. At start the host removes leftovers of runs killed hard: only its own prefix, owned by the current user, older than one hour, whose owner is not running; symbolic links are never followed. | `runFolders.test.ts`; `cli.test.ts` "removes leftover run folders" |
| No network use beyond what `uv` and `uvx` do to install a server; no secrets are read or stored. No third-party runtime dependency was added for the listener (Node's `http` and `crypto`). | Review: the package imports no HTTP client; `package.json` |

### 8.2 The loopback listener

| Measure | Test |
|---------|------|
| The listener binds to 127.0.0.1 (or ::1) only. No option, config field or environment variable names another address: the CLI refuses `--listen`, `--host`, `--address` and `--bind`, the config refuses any such field, and `startStudioServer` refuses `0.0.0.0`, `::`, a LAN address or a name. | `http/loopback.test.ts`; `http/server.test.ts` "listens on 127.0.0.1 by default", "refuses to listen on any address that is not loopback"; `cli.test.ts` "has no option that changes the listening address"; `launchConfig.test.ts` "has no field for the listening address or port" |
| Every request, the WebSocket upgrade included, must carry a `Host` header that is `127.0.0.1`, `localhost` or `[::1]` with the bound port (DNS rebinding), and an `Origin` that is absent or exactly `http://<that host>`. | `http/hostHeader.test.ts`; `http/originHeader.test.ts`; `http/server.test.ts` "refuses a request whose Host is not a loopback name", "refuses a foreign Origin on the page, the API and the WebSocket upgrade"; `apps/rehearsal-studio/e2e/local-host.spec.ts` "a page from another origin can neither read the API nor open the live socket" |
| A per-run session token: 256 bits from `crypto.randomBytes`, held in memory only. Every API request carries it in the `x-studio-token` header and the WebSocket upgrade as the subprotocol `token.<token>` beside `sheet-music-studio.v1`; it is compared in constant time (`timingSafeEqual` on SHA-256 digests). It is never in a URL and never logged: the printed address holds none, and refusal log lines name only the method, a known route and a fixed reason. | `http/sessionToken.test.ts`; `http/server.test.ts` "is required on every API request and on the WebSocket upgrade", "differs on every run and never appears in the log"; `cli.test.ts` "never prints the token"; kit `HttpStudioHost.test.ts` "token in a header and nowhere in the URL", "token as a subprotocol, never in the URL" |
| How the page gets the token: the host serves `GET /` with the token in `<meta name="sheet-music-studio-session">` in the page's real head (a commented-out `<head>` is skipped, and an unterminated comment fails closed; the scan lowercases ASCII letters only, so offsets stay right); the page reads it once and removes the element. Only a request that passes the Host and Origin checks gets the page, and a request whose `Sec-Fetch-Site` is `cross-site` or `same-site` (another site's link, frame or fetch) is refused. Other web pages cannot read the response (no CORS header, `frame-ancestors 'none'`). | `http/pageDocument.test.ts` "puts the token in the real head, never in a commented-out one", "fails closed when a comment before the head never ends", "keeps offsets when characters before the head change length in lower case"; `http/server.test.ts` "carries the session token in the document", "refuses the page to another site's fetch, frame or navigation"; kit `HttpStudioHost.test.ts` "takeSessionToken"; `e2e/local-host.spec.ts` (the element is gone after load) |
| API bodies are JSON objects of at most 256 KiB (`413` with "The request is larger than 256 KiB."); other content types are refused (`415`). Live messages are text of at most 256 KiB; binary, unmasked or oversized frames close the socket. At most 8 live sockets and 32 calls per socket. The upload route `/api/import` takes `application/octet-stream` only (`415` otherwise), at most 16 MiB (`413` with its own message, before the host sees it), with a kind header and a URL-encoded file name of at most 1024 characters (`400` otherwise), behind the same token, Host and Origin checks. | `http/requestBody.test.ts`; `http/webSocket.test.ts`; `http/server.test.ts` "refuses a body larger than the bound", "refuses a live message larger than the bound and live sockets beyond the limit", "refuses a file larger than the upload bound with its own message", "refuses an upload without the token, from another origin, as JSON or without a kind or a readable name" |
| A request without the right token, or refused by the Host or Origin check, answers `401` or `403` with the code `UNAUTHORIZED`, so the page says the session ended instead of reporting a server outage. | `http/server.test.ts` "is required on every API request", "refuses a request whose Host is not a loopback name"; kit `HttpStudioHost.test.ts` "shows the host's own error and explains a refused session with its own code" |
| The page's response: a Content-Security-Policy of `default-src 'none'`, scripts only by their SHA-256 hashes plus `'wasm-unsafe-eval'` (Verovio) and `blob:` (the Coach's AudioWorklet module; a worklet module is governed by `script-src`, not `worker-src`, and without `blob:` there Chromium refuses to load it, so it cannot move to the narrower `worker-src`), styles inline, images, fonts and media from the page itself or `data:`/`blob:`, connections to its own origin and its own `ws://` address only, `frame-ancestors`, `base-uri`, `form-action` and `object-src` `'none'`; `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin`; `Permissions-Policy` allowing the microphone and clipboard writes for this origin only (STU-3). No response carries an `Access-Control-*` header, and a preflight is refused. | `http/responseHeaders.test.ts`; `http/server.test.ts` "carries the session token in the document, with a strict CSP and no caching", "answers no CORS preflight"; `e2e/local-host.spec.ts` (no policy violation reported while the page starts and runs Setup, View and Export; "the page policy lets the Coach load its AudioWorklet module from a blob: URL") |

What stays open, for the owner: any process of any user on this computer that can connect to the
loopback port can load the page, and with it the token. The token, the Host check and the Origin
check protect against web pages in the browser, not against other local accounts. On a computer
shared with untrusted accounts, a launch secret handed to the browser out of band would be needed.
On Windows the tree stop uses `taskkill /T /F` and is untested.

## 9. What this document could not verify

- The current ext-apps specification text on cross-server calls, on receiving other tool results,
  and on default CSP. The repository's own summaries were used instead.
- Whether any real chat host forwards a model's tool result to an already open app, or honors
  `_meta.ui.permissions` for the microphone.
- The Copilot extension SDK's access to tools or a model.
- Browser behavior for `getUserMedia` on `http://127.0.0.1` in each target browser.
- The latency the extra host hop adds on other computers; phase 4 measured it on one (section 5,
  "Phase 4 as built").
