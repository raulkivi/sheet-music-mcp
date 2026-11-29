# AGENTS.md — Choir Music Assistant

**Last changed:** 2026-11-29 · **Source:** https://github.com/raulkivi/sheet-music-mcp

Authoritative agent instructions for this repository. Read this file before changing code, then
read the nearest `AGENTS.md` in the directory you are working in. Nested instructions add
component-specific context; they do not replace the repository-wide rules below.

Tool-specific files should be thin entry points:

| Tool | Entry point |
|------|-------------|
| AGENTS-aware tools, including Codex, Cursor, Zed, Aider, opencode, pi, Jules and Amp | `AGENTS.md` |
| GitHub Copilot | `AGENTS.md` |
| Claude Code | `AGENTS.md` (root and nested) |
| Gemini CLI | [.gemini/settings.json](.gemini/settings.json) selects `AGENTS.md` |

Keep agent policy in `AGENTS.md`. Do not duplicate it in tool-specific entry points.

---

## Project map

Six independent MCP servers for choir music:

| Component | Purpose |
|-----------|---------|
| `omr-mcp/` | Sheet-music image → MusicXML |
| `render-mcp/` | MusicXML → PDF, PNG or SVG |
| `synth-mcp/` | MusicXML → practice audio |
| `musicxml-abc-mcp/` | MusicXML ↔ ABC |
| `pitch-mcp/` | Audio and score → position and pitch accuracy |
| `comparer-mcp/` | Two MusicXML scores → structured differences |
| `sheet-music-mcp-core/` | Shared MCP-independent helpers and shared MCP wiring |
| `ui/` | MCP Apps pages and their browser tests |
| `tools/release-evidence/` | Manual evidence used to gate releases |

Each server is independently deployable and owns its Python environment. Start with
[README.md](README.md) for the public overview and [docs/conventions.md](docs/conventions.md)
for the canonical technical standards.

## Working on a component

Read the component's `AGENTS.md` before writing code:

- [omr-mcp/AGENTS.md](omr-mcp/AGENTS.md)
- [synth-mcp/AGENTS.md](synth-mcp/AGENTS.md)
- [render-mcp/AGENTS.md](render-mcp/AGENTS.md)
- [musicxml-abc-mcp/AGENTS.md](musicxml-abc-mcp/AGENTS.md)
- [pitch-mcp/AGENTS.md](pitch-mcp/AGENTS.md)
- [comparer-mcp/AGENTS.md](comparer-mcp/AGENTS.md)

For server changes, read the tracked requirements and architecture documents in that server.
Read `docs/HANDOVER.md`, `docs/PLAN.md`, or `docs/todo.md` when present for local maintainer
context; these gitignored files are useful continuity notes, not required source material for a
fresh clone.

For UI work, read [ui/README.md](ui/README.md) and follow its automated browser-test policy.

---

## Non-negotiable repository rules

- Use `uv`; never use `pip install`.
- Never share virtual environments between servers.
- Keep MCP protocol code out of engine modules. `engine.py` and equivalent MCP-free engines must
  not import `mcp`.
- Make every MCP tool handler `async def`.
- Return errors as `{"error": "...", "error_code": "..."}` using shared core helpers.
- Mark integration tests with `@pytest.mark.integration`; keep them out of the default test run.
- Put reusable cross-server behavior in `sheet-music-mcp-core/`; do not copy it into servers.
- Give every tool a title and annotation preset, and use the shared resolver for part inputs.
- Load score paths through `references.load_score()`. Deliver generated scores through
  `references.deliver_score()`.
- Automate UI behavior in Vitest or Playwright before adding manual host checks.
- Use US English in comments, documentation, user-visible text and commit messages.

The precise implementations and exceptions are maintained in [docs/conventions.md](docs/conventions.md).
Do not restate or reinterpret those conventions in component instructions.

## Standard validation

Run commands from the affected package directory:

```bash
# Unit/default tests
VIRTUAL_ENV= .venv/bin/pytest tests/ -v

# Integration tests
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration

# Dependencies
uv sync
```

Use server-specific instructions for extra requirements, alternate extras and UI build steps.
For shared core changes, run its tests from `sheet-music-mcp-core/`. For UI changes, run the
focused Vitest and Playwright commands documented in [ui/README.md](ui/README.md).

---

## Canonical references

| Topic | Source of truth |
|-------|-----------------|
| Project behavior and public status | [README.md](README.md) |
| MCP architecture and coding conventions | [docs/conventions.md](docs/conventions.md) |
| Server-specific behavior and current state | `<server>/AGENTS.md` |
| Functional requirements | `<server>/docs/requirements.md` |
| Component architecture and data flow | `<server>/docs/architecture.md` |
| Human contribution workflow | [CONTRIBUTING.md](CONTRIBUTING.md) |

Server `AGENTS.md` files should contain component-specific status, environment details, test
commands and gotchas. Keep broadly applicable examples and standards in `docs/conventions.md`.

---

## When work is complete

Update only the documents affected by the change:

1. Server requirements when behavior or interfaces change.
2. Server architecture when structure, modules or algorithms change.
3. Server `AGENTS.md` when status, tools, environment, commands or gotchas change.
4. [README.md](README.md) when public behavior or high-level status changes.
5. Local `HANDOVER.md`, `PLAN.md` or `todo.md` when present and useful for continuity.

Run the smallest relevant test set and report the exact result.
