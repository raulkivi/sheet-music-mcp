# ui/ — MCP Apps pages

**Last changed:** 2026-12-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

TypeScript workspace for the [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) UIs that the
servers serve as `ui://` resources. Each app builds to one self-contained HTML file (JS, CSS and the
Verovio WASM inlined; no network references). See
[docs/research/mcp-apps-phase0-spike-plan.md](../docs/research/mcp-apps-phase0-spike-plan.md).

| Path | Contents |
|---|---|
| `packages/kit/` | Shared kit: `HostBridge` (interface; `openLink` asks the host to open a URL, `ui/open-link`; `onTeardown(cleanup)` runs a page's cleanup when the host closes it and the host waits for it, `onToolCancelled` tells a page that is waiting for the opening call's result that none will come; the Practice Coach stops its server session on teardown and leaves the loading state on cancel), `ExtAppsBridge` (the only importer of `@modelcontextprotocol/ext-apps`), `FakeBridge`, `toolErrors.ts` (error envelope), `theme.ts`, `tokens.css` (Kannel tokens: light and dark `:root` blocks, `.kannel-paper`, the type scale and `--kannel-target-min`), `chrome.css` (the shared `.kannel-tricolor` bar), `device.ts` (`applyDeviceCapabilities`: `data-touch` from the host's touch capability), `score/ScoreRenderer.ts` (interface), `score/ScoreView.ts` (Verovio WASM renderer, the only importer of Verovio; `timemap()` carries `measureOn`, `pageOf(id)` finds the page of a note), `score/scoreIds.ts` (pure; `withSafeIds`, the page's counterpart of render-mcp's `score_ids.py`: safe score ids before `ScoreView.load` hands a score to Verovio), `score/ServerScoreRenderer.ts` (pages from render-mcp's app-only `render_page_svg`), `score/smuflText.ts` (pure; tempo-mark note glyphs to Unicode and the embedded `data:` text font dropped, for hosts whose CSP blocks it; `ScoreView` applies it and `ServerScoreRenderer` asks for `text_font: "system"`; `smufl-text-map.json` is shared with render-mcp, which keeps a byte-identical copy), `score/openScore.ts` (first renderer that starts wins), `score/paging.ts` (pure; `layout-cases.json` is shared with render-mcp's tests), `audio/loadAudio.ts` (pure; `loadAudio` pages synth-mcp's app-only `read_audio_chunk` into a `Blob`, `loadArtifact` pages any chunk tool, such as render-mcp's PDF reader; `AudioLoadError` carries the server's error code), `score/parts.ts` (pure; part list, one-part filter, dimmed staves and `measureRange(xml)`, the printed bar range of the first part), `abc/hunks.ts` (pure; ABC changes as hunks and the text of the kept ones), `studio/` (Rehearsal Studio contracts, pure: `serverInventory.ts` (the six servers' tools, inputs and delivery; `test/studio-contracts.test.ts` checks it against the servers), `references.ts` (opaque versioned score and artifact references), `StudioHost.ts` (interface: discovery, invocation with progress and cancellation, read, delivery, import, bounded session-aware assistant requests and strict proposals), `capabilityMap.ts` (each Phase 2 control to a tool chain, host method, assistant request or named server gap), `fixtures.ts` and `FakeStudioHost.ts` (versioned fixtures; records every call), `HttpStudioHost.ts` (the page's client of the local Studio host: HTTP API with the session token in a header, `invoke` with progress and cancel on the live WebSocket, the token as a subprotocol; `importFiles` uploads the files the page's picker returns, `deliver` offers the content as a download; it also implements `StudioLibrary.ts`, the optional port that lists and deletes the scores a host keeps between runs; `STUDIO_WIRE` holds the wire constants; `takeSessionToken` reads the token from the served page; every failure settles as an outcome)) |
| `apps/score-viewer/` | Score Viewer for render-mcp (`ui://render/score-viewer`). A call with `musicxml_path`, `measures` or `parts` is drawn from the score the render drew: the page fetches it with the app-only `get_score_xml` by the result's `score_id` (APP-1, APP-9; a server without `score_id` gets the inline score uncut, with a status line, or the path notice). `page` opens that page (clamped). `e2e/` holds its Playwright tests |
| `apps/practice-player/` | Practice Player for synth-mcp (`ui://synth/practice-player`). Pure modules, each with a unit test: `mixer.ts` (solo, mute, volume, presets to `part_gains`), `tempo.ts` (tempo to `playbackRate`, score time to track time, count-in length), `playhead.ts` (timemap to notes and bar; a written repeat's second pass, `-rendN` in Verovio's ids, maps to the drawn note and bar and keeps the bar's label, APP-3, `repeats.test.ts` with a real timemap), `track.ts` (the synthesize contract, re-render arguments, model context text). `follower.ts` keeps the score and playhead in step, `player.ts` is the controller over the `HostBridge` and the ports in `ports.ts`, `audio.ts` and `dom.ts` are the browser side. Tempo and loop are local; a change of voices, volumes, count-in or timbre is one `synthesize` call. `e2e/` holds its Playwright specs |
| `apps/rehearsal-studio/` | Kannel shell implemented behind the `StudioHost` seam for the cross-server Rehearsal Studio. `model.ts` owns typed shell state, versioned score references, bounded recent history, active part, per-score resume data (`resume.ts`: last part, bars, speed and Coach take average, most recently used first), comparison filters, bounded assistant sessions, pure reducer, job identity guards, schema migration and explicit preference-persistence outcomes. `recognition.ts` composes Recognition Review's pure warning, advice and result models behind `StudioHost`: it sends explicit inline data URLs (PDF handouts too, once omr-mcp reports its `pdf` feature; the status names the page from `page_sources`; omr-mcp reports an inline PDF as `inline PDF` or `inline PDF N`, so `pageSources.ts` matches those to the imported file names by request order), preserves original opaque page references for engine reruns, polls durable OMR jobs, cancels active work, and rejects stale completions. Acceptance captures the reviewed generation and reference, revalidates after the host read, disables competing accept/rerun controls, and cannot publish a late score to Practice. A session-owned job id reloads after refresh. `score.ts` mounts Score Viewer renderer contracts directly in the Studio pane (no nested page), including request-safe `openScore` fallback, paging, zoom, part filtering and server-rendered SVG. The Practice tab gives the score the full width with the transport above it and the mixer in a collapsible drawer (`drawer.ts`: open above 540 px, closed on phones until the user toggles it); the chosen part's staves are gold and the others dimmed (`highlightedStaffIndexes` and `dimmedStaffIndexes` in `parts.ts`). `hostBridge.ts`, `practice.ts` and `coach.ts` adapt the existing Practice Player and Coach controllers to `StudioHost` without nested pages. `edit.ts` and `comparison.ts` compose ABC Workbench and Diff Viewer models (comparison marks every change in both panes, dashed for the comparison and solid for the reference, and offers the newer version when the counterpart was superseded), while `export.ts` coordinates PDF, MusicXML, comparison and synthesized WAV delivery. `assistant.ts` strictly parses context-bound proposals, validates every action and capability, and requires `download_export` to be the final action; `studio.ts` applies confirmed actions transactionally through existing ports, rolls back reversible state on failure, and retains a newly committed score version instead of reopening its stale parent. The workspace heading holds one Score, Part and Bars context bar (`contextBar.ts`: pure view model, bar parsing and clamping, Edit and Export captions; `model.ts` keeps `selectedPart`, `selectedBars` and the transient score `outline`; preferences are schema v7 with migration from v2 to v6; v6's signed take average is dropped). `StudioShell.setContext` is its single write path; Practice, Coach, Edit and practice-audio export read the part and bars from it, and hand-offs set it before opening a workflow. The header select is the only part picker the Coach reads from: the Coach tab shows the part as read-only text (`coachPartText()`), so it can never hold a different value. `handoffs.ts` derives the workflow hand-off buttons (Review now, Practice this score, Open bar N in Practice, Compare with the previous version) as `selectWorkflow` payloads. The Coach report is one pure view model, `coachView.ts`, that the desktop and phone layouts both render (`StudioCoachUi` only puts it in the DOM): the score heading (library name first, then "Printed title: …" from `scoreTitle.ts` when the MusicXML title differs after normalizing case, whitespace and punctuation), the session line with the marked tempo of the practiced bars (`tempoMarks.ts`: "quarter = 90, then 120 from bar 3"), the take measure, "Where to work" (the top finding comes before the detail), per-bar results, notes by result (drawn as bars) and the findings; the Coach has no card title of its own, its status pill sits with the start and stop buttons. `findings.ts` computes the take measure (the share of graded notes on pitch, from pitch-mcp's per-note `notes`), per-bar results with labeled cents ("bar average +51 cents · 2 notes"), findings with evidence ("based on 2 notes") instead of a confidence, and each finding's two actions, "Loop these bars" and "Slow to 65 % of quarter = 90" (the tempo marked at the finding's first bar; the accessible name adds "(quarter = 59)"; `HandoffPayload.tempo` sets the local Practice speed). Each action appears once, on its finding in "Where to work": `rankFindings()` and `whereToWork()` rank actionable findings by size of deviation times evidence notes (at most 3, a pitch-mcp run standing for the bars inside it), and the collapsed "Details" lists every finding with its evidence and no buttons. A possibly wrong note names its nearest pitch ("sang about C4, expected B3", `nearestPitch.ts`, pure: the written pitch shifted by the cents, rounded to the nearest semitone), and when no part is chosen "Where to work" rows are built from pitch-mcp's structured runs (`runFinding()`, with the run's `pitch`) in the same words as the findings, never from the server's prose. `primaryAction.ts` names the one filled button per state (Start listening, Stop and see summary, the top finding's loop, or Try again) and `StudioCoachUi` only moves the `primary` class to it. `coachPolicy.ts` holds every threshold in one injected object: on pitch within 25 cents, "possibly wrong note" from 50 cents, and an evidence minimum of 2 notes; a finding below it is tentative (neutral, dashed, after the actionable ones, never in "Where to work"). `takeCoverage.ts` is the pure coverage helper behind the take summary line "Graded bars 1–2 of 4 · stopped early at bar 2 (bars 3–4 not reached)": it takes the first practiced bar, the session bar count and the per-bar summaries, and bars never reached count as not reached, never as "No sound"; `StudioCoachUi` overrides `showReport` to render it. After a take the Coach score shows the take (COACH-07): `noteAnnotations.ts` (pure) turns pitch-mcp's per-note `notes` into one mark per note heard (on pitch, sharp, flat, possibly wrong note by `coachPolicy.ts`, or not sure; none for a note never heard), finds each note's place among the part's drawn notes (`partLayout()`, beats as music21 counts them) and names the bars with nothing graded; `coachView.ts` adds them to the view model as `marks`. `coachScoreSync.ts` keeps report and score in step through the `ScoreAnnotator` interface (`practice-coach/scoreAnnotator.ts`): picking a finding (its title link or row) rings its bars and scrolls to them, picking a marked note selects its finding (Where to work first, else the opened Details) and the readout says what was sung ("Bar 2 · beat 3 · expected B3 · sung +70 cents, about C4 (possibly wrong note)"); the live readout adds "sung +12 cents" too. `coachScoreDom.ts` draws on the page's own SVG from its attributes (`markGeometry.ts`, pure: staff boxes, notehead origins, a shape per result, cents labels that step up instead of overlapping), so both renderers' pages get the marks: the selected part's staves gold and the others softened (`highlightedStaffIndexes` and `dimmedStaffIndexes`), a check, up or down triangle, cross or "?" diamond over each note, the cents above notes that were off, the worst result's color on the notehead, bars with nothing graded shaded. A "Marked notes" list under the score is the keyboard and screen-reader equivalent, and the only form of the marks on a page without Verovio markup (the mock host's placeholder server pages). `bootstrap.ts` creates the production host and `mount.ts` composes every workflow without nested pages; the production entry never imports the Playwright host. `main.ts` uses `localHost.ts` when the local Studio host served the page (its session token is in the document): `HttpStudioHost` and `StandaloneBridge`, a bridge for a plain browser tab (theme and pointer from the browser, links in a new tab, no model), with `browserFiles.ts` (the browser's file picker for import and a `blob:` download for delivery); `hostLibrary.ts` and `hostLibraryDom.ts` show the host's Library list (kept scores with open and delete), hidden when the run keeps nothing; anywhere else it keeps `UnavailableStudioHost`. `e2e/local-host.spec.ts` opens the built page from the host's listener with fake servers behind it. `a11y.ts` defines directional control groups, the Kratt presentation by width (docked, modal drawer to 900 px, non-modal bottom sheet to 540 px), `libraryPicker.ts` orders the library by last use and builds the Scores dropdown that replaces the library list below 1100 px (there is no Library tab: the rail and the dropdown are the only library navigation, and each has its own "Add scores" button, the rail's above 1100 px and the dropdown's below; a stored or requested `library` workflow opens Practice through `shownWorkflow`; the tab strip has no minimum tab width, so every gap is the same); each library item (rail and dropdown) shows "Alto · speed 80 % · last take 40 % on pitch" (the Coach's take measure) and a Continue action that opens Practice with the part, bars and speed restored (there is no Recently used list). Kratt starts closed in every presentation: the header button opens it, and each "Where to work" row (a finding or a run of several bars) has Loop, Slow and an Ask Kratt button (after Loop and Slow) that opens it with a question from `krattPrompt.ts` (the Studio has no "Ask Claude for tips" button: Kratt is its only assistant, and the standalone Practice Coach keeps the button because `TipsHandler.ask` is optional), explicit focus containment, focus return and live-region primitives. `studio.ts` uses only the `StudioHost` seam, retains in-memory interaction when storage is blocked, and never reports a simulated delivery. The header status line (`status.ts`: `connectionStatus`, `data-tone` ok, warning, error or neutral) shows "Ready" when nothing is wrong, names the last operation without a server count, and keeps warning or error styling for real problems (server detail stays in Setup); the settings banner ("Your settings won't be saved after you close this page.") appears only when persistence is unavailable and can be dismissed for the page session. `e2e/main-loop.spec.ts` is the release gate: the singer's main loop (score, part in Practice, Coach take, finding loop, export) at 1360 and 390 px with no sideways scroll. `e2e/` covers shell states, rendering, recognition, practice, coaching, findings, export, edits, comparisons, proposals, rejection, partial failure, cancellation, reload, stale requests, responsive layout, axe, keyboard tabs and directional controls, live regions, reduced motion, touch targets, the Scores dropdown below 1100 px, the scrolling tab strip, the phone Kratt bottom sheet and the tablet drawer's dialog focus |
| `apps/practice-coach/` | Practice Coach for pitch-mcp (`ui://pitch/practice-coach`): score with a cursor (Verovio WASM only: pitch-mcp has no `render_page_svg`, so a host that refuses WebAssembly shows the "notation engine could not start" notice and pitch feedback without the score, APP-4), cents meter, status per note, Start / Stop, server or browser microphone, Report mode. `audioCapture.ts` uses an AudioWorklet to send 16 kHz mono PCM in ~100 ms chunks; permission and unsupported-host failures fall back to server capture. Pure modules: `meter.ts`, `status.ts`, `history.ts`, `polling.ts` (adaptive 5 to 10 Hz, paused while hidden), `scoreMap.ts`; `tips.ts` (fixed-template tips message and Stop context); `coach.ts` (behavior over ports), `scoreStage.ts` (also a `ScoreAnnotator`, `scoreAnnotator.ts`: keeps a take's marks and redraws them through an optional `StageMarksUi`; this page's `ScoreDom` draws none, so the standalone Coach looks unchanged), `dom.ts`, `scoreDom.ts` |
| `apps/diff-viewer/` | Diff Viewer for comparer-mcp (`ui://comparer/diff-viewer`): `model.ts` (change list, kinds, filters, selection text), `messages.ts` (app-only tool contract, the one `ui/message`, measure lookup), `viewer.ts` (behavior over `HostBridge`; a `compare_scores` result without a change list, the default `summary`, gets it from the app-only `get_diff_changes` by `diff_id`, APP-6; the comparer's `warnings` are listed under the notice, a cut list reads "N of M changes shown" from `total_changes`, every operation the comparer reports (`REST_CHANGE`, `LYRIC_CHANGE`, `TIE_CHANGE`, `ARTICULATION_CHANGE`, `SPELLING` too) has a label and its change line says what changed, with the printed `measure_label`; a failed or unreadable later result clears the earlier comparison, APP-14), `dom.ts` and `panes.ts` (DOM and the two Verovio panes); `e2e/` holds its Playwright tests |
| `apps/setup-doctor/` | Setup Doctor for all six servers (`ui://<server>/setup-doctor`): shows the hosting server's own `health_check` report. Pure modules `report.ts` (report to view model and plain-text copy) and `clipboard.ts` (async clipboard, legacy copy, manual fallback), behavior in `doctor.ts`, markup in `dom.ts`; `e2e/` holds its Playwright tests |
| `apps/abc-workbench/` | ABC Workbench for musicxml-abc-mcp (`ui://abc/workbench`). One job per module: `review.ts` (which hunks are kept; pure, on the kit's `abc/hunks.ts`), `validation.ts` (`validate_abc` result parsing and the 300 ms debounce state machine), `messages.ts` (tool contract parsing, fixed texts for the model), `workbench.ts` (behavior over `HostBridge`), `dom.ts` (markup only); specs in `e2e/` |
| `apps/recognition-review/` | Recognition Review for omr-mcp (`ui://omr/recognition-review`): photo (`get_source_preview`), recognized score (`get_recognized_score`, Verovio), issue list, staff-estimate advice, engine switch, Accept. One job per module: `issues.ts` (`warnings[]` to the issue view model; the only source of issues, G1), `advice.ts` (`staff_systems_estimate` against `staves_detected` to advice, G2; engine names), `messages.ts` (the one fixed `ui/message`, the model-context template, re-run status texts), `review.ts` (result reading, headline; the multi-page note only the Studio still uses), `preview.ts` (preview chunks to a `data:` URL), `measures.ts`; `reviewer.ts` (behavior over `HostBridge`, `ReviewUi` and `ScorePane`), `dom.ts` and `score.ts` (markup and the Verovio pane). Re-running sends the original tool input with the other `engine` and `return: "path"` (`recognize_sheet`, or `recognize_sheets` for an `images` request); Accept after a re-run names the re-run's `musicxml_path` in its `ui/message` (`acceptMessage`, APP-2), because the model still holds the first result, or asks the model to recognize again with that engine when no file was delivered. A multi-page result offers a labeled Page select over every source page (APP-12): choosing one fetches that page's photo with `get_source_preview`, a page without a preview says "No photo of page N."; the score pane draws every score page. `e2e/` holds its Playwright specs |
| `packages/studio-host/` | Local Rehearsal Studio host, phases 1 to 5 ([design](docs/rehearsal-studio-host-design.md)): `launchConfig.ts` (per server `uvx` or a checkout folder; fixed commands; proxy settings for uvx only), `connection.ts` (MCP client over `processTransport.ts`, a stdio child in its own process group, so a stop reaches `uv` and the Python server it started; declares MCP Apps support), `pool.ts` (start once, restart after exit, stop all), `callLimiter.ts` (tool calls at once, queue, timeout), `host.ts` (`LocalStudioHost`: `discover` from `list_tools` and `health_check`; `invoke` for allow-listed tools only; `read`, `deliver` and `importUpload`), `allowlist.ts` (from the Studio's action map, `HOST_WORKFLOWS`, plus `ADAPTER_TOOLS`), `coachSessions.ts` (one Coach session per live socket, sessions owed a stop, the host-wide cap, push checks and bounds), `recognitionJobs.ts` (recognition jobs per live socket: host job ids, the host-wide cap, the time bound, path-free status), `toolRules.ts` (per-tool rules for Edit, Compare and Import: reference inputs, score results, ids), `callPlan.ts` (checks a call: tool, inputs, no paths, references and parents), `referenceStore.ts` (opaque, versioned references; content in the run folder), `uploads.ts` (upload kind, MusicXML and page-image or PDF content checks, label), `mxl.ts` (compressed MusicXML: a minimal, bounded ZIP reader on `node:zlib` that keeps only the contained score), `library.ts` (the library of scores kept between runs: a private folder, an atomically written and checked index, a 2 GiB cap), `libraryLock.ts` (one host at a time per library folder; a second host runs without a library), `libraryLocation.ts` (the per-user default library folder), `artifactCopy.ts` (reads a server artifact through its chunk tool), `publicMessage.ts` (no absolute paths in errors), `runFolders.ts` (per-run output folders; leftovers of killed runs removed at start), `shutdown.ts` (SIGINT and SIGTERM), `preflight.ts` (prerequisites checked before the start), `cli.ts` (checkout script), `bin/studio-host.mjs` (the start command: plain JavaScript that checks the Node version and installed packages, then runs `cli.ts`). `http/`: the loopback listener, one module per concern (`loopback.ts`, `hostHeader.ts`, `originHeader.ts`, `sessionToken.ts`, `requestBody.ts`, `pageDocument.ts`, `responseHeaders.ts`, `webSocket.ts`, `liveChannel.ts`, `routes.ts`, `server.ts`; the upload route `/api/import`; the library routes `/api/library` and `/api/library/delete`). Tests start `test-fixtures/fake-mcp-server.mjs` with Node; `smoke.integration.test.ts` starts the real render-mcp and is skipped unless `uv` and `../render-mcp/.venv` exist |
| `test/mock-host/` | Mock MCP Apps host: embeds the built HTML in a sandboxed iframe and speaks the host side with ext-apps' `AppBridge`; logs every message (`window.__host.log`). Stand-in servers per page: `tool-backends.ts` (render-mcp), `synth-mock.ts`, `pdf-mock.ts`, `pitch-backend.ts`, `abc-tools.ts`, `diff-backend.ts`, `studio-tools.ts`, `omr-tools.ts`. `mcp-relay.ts` runs the real render-mcp over stdio for specs that ask for it |
| `test/e2e/` | Spec helpers, one job each: `host-helpers.ts` (`openHost`, `messages`, `pageLabel`), `axe.ts` (axe-core in a frame), `focus.ts` (focused control and its ring), `layout.ts` (sideways scroll, frame width), `view-frame.ts` (`ScoreViewerFrame` page object and the U4 `SIZES`), `coach-frame.ts` (`CoachFrame`, the Practice Coach's page object), `abc-frame.ts` (`AbcFrame`, the ABC Workbench's); and the `renderMcp` Playwright fixture (`host-fixture.ts`). The Diff Viewer, Recognition Review, Practice Player and Setup Doctor keep their page objects beside their specs (`apps/<page>/e2e/*-frame.ts`) |
| `test/theme/` | U3 contrast (R3), Node only, one job per module: `contrast.ts` (colour parsing, WCAG ratio, `var()`/`color-mix` resolution), `css-vars.ts` (reads `style.css` by selector and property; `light-dark()` and `rgba()`), `host-sets.ts` (host sets: Claude light and dark, recorded, and a fallback set per theme for a host that sends nothing), `recordings/claude-desktop.json` (the recorded Claude Desktop variables), and `theme-contrast.test.ts` |
| `test/fixtures/` | MusicXML scores, the recognition photo, and the recorded `diff-*` results made with the real comparer-mcp |
| `test/perf/` | U7 `budget.ts`: pure `checkBudget` (named breaches) and `summarise` (measure report to metrics), unit-tested in `budget.test.ts` |
| `apps.config.mjs` | The page registry: app name to the server(s) that serve it. The only shared file a new page edits |
| `perf-budget.json` | The U7 limits |
| `scripts/` | `build.mjs` (every registered app, or the ones named), `lib/apps.mjs` (pure registry functions), `has-pages.mjs` (release workflow: does a server ship pages), `check-html.mjs` (AC-R1), `copy-assets.mjs`, `measure.mjs` (measures; Score Viewer only), `perf.mjs` (joins measure, budget and check; needs Node 22.18+ to import the `.ts` module) |

The Rehearsal Studio workflows from Tasks 3-9, including proposals, capability degradation and
responsive/accessibility behavior, are implemented behind `StudioHost`. The page is built and
tested here but copied into no server wheel (STU-1, `unshipped` in `apps.config.mjs`); the local
Studio host serves it ([docs/rehearsal-studio-host-design.md](docs/rehearsal-studio-host-design.md)).
Opened anywhere else, `main.ts` uses `UnavailableStudioHost`, whose methods settle with unavailable
outcomes (STU-2). Playwright fixtures and the test host are not bundled into the production entry
and do not imply release readiness.

The local Studio host in `packages/studio-host/` is built up to phase 5 of its design; phase 6 (the assistant) has not started and it is not released yet.
To run it on your computer, follow [docs/run-rehearsal-studio.md](docs/run-rehearsal-studio.md).
Phases 1 to 5: it
starts the six servers from a checkout or with `uvx`, serves the built Studio page on
`http://127.0.0.1` only, behind Host, Origin and per-run session token checks, and the page's Setup
tab shows each server's health. A score picked in the browser is uploaded to the host (MusicXML,
uncompressed or `.mxl`, at most 16 MiB), kept in the library between runs, shown in View and
exported as a PDF download. A page image (PNG or JPEG) or a PDF
is uploaded the same way and recognized by omr-mcp as a job that belongs to the page's live socket
(progress, cancel, at most 2 jobs host-wide, canceled on omr-mcp when the page closes); the host
sends omr-mcp the pages as data URLs and the recognized score comes back as a score reference.
Edit turns an ABC edit into the next version of the score, and Compare compares two score
references through comparer-mcp. The page holds only opaque
references; the host keeps their content in its run folder and passes servers the score's text,
never a path. Practice plays the track synth-mcp renders (the host copies it and the page reads it
through `read`; synth-mcp gets `SYNTH_SOUNDFONT_PATH` from the host's environment), and the Coach
grades the browser microphone: the page pushes audio over the live socket, the host checks each
push, keeps one pitch-mcp session per socket (at most 4 across sockets), forgets a session only once
pitch-mcp confirmed its stop, and stops every session it still owes when the socket closes. The server
microphone is not offered on the local host. It calls only allow-listed tools (`health_check`,
render-mcp's View and PDF tools, synth-mcp's Practice tools and pitch-mcp's pushed-audio Coach
tools, and the Import, Edit and Compare tools of omr-mcp, musicxml-abc-mcp and comparer-mcp) and stops every server and the processes they
started on exit.
Run it with `npm run build && npm run studio-host` (design sections 7 and 8: what it prints and its
security model). Phase 7, in progress: the start command checks its prerequisites first (Node
version, installed packages, built page, `uv` on `PATH`; notes for a server without its environment
and a missing soundfont), and the release waits on one complete workflow in a real browser that the
owner records as release evidence (suite `studio-host` in `tools/release-evidence`).

Node 20 or later (the Studio host needs Node 22.18 or later). Dependency versions are exact and locked in `package-lock.json`.

Visual identity and UX rules (Kannel): [docs/design/design-system.md](../docs/design/design-system.md).
The tokens in `packages/kit/src/tokens.css` are tested by `test/theme/brand-tokens.test.ts`.
The Phase 1.5 detail mockups are in `docs/design/interactive/`; the unified Phase 2 web prototype
is the workspace Canvas at `.github/extensions/kannel-rehearsal-studio/`. The implementation
sequence, capability map and acceptance criteria are in
[docs/design/rehearsal-studio-implementation-plan.md](../docs/design/rehearsal-studio-implementation-plan.md).

## Scripts

| Command | Does |
|---|---|
| `npm ci` | Installs the locked dependencies |
| `npm test` | Vitest unit tests (kit, app logic, AC-R1 checker; Verovio runs in Node) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | Builds `dist/<name>.html` for every registered app, then fails if one references anything off-origin (AC-R1) or is larger than its limit in `size-budget.json` (`scripts/check-size.mjs`; every registered page needs a limit). `npm run build -- score-viewer` builds only the named app(s) and keeps the other pages in `dist/` |
| `npm run test:e2e` | Checks that a Chromium exists (`scripts/check-browser.mjs`; if not it stops with the install command and the `PLAYWRIGHT_CHROMIUM_EXECUTABLE` hint, instead of every spec timing out), builds the mock host's script, then runs Playwright against the built page in the mock host (run `build` first). No retries |
| `npm run build:host` | Builds `test/mock-host/dist/host.js` and the test-only `dist/rehearsal-studio-test.html`; the latter injects the Playwright Studio host without changing the production Studio entry |
| `npm run sync:smufl` | Copies the kit's `smufl-text-map.json` (the one source) over render-mcp's copy; `node scripts/sync-smufl.mjs --check` fails when they differ (a unit test checks it too) |
| `npm run studio-host` | Serves the built Studio page on `http://127.0.0.1` through the local Studio host, which starts the six servers, until Ctrl+C; `-- --check` prints which servers are reachable and healthy and stops (Node 22.18 or later; run `build` first; `-- --help` for options; guide: [docs/run-rehearsal-studio.md](docs/run-rehearsal-studio.md)) |
| `npm run copy-assets` | Copies each built page to every server registered for it, `<server>/src/<pkg>/ui/assets/<name>.html` |
| `npm run measure` | Page size, time to first rendered page (desktop; phone viewport with 4x CPU throttle) and peak JS heap |
| `npm run perf` | `measure`, then checks the numbers against `perf-budget.json`; exits 1 on a breach (run `build` first) |

Another worktree may already hold port 4173: set `MOCK_HOST_PORT` to run the e2e server on another port.

Playwright uses its cached Chromium; on a fresh machine run `npx playwright install chromium`, or point
`PLAYWRIGHT_CHROMIUM_EXECUTABLE` at a pre-installed Chromium binary. The real-server spec needs
render-mcp's own venv: `uv sync --frozen --extra dev` in `../render-mcp`.

## How the pages reach a server

The built HTML is generated, not committed (decision D1). `npm run build && npm run copy-assets` puts
each page in `<server>/src/<pkg>/ui/assets/<name>.html` for every server registered for it; those
paths are gitignored, the release workflow does the same before `uv build` (only for servers in the
registry, via `scripts/has-pages.mjs`), and hatch packages the files through the server's
`artifacts = ["src/<pkg>/ui/assets/*.html"]` setting, which all six servers already have. Without
the file, a server serves text-only tools.

### Adding a page

1. Create `apps/<name>/` with `index.html`, `main.ts`, `package.json` and `e2e/` (the specs, see U8).
2. Add one entry to `apps.config.mjs`:

   ```js
   "practice-coach": { targets: [{ server: "pitch-mcp", pkg: "pitch_mcp" }] },
   ```

   A page for several servers lists several targets (Setup Doctor: one entry, six targets).
   A page that no single server can serve has `targets: []` and an `unshipped` reason (Rehearsal
   Studio): it is built and tested, and `copy-assets` copies it nowhere.

Setup Doctor is that case: `apps.config.mjs` lists all six servers, so `copy-assets` puts the one built page in each server's own package. Nothing else changes: `vite.config.ts`, `build.mjs`, `check-html.mjs`, `copy-assets.mjs`, the mock
host and the release workflow all read the registry. `test/apps-registry.test.ts` fails if a name is
not a safe file name, a target repeats, an entry has no targets without an `unshipped` reason, or
an entry has no `apps/<name>/index.html` or points at a server package that does not exist.

### Wheel check

Every wheel is checked for its pages before it can be published: `scripts/server-pages.mjs <server>`
lists the pages `apps.config.mjs` gives a server, and `release-evidence check-wheel` (the Wheels
workflow on every pull request, and the build job of the publish workflow) fails when one is missing or
the wheel holds the Rehearsal Studio. A wheel built without `copy-assets` cannot be published. A
source or git install has no pages at all: each server then adds a `UI pages` row (`warn`) to
`health_check`, which the Setup Doctor shows, and logs one warning at startup that names the missing
pages and the build command.

## Two render paths

The MCP Apps default CSP has no `'wasm-unsafe-eval'`, and a resource cannot ask for it, so a host
that enforces the default refuses Verovio's WebAssembly. The Score Viewer therefore tries
`ScoreView` (Verovio WASM in the page) first and, if it cannot start, `ServerScoreRenderer`, which
asks render-mcp's app-only `render_page_svg` tool for each page. Both lay pages out with
`paging.ts` `layoutFor()`, which render-mcp mirrors. Only if both fail does the viewer show its
"cannot start the notation engine" notice. The line under the score names the active engine
(`#engine`, `data-engine="wasm"` or `"server"`).

## Mock host

`node test/mock-host/server.mjs [port]` serves the host page at `/` (after `npm run build:host`) and
the built app at `/app.html` with the CSP a host would apply. `/app.html` serves the Score Viewer;
`/app.html?app=<name>` serves any registered app's `dist/<name>.html` (404 for a name not in the
registry). The local mock host alone maps `studioTest=1` for `rehearsal-studio` to the separately
built test-only page. The normal Studio build has no query branch, Playwright host, or seeded fixture.
The page (`host-page.ts`) uses
ext-apps' own `AppBridge` over a `PostMessageTransport`, so the app is tested against the real
protocol code, not a hand-written copy. Its parts each do one job: `options.ts` parses the query,
`scenarios.ts` supplies the tool call that opens the view, `tool-backends.ts` answers the view's
`tools/call`, and `synth-mock.ts` answers synth-mcp's `synthesize`, `read_audio_chunk`, `get_score_xml` and `starting_pitches` (a silent WAV of the right length, per host page), and `message-log.ts` wraps the transport to record every message in either direction
(`window.__host.log`, `window.__host.messages(method)`). `window.__host.resize(width)` and
`setTheme(name)` send host context changes.

With `server=real` the page has no MCP client of its own: it calls `window.mcpHostRelay`, which the
`renderMcp` fixture (`test/e2e/host-fixture.ts`) exposes. The fixture starts render-mcp from its
venv over stdio for the test (`mcp-relay.ts`, with `SHEET_MUSIC_OUTPUT_ROOT` set to a fresh temporary
folder), the host plays the model and runs `render_to_pdf` there, and the view's own calls (such as
`render_page_svg`) are forwarded and recorded in `renderMcp.calls`.

### Rules of the test host

- **A page reaches only the tools of its own server.** `tool-scope.ts` takes the tool list from the
  server inventory (`packages/kit/src/studio/serverInventory.ts`, which `test/studio-contracts.test.ts`
  ties to the Python sources) through `apps.config.mjs`. A page on several servers gets the tools all of
  them have; the Rehearsal Studio, which no server serves, is not scoped. A call to any other tool is a
  JSON-RPC "no such tool" error, so the Practice Coach calling `render_page_svg` fails here as it would
  against pitch-mcp. The server renderer is a capability the page declares:
  `serverRendererFactory(bridge, "<server>")` (kit, `score/serverRenderer.ts`) refuses to start for a
  server that has no `render_page_svg`, so `openScore` moves on and no failed call is made.
- **`csp=spec` is exactly the specification's default** (`test/mock-host/csp.mjs`, compared word for
  word with the text of `apps.mdx` by `csp.test.ts`): no `blob:` in `script-src`, no `worker-src`.
  `spec-wasm` (the default) adds only `'wasm-unsafe-eval'`. `spec-wasm-blob` stands for a host that
  also allows `blob:` scripts and workers; only a spec that tests such a host may use it. Under the
  default policy an AudioWorklet module cannot load from a Blob URL, so the Practice Coach falls back to
  the server microphone with a notice.
