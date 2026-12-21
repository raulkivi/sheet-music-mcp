# Remediation and improvement plans

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** In progress. Done so far: Core C1 to C13; omr OMR-1 to OMR-14; render REN-1 to REN-13; release Q1 to Q10 (open parts in its Outcome); Studio STU-1 and STU-2; musicxml-abc ABC-1 to ABC-15; comparer CMP-1 to CMP-14; synth SYN-1 to SYN-13; pitch PIT-1 to PIT-15; MCP Apps APP-1 to APP-14; UI platform UIP-1 to UIP-9. See [CHANGELOG.md](../../CHANGELOG.md).

## Purpose

The functional audit of 2026-12-20 found defects and shortcomings in every component. This folder
indexes one plan per component, so each can be scheduled, reviewed and released on its own.

## Plans

| Component | Plan | Items | Top risk |
|-----------|------|-------|----------|
| omr-mcp | [omr-mcp/docs/remediation-plan.md](../../omr-mcp/docs/remediation-plan.md) | 14 | Multi-page merge misaligns or drops voices |
| render-mcp | [render-mcp/docs/remediation-plan.md](../../render-mcp/docs/remediation-plan.md) | 13 | Tempo glyph missing in PDF and PNG; outputs overwrite |
| synth-mcp | [synth-mcp/docs/remediation-plan.md](../../synth-mcp/docs/remediation-plan.md) | 13 | Transposing parts play at written pitch |
| musicxml-abc-mcp | [musicxml-abc-mcp/docs/remediation-plan.md](../../musicxml-abc-mcp/docs/remediation-plan.md) | 15 | Accidentals and multi-voice bars change on round trip |
| pitch-mcp | [pitch-mcp/docs/remediation-plan.md](../../pitch-mcp/docs/remediation-plan.md) | 15 | Correct singing graded as no signal or wrong |
| comparer-mcp | [comparer-mcp/docs/remediation-plan.md](../../comparer-mcp/docs/remediation-plan.md) | 14 | Dropped measures and missing material score as similar |
| sheet-music-mcp-core | [sheet-music-mcp-core/docs/remediation-plan.md](../../sheet-music-mcp-core/docs/remediation-plan.md) | 13 | Generated files are never cleaned up |
| MCP Apps pages | [ui/docs/mcp-apps-remediation-plan.md](../../ui/docs/mcp-apps-remediation-plan.md) | 14 | Pages cannot read the results of the tools that open them |
| UI platform (kit, build, tests) | [ui/docs/ui-platform-remediation-plan.md](../../ui/docs/ui-platform-remediation-plan.md) | 9 | Mock host hides gaps a real host would expose |
| Rehearsal Studio | [ui/docs/rehearsal-studio-remediation-plan.md](../../ui/docs/rehearsal-studio-remediation-plan.md) | 6 | The local Studio host serves Setup, View, PDF export, Practice, Coach, import from scans, editing and comparing (phases 0 to 5); its release (phase 7) waits on the owner's recorded run; starting pitches, compressed `.mxl` uploads and a library that keeps scores between runs work through it (STU-1, STU-2 done) |
| Release, CI, tests and docs | [release-and-quality-plan.md](release-and-quality-plan.md) | 10 | Unit suites pass while engines are mocked |

## How to read a plan

- Each item has an ID, a priority, the defect, the fix and the first failing test to write.
- Priorities: **P0** wrong result reported as success or data loss; **P1** failure or contract
  violation in a common flow; **P2** robustness, resource use or weaker capability; **P3** polish
  and documentation.
- Evidence: the audit reproduced most items by running the code with fake engines (no real oemer,
  Audiveris, FluidSynth or microphone). Items marked "from code" were read, not run. The first
  failing test of each item is also its confirmation; drop an item whose test cannot be made to
  fail.

## Working rules for every item

1. Write the failing test first, then the code (repository rule).
2. Keep engines MCP-free; put behavior that two or more servers need in the core, not in a server.
3. Prefer small, single-purpose units that can be swapped in tests (for example a measure aligner,
   an output committer, a tempo map) over more branches in existing functions.
4. Update only the documents the change affects: server requirements, architecture, `AGENTS.md`
   and the root `README.md`.
5. One pull request per item or per tightly related group; do not mix components.

## Suggested order

Core items that other plans depend on come first, then the P0 items of each server. The servers
are independent of each other after that.

```mermaid
flowchart TD
  core["Core: output naming, cleanup,<br/>measure identity, sounding pitch, tempo map"]
  rel["Release and quality: fixtures,<br/>published-wheel smoke test"]
  omr["omr-mcp P0"]
  synth["synth-mcp P0"]
  abc["musicxml-abc-mcp P0"]
  pitch["pitch-mcp P0"]
  comp["comparer-mcp P0"]
  render["render-mcp P0"]
  apps["MCP Apps pages"]
  uiplat["UI platform"]
  studio["Rehearsal Studio"]
  core --> omr
  core --> synth
  core --> pitch
  core --> comp
  core --> render
  rel --> abc
  rel --> render
  render --> apps
  synth --> apps
  pitch --> apps
  omr --> apps
  uiplat --> apps
  apps --> studio
```

| Wave | Content | Outcome |
|------|---------|---------|
| 1 | Core C1 to C5; release Q1 to Q3 | Shared building blocks and real fixtures exist |
| 2 | P0 items of all six servers | No known wrong result is reported as success |
| 3 | P1 items of servers; MCP Apps P0 and P1; UI platform | Common flows work in a real host |
| 4 | P2 and P3 items; Rehearsal Studio decision | Robustness, cleanup and documentation |

## Security hardening items

Six items (Core C1, C2, C7 and C8, omr OMR-6, render REN-8) are security hardening. The owner
chose to fix them in the open; each plan row now states what was fixed, and
[CHANGELOG.md](../../CHANGELOG.md) lists the behavior changes. They ship as their own patch
release, core first.

## Cross-cutting themes

| Theme | Owner plan | Consumers |
|-------|-----------|-----------|
| Run blocking work off the event loop | Core C6 | All six servers |
| Unique default output names | Core C2 | render, synth, omr |
| Delete generated files on expiry | Core C3 | All six servers |
| Measure identity (suffixes, duplicates, pickups, restarts) | Core C4 | omr, comparer, synth, abc |
| Sounding pitch for transposing parts | Core C5 | synth, pitch |
| Tempo map with beat unit | Core C5 | synth, pitch, abc, Practice Player |
| Repeats and voltas | Each server | synth, pitch, abc, comparer, Practice Player |
