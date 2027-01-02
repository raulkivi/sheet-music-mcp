# render-mcp Requirements

**Last changed:** 2027-01-02 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Purpose

Render a MusicXML score to a printable PDF or a screen-ready PNG/SVG image. Produces output for printing (Goal 2) and for displaying score pages in the web and Android apps.

Covers **Goal 2**: Export sheet music as a PDF file.

---

## Functional Requirements

### FR-1 — Full-score PDF rendering

The server MUST render a complete MusicXML score to a multi-page PDF file.

- Every measure in the score MUST appear in the PDF
- Page layout (staff spacing, margins) MUST be consistent across pages
- The output MUST be a valid PDF that can be opened and printed by standard PDF viewers
- Every page MUST have the chosen paper size, A4 (default, 595 x 842 pt) or Letter (612 x 792 pt)
  (`page_size`, REN-6). A system taller than the paper is scaled down to fit, never cut off
- The page header MUST show the title (`movement-title`, else `work-title`) and the lyricist,
  composer and arranger from `identification/creator`, when the score has no `<credit>` of its
  own (`score_header.py`; Verovio's automatic header shows only the title)
- Text drawn in Verovio's SMuFL text font (the tempo-mark note, e.g. "(note) = 90") MUST print
  as the glyph, not as a missing-glyph box (REN-1): the glyphs are drawn as outlines from
  Verovio's own Leipzig font file (`smufl_outlines.py`). A glyph with no outline is
  `PROCESSING_FAILED`, never a silent box

### FR-2 — Single-page image rendering

The server MUST render a single page of a score to a PNG or SVG file.

- The caller specifies a 1-indexed page number
- Page numbers outside the valid range MUST be rejected with a clear error stating the valid range
- PNG output MUST respect the requested DPI (range 72–600; default 150) on the chosen paper size
  (A4 at 150 DPI is 1240 x 1754 px)
- PNG pages MUST be opaque white by default; `background: "transparent"` keeps the alpha channel
  (REN-5)
- The same paper size, header and glyph rules as FR-1 apply to PNG
- SVG output is resolution-independent

### FR-3 — Output path

The server MUST write the output file to the specified path. If no path is provided, the server MUST auto-generate a new, unique path `<output root>/render/score-<timestamp>.<ext>`. The file MUST be created exclusively: a file or symlink that appears at the path before the file is published makes the call fail with `INVALID_PARAMETER`, and is never replaced or followed.

The response MUST include the final output path.

Default-named outputs (no `output_path`) are recorded in the core artifact ledger, so the core's
retention sweep (`SHEET_MUSIC_OUTPUT_RETENTION_DAYS`, default 30 days) deletes them after the
retention period (REN-9). Outputs written to a caller's `output_path` are never swept.

### FR-3c — Score check before rendering

Verovio draws a blank page, reported as success, for scores it cannot use. Before rendering,
every render tool (`render_to_pdf`, `render_to_image`, `render_page_svg`, `get_pdf`) runs
`score_check.renderable_score()` (REN-3):

- A `score-timewise` score is converted to partwise and rendered.
- A namespaced root, an empty `part-list`, a `part` not declared in the part list and a listed
  part without measures are `INVALID_INPUT`, with a hint.
- A page on which Verovio drew no measure is `PROCESSING_FAILED`, never an empty page.

### FR-3d — Safe ids

Verovio copies the `id` of a measure, note, accidental or tie end into the SVG as written (a tie
end's also into a `class` token, `id-<id>`), and builds XPath queries from tie ids: a `"` in a
tied id aborts the server process (before Verovio 6.5.0 a `'` in a part id did too). Before
Verovio reads a score, every
render tool rewrites its ids (`score_ids.with_safe_ids()`, after the `parts` and `measures` cut):

- A drawn id (any `id` except one naming a part or an instrument) becomes `mx-` plus its
  characters from `[A-Za-z0-9_-]` (at most 32), made unique with `-2`, `-3`, ... Every `id` in
  the SVG is therefore Verovio's own or starts with `mx-`, and every `class` token is Verovio's own
  or `id-mx-...`.
- A part or instrument id is kept when it already has only those characters (at most 32), so
  `parts` and the viewer's part ids keep working; otherwise it is rewritten the same way,
  alike in the part list and the part. These ids are not drawn.
- A score whose ids need no change is passed on unchanged. `get_score_xml` returns the score with
  the same ids. The drawing, PDF and PNG output do not change.

### FR-3a — Score references

The render tools MUST accept the score either inline (`musicxml`) or as a file path
(`musicxml_path`, `.musicxml`, `.xml` or `.mxl`), exactly one of them
([conventions: Score References](../../docs/conventions.md#score-references)).

- Paths are read through `sheet_music_mcp_core.references.load_score()`, confined to the read
  roots: the output root (`SHEET_MUSIC_OUTPUT_ROOT`), the client's MCP roots and
  `SHEET_MUSIC_INPUT_ROOTS`. Relative paths resolve against the output root.
- A path call MUST give the same result as the inline call with the same score.
- Errors MUST NOT echo the content of the file read.

### FR-3b — Score description

The server MUST expose the shared `describe_score` tool, which returns title, composer, key,
time, tempo, parts (ID, name, abbreviation, clef, range), measures, lyrics presence and duration
without rendering.

### FR-4 — Capability reporting

The server MUST expose a tool that returns:

- Server name and version
- Supported input and output formats
- Active rendering backend name and version
- List of available tools (every registered tool) and the app-only tools among them
- The render parameters and the paper sizes

### FR-5 — Score Viewer UI resource (MCP Apps)

The server MUST serve the Score Viewer as the `ui://` resource `ui://render/score-viewer`
(MIME type `text/html;profile=mcp-app`) when its HTML is packaged
(`render_mcp/ui/assets/score-viewer.html`, built in `ui/`, decision D1):

- `resources/list` lists it, and `resources/read` returns one text item with the HTML.
- `render_to_pdf` and `render_to_image` carry `_meta.ui.resourceUri = "ui://render/score-viewer"`.
- Without the HTML (a source checkout without a UI build) the resource is not listed, the tools
  carry no `_meta.ui`, and `resources/read` fails with `UI_ASSET_MISSING` naming
  `npm run build` in `ui/`.
- The page is self-contained: no `<script src>` or `<link href>` off-origin (AC-R1).
- What a text-only client sees MUST NOT change: the tools' `content` stays byte-identical.

### FR-6 — Server-side page rendering for the viewer

The viewer renders with Verovio WebAssembly in the page. The MCP Apps default CSP has no
`'wasm-unsafe-eval'` and a server cannot request it, so the server MUST also offer the app-only
tool `render_page_svg` (IR-7), which renders one page as SVG with the same layout as the viewer.
It MUST be hidden from `tools/list` for clients that do not advertise MCP Apps, and MUST NOT
accept a file path.

### FR-7 — Part filter, highlight and PDF download in the viewer

The viewer offers a part filter ("Show": all parts or one) and a highlight (dims the other parts'
staves), and a "Download PDF" beside "Download SVG". The filter is applied in the page: the
viewer cuts the MusicXML to the chosen part and hands that score to whichever render path runs, so
no server change is needed and `render_page_svg`, `get_pdf` and Verovio WASM all see the same
filtered score and page alike (AC-R3). Text-only clients get the same filter from the server
with the `parts` parameter of `render_to_pdf` and `render_to_image` (FR-7a). Highlight is CSS on Verovio's staff groups and needs no
re-render. The PDF download uses `get_pdf` and `read_pdf_chunk` (IR-8).

### FR-7a — Part selection for text-only clients

`render_to_pdf` and `render_to_image` MUST accept an optional `parts`: a list of part IDs, names
or voices (`"P1"`, `"Soprano"`, `"S"`), resolved with the core's shared resolver
([conventions: Part Selection](../../docs/conventions.md#part-selection)). Only those parts are drawn; the others
are removed from the part list and the music (`part_filter.py`). A request that matches no part
is `INVALID_PARAMETER` naming the choices. Without `parts` every part is drawn. The highlight
stays in the viewer only.

### FR-8 — Setup Doctor UI resource (MCP Apps)

The server MUST serve the Setup Doctor as `ui://render/setup-doctor`
(`render_mcp/ui/assets/setup-doctor.html`, built in `ui/`, same packaging and `UI_ASSET_MISSING`
rules as FR-5) and link it from `health_check` (`_meta.ui.resourceUri`). The page shows the
`health_check` report and a copyable fix for each failing check; it asks only for
`clipboardWrite`. `health_check` declares `HEALTH_OUTPUT_SCHEMA` and returns the report as
`structuredContent`; its text `content` is unchanged.

`health_check` adds a "UI pages" row (`warn`, hint naming the pages and a copyable `cd ui && npm ci && npm run build && npm run copy-assets`) while any of the server's pages is not packaged (a source or git install, or a wheel built without the copy step), so the report is `degraded`; with every page packaged there is no such row. The server also logs one warning at startup naming the missing pages (`UiRegistry.missing()`, `pages_check()`, `add_pages_check()`, `log_missing()` in the core `ui` module).

### FR-9 — Rehearsal Studio integration

The server MUST NOT serve or list the Rehearsal Studio page (`ui://render/rehearsal-studio`),
even when a stale `rehearsal-studio.html` sits in its package assets (STU-1). The page needs
tools of several servers at once, so the local Studio host serves it
([design](../../ui/docs/rehearsal-studio-host-design.md)). The Studio page's score pane
MUST reuse the Score Viewer renderer contract, paging, zoom, part filtering and server-rendered
fallback without embedding the Score Viewer page. PDF export MUST use the app-only
`get_pdf`/`read_pdf_chunk` capability chain and delivery MUST receive only an opaque Studio
reference, never a server path.

---

## Non-Functional Requirements

### NFR-1 — Rendering quality

Output MUST be of sufficient quality for choir use:

- Standard Western notation symbols MUST be correctly positioned and proportioned
- Time signatures, key signatures, clef symbols, noteheads, stems, beams, and bar lines MUST be legible
- PNG output at 150 DPI MUST be suitable for on-screen display; at 300 DPI MUST be suitable for printing

### NFR-2 — Performance

Rendering a typical 4-page SATB score to PDF MUST complete within 15 seconds.

### NFR-3 — Offline operation

All rendering MUST run locally using in-process libraries. No network access or external processes are permitted.

### NFR-4 — No GUI dependency

The server MUST run in headless environments. No display server (X11, Wayland, Quartz) is required.

### NFR-5 — Transport

The server MUST communicate via MCP stdio transport.

---

## Interface Requirements

### IR-1 — MCP protocol

The server MUST implement MCP using `mcp.server.stdio.stdio_server()`.

### IR-1a — Tool metadata and server instructions

### FR-3b — Measure ranges

`render_to_pdf` and `render_to_image` MUST accept an optional `measures: [start, end]`
(inclusive printed measure numbers, pickup bar 0; UX Wave 3, B2,
[conventions: Measure Ranges](../../docs/conventions.md#measure-ranges)).

- The engine cuts the score once with `sheet_music_mcp_core.measures.select_measures()` before
  rendering (key, time, clef, divisions and tempo in force at `start` are carried into the
  first kept bar). Verovio knows nothing of ranges.
- `page` counts pages of the cut score.
- A reversed range, a range outside the score or a range holding no bar is `INVALID_PARAMETER`
  with `hint` naming the score's first and last bar numbers ("This score has measures 1–6.").
- Without `measures` the call is unchanged.

Every tool sets a human-readable `title` and an annotation preset from `sheet-music-mcp-core`
(see [conventions: Tool Annotations and Titles](../../docs/conventions.md#tool-annotations-and-titles)).
The per-tool table of titles and presets is `tests/test_tool_metadata.py`. The server sends
`instructions` at initialize ([conventions: Server Instructions](../../docs/conventions.md#server-instructions)).

### IR-2 — Tool: `render_to_pdf`

```
Input (exactly one of musicxml / musicxml_path, schema `oneOf`):
  musicxml       string  MusicXML document as a string
  musicxml_path  string  path to a .musicxml, .xml or .mxl file inside the read roots (preferred)
  measures       [int, int]  optional  inclusive printed bar range, e.g. [17, 24]; whole score if omitted
  parts          [string]  optional  part IDs, names or voices to draw; all parts if omitted (FR-7a)
  page_size      string  optional  "A4" (default) or "Letter"
  output_path    string  optional  path to write PDF; auto-generated if omitted

Output:
  pdf_path    string   path of written PDF file
  page_count  integer
  backend     string   e.g. "verovio"
```

Content blocks: `content[0]` is the JSON text above. On success it is followed by a
`resource_link` to the PDF (`file://` URI of the resolved path, MIME type `application/pdf`).
Errors return only the error JSON, as an `isError` result.

`structuredContent` (IR-6): the output above. `_meta.ui.resourceUri`: `ui://render/score-viewer`
when the viewer is packaged (FR-5).

### IR-3 — Tool: `render_to_image`

```
Input (exactly one of musicxml / musicxml_path, schema `oneOf`):
  musicxml       string   MusicXML document as a string
  musicxml_path  string   path to a .musicxml, .xml or .mxl file inside the read roots (preferred)
  measures     [int, int]  optional  inclusive printed bar range; whole score if omitted
  parts        [string] optional  part IDs, names or voices to draw; all parts if omitted (FR-7a)
  page_size    string   optional  "A4" (default) or "Letter"
  page         integer  optional  1-indexed page number (of the cut score); default: 1
  format       string   optional  "png" or "svg"; default: "png"
  dpi          integer  optional  72–600; default: 150; only applies to PNG
  background   string   optional  "white" (default) or "transparent"; only applies to PNG
  output_path  string   optional  path to write image; auto-generated if omitted

Output:
  image_path   string   path of written file
  format       string
  width_px     integer  (PNG only)
  height_px    integer  (PNG only)
  page         integer
  total_pages  integer
  backend      string
```

Content blocks: `content[0]` is the JSON text above. On success, extra blocks follow
([conventions](../../docs/conventions.md#result-content)):

| `format` | `content[1]` | `content[2]` |
|----------|--------------|--------------|
| `png`, file ≤ 1 MB | `image` (base64 PNG, `image/png`) | `resource_link` (`file://`, `image/png`) |
| `png`, file > 1 MB | `resource_link` (`file://`, `image/png`) | — |
| `svg` | `resource_link` (`file://`, `image/svg+xml`) | — |

SVG gets no image block because many hosts cannot display SVG. Errors return only the error JSON,
as an `isError` result.

`structuredContent` (IR-6): the output above (`width_px` / `height_px` only for PNG).
`_meta.ui.resourceUri`: `ui://render/score-viewer` when the viewer is packaged (FR-5).

### IR-3a — Tool: `describe_score`

The shared tool from `sheet_music_mcp_core.references` (`DESCRIBE_SCORE_TOOL`, title "Describe
score", `READ_ONLY`). Takes exactly one of `musicxml` / `musicxml_path`.

```
Output:
  title, composer, key, time, tempo_bpm
  parts              list[{id, name, abbreviation, clef, range: {low, high}}]   ids P1 …
  measures           integer
  has_lyrics         boolean
  duration_quarters  number
  duration_seconds   number | null
```

### IR-4 — Tool: `list_capabilities`

```
Output:
  server            string
  version           string
  input_formats     list[string]   ["musicxml", "mxl"]
  input_parameters  list[string]   ["musicxml", "musicxml_path", "measures", "parts",
                                    "page_size", "background"]
  page_sizes        list[string]   ["A4", "Letter"]
  output_formats    list[string]   ["pdf", "png", "svg"]
  tools             list[string]   every registered tool, health_check included
  app_only_tools    list[string]   ["render_page_svg", "get_pdf", "read_pdf_chunk",
                                    "get_score_xml"]
  backend           string         active backend, e.g. "verovio"
  backend_version   string
  verovio_available boolean
```

### IR-5 — Error response format

```json
{"error": "<human-readable message>", "error_code": "<CODE>", "hint": "<optional>"}
```

| Code | Condition |
|------|-----------|
| `INVALID_INPUT` | MusicXML cannot be parsed or declares entities or external references (inline or read from `musicxml_path`); a score Verovio would draw blank (FR-3c) |
| `INVALID_PARAMETER` | Page out of range; unsupported format; DPI out of range; unknown `page_size` or `background`; a `parts` entry matching no part; `measures` reversed, outside the score or holding no bar (with `hint`); both or neither of `musicxml` / `musicxml_path`; `musicxml_path` outside the read roots or with another suffix; `output_path` outside the output root, or existing by the time the file is written |
| `FILE_NOT_FOUND` | `musicxml_path` inside the roots does not exist |
| `FILE_TOO_LARGE` | `musicxml` (UTF-8 bytes) or `musicxml_path` larger than `SHEET_MUSIC_MAX_SCORE_BYTES` (default 16 MiB), in every tool that takes a score |
| `PROCESSING_FAILED` | Verovio or cairosvg missing; rendering error; a page with no measure drawn; a text-font glyph with no outline |
| `UI_ASSET_MISSING` | `resources/read` of the Score Viewer without a UI build (JSON-RPC `-32603`, envelope in `data`) |
| `RESOURCE_NOT_FOUND` | `resources/read` of an unknown URI (JSON-RPC `-32602`, envelope in `data`) |

### IR-6 — Structured content

`render_to_pdf`, `render_to_image` and `render_page_svg` declare an `output_schema`
(`presenter.py`) and return `structuredContent` that validates against it. For the two render
tools it holds the same data as the JSON text in `content[0]`, plus `score_id` (IR-9), which
only the Score Viewer uses and which the text leaves out so text-only clients see no change. Error results are `isError`, keep
the `{error, error_code}` content and carry no `structuredContent`, so clients do not validate
them against the schema.

### IR-8 — Tools: `get_pdf` and `read_pdf_chunk` (app-only)

Behind the Score Viewer's "Download PDF" (DA2). Same visibility rules as IR-7.
`get_pdf`: title "Render score PDF for download", preset `WRITES_FILE`. `read_pdf_chunk`: title
"Read PDF chunk", preset `READ_ONLY`. Neither takes or returns a path.

```
get_pdf input (required, no other properties):  musicxml  string  inline MusicXML
  structuredContent: pdf_id (opaque), byte_length, page_count, backend
read_pdf_chunk input (all required):  pdf_id string, offset integer >= 0, length integer 1..1048576
  structuredContent: artifact_id, offset, length, byte_length, eof, data_b64   (core chunk_payload)
```

`get_pdf` writes the PDF under `<output root>/pdf/` and stores it in a `FileArtifactStore`
(1 h TTL, 64 entries, lost on restart); the first bytes of the file are `%PDF`. The same score
(by SHA-256) gets the same `pdf_id` back while that entry is live and its file unchanged, so
repeated downloads write one file (REN-9, `pdf_reuse.py`). Handle expiry never deletes the file;
the core's retention sweep does. `get_pdf` takes no `measures`, `parts` or `page_size`: the
viewer cuts the score before the call (FR-7), and the PDF is on A4. Errors use the
`{"error", "error_code"}` envelope: a non-score or one declaring entities `INVALID_INPUT`, a
score over `SHEET_MUSIC_MAX_SCORE_BYTES` `FILE_TOO_LARGE`, an unknown, expired or malformed id
`INVALID_PARAMETER`, a failed
render `PROCESSING_FAILED`. Tests: `tests/test_get_pdf.py`.

### IR-9 — Tool: `get_score_xml` (app-only)

Behind the Score Viewer's path input (MCP Apps plan, APP-1, APP-9). Same visibility rules as
IR-7. Title "Score of a render", preset `READ_ONLY`. Every successful `render_to_pdf` and
`render_to_image` adds an opaque `score_id` to its `structuredContent`; the server keeps the score
it read with the call's `measures` and `parts` (`rendered_scores.py`: 8 entries, 1 h from the
render, in memory, lost on restart).

```
get_score_xml input (required, no other properties):  score_id  string
  structuredContent: score_id, musicxml   (the score cut as the render drew it)
```

The id is random, never a path. An unknown, expired or non-string id is `INVALID_PARAMETER` with
a hint to render again. Tests: `tests/test_score_xml.py`.

### IR-7 — Tool: `render_page_svg` (app-only)

Title "Render score page as SVG", annotation preset `READ_ONLY`.
`_meta.ui = {resourceUri: "ui://render/score-viewer", visibility: ["app"]}`; without a UI build
only `{visibility: ["app"]}`. Listed only for clients whose `initialize` capabilities advertise
the `io.modelcontextprotocol/ui` extension with the `text/html;profile=mcp-app` MIME type;
`tools/call` works for any client.

```
Input (all required; no other properties, so never a path):
  musicxml  string   MusicXML document as a string
  page      integer  ≥ 1; page of the layout below
  width_px  integer  1–10000; viewer width in CSS pixels
  zoom      number   0.1–10; 1 = 100 %
  text_font string   optional, "embedded" (default) or "system"; see below

structuredContent:
  svg         string   the page as an SVG document
  page        integer
  page_count  integer  pages at this width and zoom

content: one text block, e.g. "Page 2 of 5 rendered as SVG (84 kB) for the Score Viewer."
```

Text font: Verovio draws tempo-mark notes (♩ = 90) with a SMuFL text font. `embedded` keeps
today's output byte for byte (Verovio's `data:` woff2). `system` strips that `@font-face` rule and
rewrites the glyphs to Unicode musical symbols (U+2669, U+266A, U+1D15E, U+1D15D, U+1D15C for the
breve, U+1D161 to U+1D164 for the 16th to 128th note, and a dot) in `font-family: system-ui, serif`,
using `smufl_text.to_system_text` and the table shared with the kit. An unknown value is
`INVALID_PARAMETER` with a hint naming both. Decision: no `smuflTextFont` mode renders the glyph under
the MCP Apps default CSP (`default-src 'none'`): `embedded` is a `data:` font that policy blocks,
`linked` needs verovio.org and `none` needs an installed font. Unicode symbols in a system font need
no font load, so the Score Viewer asks for `system` under that CSP, and the WASM path in the kit
applies the same mapping to Verovio's output.

Layout: Verovio `scale`, `pageWidth`, `pageHeight` from `engine.page_layout(width_px, zoom)`,
which mirrors the UI's `paging.ts` `layoutFor()`, plus `adjustPageHeight`, `breaks: "auto"` and
`footer: "none"`. The last score is kept parsed (by SHA-256), so paging re-renders without
re-parsing and a new width or zoom only re-flows.

Errors: not MusicXML or declaring entities → `INVALID_INPUT`; over `SHEET_MUSIC_MAX_SCORE_BYTES` → `FILE_TOO_LARGE`; unknown `text_font` → `INVALID_PARAMETER`; a page past the end → `INVALID_PARAMETER`, message
"Page N is out of range.", hint "This score has pages 1–M at this width and zoom."; schema
failures → `INVALID_PARAMETER`.

---

## Rendering Pipeline

### Verovio + cairosvg + pypdf (the only backend)

1. The score check (FR-3c), part selection (FR-7a) and measure range (FR-3b) prepare the text.
2. Verovio lays the score out on the paper size, 0.1 mm per unit, and renders each page to SVG.
3. Each page is fitted to the paper (`paper.py`) and its text-font glyphs are drawn as outlines
   (`smufl_outlines.py`).
4. cairosvg converts each SVG to PNG (for image output) or to a single-page PDF
   (`cairo_output.py`).
5. pypdf merges single-page PDFs into a multi-page document; skipped for one page.

Units: a Verovio page unit is 0.1 mm, so 254 units make an inch. PDF uses `dpi=254` in cairosvg so
an A4 page is 595 x 842 pt; PNG uses `scale = dpi / 254`.

Renders run in a worker thread (the core's `run_blocking`) one at a time (a lock), because Verovio's
font state is process-wide and one toolkit is not thread-safe (REN-4).

---

## Constraints

- Language: Python 3.11+
- Package manager: uv
- Primary backend: Verovio (in-process Python bindings)
- PDF pipeline: cairosvg per page → pypdf merge
- No MuseScore dependency: the MuseScore branch was removed (REN-12). It activated silently when
  a binary was on the path and returned page 1 for an out-of-range page
- System library: `libcairo2` must be installed (standard on Ubuntu desktop; available without sudo)

---

## Testing Requirements

### TR-1 — Unit tests

Unit tests MUST cover:

- DPI validation (boundary values: 71, 72, 600, 601)
- Page validation (out-of-range page numbers)
- Format validation (unsupported format string)
- MusicXML parse error path
- `list_capabilities` response schema
- Output path auto-generation
- Score references (`tests/test_score_references.py`): path call equals inline call (all
  content blocks), `.mxl` paths, both/neither through the protocol, paths outside the roots
  (absolute, `../`, symlink) with no file content in the error, `describe_score`

- MCP Apps: `_meta.ui` with and without a UI build, `resources/list` and `resources/read`,
  `structuredContent` against the output schemas, `content` unchanged (golden file),
  `render_page_svg` visibility for UI and non-UI clients, its contract and errors
- Health report: engine status to report mapping, `health_check` `structuredContent` against
  `HEALTH_OUTPUT_SCHEMA`, the Setup Doctor link with and without a UI build
  (`tests/test_health_report.py`, `tests/test_health_mapping.py`)
- `get_pdf` / `read_pdf_chunk`: handle, chunked read, expiry and errors (`tests/test_get_pdf.py`)

Unit tests of the file-writing tools mock Verovio and cairosvg where they test handler logic, and
write only under `tmp_path` (`SHEET_MUSIC_OUTPUT_ROOT` points there). Fast real-render checks
(glyph outlines, score check, header, paper fit, part selection on SVG) run in the default
suite. The `render_page_svg` engine tests (`tests/test_page_svg.py`) run real Verovio in
process, since the contract is Verovio's page count and re-flow; they write no files and take
well under a second.

### TR-2 — Integration tests

Integration tests MUST:

- Run real Verovio rendering on an MXL fixture (Verovio runs in-process; no marks or skips needed)
- Produce a non-empty PDF file and verify it is readable by pypdf
- Produce a non-empty PNG file and verify its dimensions are plausible (width > 100, height > 100)
- Test multi-page output (score with 2+ pages)
- Check real output (`tests/test_real_output.py`): no private-use character in PDF text, the
  tempo glyph drawn, A4 and Letter page sizes, the title and composer in the PDF text, an opaque
  white PNG corner, a 40-staff system fitted to one page at 600 DPI
- Check the built wheel ships `render_mcp/ui/assets/score-viewer.html` with no off-origin
  references (`tests/test_packaging.py`; skipped with the build command when the UI is not built)

### TR-3 — Test fixtures

MXL fixtures SHOULD be shared from `../tests/fixtures/scores/`.
