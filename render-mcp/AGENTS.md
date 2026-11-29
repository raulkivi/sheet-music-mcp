# render-mcp — Agent Instructions

**Last changed:** 2026-11-29 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## What This Server Does

Renders MusicXML scores to PDF (for printing) or PNG (for display in web/mobile apps).
Backend: Verovio (in-process Python) + cairosvg + pypdf. No MuseScore CLI required.

**Status:** Phase 1 + UX Waves 1–3 complete. MCP Apps pages built: Score Viewer (`ui://render/score-viewer`; SVG and PDF download, part filter and highlight; app-only `render_page_svg`, `get_pdf`, `read_pdf_chunk`) and Setup Doctor (`ui://render/setup-doctor`). 284 unit tests (default run) + 13 integration.

Shared rules for all servers: [../AGENTS.md](../AGENTS.md).

---

## Before You Write Any Code

Read in order (`docs/HANDOVER.md` and `docs/PLAN.md` are local and gitignored):
1. `docs/HANDOVER.md` — status, remaining work, pre-flight checks, gotchas, definition of done
2. `docs/PLAN.md` — architecture decisions and technology rationale
3. `docs/requirements.md` — functional and non-functional requirements, error codes
4. `docs/architecture.md` — component diagram, data flow, module responsibilities

---

## Project Structure

```
render-mcp/
├── pyproject.toml
├── .python-version          # "3.13"
├── AGENTS.md                # agent instructions (CLAUDE.md imports it)
├── src/render_mcp/
│   ├── server.py            # MCP tool definitions, async handlers, Score Viewer registry
│   ├── presenter.py         # engine result -> content + structuredContent, output schemas
│   ├── engine.py            # Verovio + cairosvg rendering — NO mcp imports
│   ├── health.py            # health checks mapped to the shared report (core `health`)
│   ├── utils.py             # MusicXML validation, path helpers
│   └── ui/assets/           # score-viewer.html, setup-doctor.html (built by ui/ via `npm run copy-assets`, gitignored)
├── tests/
│   ├── test_server.py       # protocol tests
│   ├── test_engine.py       # unit + integration tests
│   ├── test_utils.py        # unit tests
│   ├── test_score_references.py  # musicxml_path, describe_score
│   ├── test_measures.py     # measures range (backend spies, errors, real Verovio cut)
│   ├── test_score_viewer.py # _meta.ui, resources, structuredContent
│   ├── test_content_golden.py  # `content` of render tools stays unchanged
│   ├── test_page_svg.py, test_render_page_svg.py  # app-only render_page_svg
│   ├── test_get_pdf.py      # app-only get_pdf / read_pdf_chunk
│   ├── test_health_*.py     # health report mapping, health_check wiring, Setup Doctor link
│   └── fixtures/
└── docs/
    ├── HANDOVER.md, PLAN.md # local, gitignored
    ├── requirements.md
    └── architecture.md
```

MXL fixtures: `../omr-mcp/test_samples/pdmx_satb_samples/mxl/` (10 SATB files).

---

## Implemented Tools

| Tool | Description |
|------|-------------|
| `render_to_pdf` | MusicXML → multi-page PDF at caller-specified or auto-generated path |
| `render_to_image` | MusicXML → PNG or SVG, single page, configurable DPI (72–600) |
| `list_capabilities` | Server metadata, active backend, format support |
| `health_check` | Runtime dependency check; `structuredContent` health report, linked to `ui://render/setup-doctor` |
| `describe_score` | Shared (core) tool: parts with IDs, key, time, tempo, measures, duration — no rendering |
| `render_page_svg` | App-only (`_meta.ui.visibility: ["app"]`): one page of inline MusicXML as SVG for the Score Viewer when the host blocks WebAssembly; listed only for MCP Apps clients |
| `get_pdf` / `read_pdf_chunk` | App-only: the Score Viewer's PDF download. `get_pdf(musicxml)` writes a PDF under the output root and returns an opaque `pdf_id`; `read_pdf_chunk(pdf_id, offset, length)` returns base64 chunks (core `artifacts`). No paths in or out |

- `render_to_pdf` and `render_to_image` link `ui://render/score-viewer` (`_meta.ui.resourceUri`) when the HTML is packaged, declare an `output_schema` and return `structuredContent`. Their `content` is unchanged (`tests/test_content_golden.py`).
- Both take the score as `musicxml` (inline) or `musicxml_path` (`.musicxml`, `.xml`, `.mxl`; exactly one). Paths are read via `sheet_music_mcp_core.references.load_score()`, confined to the output root, the client's roots and `SHEET_MUSIC_INPUT_ROOTS` (UX Wave 2).
- Both take an optional `measures: [start, end]` (printed bar numbers, inclusive; UX Wave 3). The engine cuts the score with `sheet_music_mcp_core.measures.select_measures()` before backend dispatch, so MuseScore and Verovio render the same bars.

