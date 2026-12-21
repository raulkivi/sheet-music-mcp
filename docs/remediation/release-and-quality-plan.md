# Release, CI, tests and documentation remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Proposed. Index: [README.md](README.md).

## Scope

Everything outside a single server, the core or the UI: test strategy, fixtures, the publish
workflow, version and lock files, `tools/release-evidence/` and documentation that has drifted.
Findings come from the 2026-12-20 audit.

## Why this matters

All unit suites pass (omr 428, synth 503, pitch 526, comparer 415, abc 315, render 307, core 666,
UI 1839), yet the audit found about 90 defects. The suites mock the engines (Verovio, cairosvg,
music21 export, FluidSynth) and the integration fixtures are absent, so no test runs real music
through a real engine.

## Phase 1: make real behavior testable (P0)

| ID | Problem | Change | Check |
|----|---------|--------|-------|
| Q1 | The integration fixtures folder `omr-mcp/test_samples/pdmx_satb_samples/mxl/` is ignored and absent. All six abc integration tests skip and seven render integration tests fail. TR-3 requires committed fixtures. | Commit a small licensed corpus (10 to 20 SATB scores, a few KB each) under a tracked folder such as `tests/fixtures/scores/` shared by path; load it relative to the test file. | `pytest -m integration` in abc and render runs every test with no skip for missing fixtures. |
| Q2 | No test compares musical content end to end. | Add a `score_digest` test helper in the core (pitches, durations, ties, bar count and numbers per part) and use it for round-trip and cross-server tests. | A round trip that changes one accidental fails the digest comparison. |
| Q3 | Engines are mocked in the tests that cover file output. | Add one unmocked "golden path" test per server in the default run where the backend is a pure Python dependency (render, abc, comparer, synth at MIDI level, pitch offline). | Each server has at least one test that would fail on REN-1, ABC-1, CMP-1, SYN-1 and PIT-1. |

## Phase 2: release safety (P1)

| ID | Problem | Change | Check |
|----|---------|--------|-------|
| Q4 | Repository HEAD needs core 0.3.2, but PyPI has 0.3.1; five servers at HEAD still carry the published version 0.3.0. The core lower bound is enforced only by a comment in `publish.yml`. | Publish order check in the workflow: a server release fails when its core bound is not on PyPI; bump versions with the change that needs them. | The publish job fails for a server whose core bound is unpublished. |
| Q5 | CI resolves the core through the local source, so no job runs a server against the published core or checks wheel content. | After build, install the wheel with no local sources in a clean environment, import `<package>.server`, list tools and assert the UI pages are inside. | The job fails for a wheel without pages or with an import error. |
| Q6 | `uv sync --extra dev` rewrites `uv.lock` in at least four servers (lock revision and the pytest-asyncio bound), so committed locks do not match `pyproject.toml`. | Regenerate the locks with the pinned uv version; add `uv lock --check` to the Tests workflow. | `uv lock --check` passes in every package. |
| Q7 | Release evidence covers the pitch microphone only. | Add evidence kinds for the real-backend runs the server plans require: oemer and Audiveris on a multi-page score, FluidSynth by ear, a real MCP Apps host pass. | `publish.yml` blocks a server tag without its evidence note. |

## Phase 3: documentation drift (P3)

| ID | Problem | Change |
|----|---------|--------|
| Q8 | Test counts in the server `AGENTS.md` files are stale (omr 419 against 428, synth 501 against 503, pitch 524 against 526, comparer 413 against 415, abc 313 against 315, render 284 against 307). | Remove the counts, or generate them; a number that changes with every pull request should not be hand-written. |
| Q9 | Claims that do not match the code: omr "under 30 seconds per page", comparer architecture items marked done, the abc docstring on ties, render output folder and file name suffix, the pitch README on the browser microphone, synth "part.id is the part name". | Correct each in the pull request that fixes or confirms the behavior. Each server plan lists its own. |
| Q10 | Windows is described in the conventions, but render cannot import there and omr uses process groups. | Either add a Windows job to the Tests workflow and fix the three call sites (Core plan, improvements), or state in `README.md` that Windows is unsupported. |

## Process improvements

- Add a "musical correctness" section to the pull request template: which score features the
  change was tested with (pickup, repeat, transposing part, multi-voice staff, multi-staff part).
- Keep the cross-server feature matrix in `docs/conventions.md`: for repeats, pickups, transposing
  parts, multi-voice staves and non-numeric measure numbers, state what each server does. The audit
  found five different behaviors for repeats.
- Add a scheduled job that runs the integration marker with real backends where they install in
  CI (FluidSynth, libcairo), so backend defects surface between releases.

## Dependencies

- Q1 and Q2 unblock the abc, render and comparer plans.
- Q4 and Q5 must be in place before the core changes (C1 to C5) are released, because every server
  then needs a new core bound.

## Done when

- The default run of every package contains at least one unmocked engine test.
- The integration run has no skip or failure caused by missing fixtures.
- A release cannot be published against an unpublished core or without its pages.