- **Real results, not hand-written ones.** Each server records the results of its UI-linked tools as
  JSON under `test/fixtures/contracts/<server>/<tool>.json` (its tests call
  `check_ui_contract` from `sheet_music_mcp_core.testing`; `UPDATE_UI_CONTRACTS=1` rewrites them).
  `test/ui-contracts.test.ts` reads the same files: the keys must match the inventory, and the Practice
  Coach, Diff Viewer and ABC Workbench readers must accept them. A linked tool without a fixture is
  listed there with the reason; the list may only shrink. A known gap is an expected failure
  (`it.fails`) that names its plan item.
- **Score SVG goes through `setSvg` / `sanitizeSvg`** (kit, `score/sanitizeSvg.ts`) before `innerHTML`
  sees it. It keeps only what is on its allow-lists (`score/svgAllowList.ts`, `score/cssAllowList.ts`):
  the SVG elements and attributes score output uses, links to `#id` (and inline raster data on
  `image`), and CSS whose properties, characters and functions are listed, with style rules only when
  scoped to the score's root svg id (written back as `svg#<id>`); everything else is dropped.
  `test/sanitize-svg-fixtures.test.ts` checks that it loses nothing from the Verovio output of every
  MusicXML fixture; `apps/score-viewer/e2e/sanitize-svg-browser.spec.ts` checks attack inputs and a real
  page in the browser.
