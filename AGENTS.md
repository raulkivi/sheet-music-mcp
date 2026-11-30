# AGENTS.md — Choir Music Assistant

**Last changed:** 2026-11-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

Repository-wide agent instructions. Every coding agent reads this file
([.gemini/settings.json](.gemini/settings.json) points Gemini CLI here). Keep agent policy here,
not in tool-specific files. The nearest nested `AGENTS.md` adds component context; it never
overrides these rules.

## Project map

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

The six `*-mcp/` servers deploy independently and each owns its Python environment.

## Where to read

| Need | Source of truth |
|------|-----------------|
| Shared coding and MCP conventions | [docs/conventions.md](docs/conventions.md) |
| Server status, commands, gotchas | `<server>/AGENTS.md` (read before changing that server) |
| Server requirements / architecture | `<server>/docs/requirements.md`, `<server>/docs/architecture.md` |
| UI build and browser-test policy | [ui/README.md](ui/README.md) |
| Public behavior and status | [README.md](README.md) |
| Maintainer continuity (gitignored, may be absent) | `docs/HANDOVER.md`, `docs/PLAN.md`, `docs/todo.md` |

Server `AGENTS.md` files hold component-specific facts only. Put broadly applicable standards in
`docs/conventions.md`; do not restate them elsewhere.

## Rules

- Write a failing test first, then the code.
- Use `uv`; never `pip install`. Never share virtual environments between servers.
- Engine modules (`engine.py` and other MCP-free engines) must not import `mcp`.
- Make every MCP tool handler `async def`.
- Return errors as `{"error": "...", "error_code": "..."}` through the shared core helpers.
- Give every tool a title and annotation preset; resolve part inputs with the shared resolver.
- Load score paths with `references.load_score()`; deliver generated scores with
  `references.deliver_score()`.
- Put reusable cross-server behavior in `sheet-music-mcp-core/`, not in a server.
- Mark integration tests `@pytest.mark.integration`; the default run skips them.
- Automate UI behavior in Vitest or Playwright before adding manual host checks.
- Use US English in code comments, docs, user-visible text and commit messages. The Spelling
  check runs codespell (`en-GB_to_en-US`) on commit messages and added lines; for a British proper
  name add `codespell:ignore <word>` on the line.
- Use plain visible characters only; the Unicode smuggling guard rejects hidden Unicode.

## Validation

From the affected package directory (including `sheet-music-mcp-core/`):

```bash
uv sync --extra dev                                     # dev extra installs pytest
VIRTUAL_ENV= .venv/bin/pytest tests/ -v                 # default run, as CI
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration  # needs real backends
```

For UI changes, from `ui/`: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e`.
Server `AGENTS.md` files list extra system libraries and alternate extras.

## When work is complete

Update only the documents the change affects:

- Server requirements: behavior or interfaces.
- Server architecture: structure, modules or algorithms.
- Server `AGENTS.md`: status, tools, environment, commands or gotchas.
- [README.md](README.md): public behavior or high-level status.
- Local continuity notes, when present.

Run the smallest relevant test set and report the exact result.
