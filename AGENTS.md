# AGENTS.md — Choir Music Assistant

**Last changed:** 2026-11-29 · **Source:** https://github.com/raulkivi/sheet-music-mcp

Project instructions for coding agents. Read this before doing any work in this repository.

This file is the single source of agent instructions; each server directory has its own `AGENTS.md`.
Tool-specific entry points only point here:

| Tool | Entry point |
|------|-------------|
| Codex, Cursor, Zed, Aider, opencode, pi, Jules, Amp | `AGENTS.md` (read natively, nested files too) |
| GitHub Copilot (VS Code, coding agent) | `AGENTS.md`; [.github/copilot-instructions.md](.github/copilot-instructions.md) is a pointer |
| Claude Code | `CLAUDE.md` holds `@AGENTS.md` (import) |
| Gemini CLI | [.gemini/settings.json](.gemini/settings.json) sets `context.fileName` to `AGENTS.md` |

Edit `AGENTS.md` only; never put instructions in the tool-specific files.

---

## What this project is

Six independent MCP servers for choir practice. Each server lives in its own directory, has its own Python venv, and can be deployed standalone.

| Server | Directory | Input → Output | Goal |
|--------|-----------|----------------|------|
| omr-mcp | `omr-mcp/` | Sheet music image → MusicXML | Digitize scores |
| render-mcp | `render-mcp/` | MusicXML → PDF / PNG | Print / display |
| synth-mcp | `synth-mcp/` | MusicXML + voice → WAV | Practice audio |
| musicxml-abc-mcp | `musicxml-abc-mcp/` | MusicXML ↔ ABC | LLM editing bridge |
| pitch-mcp | `pitch-mcp/` | Mic audio + score → position + accuracy | Sing-along feedback |
| comparer-mcp | `comparer-mcp/` | Two MusicXML → structured diff | Score comparison |

Shared code (errors, part selection, deprecated parameter names, tool annotations, result content,
handler wiring, score paths, `describe_score`, measure ranges, MCP Apps UI resources, artifact handles, expiring handle tables and health reports) lives in the library [`sheet-music-mcp-core/`](sheet-music-mcp-core/), which every
server depends on. It is not an MCP server; its tests run from its own directory like a server's.

See [README.md](README.md) for the full vision and data flow, and
[docs/conventions.md](docs/conventions.md) for the coding standards every server follows.

### Repository structure

```
sheet-music-mcp/
├── AGENTS.md                # This file
├── docs/                    # conventions.md (shared standards), sources.md, research/, design/
├── omr-mcp/                 # Image → MusicXML
├── synth-mcp/               # MusicXML → audio
├── render-mcp/              # MusicXML → PDF / PNG / SVG
├── musicxml-abc-mcp/        # MusicXML ↔ ABC
├── pitch-mcp/               # Mic audio → score position / accuracy
├── comparer-mcp/            # Two MusicXML → structured diff
├── sheet-music-mcp-core/    # Shared library — not a server
├── ui/                      # MCP Apps UI workspace (TypeScript); registry ui/apps.config.mjs, built into the servers
└── tools/release-evidence/  # Manual-run evidence as git notes; gates releases
```

Each `*-mcp/` directory is a self-contained Python package (Python 3.11+, pinned in
`.python-version`), deployable independently.

---

## Working on a specific server

**Each server has its own instruction file — read it before writing any code.** It holds status,
key files, tools, environment setup, test commands, gotchas and the definition of done.

- [omr-mcp/AGENTS.md](omr-mcp/AGENTS.md)
- [synth-mcp/AGENTS.md](synth-mcp/AGENTS.md)
- [render-mcp/AGENTS.md](render-mcp/AGENTS.md)
- [musicxml-abc-mcp/AGENTS.md](musicxml-abc-mcp/AGENTS.md)
- [pitch-mcp/AGENTS.md](pitch-mcp/AGENTS.md)
- [comparer-mcp/AGENTS.md](comparer-mcp/AGENTS.md)

Also read the server's `docs/HANDOVER.md`, `docs/PLAN.md`, `docs/requirements.md`, and `docs/architecture.md` (HANDOVER.md and PLAN.md are local and gitignored; pitch-mcp also has `docs/todo.md`)
before writing any code.

---

## Server status

