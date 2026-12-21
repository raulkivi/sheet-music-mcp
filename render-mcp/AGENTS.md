# render-mcp — Agent Instructions

**Last changed:** 2026-12-03 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## What This Server Does

Renders MusicXML scores to PDF (for printing) or PNG (for display in web/mobile apps).
Backend: Verovio (in-process Python) + cairosvg + pypdf. No MuseScore CLI required.

**Status:** Phase 1 + UX Waves 1–3 complete. MCP Apps pages built: Score Viewer (`ui://render/score-viewer`; SVG and PDF download, part filter and highlight; app-only `render_page_svg`, `get_pdf`, `read_pdf_chunk`), Setup Doctor (`ui://render/setup-doctor`) and the shared Rehearsal Studio (`ui://render/rehearsal-studio`). 284 unit tests (default run) + 13 integration.

Shared rules for all servers: [../AGENTS.md](../AGENTS.md).

---

## Before You Write Any Code

Read in order:
1. `docs/requirements.md` — functional and non-functional requirements, error codes
2. `docs/architecture.md` — component diagram, data flow, module responsibilities
3. `docs/HANDOVER.md` and `docs/PLAN.md`, when present — local status and rationale; both are gitignored

---

## Project Structure

```
render-mcp/
├── pyproject.toml
├── .python-version          # "3.13"
├── AGENTS.md                # agent instructions
├── src/render_mcp/
│   ├── server.py            # MCP tool definitions, async handlers, Score Viewer registry
│   ├── presenter.py         # engine result -> content + structuredContent, output schemas
│   ├── engine.py            # Verovio + cairosvg rendering — NO mcp imports
│   ├── smufl_text.py        # pure: SMuFL text glyphs -> Unicode symbols (`text_font="system"`); table smufl-text-map.json
│   ├── health.py            # health checks mapped to the shared report (core `health`)
│   ├── utils.py             # parameter validation, path helpers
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
│   ├── test_smufl_text.py   # glyph mapping; packaged table equals the kit's
│   ├── test_get_pdf.py      # app-only get_pdf / read_pdf_chunk
│   ├── test_health_*.py     # health report mapping, health_check wiring, Setup Doctor link
│   └── fixtures/
└── docs/
    ├── HANDOVER.md, PLAN.md # local, gitignored
    ├── requirements.md
    └── architecture.md
```

MXL fixtures: `../tests/fixtures/scores/` (12 SATB files, original, generated).

---

## Implemented Tools

| Tool | Description |
|------|-------------|
| `render_to_pdf` | MusicXML → multi-page PDF at caller-specified or auto-generated path |
| `render_to_image` | MusicXML → PNG or SVG, single page, configurable DPI (72–600) |
| `list_capabilities` | Server metadata, active backend, format support |
| `health_check` | Runtime dependency check; `structuredContent` health report, linked to `ui://render/setup-doctor` |
| `describe_score` | Shared (core) tool: parts with IDs, key, time, tempo, measures, duration — no rendering |
| `render_page_svg` | App-only (`_meta.ui.visibility: ["app"]`): one page of inline MusicXML as SVG for the Score Viewer when the host blocks WebAssembly; optional `text_font` `embedded` (default) or `system` (tempo notes as Unicode symbols, no `data:` font); listed only for MCP Apps clients |
| `get_pdf` / `read_pdf_chunk` | App-only: the Score Viewer's PDF download. `get_pdf(musicxml)` writes a PDF under the output root and returns an opaque `pdf_id`; `read_pdf_chunk(pdf_id, offset, length)` returns base64 chunks (core `artifacts`). No paths in or out |