---

## Environment

- **Backend:** Verovio (MusicXML → SVG, in-process Python) + cairosvg (SVG → PNG/PDF) + pypdf (merge pages)
- **System dep:** `libcairo.so.2` — installed system-wide on Ubuntu, no sudo needed
- **No MuseScore CLI** — do not check for or call `mscore4`/`musescore4`
- Integration tests run in-process (Verovio needs no external tools) and are always fast

---

## Hard Rules

- **Never `pip install`** — use `uv sync --extra dev` (pytest is a `dev` extra) or `uv add`
- **Never open a score path yourself** — use `references.load_score()`. Output paths go through `confine_output_path` (re-exported from `sheet_music_mcp_core.paths` in `utils.py`)
- **`engine.py` must not import from `mcp`** — keeps it unit-testable
- **All tool handlers must be `async def`**
- **All errors** → `{"error": "human description", "error_code": "SCREAMING_SNAKE"}`. Codes: `INVALID_INPUT`, `PROCESSING_FAILED`, `INVALID_PARAMETER`, `FILE_NOT_FOUND`
- **Integration tests** must be `@pytest.mark.integration` and skipped in the default run
- **Python 3.11+**; `asyncio_mode = "auto"` in pytest config

---

## Running Tests

```bash
# From this directory
VIRTUAL_ENV= .venv/bin/pytest tests/ -v                 # 284 unit tests (integration deselected)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration  # 13 integration tests

uv sync                                                 # install dependencies
```

`tests/test_packaging.py` (integration) needs the UI built first: `cd ../ui && npm ci && npm run build && npm run copy-assets`.

---

## MCP Server Startup Pattern

```python
import asyncio
import mcp.server.stdio

async def _run():
    async with mcp.server.stdio.stdio_server() as (read_stream, write_stream):
        await app.run(read_stream, write_stream, app.create_initialization_options())

asyncio.run(_run())
```

`run_server()` does not exist in the installed MCP SDK — use the context manager above.

---

## Known Gotchas

- **cairosvg DPI with Verovio SVGs.** Verovio emits SVGs with fixed pixel dimensions, so the `dpi` kwarg in `cairosvg.svg2png(dpi=...)` has no effect. Use `scale=dpi/96.0` (96 px/in is the CSS reference density).
- **Multi-page PDF:** each SVG page becomes a single-page PDF via cairosvg, then pypdf merges them. Single-page scores skip the merge.
- **MuseScore is not installed.** Don't call any MuseScore CLI command.
- **Schema `oneOf`, not `required`.** The render tools have no `required` list; `musicxml` / `musicxml_path` are an `exactly_one` pair. A direct `call_tool` with neither returns `INVALID_PARAMETER` (from `load_score`), not `INVALID_INPUT`.
- **Measure ranges are cut in the engine, not the backends.** `render_to_pdf` / `render_to_image` apply `select_measures` before dispatch; keep the `_render_*` functions unaware of ranges. The server passes `measures` only when given, so default engine calls keep their old signature. `page` counts pages of the cut score. Bad ranges are `INVALID_PARAMETER` with a `hint` ("This score has measures A–B."); the render handlers use `processing_error_content` so the hint survives.
- **`call_tool` vs `call_tool_result`.** The server wires `call_tool_result()`; `call_tool()` returns its `content` only (older tests index it as a list). Render errors are `isError`.
- **Tests never see a local UI build.** `tests/conftest.py` swaps `server.ui_registry` for in-memory assets; the `packaged_ui` fixture gives the linked case.
- **Layout parity.** `engine.page_layout()` mirrors `ui/packages/kit/src/score/paging.ts` `layoutFor()` (JS rounding). Both are checked against `ui/packages/kit/src/score/layout-cases.json`.
- **Verovio reads almost anything.** Validate with `validate_musicxml()` before the engine.
- **Verovio's resource path is per thread.** `render_page_svg` renders in a worker thread (`asyncio.to_thread`, one at a time behind a lock). `engine._verovio_toolkit()` sets the resource path itself, or a toolkit made off the importing thread finds no fonts.
- **Integration tests need the omr-mcp samples** in `../omr-mcp/test_samples/pdmx_satb_samples/mxl/`. Without that folder they fail with "Fixture dir not found".

---

## Claude Desktop Config

```json
{
  "mcpServers": {
    "render": {
      "command": "uv",
      "args": ["--directory", "/path/to/render-mcp", "run", "render-mcp"]
    }
  }
}
```

See also `examples/` for other client configs.

---

## When You Finish Work

Update these so the next session starts accurate:
1. `docs/HANDOVER.md` — check off done items, add new gotchas, update status
2. `docs/PLAN.md` — check off phase items, note changed decisions
3. `docs/requirements.md` — update if behavior or interfaces changed
4. `docs/architecture.md` — update if implementation structure changed
5. `AGENTS.md` (this file) — update status and counts