- **Score ids are made safe before Verovio reads them.** The in-page Verovio throws on a `'` in a part
  id or a `"` in a tied id, and copies other ids into SVG `id` and `class` values as written (a tie id
  such as `" measure staff"` adds a `measure` class, which the pages count to find bars). Scores that
  do not come from render-mcp (comparer-mcp's diff scores, omr-mcp's recognized score, the Coach's
  session score, scores read through the Studio host) reach it directly, so
  `ScoreView.load`, the only `loadData` call, passes every score through `withSafeIds`
  (`score/scoreIds.ts`, the rules of render-mcp's `score_ids.py`): drawn ids become `mx-` plus
  `[A-Za-z0-9_-]`, unique and bounded; part and instrument ids are kept when safe, else rewritten
  alike wherever they are named. A score that needs no change, such as one from render-mcp, passes
  through as the same string; markup it cannot read is a `ScoreLoadError`. Verovio writes the timemap
  and SVG links from the new ids, and no page looks up a drawing by a score's own id.
  `test/imports.test.ts` keeps `loadData` in `ScoreView` behind `withSafeIds`;
  `apps/score-viewer/e2e/safe-score-ids.spec.ts` draws hostile ids on every page that renders a score.
- **Closing and canceling.** `HostBridge.onTeardown` and `onToolCancelled` are the host's
  `ui/resource-teardown` and `ui/notifications/tool-cancelled`; `FakeBridge.teardown()` and
  `cancelTool()` drive them in unit tests.

### Options

Query parameters:
`scenario` (`inline-long`, `inline-satb`, `path-only` open with `render_to_pdf`; `path`, `path-measures` (`measures: [5, 8]`) and `path-page` (`render_to_image`, `page: 3`) read `musicxml_path` and answer with a `score_id` that `score-xml-mock.ts` resolves to a fixture (with `server=real` the `renderMcp` fixture copies the scores into the output root); `health-mixed`, `health-ready`, `health-empty`, `health-error` open with `health_check`, for the Setup Doctor; `practice`, `practice-empty`, `practice-unknown-audio` open with `synthesize`, run by the host on the placeholder synth server, for the Practice Player; `coach`, `coach-loaded`, `coach-empty`, `coach-error` open with `start_practice` for the Practice Coach (answered by `pitch-backend.ts` alone, the tools pitch-mcp has; `take=steady|closed|lost` scripts the singing, `latency=` delays the pitch tools); `diff`, `diff-identical`, `diff-summary`, `diff-error` open with `compare_scores`, for the Diff Viewer: a recorded result with changes, with none, the default summary (the list comes from `get_diff_changes`), or an error), `abc-edit`, `abc-edit-file`, `abc-export`, `abc-no-original`, `abc-error` open the ABC Workbench (answered by `abc-tools.ts`, which stands in for musicxml-abc-mcp), `review` (an oemer result that flattened four staves into one part, with warnings), `review-clean` (Audiveris, four parts, no warnings), `review-pages` (three pages, photos for pages 1 and 2), `review-error` open the Recognition Review (answered by `omr-tools.ts`, which stands in for omr-mcp; fixtures `test/fixtures/recognition-*`); `studio-seeded` opens the separately built test-only Rehearsal Studio with current and stale opaque score fixtures through its Playwright StudioHost bridge), `theme` (`light`, `dark`), `touch` (`1`: the host sends `deviceCapabilities.touch`, so controls take the 40 px target; default `0`), `csp` (`spec` =
the spec's default policy exactly, `spec-wasm` = the same plus `'wasm-unsafe-eval'` (the default), `spec-wasm-blob` = also `blob:` scripts and workers; see Rules of the test host), `host` (`default` = a partial set of variables; `claude` = the recorded Claude Desktop variables, with `theme` picking the `light-dark()` branch; `test/mock-host/host-styles.ts`), `clipboard` (`1` default, `0`: delegate `clipboard-write` to the frame or not, as a host honoring the resource's `clipboardWrite` permission does), `storage` (`1` adds `allow-same-origin` for the supported-persistence browser case; `0` is the
opaque-origin default), `downloads` (`1`/`0`:
`allow-downloads` in the iframe sandbox), `modes` (display modes offered, e.g. `inline,fullscreen`),
`app` (registered app name, default `score-viewer`; a spec opens another page with `openHost(page, { app: "practice-coach", scenario: "coach" })`; 404 if that page is not built), `width` (container width in CSS pixels; in fullscreen the view fills the window) and `server`: `1` (default) answers `render_page_svg` with five
placeholder pages (for `app=diff-viewer`: `get_diff_scores` and `export_diff_scores` from `test/fixtures/diff-*`, made with the real comparer-mcp, see `diff-backend.ts`), `0` offers no tool, `real` relays to render-mcp (needs the `renderMcp` fixture).