- **Generated files are kept 30 days.** The PDFs `get_pdf` writes under `<output root>/pdf/` are deleted by the core artifact store's retention sweep once older than `SHEET_MUSIC_OUTPUT_RETENTION_DAYS` (default 30; 0 or less disables; an invalid value falls back to 30). Expiry of `pdf_id` does not delete the file.
- `render_to_pdf` and `render_to_image` link `ui://render/score-viewer` (`_meta.ui.resourceUri`) when the HTML is packaged, declare an `output_schema` and return `structuredContent`. Their `content` is unchanged (`tests/test_content_golden.py`).
- Both take the score as `musicxml` (inline) or `musicxml_path` (`.musicxml`, `.xml`, `.mxl`; exactly one). Paths are read via `sheet_music_mcp_core.references.load_score()`, confined to the output root, the client's roots and `SHEET_MUSIC_INPUT_ROOTS` (UX Wave 2).
- Output files are published with the core's `OutputCommitter` (temporary file, then a no-replace link): backends write the temporary path they are given, never `output_path` itself. Default names are `<output root>/render/score-<timestamp>.<ext>` from `new_output_path` (no longer `/tmp/render-mcp-<uid>/`); `tests/conftest.py` points `SHEET_MUSIC_OUTPUT_ROOT` at `tmp_path` for every test.
- Both take an optional `measures: [start, end]` (printed bar numbers, inclusive; UX Wave 3). The engine cuts the score with `sheet_music_mcp_core.measures.select_measures()` before backend dispatch, so MuseScore and Verovio render the same bars.

---

## Environment

- **Backend:** Verovio (MusicXML → SVG, in-process Python) + cairosvg (SVG → PNG/PDF) + pypdf (merge pages)
- **System dep:** `libcairo.so.2` — installed system-wide on Ubuntu, no sudo needed
- **No MuseScore CLI** — do not check for or call `mscore4`/`musescore4`
- Integration tests run in-process (Verovio needs no external tools) and are always fast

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

## Known Gotchas

- **cairosvg DPI with Verovio SVGs.** Verovio emits SVGs with fixed pixel dimensions, so the `dpi` kwarg in `cairosvg.svg2png(dpi=...)` has no effect. Use `scale=dpi/96.0` (96 px/in is the CSS reference density).
- **Multi-page PDF:** each SVG page becomes a single-page PDF via cairosvg, then pypdf merges them. Single-page scores skip the merge.
- **MuseScore is not installed.** Don't call any MuseScore CLI command.
- **Schema `oneOf`, not `required`.** The render tools have no `required` list; `musicxml` / `musicxml_path` are an `exactly_one` pair. A direct `call_tool` with neither returns `INVALID_PARAMETER` (from `load_score`), not `INVALID_INPUT`.
- **Measure ranges are cut in the engine, not the backends.** `render_to_pdf` / `render_to_image` apply `select_measures` before dispatch; keep the `_render_*` functions unaware of ranges. The server passes `measures` only when given, so default engine calls keep their old signature. `page` counts pages of the cut score. Bad ranges are `INVALID_PARAMETER` with a `hint` ("This score has measures A–B."); the render handlers use `processing_error_content` so the hint survives.
- **`call_tool` vs `call_tool_result`.** The server wires `call_tool_result()`; `call_tool()` returns its `content` only (older tests index it as a list). Render errors are `isError`.
- **Tests never see a local UI build.** `tests/conftest.py` swaps `server.ui_registry` for in-memory assets; the `packaged_ui` fixture gives the linked case.
- **Text font table.** `src/render_mcp/smufl-text-map.json` must stay byte-identical to `ui/packages/kit/src/score/smufl-text-map.json` (a test checks it); edit both.
- **Layout parity.** `engine.page_layout()` mirrors `ui/packages/kit/src/score/paging.ts` `layoutFor()` (JS rounding). Both are checked against `ui/packages/kit/src/score/layout-cases.json`.
- **Verovio reads almost anything.** Scores reach the engine only through the core: `load_score()` for `render_to_*`, `check_score_text()` (via `_inline_score_error`) for the app-only tools. Both apply `SHEET_MUSIC_MAX_SCORE_BYTES` and the defusedxml parser to inline text.
- **Verovio's resource path is per thread.** `render_page_svg` renders in a worker thread (`asyncio.to_thread`, one at a time behind a lock). `engine._verovio_toolkit()` sets the resource path itself, or a toolkit made off the importing thread finds no fonts.
- **Integration tests use the shared fixtures** in `../tests/fixtures/scores/` (committed; regenerate with `generate_scores.py` there).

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
1. `docs/HANDOVER.md`, when present — check off done items, add new gotchas, update status
2. `docs/PLAN.md`, when present — check off phase items, note changed decisions
3. `docs/requirements.md` — update if behavior or interfaces changed
4. `docs/architecture.md` — update if implementation structure changed
5. `AGENTS.md` (this file) — update status and counts