| Server | Status | Tests |
|--------|--------|-------|
| omr-mcp | ⚠️ Phase 1-4 complete; default (oemer) engine loses SATB voice structure — fixed via opt-in `engine="audiveris"`, not yet the default (see omr-mcp/docs/HANDOVER.md, local and gitignored) | 344 unit (+150 skipped) + 41 integration; staff estimate (staves per system) checked on 60 real pages, 60/60 (`omr-mcp/docs/staff-estimate-evidence.md`); MCP Apps Recognition Review page built (PR #225; app-only `get_recognized_score` / `get_source_preview`) |
| synth-mcp | ✅ Phase 1 + UX complete; MCP Apps Practice Player page built (PR #221; app-only `read_audio_chunk` / `get_score_xml`); audio content tests, practice-timing tests, `part_gains` 1.0 = CC7 100, reverb and chorus set explicitly (same audio on FluidSynth 2.3 and 2.4) | 501 unit + 14 integration (with a soundfont; CI job `synth-integration`) |
| render-mcp | ✅ Phase 1 + UX complete; Score Viewer (app-only `render_page_svg`; Kannel chrome, SVG and PDF download via app-only `get_pdf` / `read_pdf_chunk`, part filter and highlight, PR #226) awaiting manual host checks | 284 unit + 13 integration |
| musicxml-abc-mcp | ✅ Phase 1 + UX complete; MCP Apps ABC Workbench page built (PR #218; app-only `get_abc`); `apply_abc_edit` (C16) replaces bars of one part, other parts byte-identical | 313 unit + 6 integration |
| pitch-mcp | ✅ Phase A+B + UX complete (audio-driven position tracking, DTW via dtaidistance); MCP Apps Practice Coach server side done (`structuredContent`, app-only `get_score_for_session`, browser-mic mode: `start_monitoring` `source: "pushed"` + app-only `push_audio_chunk`); Practice Coach page built (PR #220, server mic only; browser mic is T1.6); simulated-singer grading tests and the synth-to-pitch round trip; the three simulated-singer grading defects fixed (octave slips, vibrato on a held final note, a long voiced tail hiding the final note; pitch-mcp/docs/todo.md); releases gated on real-mic evidence | 509 unit (+2 skipped) + 16 integration |
| comparer-mcp | ✅ Phase 4 (Advanced features) complete — all originally-scoped phases done; `compare_scores(detail=…)` consolidates the five compare tools (old names are deprecated aliases); MCP Apps Diff Viewer page built (PR #219; app-only `get_diff_scores` / `export_diff_scores`) | 413 unit + 7 integration |

| sheet-music-mcp-core | ✅ 0.3.1 shared library published on [PyPI](https://pypi.org/project/sheet-music-mcp-core/): Wave 1 helpers, score references (`paths`, `scores`, `references`), measure ranges (`measures`), MCP Apps UI resources and app-only tool visibility (`ui`, `wiring`), opaque artifact handles read in chunks (`artifacts`), UI resource permissions/CSP, the `ExpiringTable` (`expiring`) and the standard health report with the Setup Doctor resource (`health`) | 658 unit |
| ui | ✅ Seven pages: Score Viewer, Setup Doctor (all six servers), Diff Viewer, Practice Coach (with Ask Claude for tips), ABC Workbench, Practice Player, Recognition Review; one registry (`ui/apps.config.mjs`) drives build, copy and mock host; mock host on ext-apps `AppBridge` plus the real render-mcp over stdio; axe, 360 px, fullscreen, keyboard and Claude light/dark contrast checks; perf budget (CI warning only). Each new page ships its spec file (ui/README.md). See [docs/research/ui-and-sound-testing-plan.md](docs/research/ui-and-sound-testing-plan.md) | 882 unit + 367 e2e |
| tools/release-evidence | ✅ Records manual runs (pitch-mcp real mic, Claude Desktop host checklist) as git notes; `publish.yml` gates pitch-mcp and render-mcp releases on them | 156 unit |

Unit counts are the default `pytest` run (`-m "not integration"`). UX Wave 1 (all servers): tool titles
and annotations, server instructions, part selection by ID/name/voice, inline PNG and file links,
pitch idle timeout, Audiveris pre-check — see [docs/research/ux-wave1-plan.md](docs/research/ux-wave1-plan.md).
UX Wave 2 (all servers): score references — `musicxml_path` inputs (`.mxl` too) confined to the read
roots, `return: auto|path|inline` on score producers, and the shared `describe_score` tool — see
[docs/research/ux-wave2-plan.md](docs/research/ux-wave2-plan.md).
UX Wave 3 (practice): `measures: [start, end]` (printed bar numbers) on render, synth, abc and pitch
(comparer's `measure_range` renamed); synth learning tracks (`part_gains`, `preset`, `focus_part`),
`repeat`, count-in/metronome, `timbre` and the `starting_pitches` tool; pitch `start_practice` and
plain-language `highlights` — see [docs/research/ux-wave3-plan.md](docs/research/ux-wave3-plan.md).

UX deliverables (all servers): PyPI packaging, `install.sh`, `SETUP.md`, `examples/` client configs, `health_check` tool, `TROUBLESHOOTING.md`. See [docs/SETUP_UX_PLAN.md](docs/SETUP_UX_PLAN.md).

---

## Hard rules (apply to all servers)

- **Never use `pip install`** — always `uv sync` or `uv add`
- **Never share venvs** between servers; each has its own `.venv`
- **`engine.py` must not import from `mcp`** — keeps it unit-testable without the MCP stack
- **All tool handlers must be `async def`**
- **All error responses** must use `{"error": "...", "error_code": "..."}` — see [docs/conventions.md](docs/conventions.md) for the full code list
- **Integration tests** must be marked `@pytest.mark.integration` and must not run in the default `pytest` invocation
- **Shared code lives in `sheet-music-mcp-core/`**. Use it for errors, part selection, deprecated parameter names, tool annotations, result content, handler wiring, expiring id tables (`expiring.ExpiringTable`) and `health_check` reports (`health`); don't copy that code into a server. Engines may import only its MCP-free modules (`errors`, `parts`, `params`, `annotations`, `paths`, `scores`, `measures`, `artifacts`, `expiring`, `health`). See [docs/conventions.md](docs/conventions.md#shared-core-library)
- **Every tool** sets a `title` and an annotation preset; **every part parameter** uses the shared resolver (see [docs/conventions.md](docs/conventions.md#part-selection))
- **UI behavior is automated first.** New UI checks go in `ui/` Playwright or Vitest specs (mock host, or real render-mcp over stdio); a manual host check is added only for behavior that needs a real host (its CSP, iframe sandbox, device timing). See [findings §4](docs/research/mcp-apps-phase0-findings.md#4-host-checks)
- **Every score input** has a path sibling (`musicxml` / `musicxml_path`, exactly one required) loaded with `references.load_score()`; never open a score path yourself. Score producers take `return: auto|path|inline` via `references.deliver_score()` (see [docs/conventions.md](docs/conventions.md#score-references))
- **Spelling: US English** (behavior, digitize, color) in README and docs, docstrings, comments, tool descriptions and commit messages, matching code identifiers and open-source norms. CI (`Spelling` job, [.codespellrc](.codespellrc)) checks commit messages and added lines. Keep proper names as they are; convert British spellings in passages you edit

---

## Running tests

From inside each `*-mcp/` directory:

```bash
# Unit tests (fast, no external dependencies)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v

# Integration tests
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration

# synth-mcp integration (needs soundfont)
VIRTUAL_ENV= SYNTH_SOUNDFONT_PATH=/usr/share/sounds/sf2/TimGM6mb.sf2 \
  .venv/bin/pytest tests/ -v -m integration

# pitch-mcp manual tests (real microphone, skip in CI)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m manual
```

Install dev dependencies: `uv sync` (or `uv sync --extra dev` for musicxml-abc-mcp).

---

## MCP stdio pattern (applies to all servers)

Use `mcp.server.stdio.stdio_server()` — `run_server()` does not exist in the current SDK:

```python
async def _run():
    async with mcp.server.stdio.stdio_server() as (read_stream, write_stream):
        await app.run(read_stream, write_stream, app.create_initialization_options())

asyncio.run(_run())
```

mcp 2.x has no `@app.list_tools()`/`@app.call_tool()` decorators. Wire the handlers at the end of
`server.py` with the shared helper, which validates arguments against the tool's `input_schema` and
returns validation failures and unhandled exceptions as `isError` results in the
`{"error", "error_code"}` envelope (2.x no longer does either itself):

```python
from sheet_music_mcp_core.wiring import make_handlers

_on_list_tools, _on_call_tool = make_handlers(list_tools, call_tool, logger=logger)
app = Server(name, on_list_tools=_on_list_tools, on_call_tool=_on_call_tool)
```

Tools needing the request context (progress) take it as a `ctx` argument; pass
`pass_context=True` (as omr-mcp does). `app.request_context` no longer exists.

---

## System libraries (already installed on this machine)

| Library | Path | Used by |
|---------|------|---------|
| `libfluidsynth.so.3` | `/usr/lib/x86_64-linux-gnu/` | synth-mcp |
| `libcairo.so.2` | system-wide | render-mcp |
| `libportaudio2` | system-wide | pitch-mcp (real-time) |

Soundfonts available at `/usr/share/sounds/sf2/` — `TimGM6mb.sf2` and `default-GM.sf2`.

---

## Document update policy

When you finish work or reach a milestone, update:

1. `<server>/docs/HANDOVER.md` — check off done items, add new gotchas (local, gitignored)
2. `<server>/docs/PLAN.md` — check off phase items, note any changed decisions (local, gitignored)
3. `<server>/docs/requirements.md` — update if behavior or interfaces changed
4. `<server>/docs/architecture.md` — update diagrams/algorithms if implementation changed
5. `<server>/AGENTS.md` — update status, key files and tool list
6. This file (`AGENTS.md`) — update the status table and repository structure if needed
