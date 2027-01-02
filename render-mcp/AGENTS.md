# render-mcp — Agent Instructions

**Last changed:** 2027-01-02 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## What This Server Does

Renders MusicXML scores to PDF (for printing) or PNG or SVG (for display in web/mobile apps).
Backend: Verovio (in-process Python) + cairosvg + pypdf, the only backend (MuseScore removed, REN-12).

**Status:** Phase 1 + UX Waves 1–3 complete. MCP Apps pages built: Score Viewer (`ui://render/score-viewer`; SVG and PDF download, part filter and highlight; app-only `render_page_svg`, `get_pdf`, `read_pdf_chunk`, `get_score_xml`) and Setup Doctor (`ui://render/setup-doctor`); the Rehearsal Studio page is not served here (STU-1). Remediation REN-1 to REN-13 done (`docs/remediation-plan.md`).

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
│   ├── score_check.py       # pure: timewise -> partwise; INVALID_INPUT for scores Verovio draws blank
│   ├── part_filter.py       # pure: keep the requested parts (`parts`), core resolver
│   ├── score_ids.py         # pure: safe score ids before Verovio (`mx-` prefix; FR-3d)
│   ├── score_header.py      # pure: <credit> for title, lyricist, composer, arranger
│   ├── paper.py             # fit a Verovio page to the paper (A4, Letter)
│   ├── smufl_outlines.py    # text-font glyphs -> outline paths from Verovio's Leipzig.woff2
│   ├── cairo_output.py      # cairosvg PDF/PNG with the pen hook that places outlined glyphs
│   ├── pdf_reuse.py         # get_pdf: same score, same pdf_id while the file is unchanged
│   ├── rendered_scores.py   # score_id -> the score a render read, for get_score_xml (APP-1)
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
│   ├── test_score_xml.py    # score_id in render results, app-only get_score_xml
│   ├── test_health_*.py     # health report mapping, health_check wiring, Setup Doctor link
│   ├── test_score_check.py, test_part_filter.py, test_score_header.py, test_paper.py
│   ├── test_score_ids.py    # safe ids: rewrite rules, hostile ids in real SVG, Verovio aborts in a child process
│   ├── test_smufl_outlines.py, test_event_loop.py, test_output_retention.py, test_backend_choice.py
│   ├── test_real_output.py  # integration: real PDF/PNG text, glyphs, paper size, header, background
│   └── fixtures/
└── docs/
    ├── HANDOVER.md, PLAN.md # local, gitignored
    ├── requirements.md
    ├── architecture.md
    └── remediation-plan.md
```

MXL fixtures: `../tests/fixtures/scores/` (12 SATB files, original, generated).

---

## Implemented Tools

| Tool | Description |
|------|-------------|
| `render_to_pdf` | MusicXML → multi-page PDF at caller-specified or auto-generated path; `page_size` A4 (default) or Letter; `parts` |
| `render_to_image` | MusicXML → PNG or SVG, single page, configurable DPI (72–600); `background` white (default) or transparent; `page_size`; `parts` |
| `list_capabilities` | Server metadata, active backend, format support, every tool (app-only ones named), render parameters, paper sizes |
| `health_check` | Runtime dependency check; `structuredContent` health report, linked to `ui://render/setup-doctor` |
| `describe_score` | Shared (core) tool: parts with IDs, key, time, tempo, measures, duration — no rendering |
| `render_page_svg` | App-only (`_meta.ui.visibility: ["app"]`): one page of inline MusicXML as SVG for the Score Viewer when the host blocks WebAssembly; optional `text_font` `embedded` (default) or `system` (tempo notes as Unicode symbols, no `data:` font); listed only for MCP Apps clients |
| `get_pdf` / `read_pdf_chunk` | App-only: the Score Viewer's PDF download. `get_pdf(musicxml)` writes a PDF under the output root and returns an opaque `pdf_id`; `read_pdf_chunk(pdf_id, offset, length)` returns base64 chunks (core `artifacts`). No paths in or out |
| `get_score_xml` | App-only: `get_score_xml(score_id)` returns the MusicXML a `render_to_pdf` / `render_to_image` call drew (its `measures` and `parts` applied), by the opaque `score_id` in that call's `structuredContent` (not in the text). Lets the Score Viewer show a score given by `musicxml_path`. 8 entries, 1 h, in memory |

- **Generated files are kept 30 days.** Default-named `render_to_*` outputs and the PDFs `get_pdf` writes under `<output root>/pdf/` are deleted by the core artifact store's retention sweep once older than `SHEET_MUSIC_OUTPUT_RETENTION_DAYS` (default 30; 0 or less disables; an invalid value falls back to 30). Expiry of `pdf_id` does not delete the file. A caller's `output_path` is never swept. `get_pdf` returns the same `pdf_id` for the same score while the file is unchanged.
- `render_to_pdf` and `render_to_image` link `ui://render/score-viewer` (`_meta.ui.resourceUri`) when the HTML is packaged, declare an `output_schema` and return `structuredContent`. Their `content` is unchanged (`tests/test_content_golden.py`).
- Both take the score as `musicxml` (inline) or `musicxml_path` (`.musicxml`, `.xml`, `.mxl`; exactly one). Paths are read via `sheet_music_mcp_core.references.load_score()`, confined to the output root, the client's roots and `SHEET_MUSIC_INPUT_ROOTS` (UX Wave 2).
- Output files are published with the core's `OutputCommitter` (temporary file, then a no-replace link): backends write the temporary path they are given, never `output_path` itself. Default names are `<output root>/render/score-<timestamp>.<ext>` from `new_output_path` (no longer `/tmp/render-mcp-<uid>/`); `tests/conftest.py` points `SHEET_MUSIC_OUTPUT_ROOT` at `tmp_path` for every test.
- Both take an optional `measures: [start, end]` (printed bar numbers, inclusive; UX Wave 3). The engine applies `renderable_score`, then `keep_parts`, then `select_measures()` before Verovio runs.

