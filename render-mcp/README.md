# render-mcp

**Last changed:** 2026-12-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

<!-- mcp-name: io.github.raulkivi/render-mcp -->

MCP server that renders MusicXML scores to PDF, PNG or SVG.

## What it does

Takes a MusicXML document and produces print-ready PDFs or screen-ready PNG or SVG images. Uses Verovio for layout and engraving — no external tools or GUI required.

## Tools

| Tool | Description |
|------|-------------|
| `render_to_pdf` | Render the full score to a multi-page PDF file |
| `render_to_image` | Render a single page to PNG or SVG |
| `list_capabilities` | Return server metadata: backend and its version, supported formats, tools, render parameters, paper sizes |
| `health_check` | Check whether all runtime dependencies are available and the server is ready to render scores |
| `describe_score` | Shared tool: parts (IDs `P1` ...), key, time, tempo and length of a score, without rendering it |

### MCP Apps pages

Hosts that support MCP Apps show two pages, built in `ui/` and packaged with the server (without a
UI build the tools carry no `_meta.ui`):

- **Score Viewer** (`ui://render/score-viewer`, linked from `render_to_pdf` and `render_to_image`):
  pages and zooms the score inline, filters or highlights one part in the page, and downloads
  the score as SVG or PDF. It renders with Verovio WebAssembly, or with server-rendered SVG when
  the host blocks WebAssembly.
- **Setup Doctor** (`ui://render/setup-doctor`, linked from `health_check`): shows the health report
  with a copyable fix for each problem.

Four app-only tools serve the Score Viewer and are hidden from clients without MCP Apps:
`render_page_svg` (one page as SVG), `get_pdf` (renders an inline score to a PDF and returns an
opaque `pdf_id`), `read_pdf_chunk` (reads that PDF in base64 chunks) and `get_score_xml` (the
MusicXML a render drew, by its opaque `score_id`). None takes or returns a path.

## Installation

Quick install: run `./install.sh` for one-command setup, or see [SETUP.md](SETUP.md) for a
non-technical walkthrough. Ready-made client configs (Claude Desktop, Cursor, Windsurf, Continue,
Zed) are in [`examples/`](examples/). If something isn't working, check [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

Manual setup:

```bash
cd render-mcp
uv sync
```

`libcairo` is required for PNG and PDF output:

```bash
# Ubuntu / Debian (usually pre-installed on desktop systems)
sudo apt install libcairo2
```

## Running

```bash
uv run render-mcp
```

No environment variables required.

## Usage examples

```json
// Render full score to PDF
{
  "tool": "render_to_pdf",
  "arguments": {
    "musicxml_path": "/path/to/score.mxl",
    "output_path": "score.pdf"
  }
}

// Render page 1 to PNG at 150 DPI
{
  "tool": "render_to_image",
  "arguments": {
    "musicxml_path": "/path/to/score.mxl",
    "output_path": "page1.png",
    "page": 1,
    "dpi": 150
  }
}

// Render only bars 17–24 (printed measure numbers, inclusive) to PDF
{
  "tool": "render_to_pdf",
  "arguments": {
    "musicxml_path": "/path/to/score.mxl",
    "measures": [17, 24]
  }
}
```

DPI range: 72–600. Default: 150. Page numbers are 1-indexed.

`measures: [start, end]` (optional, both tools) renders only those printed bars; a pickup bar is 0.
The cut score keeps the key, time and clef in force at `start`. A reversed or out-of-range
`measures` is an `INVALID_PARAMETER` error whose `hint` names the score's first and last bars.

Give the score as `musicxml_path` (`.musicxml`, `.xml` or `.mxl`) or inline as `musicxml`, not both.
A path must lie inside `SHEET_MUSIC_OUTPUT_ROOT` (default: a per-user data folder such as `~/.local/share/sheet-music-mcp`), one of the
client's roots, or a folder listed in `SHEET_MUSIC_INPUT_ROOTS`; `output_path` must lie inside
`SHEET_MUSIC_OUTPUT_ROOT` (a relative path lands there) and must not exist. Without `output_path`,
files go to `<output root>/render/score-<timestamp>.<ext>`. `describe_score` returns a score's parts (IDs `P1` ...), key, time,
tempo and length without rendering it.

## Testing

```bash
# Unit tests (the default run)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v

# Integration tests (Verovio runs in-process; test_packaging.py needs the UI built, see AGENTS.md)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration
```

## Dependencies

- [verovio](https://www.verovio.org/) — MusicXML engraving to SVG (pure Python, in-process)
- [cairosvg](https://cairosvg.org/) — SVG to PNG/PDF conversion
- [pypdf](https://pypdf.readthedocs.io/) — multi-page PDF assembly
- [fontTools](https://fonttools.readthedocs.io/) — tempo-mark glyph outlines from Verovio's Leipzig font
- [Pillow](https://python-pillow.org/) — image utilities
- [mcp](https://github.com/modelcontextprotocol/python-sdk) — MCP protocol

## System requirements

- Python 3.11+
- `libcairo2` shared library (for PNG/PDF output via cairosvg)
