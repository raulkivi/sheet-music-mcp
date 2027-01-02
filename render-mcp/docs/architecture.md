# render-mcp — Technical Architecture

**Last changed:** 2027-01-02 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Overview

render-mcp is a stateless MCP server that renders MusicXML scores to PDF or PNG/SVG images. It uses Verovio for music engraving (MusicXML → SVG) and a cairosvg + pypdf pipeline for PDF and PNG output. All rendering runs in-process; no external tools are required.

Hosts that support MCP Apps also get the **Score Viewer** (`ui://render/score-viewer`), an HTML
page built in `ui/` and packaged with the server. It pages and zooms the score inline. It renders
with Verovio WebAssembly in the page where the host allows it, and otherwise asks the app-only
`render_page_svg` tool for each page ([Score Viewer](#score-viewer-mcp-apps)). `health_check` links
the Setup Doctor (`ui://render/setup-doctor`). The Rehearsal Studio page is not served here (STU-1);
the local Studio host calls these tools instead. The only server state is the cache of
the last score `render_page_svg` parsed, the table of PDFs `get_pdf` wrote and the scores whose PDF
it reuses (all lost on restart). Default-named outputs are listed in the core's artifact ledger
on disk, so the retention sweep deletes them after `SHEET_MUSIC_OUTPUT_RETENTION_DAYS`.

---

## Component Diagram

```mermaid
flowchart TD
  client["<b>MCP Client</b>"]
  server["<b>server.py</b><br/>list_tools() → 9 tools (4 app-only)<br/>call_tool_result() → load_score(), engine, presenter<br/>call_tool() → the same result's content only<br/>ui_registry → score-viewer, setup-doctor<br/>resources/list, resources/read"]
  core["<b>sheet_music_mcp_core</b><br/>wiring.make_handlers(): hides app-only tools from non-UI clients<br/>wiring.make_resource_handlers()<br/>ui.UiRegistry, PackageAssetSource"]
  assets["<b>render_mcp/ui/assets/</b><br/>score-viewer.html, setup-doctor.html<br/>built in ui/, gitignored, packaged by hatch"]
  presenter["<b>presenter.py</b><br/>present_pdf()<br/>present_image()<br/>present_page_svg()<br/>*_OUTPUT_SCHEMA"]
  engine["<b>engine.py</b><br/>render_to_pdf()<br/>render_to_image()<br/>print_options()<br/>page_layout()<br/>SvgPageRenderer"]
  prep["<b>score_check.py, part_filter.py, score_ids.py, score_header.py</b><br/>renderable_score(), keep_parts(), with_safe_ids(), with_header_credits()"]
  page["<b>paper.py, smufl_outlines.py</b><br/>fit_to_paper(), outline_text_glyphs()"]
  cairo["<b>cairo_output.py</b><br/>svg_to_pdf(), svg_to_png()"]
  reuse["<b>pdf_reuse.py</b><br/>ReusedPdfs"]
  utils["<b>utils.py</b><br/>validate_dpi()<br/>validate_page()<br/>validate_image_format()<br/>validate_background()<br/>generate_pdf_path()<br/>generate_image_path()"]
  verovio["<b>verovio</b><br/>toolkit()<br/>loadData()<br/>renderToSVG"]
  cairosvg["<b>cairosvg</b><br/>convert to PDF and PNG"]
  pypdf["<b>pypdf</b><br/>PdfReader()<br/>PdfWriter()<br/>merge pages"]
  libcairo["<b>libcairo.so.2</b><br/>(system library)"]
  client -->|stdio JSON-RPC| server
  server -->|list_tools, call_tool| core
  server -->|ui_registry| core
  core -->|reads| assets
  server --> presenter
  server --> engine
  server --> utils
  server --> reuse
  engine --> prep
  engine --> verovio
  engine --> page
  engine --> cairo
  cairo --> cairosvg
  engine --> pypdf
  cairosvg --> libcairo
```

---

## Module Responsibilities

### `server.py`

MCP protocol layer. Contains no rendering logic.

- Registers nine tools: `render_to_pdf`, `render_to_image`, `list_capabilities`, `health_check`,
  the shared `describe_score` (`sheet_music_mcp_core.references.DESCRIBE_SCORE_TOOL`) and the
  app-only `render_page_svg`, `get_pdf`, `read_pdf_chunk` and `get_score_xml`
- Registers the Score Viewer (`SCORE_VIEWER`) and Setup Doctor (`SETUP_DOCTOR`, core
  `setup_doctor_resource("render")`) in `ui_registry`, a `UiRegistry` over
  `PackageAssetSource("render_mcp")` (tests swap in `InMemoryAssetSource`). `render_to_pdf` and
  `render_to_image` carry `meta=ui_registry.meta_for(SCORE_VIEWER)` and `health_check` carries
  `meta=ui_registry.meta_for(SETUP_DOCTOR)`, so `_meta.ui.resourceUri` appears only when the HTML
  is packaged. `pdf_store` (`FileArtifactStore`) holds the PDFs `get_pdf` wrote. `resources/list` and `resources/read` come from the
  core `make_resource_handlers`, through a small delegate that reads `ui_registry` per request
- Gets the score with `references.load_score(arguments, ctx)`: inline `musicxml` size-checked and
  parsed with defusedxml, or `musicxml_path` confined to the read roots and read (`.mxl` too). The handlers are wired with
  `make_handlers(..., pass_context=True)` so `load_score` can ask the client for its roots.
  Everything after that is unchanged, so a path call and an inline call give the same result
- Validates all parameters (via `utils.py`) before calling the engine; passes `measures`,
  `parts`, `page_size` and `background` on only when the caller gave them (`_measures_argument`,
  `_layout_arguments`), so default calls are unchanged
- Runs every render through `_run_render`: the core's `run_blocking` (Core C6) under one `asyncio.Lock`, so the
  event loop stays free and renders take turns (Verovio's font state is process-wide and one
  toolkit is not thread-safe). Inline scores go through `_checked_inline` (core
  `check_score_text`), which returns the text without a leading BOM or blank lines
- Lists default-named outputs of `render_to_pdf` and `render_to_image` in `output_store` (a
  `FileArtifactStore`) via `_retain`, so the core's retention sweep deletes them; a caller's
  `output_path` is never listed. `get_pdf` asks `reused_pdfs` (`pdf_reuse.ReusedPdfs`) first and
  returns the same `pdf_id` for the same score while the stored file is unchanged
- `list_capabilities` lists every registered tool, `APP_ONLY_TOOLS`, the render parameters and
  `PAGE_SIZES`
- Returns a raised `ProcessingError` with `processing_error_content`, keeping its `hint`
- `call_tool_result()` is what the server wires: the render tools return a `CallToolResult`
  whose `content` and `structuredContent` come from `presenter.py`; render errors are `isError`
  results with only the error JSON (clients skip output-schema checks for them). `call_tool()`
  returns the same result's `content`, which is byte-identical to before MCP Apps
  (`tests/test_content_golden.py`)
- Entry point via `mcp.server.stdio.stdio_server()`

### `presenter.py`

Engine result → `(content, structured_content)`. `content[0]` is the JSON text, followed on
success by the file blocks from `sheet_music_mcp_core.content`: a PNG of at most 1 MB as an inline
`image` block (`png_block`), then a `resource_link` with a `file://` URI and MIME type
(`file_link`); SVG and PDF get only the link. `structuredContent` is the same data as the JSON
text. `present_page_svg` returns a one-line text (no SVG, so the markup never reaches a model)
and `{svg, page, page_count}`. The module also holds the `output_schema`s of the render tools,
`render_page_svg`, `get_pdf` and `read_pdf_chunk`.

### `engine.py`

All rendering logic. No MCP imports.

| Function | Description |
|----------|-------------|
| `detect_backend()` | `"verovio"` when Verovio imports, else `None` (the only backend; MuseScore was removed, REN-12) |
| `verovio_available()` | True if verovio importable |
| `print_options(page_size)` | Verovio options for PDF and PNG: the paper in 0.1 mm units (`PAGE_SIZES`: A4 2100 x 2970, Letter 2159 x 2794), `adjustPageHeight`, `header: "auto"`, `footer: "none"` |
| `render_to_pdf(musicxml, output_path, measures=None, *, parts, page_size, committer)` | `renderable_score` -> `keep_parts` -> `select_measures` -> `with_safe_ids` (`prepared_score`), then Verovio -> one PDF page per SVG -> pypdf merge |
| `render_to_image(musicxml, page, fmt, dpi, output_path, measures=None, *, background, parts, page_size, committer)` | The same preparation, then one page as SVG or PNG |
| `page_layout(container_width, zoom)` | Verovio `scale`, `pageWidth`, `pageHeight` for a viewer width and zoom; mirrors `ui/packages/kit/src/score/paging.ts` `layoutFor()` (JavaScript rounding) |
| `SvgPageRenderer.render(musicxml, page, width_px, zoom, text_font="embedded")` | One page as SVG for the Score Viewer; reads the score through `renderable_score` and `with_safe_ids`; keeps the last score parsed (see below); `text_font="system"` runs the SVG through `smufl_text` |
| `_drawn_page(tk, page, page_size)` | One page's SVG fitted to the paper; `PROCESSING_FAILED` when Verovio drew no measure |
| `_get_image_dimensions(image_path)` | Get width/height via PIL Image.size |

The helpers below are pure (no `mcp`; Verovio only where named):

| Module | Function | Description |
|--------|----------|-------------|
| `score_check.py` | `renderable_score(text)` | Timewise -> partwise; `INVALID_INPUT` with a hint for a namespaced root, an empty part list, an undeclared part or a part without measures (REN-3) |
| `part_filter.py` | `keep_parts(text, parts)` | Keeps the parts the core resolver picks (`PartSelectionError`, `INVALID_PARAMETER`, for no match); `None` returns the text |
| `score_ids.py` | `with_safe_ids(text)`, `rewrite_ids(root)` | Drawn ids become `mx-` plus `[A-Za-z0-9_-]` (bounded, unique); unsafe part and instrument ids are rewritten alike wherever named, safe ones kept; returns the text unchanged when nothing changes. `rewrite_ids` returns `{score id: new id}`. Verovio copies drawn ids into SVG `id` and `class`, and aborts on quotes in part or tie ids (FR-3d) |
| `score_header.py` | `with_header_credits(text)` | Adds `<credit>` elements for title, lyricist, composer and arranger when the score has none, so Verovio's header shows them (REN-6) |
| `paper.py` | `fit_to_paper(svg, w, h)` | Wraps a page in a paper-sized SVG, centered, scaled down when a system is taller than the paper (REN-6, REN-10) |
| `smufl_outlines.py` | `outline_text_glyphs(svg)` | Replaces each Leipzig text-font glyph with its outline path from Verovio's `data/fonts/Leipzig.woff2` (REN-1); `MissingGlyphError` (`PROCESSING_FAILED`) for a glyph without one |
| `cairo_output.py` | `svg_to_pdf(svg, units_per_inch)`, `svg_to_png(svg, scale, background)` | cairosvg with a hook that draws each outlined glyph at the text cursor and advances it |
| `smufl_text.py` | `to_system_text(svg)` | Strips the `@font-face` rule and maps SMuFL text glyphs to Unicode musical symbols from `smufl-text-map.json` (viewer `text_font="system"`) |
| `pdf_reuse.py` | `ReusedPdfs.lookup(store, musicxml)`, `remember(...)` | The `get_pdf` id of a score (SHA-256, 32 entries), handed out again only while the store serves the file unchanged (REN-9) |

Backend is detected once at module import time; it cannot change while the server is running.

**Measure ranges (UX Wave 3, B2).** The two public functions apply
`sheet_music_mcp_core.measures.select_measures(musicxml, measures)` once, after the score check
and part selection. The `_render_*` functions never see a range; the cut score keeps the key,
time, clef, divisions and tempo in force at `start`. `measures=None` returns the text unchanged.
A bad range raises `MeasureRangeError` (`INVALID_PARAMETER`, hint "This score has measures
A-B.") before Verovio runs.

**Viewer pages (`SvgPageRenderer`).** `server.page_renderer` keeps one Verovio toolkit and the
SHA-256 of the score it loaded. A call with the same score and layout only renders; a new width
or zoom re-applies the options and calls `redoLayout()`; a new score loads afresh (a failed load
clears the cache). The options are `ScoreView`'s: `page_layout()` plus `adjustPageHeight`,
`breaks: "auto"`, `footer: "none"`. A page past the end raises `INVALID_PARAMETER` with the hint
"This score has pages 1–N at this width and zoom."

### `health.py`

`build_health_report()` maps `engine.get_health_status()` to the shared report
(`sheet_music_mcp_core.health`): Rendering backend (fail), cairosvg (warn, only when Verovio is
available). `health_check` returns it as `structuredContent` (`HEALTH_OUTPUT_SCHEMA`) beside the
unchanged text; the Setup Doctor page shows it. No MCP imports.

### `utils.py`

Input validation and path helpers.

| Function | Description |
|----------|-------------|
| `validate_dpi(dpi)` | Check 72 ≤ dpi ≤ 600 |
| `validate_page(page)` | Check page ≥ 1 (upper bound validated against actual page count in engine) |
| `validate_image_format(fmt)` | Check fmt ∈ `{"png", "svg"}` |
| `generate_pdf_path()` | Confine a given path, or a new `<output root>/render/score-<timestamp>.pdf` (core `new_output_path`) |
| `generate_image_path(fmt)` | The same with the image extension |
| `confine_output_path(path, suffixes)` | Re-export of `sheet_music_mcp_core.paths.confine_output_path` (raises `PathPolicyError`, a `ValueError`) |

---

## Data Flow

### PDF rendering

```mermaid
flowchart TD
  request["call_tool render_to_pdf<br/>musicxml or musicxml_path, measures?, parts?, page_size?"]
  load["references.load_score<br/>size limit, safe parse"]
  path["utils.generate_pdf_path"]
  prep["renderable_score -> keep_parts -> select_measures -> with_safe_ids"]
  tk["Verovio toolkit<br/>print_options(page_size), with_header_credits"]
  pagesvg["per page: renderToSVG -> fit_to_paper -> outline_text_glyphs"]
  pdf["cairo_output.svg_to_pdf, units_per_inch = 254"]
  merge["pypdf merge, OutputCommitter publishes"]
  retain["_retain when the name was generated"]
  request --> load --> path --> prep --> tk --> pagesvg --> pdf --> merge --> retain
```

### Image rendering

```mermaid
flowchart TD
  request["call_tool render_to_image<br/>page, format, dpi, background?, measures?, parts?, page_size?"]
  check["utils: validate_dpi, validate_page,<br/>validate_image_format, validate_background"]
  prep["renderable_score -> keep_parts -> select_measures -> with_safe_ids"]
  tk["Verovio toolkit, page in range?"]
  pagesvg["renderToSVG(page) -> fit_to_paper -> outline_text_glyphs"]
  fmt{"format"}
  svg["write the SVG"]
  png["cairo_output.svg_to_png<br/>scale = dpi / 254, white or transparent"]
  out["OutputCommitter publishes, _retain when generated"]
  request --> check --> prep --> tk --> pagesvg --> fmt
  fmt -->|svg| svg --> out
  fmt -->|png| png --> out
```

---

## Score Viewer (MCP Apps)

```mermaid
sequenceDiagram
  participant H as Host (Claude, VS Code, ...)
  participant V as Score Viewer (sandboxed iframe)
  participant R as render-mcp
  H->>R: tools/list
  R-->>H: render_to_pdf / render_to_image (_meta.ui.resourceUri = ui://render/score-viewer)
  R-->>H: render_page_svg, only for UI clients (_meta.ui.visibility = ["app"])
  H->>R: resources/read ui://render/score-viewer
  R-->>H: score-viewer.html (text/html#59;profile=mcp-app)
  H->>R: tools/call render_to_pdf {musicxml}
  R-->>H: content (unchanged) + structuredContent
  H->>V: tool-input = {musicxml}, tool-result = structuredContent
  Note over V: openScore(): the first renderer that starts and loads wins
  alt 1. ScoreView (Verovio WASM in the page)
    Note over V: needs 'wasm-unsafe-eval' in the host CSP
  else 2. ServerScoreRenderer, after CompileError (CSP refused) or RendererUnavailable
    V->>R: tools/call render_page_svg {musicxml, page, width_px, zoom}
    Note over R: SvgPageRenderer (cache by hash)
    R-->>V: {svg, page, page_count}
  else 3. Notice, after RendererUnavailable
    Note over V: "could not start the notation engine" + saved file path
  end
  Note over V: The engine line under the score shows data-engine="wasm" or "server"
```

The Setup Doctor (`ui://render/setup-doctor`) is a separate page from `ui/apps/setup-doctor/`, built
once and copied into each server's package. It shows the `health_check` report and asks for the
`clipboardWrite` permission only.

**Why two paths.** The MCP Apps spec's default CSP for a resource without `_meta.ui.csp` has no
`'wasm-unsafe-eval'`, and `McpUiResourceCsp` only lets a server declare domains, so a server cannot
ask for it. Verovio's npm package ships only a WASM build. A host that enforces the default
therefore refuses to compile Verovio; the viewer then pages through server-rendered SVG. Both
paths use the same layout (`layoutFor` / `page_layout`, checked against
`ui/packages/kit/src/score/layout-cases.json` by Vitest and pytest), so pages look alike.

**Visibility.** `render_page_svg` carries `_meta.ui.visibility: ["app"]` (with the resource URI
when the HTML is packaged, without it otherwise). The core's `make_handlers` drops it from
`tools/list` for clients that do not advertise the `io.modelcontextprotocol/ui` extension, so the
model in Claude Code CLI or Cursor never sees it; `tools/call` still validates and runs it. It
takes inline MusicXML only (`additionalProperties: false`), never a path.

**Part filter and highlight.** In the viewer both live in the page (`ui/packages/kit/src/score/parts.ts`, pure
functions, Vitest). The filter removes the other parts' `<score-part>` and `<part>` blocks from the
MusicXML and re-loads the result into the active renderer, so the WASM path and `render_page_svg`
page the same filtered score with the same layout. Text-only clients get the same filter from the
`parts` parameter of the render tools (`part_filter.py`); the viewer does not use it.
Highlight adds a `dimmed` class to the staff groups (and system labels) of the other parts: Verovio
draws one `g.staff` per staff in every measure, in score order, so the dimmed indexes come from
each part's staff count. The model hears the highlighted part's ID with the page, never its name.

**Path input.** A render that read `musicxml_path` leaves the page without a score. Each
successful render therefore remembers the score it read with its `measures` and `parts`
(`rendered_scores.py`, an `ExpiringTable` of 8 entries for 1 h) and returns a random `score_id`
in `structuredContent` only. The viewer calls the app-only `get_score_xml(score_id)`, which cuts
the score with `engine.prepared_score()`, the same function the render tools use, so the page
shows the bars and parts the file has (APP-1, APP-9).

**PDF download.** The viewer's "Download PDF" calls the app-only `get_pdf` with the inline score. The
server renders it (in a worker thread) to `<output root>/pdf/score-<timestamp>.pdf`, stores the file in
a `FileArtifactStore` and returns only an opaque `pdf_id`; the same score gets the same `pdf_id`
back while that file is live and unchanged (`pdf_reuse.py`); the page then pages `read_pdf_chunk`
(core `chunk_payload`, 512 KiB per call; the tool accepts up to 1 MiB) into a Blob and saves it as `score.pdf`. If the sandbox blocks
downloads the page posts the D6 `ui/message`, as for SVG.

**Text font.** Tempo-mark notes (♩ = 90) are glyphs from Verovio's SMuFL text font.
No `smuflTextFont` mode renders them under the default CSP: `embedded` (the default) is a
`data:` font, blocked because the policy has no `font-src`; `linked` imports a stylesheet from
verovio.org; `none` needs the font installed. `render_page_svg` therefore takes `text_font`:
`embedded` keeps Verovio's output (hosts that allow `data:` fonts show the glyph), `system`
passes it through `smufl_text.to_system_text`, which drops the `@font-face` rule and rewrites the
glyphs to Unicode musical symbols in `system-ui, serif`. The mapping is `smufl-text-map.json`;
`ui/packages/kit/src/score/smufl-text-map.json` is the kit's copy for the WASM path, and
`tests/test_smufl_text.py` keeps both identical (this server deploys without `ui/`). Showing the
SVG as `<img src="data:image/svg+xml,…">` would also render the font but loses the SVG DOM that
voice highlighting needs.

**Text font in PDF and PNG.** cairosvg cannot load Verovio's embedded font, so the tempo-mark note
printed as a missing-glyph box (REN-1). `smufl_outlines.outline_text_glyphs` replaces each Leipzig
`<tspan>` with a group holding the glyph's outline (read with fontTools from
`verovio/data/fonts/Leipzig.woff2`, scaled from the font's units per em to the font size) and its advance. cairosvg lays text out itself, so
`cairo_output._PenAnchored` draws that group at the current text cursor and moves the cursor by the
advance; the rest of the line ("= 90") follows as before.

---

## Units and DPI

Print layout uses Verovio's own unit, 0.1 mm, so 254 units make an inch and the page is the paper
(A4: 2100 x 2970). `fit_to_paper` gives the SVG the paper's size and a `viewBox`, centers the
music and scales it down only when it is wider or taller than the paper.

- PDF: `svg_to_pdf(svg, units_per_inch=254)` passes `dpi=254` to cairosvg, so A4 is 595 x 842 pt.
- PNG: `scale = dpi / 254`, so A4 at 150 DPI is 1240 x 1754 px and 600 DPI stays within cairo's
  size limit even for a 40-staff system (REN-10).

---

## PDF Pipeline Detail

One SVG is rendered per page, converted to a single-page PDF, and all pages are merged with
`pypdf.PdfWriter`, which is written to a temporary file the `OutputCommitter` publishes. For a
single-page score the merge is skipped.

---

## Backend

Verovio is the only backend. The MuseScore branch was removed (REN-12): it switched on silently
whenever `mscore4` or `musescore` was on the path, returned page 1 for an out-of-range page and
probed a different command than it ran. `detect_backend()` returns `"verovio"` or `None`; with
`None` every render is `PROCESSING_FAILED` naming `uv add verovio cairosvg`.

---

## Error Handling

```json
{"error": "<message>", "error_code": "<CODE>"}
```

| Scenario | Code |
|----------|------|
| MusicXML parse failure | `INVALID_INPUT` |
| Score Verovio would draw blank (namespaced root, empty part list, undeclared part, part without measures) | `INVALID_INPUT` with `hint` |
| Unknown `page_size` or `background`; a `parts` entry matching no part | `INVALID_PARAMETER` |
| Page with no measure drawn; text-font glyph without an outline | `PROCESSING_FAILED` |
| Page number out of range | `INVALID_PARAMETER` |
| Unsupported image format | `INVALID_PARAMETER` |
| DPI out of range | `INVALID_PARAMETER` |
| `measures` reversed / outside the score / holding no bar | `INVALID_PARAMETER` with `hint` |
| Both or neither of `musicxml` / `musicxml_path` | `INVALID_PARAMETER` |
| `musicxml_path` outside the read roots, or wrong suffix | `INVALID_PARAMETER` (never echoes file content) |
| `musicxml_path` missing / too large / not MusicXML | `FILE_NOT_FOUND` / `FILE_TOO_LARGE` / `INVALID_INPUT` |
| Inline `musicxml` too large / not MusicXML or declaring entities (every tool) | `FILE_TOO_LARGE` / `INVALID_INPUT` |
| No backend available | `PROCESSING_FAILED` |
| Verovio rendering error | `PROCESSING_FAILED` |
| `render_page_svg` page past the end of the layout | `INVALID_PARAMETER` with `hint` (page range) |
| `render_page_svg` with a path or unknown argument | `INVALID_PARAMETER` (schema) |
| `get_pdf` non-score / oversize score | `INVALID_INPUT` / `FILE_TOO_LARGE` |
| `read_pdf_chunk` unknown, expired or path-like id; chunk over 1 MiB | `INVALID_PARAMETER` |
| `resources/read` of the viewer without a UI build | JSON-RPC `-32603`, `data.error_code` `UI_ASSET_MISSING` |
| `resources/read` of an unknown URI | JSON-RPC `-32602`, `data.error_code` `RESOURCE_NOT_FOUND` |

Render-tool errors are `isError` results; their `content` is the error JSON and they carry no
`structuredContent`.

---

## Key Dependencies

| Package | Role |
|---------|------|
| `verovio` ≥6.5, <6.6 | MusicXML engraving → SVG (pure Python C++ binding, in-process) |
| `cairosvg` ≥2.7 | SVG → PNG / SVG → PDF conversion |
| `pypdf` ≥4.0 | PDF page count reading, multi-page PDF assembly |
| `fonttools[woff]` | Glyph outlines and advances from Verovio's `Leipzig.woff2` |
| `Pillow` | PNG dimension reading |
| `mcp` | MCP protocol SDK |
| `sheet-music-mcp-core>=0.3.3,<0.4.0` | Shared error envelope, `ProcessingError`, handler wiring, MCP Apps UI resources, score references (`load_score`, `describe_score`) and output path confinement; see [docs/conventions.md](../../docs/conventions.md#shared-core-library) |

**System library:** `libcairo2` must be installed. Standard on Ubuntu desktop; no sudo required.

---

## Output Files

Auto-generated paths come from the core's `new_output_path` (unique even for two calls in the same
instant), inside the output root:

```
<output root>/render/score-YYYYmmdd-HHMMSS-ffffff.pdf
<output root>/render/score-YYYYmmdd-HHMMSS-ffffff.png
```

`render_to_pdf` and `render_to_image` let the backend write a temporary file beside the target and
publish it with the core's `OutputCommitter`: the file is created only if the name is still free,
never replacing a file or following a symlink that appeared there since the path was checked. The
loser of two calls with one `output_path` gets `INVALID_PARAMETER`. Files are mode 0600.

Default-named outputs are listed in the core artifact ledger (`output_store.put`); the core's
retention sweep deletes them after `SHEET_MUSIC_OUTPUT_RETENTION_DAYS` (default 30). A file the
caller named with `output_path` is never listed or deleted. `get_pdf` files under
`<output root>/pdf/` are listed by `pdf_store` the same way; handle expiry never deletes a file.

---

## File Layout

```
render-mcp/
├── pyproject.toml
├── src/
│   └── render_mcp/
│       ├── __init__.py
│       ├── server.py     ← MCP layer (tool registration, dispatch, UI registry)
│       ├── presenter.py  ← content + structuredContent, output schemas
│       ├── health.py     ← health checks mapped to the shared report
│       ├── engine.py     ← Rendering logic (Verovio, cairosvg, pypdf, viewer pages)
│       ├── score_check.py, part_filter.py, score_ids.py, score_header.py  ← score preparation (pure)
│       ├── paper.py, smufl_outlines.py, cairo_output.py      ← page fitting, glyph outlines, cairosvg
│       ├── smufl_text.py, smufl-text-map.json                ← viewer text_font="system"
│       ├── pdf_reuse.py  ← get_pdf reuse by score hash
│       ├── utils.py      ← Validation, path generation
│       └── ui/assets/    ← score-viewer.html, setup-doctor.html; built by ui/ (npm run copy-assets), gitignored
└── tests/
    ├── conftest.py                ← swaps ui_registry for in-memory assets (unbuilt by default)
    ├── test_server.py
    ├── test_engine.py
    ├── test_utils.py
    ├── test_score_references.py   ← musicxml_path, describe_score
    ├── test_measures.py           ← measures: backend spies, errors, a real Verovio cut
    ├── test_content_golden.py     ← render tools' content byte for byte (golden/render_content.json)
    ├── test_presenter.py
    ├── test_score_viewer.py       ← _meta.ui, resources, structuredContent
    ├── test_page_svg.py           ← page_layout parity, SvgPageRenderer cache (real Verovio)
    ├── test_render_page_svg.py    ← app-only tool: visibility, contract, errors, text_font
    ├── test_smufl_text.py         ← SMuFL glyph mapping, table identical to the kit's
    ├── test_get_pdf.py            ← app-only get_pdf / read_pdf_chunk: handle, chunks, errors
    ├── test_health_report.py      ← engine status → health report
    ├── test_health_mapping.py     ← health_check structuredContent, schema, Setup Doctor link
    ├── test_mcp_protocol.py, test_result_content.py, test_tool_metadata.py, test_server_json.py
    ├── test_score_check.py, test_part_filter.py, test_score_ids.py, test_score_header.py, test_paper.py
    ├── test_smufl_outlines.py     ← outlines on real Verovio SVG, cairosvg pen hook
    ├── test_event_loop.py         ← renders leave the event loop free (REN-4)
    ├── test_output_retention.py   ← default outputs ledgered, output_path never (REN-9)
    ├── test_backend_choice.py     ← Verovio even with mscore4 on the path (REN-12)
    ├── test_real_output.py        ← integration: real PDF/PNG text, glyphs, paper, header
    ├── test_packaging.py          ← integration: wheel ships the viewer, AC-R1
    └── fixtures/
```