---

## Environment

- **Backend:** Verovio (MusicXML → SVG, in-process Python) + cairosvg (SVG → PNG/PDF) + pypdf (merge pages)
- **System dep:** `libcairo.so.2` — installed system-wide on Ubuntu, no sudo needed
- **No MuseScore** — the branch is removed; do not check for or call `mscore4`/`musescore4`
- Integration tests run in-process (Verovio needs no external tools) and are always fast

---

## Running Tests

```bash
# From this directory
VIRTUAL_ENV= .venv/bin/pytest tests/ -v                 # default run (integration deselected)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration  # integration tests (test_packaging.py skips without a UI build)

uv sync --frozen --extra dev                            # install dependencies
```

`tests/test_packaging.py` (integration) needs the UI built first: `cd ../ui && npm ci && npm run build && npm run copy-assets`.

---

## Known Gotchas

- **Print units are 0.1 mm.** Print pages are laid out in Verovio units (254 per inch) on the paper size; PDF passes `dpi=254` to cairosvg, PNG uses `scale=dpi/254`. Do not go back to `/96`.
- **cairosvg cannot use Verovio's text font.** Text-font glyphs (tempo notes) must go through `smufl_outlines.outline_text_glyphs` before cairosvg, or they print as boxes. The outlines come from `verovio/data/fonts/Leipzig.woff2` (fontTools with brotli), a layout Verovio ships from 6.5.0, hence the `verovio>=6.5.0,<6.6` bound: the file layout is Verovio's own and changed in a minor release, so raise the cap only with a passing suite. cairosvg copies attributes into child nodes, so `cairo_output._PenAnchored` guards against re-entry with `_in_pen_group`.
- **Verovio's auto header shows only the title.** Composer and lyricist appear only via `<credit>`; `score_header.with_header_credits` adds them when the score has none.
- **Multi-page PDF:** each SVG page becomes a single-page PDF via cairosvg, then pypdf merges them. Single-page scores skip the merge.
- **Renders take turns.** `server._run_render` runs every render through the core's `run_blocking` (Core C6) behind one lock; route new render calls through it.
- **Schema `oneOf`, not `required`.** The render tools have no `required` list; `musicxml` / `musicxml_path` are an `exactly_one` pair. A direct `call_tool` with neither returns `INVALID_PARAMETER` (from `load_score`), not `INVALID_INPUT`.
- **Measure ranges and parts are cut in the engine.** `render_to_pdf` / `render_to_image` apply `keep_parts` and `select_measures` before rendering; keep the `_render_*` functions unaware of them. The server passes `measures`, `parts`, `page_size` and `background` only when given, so default engine calls keep their old signature; fakes in tests take `**options`. `page` counts pages of the cut score. Bad ranges are `INVALID_PARAMETER` with a `hint` ("This score has measures A–B."); the render handlers use `processing_error_content` so the hint survives.
- **`call_tool` vs `call_tool_result`.** The server wires `call_tool_result()`; `call_tool()` returns its `content` only (older tests index it as a list). Render errors are `isError`.
- **Tests never see a local UI build.** `tests/conftest.py` swaps `server.ui_registry` for in-memory assets; the `packaged_ui` fixture gives the linked case.
- **Text font table.** `src/render_mcp/smufl-text-map.json` must stay byte-identical to `ui/packages/kit/src/score/smufl-text-map.json` (a test checks it); edit both.
- **Layout parity.** `engine.page_layout()` mirrors `ui/packages/kit/src/score/paging.ts` `layoutFor()` (JS rounding). Both are checked against `ui/packages/kit/src/score/layout-cases.json`.
- **Verovio reads almost anything.** Scores reach the engine only through the core: `load_score()` for `render_to_*`, `check_score_text()` (via `_checked_inline`, which also returns the text without a leading BOM or blank lines) for the app-only tools. Then `score_check.renderable_score()` rejects what Verovio would draw blank. Both apply `SHEET_MUSIC_MAX_SCORE_BYTES` and the defusedxml parser to inline text.
- **Verovio copies score ids and aborts on quotes in them.** A note, measure, accidental or tie
  end id lands in the SVG `id` (a tie end's also in `class`); a `"` in a tied id aborts the
  process (SIGABRT, not an exception; before Verovio 6.5.0 a `'` in a part id did too). Every score reaches `loadData` through
  `score_ids.with_safe_ids` (in `prepared_score` and `SvgPageRenderer`); keep it so for new
  Verovio calls. Tests that could abort Verovio run it in a child process (`test_score_ids.py`).
- **Verovio's resource path is per thread.** `render_page_svg` renders in a worker thread (the core's `run_blocking`, one at a time behind a lock). `engine._verovio_toolkit()` sets the resource path itself, or a toolkit made off the importing thread finds no fonts.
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
5. `AGENTS.md` (this file) — update status
