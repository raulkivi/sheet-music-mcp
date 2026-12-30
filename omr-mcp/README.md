# omr-mcp

**Last changed:** 2026-12-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

<!-- mcp-name: io.github.raulkivi/omr-mcp -->

MCP server that converts sheet music images to MusicXML using optical music recognition (OMR).

## What it does

Takes a photo or scan of printed sheet music and returns a MusicXML document. Handles single pages or multi-page scores. Feeds directly into the rest of the sheet-music-mcp pipeline.

Two selectable OMR backends, via an optional `engine` argument on the recognition tools:
- **`oemer`** (default) — fast, no extra download beyond the ~100 MB model checkpoints. Best for
  single/two-staff scores; flattens multi-staff (SATB) choir scores into one part (see "Known
  limitations" below).
- **`audiveris`** — correctly separates multi-staff SATB scores into simultaneous parts. Requires
  300+ DPI source images and a larger (~80 MB) first-use download; runs as a subprocess.

## Tools

| Tool | Description |
|------|-------------|
| `recognize_sheet` | Convert a single image (file path or base64) to MusicXML; large scores come back as a `musicxml_path` plus a `score_summary` (`return`: `auto`, `path` or `inline`) |
| `recognize_sheet_to_file` | Convert a single image and write MusicXML to a file; returns the path and a `score_summary` |
| `recognize_sheets` | Process multiple pages and merge them into one MusicXML document (same `return` modes as `recognize_sheet`) |
| `start_recognition` | Start a lasting, cancellable recognition job and return a `job_id` |
| `get_recognition_job` | Progress and final summary of a job |
| `cancel_recognition` | Cancel a queued or running job |
| `list_capabilities` | Return server metadata: backend version, input/output formats, available tools |
| `list_supported_formats` | (Deprecated — use `list_capabilities`) List supported input and output formats |
| `health_check` | Check that all runtime dependencies are available and return a human-readable status summary; useful on first run |

### Recognition Review page

In clients that support MCP Apps, `recognize_sheet` and `recognize_sheets` open the Recognition Review page
(`ui://omr/recognition-review`): the source photo next to the recognized score, an issue list built from the
result's `warnings[]`, advice when the image shows more staves per system than parts were recognized,
a one-click re-run with the other engine, and Accept. The page reads the result through two app-only tools,
`get_recognized_score` and `get_source_preview`, which models do not see. The staff count per system is checked
against 60 real sample pages ([docs/staff-estimate-evidence.md](docs/staff-estimate-evidence.md)).

## Installation

```bash
cd omr-mcp
uv sync
```

For PDF handouts install the optional extra (bundled pdfium, no system packages): `uv sync --extra pdf`.
`recognize_sheets` and `start_recognition` then accept PDF paths in `images`; each page is rasterized at
300 DPI and the result lists `page_sources` (file and page per recognized page).

On first run, oemer downloads ~100 MB of model checkpoints. This happens once and is cached.

**Quick install:** `bash install.sh` sets up everything in one command and prints a ready-to-paste
client config — see [SETUP.md](SETUP.md). Ready-made configs for Claude Desktop, Cursor, Windsurf,
Continue, and Zed are in [`examples/`](examples/). Having trouble? Check
[TROUBLESHOOTING.md](TROUBLESHOOTING.md).

## Running

```bash
uv run omr-mcp
```

| Variable | Required | Description |
|----------|----------|-------------|
| `SHEET_MUSIC_INPUT_ROOTS` | For images outside the output root | Folders that image and PDF paths may be read from (`:`-separated; `;` on Windows). Paths are read only inside these, the client's MCP roots and the output root |
| `SHEET_MUSIC_OUTPUT_ROOT` | No | Folder for written scores and previews; also readable (default: a per-user data folder such as `~/.local/share/sheet-music-mcp`) |
| `OMR_AUDIVERIS_HOME` | No | Folder the Audiveris engine is downloaded to (default: `~/.cache/omr-mcp/audiveris`) |

Since 0.5.0 an image path outside those folders is refused with `INVALID_PARAMETER` ("image must be
inside one of the allowed folders"); add the folder of your scans to `SHEET_MUSIC_INPUT_ROOTS`.
Base64 and `data:` URL images are not paths and are not affected.

## Claude Desktop configuration

```json
{
  "mcpServers": {
    "omr": {
      "command": "uv",
      "args": ["--directory", "/absolute/path/to/omr-mcp", "run", "omr-mcp"],
      "env": {"SHEET_MUSIC_INPUT_ROOTS": "/absolute/path/to/your/scans"}
    }
  }
}
```

## Usage examples

```json
// Recognize a single image file (default engine: oemer)
{"tool": "recognize_sheet", "arguments": {"image": "/path/to/scan.png", "format": "path"}}

// Recognize from base64-encoded image
{"tool": "recognize_sheet", "arguments": {"image": "<base64 data>", "format": "base64"}}

// Recognize a multi-staff SATB choir score with correct voice separation (300+ DPI source required)
{"tool": "recognize_sheet", "arguments": {"image": "/path/to/satb_scan.png", "engine": "audiveris"}}

// Process multiple pages into one score
{"tool": "recognize_sheets", "arguments": {"images": ["/path/page1.png", "/path/page2.png"]}}

// Always get the MusicXML text inline, however large (default "auto": a musicxml_path above 8 KB)
{"tool": "recognize_sheet", "arguments": {"image": "/path/to/scan.png", "return": "inline"}}

// Save result directly to file. output_path must be a new file in an existing folder inside
// SHEET_MUSIC_OUTPUT_ROOT; omitted, the score goes to <SHEET_MUSIC_OUTPUT_ROOT>/scores/scan-<timestamp>.musicxml
{"tool": "recognize_sheet_to_file", "arguments": {"input_path": "/path/scan.png", "output_path": "score.musicxml"}}
```

Large results come back as `{"musicxml_path": ..., "score_summary": {...}, "metadata": ...}`, with
the file under `<SHEET_MUSIC_OUTPUT_ROOT>/scores/` (default: a per-user data folder such as `~/.local/share/sheet-music-mcp`). Pass
that path to the other servers' tools as `musicxml_path` instead of copying the score.

## Testing

```bash
# Unit tests (fast, no model required)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v

# Integration tests (5 to 10 min one-time model-checkpoint download, then ~90-100s per page on CPU)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration
```

## Test samples

SATB a cappella samples are available in `test_samples/pdmx_satb_samples/`:

```
pdmx_satb_samples/
├── mxl/    # MusicXML ground truth
├── pdf/    # PDF scores
└── png/    # PNG images (OMR input)
```

Source: [PDMX dataset](https://zenodo.org/records/14648209) — 250K+ public domain scores.

## Dependencies

- [oemer](https://github.com/BreezeWhite/oemer) — default deep learning OMR engine (UNet + SVM, ONNX Runtime)
- `onnxruntime>=1.30` — releases after 1.19 reject the negative ConvTranspose pads baked into oemer's `unet_big` checkpoint; `onnx_compat.py` rewrites them into the equivalent `output_padding` before each recognition (needs `onnx`). This allows Python 3.11–3.14 (see `docs/HANDOVER.md` gotchas)
- `opencv-python-headless==4.14.0.94` — pinned; 5.x changed `cv2.HoughLinesP()`'s return shape, which crashes oemer's staffline extraction (see `pyproject.toml` comments / `docs/HANDOVER.md` gotchas)
- [Pillow](https://python-pillow.org/) — image loading and validation
- [defusedxml](https://github.com/tiran/defusedxml) — safe XML parsing
- [mcp](https://github.com/modelcontextprotocol/python-sdk) — MCP protocol
- [Audiveris](https://github.com/Audiveris/audiveris) — optional alternate OMR engine (`engine="audiveris"`). Not a Python dependency: a self-contained binary (bundles its own JRE) downloaded automatically on first use of that engine. Requires `dpkg-deb` (present on virtually all Debian/Ubuntu systems) to extract it — no root/system install.

## Known limitations

- **oemer's default output loses SATB voice structure.** oemer reads multi-staff choir systems
  sequentially rather than simultaneously, so a 4–5 voice SATB score comes out as a single merged
  `<part>` with the clef alternating back and forth, instead of one part per voice — real data
  loss, not a benign modeling difference (confirmed by inspecting generated MusicXML), and
  architectural in oemer itself (its rhythm-alignment code hard-asserts at most 2 simultaneous
  staff tracks — see [docs/HANDOVER.md](docs/HANDOVER.md)). **Use `engine="audiveris"`** for
  multi-staff choir scores — it correctly separates voices into simultaneous parts, verified
  against real fixtures. Requires 300+ DPI source images.

## Performance notes

- Processing time: ~90–100s per page on CPU for `oemer` once its model checkpoints are cached;
  ~7–15s per page for `audiveris` in testing (despite JVM subprocess startup overhead)
- Output may vary slightly between runs (both engines) — do not assert on exact XML equality
- The generated MusicXML is functionally correct but may not pass strict schema validation

## System requirements

- Python 3.11+
- No system libraries required (ONNX Runtime is bundled via pip)