## Specs and the rows they cover

Plan rows are in [docs/research/ui-and-sound-testing-plan.md](../docs/research/ui-and-sound-testing-plan.md)
section 4; each spec's title starts with its row. Page objects keep selectors out of the specs.
The theme helpers (`contrast.ts`, `css-vars.ts`, `host-sets.ts`) and the Claude recording are copied the same way from `packages/mcp-apps/test/theme/`, `packages/web/src/lib/contrast.ts` and `docs/plans/mcp-apps-spike-results/claude-{light,dark}.json` (recorded 2026-11-07). `axe.ts` and the focus and layout checks are copied with attribution (MIT) from
raulkivi/agent-cost-analyzer (`packages/web/e2e/support/axe.ts`, `packages/mcp-apps/e2e/support/view-frame.ts`).

| Row | Spec |
|---|---|
| `/app.html` serves the Score Viewer by default and `?app=<name>` any registered page, 404 for others | `apps/score-viewer/e2e/mock-host-apps.spec.ts` |
| AC-R1 self-contained page; AC-R3 Next and Prev; handshake, zoom, theme, resize, download, fullscreen, both render paths | `apps/score-viewer/e2e/score-viewer.spec.ts` |
| APP-1, APP-9 path input: a path call shows page 1 (one `get_score_xml`), a server without `score_id` keeps the notice, `measures=[5,8]` draws four bars and the PDF is made from them, `page=3` opens page 3; the real render-mcp serves a path call cut to its bars | `apps/score-viewer/e2e/path-input.spec.ts` |
| R1 / U1 real render-mcp over stdio; U2 real fallback path (spec CSP, pages from the real `render_page_svg`) | `apps/score-viewer/e2e/real-server.spec.ts` |
| U4 six stops (first page; later page zoomed in; download fallback; server page; path-only notice; no-engine notice) at 1280 px, 360 px and fullscreen: axe on the chrome (SVG notation excluded), Tab order with a visible ring, no sideways scroll | `apps/score-viewer/e2e/u4-stops-and-sizes.spec.ts` |
| Practice Coach: render, empty and error states; call log; AC-P5 (cursor visits the bars in order, meter color per status, uncertain never an error); report and Practice again; T1.5 tips message and Stop context update; T1.4 rate, back-off and hidden-tab pause; reduced motion; keyboard | `apps/practice-coach/e2e/practice-coach.spec.ts` |
| Practice Coach U8: six stops (listening, ready, report, empty, error, server lost) at 1280 px and 360 px in the default host, Claude light and Claude dark: axe, Tab order with a ring, no sideways scroll; Claude theme colors | `apps/practice-coach/e2e/stops-and-sizes.spec.ts` |
| Diff Viewer: render (kinds from the operations present, both scores drawn, diff colors; APP-6 a summary result fetches its change list), AC-C3 (clicking bar 19 marks and scrolls both panes), filters, Report tab, export and Open in Score Viewer call log (one `ui/message`, one export call), identical / error / no-engine states | `apps/diff-viewer/e2e/diff-viewer.spec.ts` |
| Diff Viewer U8: five stops in the default host, Claude light and Claude dark at 1280 px and 360 px (axe, ring on every Tab stop, no sideways scroll), Tab order, stacked panes at 360 px, X1 keyboard (list arrows, Home/End, Enter, Space on a kind, tab arrows, `aria-live` summary) | `apps/diff-viewer/e2e/u8-states-and-sizes.spec.ts` |
| Recognition Review: render (warnings as issues, photo decoded, flattened score drawn), clean (no issues), error; AC-O3 (estimate 4 against 1 detected part: advice to try Audiveris); selecting an issue marks and shows its bar; engine switch (one `recognize_sheet` call with the original image, `engine` and `return: "path"`, new result, `aria-live` status, focus kept); Accept (one fixed `ui/message`, one `ui/update-model-context`, once; after a re-run the message names the re-run's file, APP-2) | `apps/recognition-review/e2e/recognition-review.spec.ts` |
| Recognition Review U8: six stops in the default host, Claude light and Claude dark at 1280 px and 360 px (axe, ring on every Tab stop, no sideways scroll), Tab order, stacked at 360 px, X1 keyboard (list arrows, Home/End, Enter, Space on Accept, `aria-live`, reduced motion) | `apps/recognition-review/e2e/u8-states-and-sizes.spec.ts` |
| Setup Doctor: ok/warn/fail, ready, empty and error states; Check again (the `health_check` call); copy report and copy fix (clipboard, legacy and manual fallback); doc link through `ui/open-link`; Claude light and dark with axe; 360 px and 1280 px without sideways scroll; Tab order with a ring, Enter and Space; `aria-live` copy confirmation; reduced motion | `apps/setup-doctor/e2e/setup-doctor.spec.ts` |
| T1.9 Practice Player: render, empty and error states (`INVALID_PARAMETER` for an unknown audio id), transport and seek, tempo with no call (`playbackRate`, pitch kept), one `synthesize` call per mute, solo, volume, preset, count-in or timbre change and the audio swapped in, loop, starting pitches, model context | `apps/practice-player/e2e/player.spec.ts` |
| T1.9 Practice Player: Claude light and dark at 1280 px and 360 px with axe and no sideways scroll, Tab order with a ring, Enter and Space, live region, reduced motion (bar marked, notes not) | `apps/practice-player/e2e/u4-themes-sizes-keyboard.spec.ts` |
| COACH-03 Rehearsal Studio take summary says which bars were graded of how many, labels a take stopped early and names the bars not reached | `apps/rehearsal-studio/e2e/coach-coverage.spec.ts` |
| COACH-12, -13, -14 Rehearsal Studio Coach layout at 1360 and 390 px: Microphone label on its radios' line, status pill with the start and stop buttons, one title, drawn result bars, coverage, share on pitch and the top finding above the fold at 1360 x 800, summary under 850 px, no sideways scroll | `apps/rehearsal-studio/e2e/coach-layout.spec.ts` |
| COACH-17 Rehearsal Studio tab bar at 1360 and 390 px: no Library tab, one "Add scores" button reachable at each width, equal gaps between tab labels, scrolling strip and arrow-key navigation kept | `apps/rehearsal-studio/e2e/tab-bar.spec.ts` |
| COACH-01, -02, -04, -05 Rehearsal Studio Coach view model at 1360 and 390 px: library name with the printed title explained, marked tempo with the 90 to 120 change, share of notes on pitch equal to the library line, labeled bar averages, no confidence figure, a tentative one-note finding in a neutral tone, slow-down labeled with its base tempo, no sideways scroll | `apps/rehearsal-studio/e2e/coach-view-model.spec.ts` |
| COACH-07 Rehearsal Studio Coach at 1360 and 390 px: after a take each note sung has a distinct shape per result and accessible text, cents above off notes with at least 4.5:1 contrast, the Alto's staves emphasized and the others softened, unreached bars shaded; the top "Where to work" row rings bar 2 in view, a marked note selects its finding, the keyboard reaches findings and the "Marked notes" list, no sideways scroll; placeholder server pages keep the list | `apps/rehearsal-studio/e2e/coach-score-marks.spec.ts` |
| COACH-08, -09 Rehearsal Studio Coach at 1360 and 390 px: one Loop, Slow and Ask Kratt button per finding, the details without buttons, and exactly one filled button in idle, listening and report that matches `primaryAction()` | `apps/rehearsal-studio/e2e/coach-actions.spec.ts` |
| T12 Rehearsal Studio library resume at 1360 and 390 px: the library item shows part, speed and last take after a reload, Continue restores part, bars and speed in Practice, Kratt starts closed and opens from the header button or a finding row with a prefilled question | `apps/rehearsal-studio/e2e/library-resume.spec.ts` |
| Task 2 Rehearsal Studio shell: every workflow tab, Arrow/Home/End navigation, dialog focus return, live region, Claude themes at 1280 px and 360 px, axe and no sideways scroll | `apps/rehearsal-studio/e2e/studio.spec.ts` |
| Tasks 3 and 5 Rehearsal Studio: opaque score render and export; synchronized player playhead/mixer/tempo/loop; coached take, structured findings, assistant failure, local state preservation and synthesized audio delivery through StudioHost | `apps/rehearsal-studio/e2e/studio.spec.ts` |
| T11 Rehearsal Studio Practice layout at 1360 and 390 px: score pane spans the workspace, Play, speed and Loop in the viewport, 40 px targets, mixer drawer default and toggle, gold part staff, axe and no sideways scroll | `apps/rehearsal-studio/e2e/studio.spec.ts` |
| T13 Rehearsal Studio PDF import: a two-page handout.pdf shows "Page 2 of handout.pdf" (the mock host emits `inline PDF`, the name comes from the imported reference) and reaches acceptance; without the omr-mcp `pdf` extra the Import panel and Setup tab show the install hint and the file is refused | `apps/rehearsal-studio/e2e/studio.spec.ts` |
| Local Studio host phases 2 to 4: the built page opened from the host's loopback listener (fake stdio servers behind it) lists each server's health in Setup, takes the session token and reports no policy violation; a score picked in the browser is uploaded, shown in View and downloaded as a PDF export, with the fake servers and, when its environment exists, the real render-mcp; Practice plays the track the host copied and the Coach grades Chromium's fake microphone through the host (server microphone disabled), with the fake servers and, when their environments and a soundfont exist, the real synth-mcp and pitch-mcp; the page policy loads the Coach's AudioWorklet module from a `blob:` URL; a page from another origin can neither read the API nor open the live socket | `apps/rehearsal-studio/e2e/local-host.spec.ts` |
| Task 6 Rehearsal Studio editing and comparison: partial hunk acceptance into a new version, invalid ABC, no-path host calls, persisted category filter, linked ranges in both score panes, and stale-counterpart rejection | `apps/rehearsal-studio/e2e/studio.spec.ts` |
| Task 7 Rehearsal Studio Kratt proposals behind `StudioHost`: strict malformed/stale handling, exact confirmation effects, complete rollback, rejection without settings changes, atomic export publication, idempotent application, test-host failure, dialog focus restoration, axe and live status. Production cross-server wiring remains pending. | `apps/rehearsal-studio/e2e/studio.spec.ts` |
| Task 9 Rehearsal Studio responsive and accessibility behavior: mobile Kratt modal drawer with focus containment and opener restoration, selected score/part/loop context preservation, directional score/list/assistant keyboard controls, workflow live regions, reduced motion, 40 px targets, no sideways scroll, axe contrast, Claude light/dark at 1280 px and 360 px, and fullscreen entry/exit | `apps/rehearsal-studio/e2e/studio.spec.ts` |
| APP-5 every public tool a server links to a page (its Python source) is one whose result that page reads, and `serverInventory.ts` links the same tools | `test/page-openers.test.ts` |
| U3 contrast in Node: text 4.5:1 and marks 3:1 (button borders, focus ring, the score's notes and staff lines in `currentColor`) from the real `style.css`, in Claude light, Claude dark and the fallbacks, each failing pair named | `test/theme/theme-contrast.test.ts` |
| U3 the mock host applies the recorded Claude theme and variables, also on a theme change; the U4 stops also run in Claude dark | `apps/score-viewer/e2e/u3-host-themes.spec.ts`, `u4-stops-and-sizes.spec.ts` |
| ABC Workbench: render, Full text, empty (export without an edit), error, lost original; Accept selected / all (one `abc_to_musicxml` call, `return: "auto"`, file chip or download; `workbench.test.ts` covers APP-10: the proposal's `abc_id` picks its original, and an export of one part and a range is accepted with `apply_abc_edit`), Reject all, Ask the assistant to revise (call log: `tools/call`, `ui/update-model-context`, `ui/message`) | `apps/abc-workbench/e2e/abc-workbench.spec.ts` |
| AC-A3 error marker on the reported line within 500 ms; `validate_abc` debounced (one call per typing burst); Accept blocked while invalid | `apps/abc-workbench/e2e/live-validation.spec.ts` |
| ABC Workbench: six states x desktop and 360 px x default host, Claude light and Claude dark: axe, a focus ring on every Tab stop, no sideways scroll; recorded theme; X1 reduced motion | `apps/abc-workbench/e2e/themes-and-sizes.spec.ts` |
| X1 ABC Workbench Tab order, arrow keys between changes, Space, Enter, live regions | `apps/abc-workbench/e2e/keyboard.spec.ts` |
| T4.1 Kannel chrome: the 3 px tricolor bar (blue, black, white; the white band follows the theme), the 2 px ring in `--color-ring-primary`, 40 x 40 px minimum on every control at 360 px | `apps/score-viewer/e2e/t41-kannel-chrome.spec.ts` |
| T4.2 Download PDF beside SVG: `get_pdf` then `read_pdf_chunk` through the mock host (placeholder PDF, `pdf-mock.ts`), `%PDF` bytes, status line, keyboard, the D6 fallback without allow-downloads, a host with no tools; the real render-mcp makes a real PDF (`real-server.spec.ts`) | `apps/score-viewer/e2e/t42-pdf-download.spec.ts`, `real-server.spec.ts` |
| T4.3 part filter (one part or all; paging stops at both ends, AC-R3), highlight (the others dim on every page), the PDF made from the shown part, the server render path receives the filtered score, selects reachable by keyboard with a ring, reduced motion drops the fade, a one-part score hides the choices; the real render-mcp pages the filtered score | `apps/score-viewer/e2e/t43-part-filter.spec.ts` |
| U5 Tab reaches every control with a ring; Enter and Space activate Next, Prev, zoom, Fullscreen and Download; focus is kept when a paging button disables itself; arrow and Page keys (there is no page-jump field), left to a focused select or field (APP-13, `keys.ts`) | `apps/score-viewer/e2e/u5-keyboard.spec.ts` |
| T8 Shared tokens: the `.kannel-tricolor` bar is the first element in every app's body, blue, black and white, and its white band follows the theme | `apps/*/e2e/tricolor.spec.ts` |
| T9 Shared tokens: every score container is `.kannel-paper` with a white ground and dark ink in the dark host set; marks inside the paper keep the light-theme values | `apps/*/e2e/score-paper.spec.ts` |
| T10 Shared tokens: visible controls are at least 40 x 40 px at 390 px and with `touch=1`, and 32 px with a pointer; the Studio's finding-title links are allowlisted | `apps/*/e2e/touch-targets.spec.ts` |
| T7 Rehearsal Studio tokens: the `--studio-*` aliases resolve to the kit values in both themes, including the marker and the danger tone | `apps/rehearsal-studio/e2e/shared-tokens.spec.ts` |
| Shared tokens guard: every entry imports `tokens.css` and `chrome.css` before its `style.css`; no app declares a `--kannel-*` property, a `var()` fallback, a hex color, a literal `font-size`, a tricolor rule or a retired alias (pending list, shrinks as apps migrate) | `test/theme/shared-tokens.test.ts` |
| T14 Mockup tokens: each board's `kannel-tokens` copy equals the kit files; no hex color or literal `font-size` outside the token and fixture blocks; the tricolor and the paper are present; `sync-mockup-tokens.mjs` inserts, replaces and checks copies | `test/design/mockup-tokens.test.ts` |
| T15 Practice Coach board: the `#fixture` block equals `fixtures/practice-coach.json`, which validates against pitch-mcp's output | `test/design/coach-fixture.test.ts` |

## Performance budget (U7)

`npm run perf` runs `measure.mjs` (it honours `PLAYWRIGHT_CHROMIUM_EXECUTABLE`), compares the result with
`perf-budget.json` and exits 1 on any breach, naming the metric, the measured value and the limit. The
CI step runs it with `continue-on-error: true`: a warning until the numbers are stable on the runner,
then required (drop that line in `.github/workflows/ui.yml`).

Measured 2026-11-11 on the dev machine (Chromium 1243, median of 3 runs, `satb-long.musicxml`), and the limits set from it:

| Metric | Measured | Limit |
|---|---|---|
| Page size (raw) | 8,595,187 bytes | 13,000,000 (1.5x) |
| Desktop, host navigation to first page | 1,045 to 1,252 ms | 2,500 ms (2x) |
| Phone (Pixel 5, 4x CPU throttle), the same | 4,177 to 4,686 ms | 9,000 ms (2x) |
| Peak JS heap (larger of the two profiles) | 25.3 to 26.6 MB | 55,000,000 bytes (2x) |

Revisit the limits after the first CI runs; tighten them if the runner is steady well below them.

## Every new page ships its specs (U8)

Each new MCP Apps page (Recognition Review, Practice Player, ABC Workbench, Practice Coach, Diff Viewer)
ships with a spec file in `apps/<page>/e2e/`, following the Score Viewer's, covering:

- render (the normal state) and the empty and error states;
- both Claude themes (light and dark, `host=claude`);
- 360 px, as well as desktop, with no sideways scroll;
- axe on the chrome, and Tab order with a visible focus ring;
- its call log: the messages the page sends the host (`window.__host.messages(...)`) and the tool calls it makes.

A page is not done, and does not move to done in the root AGENTS.md status table, until those specs pass.

## Not done (U9)

Visual regression (screenshot baselines for the chrome) is deferred; see decision 5 in the testing plan.
