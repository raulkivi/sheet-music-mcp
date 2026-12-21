# omr-mcp — Technical Architecture

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Overview

omr-mcp converts sheet music images to MusicXML. Immediate recognition remains backward
compatible, while the Studio job-control surface keeps bounded, thread-safe job state independent
of the request that started it.

Its MCP Apps registry independently serves Recognition Review and Setup Doctor from packaged
assets in this server. The Rehearsal Studio page is not served here (STU-1); the local Studio host
calls the recognition job tools instead.

Two selectable OMR backends are supported via an `engine` parameter (default `"oemer"`):
- **oemer** — fast, in-process, deep-learning (UNet + SVM). Flattens multi-staff (SATB) choir
  scores into a single sequential part instead of separate simultaneous parts — an architectural
  limitation (`oemer/build_system.py`'s rhythm-alignment code hard-asserts at most 2 simultaneous
  tracks per staff-group), confirmed 2026-08-16, not fixable by a dependency pin.
- **audiveris** (opt-in, added 2026-08-16) — external JVM-based engine, invoked as a subprocess.
  Correctly separates SATB scores into simultaneous parts. Requires 300+ DPI source images; larger
  first-use download (~80 MB vs. oemer's ~100 MB, but self-contained — bundles its own JRE, so no
  system Java dependency).

---

## Component Diagram

```mermaid
flowchart TD
  client["<b>MCP Client</b><br/>Claude Desktop / web app"]
  server["<b>server.py</b><br/>list_tools() → tool definitions (11 tools)<br/>call_tool(name, args) → dispatches to engine functions<br/>_detect_input_format → path or base64<br/>_run_with_progress → runs engine call off the event loop,<br/>sends MCP progress pings<br/>start/get/cancel → durable job-control handlers<br/>main() → stdio_server() entry point"]
  engine["<b>omr_engine.py</b><br/>recognize_image(path, engine=)<br/>recognize_image_to_file(path, engine=)<br/>recognize_images(paths, engine=)<br/>_merge_musicxml_pages()<br/>_run_oemer()<br/>_run_audiveris()<br/>_ensure_audiveris_installed()<br/>_extract_musicxml_metadata()"]
  utils["<b>utils.py</b><br/>validate_image_path()<br/>decode_base64_image()<br/>get_image_info()<br/>format_file_size()"]
  oemer["<b>oemer library</b><br/>UNet + SVM<br/>ONNX Runtime"]
  audiveris["<b>Audiveris</b><br/>self-contained JVM bundle,<br/>downloaded to ~/.cache/omr-mcp/audiveris/<br/>on first use"]
  client -->|stdio JSON-RPC| server
  server --> engine
  server --> utils
  engine -->|in-process| oemer
  engine -->|subprocess| audiveris
```

`recognition_jobs.py` owns a bounded job table (`_JobTable`) of queued/running/terminal jobs. Queued
and running jobs never expire and are never evicted; a finished job expires one TTL after its
terminal transition, the oldest finished job makes room for a new one, and a table full of active
jobs refuses `start` with a busy `ProcessingError`. Dropping a job discards its published score.
Each mutable record has its own lock and cancellation event. Separate bounded engine deques feed one oemer
worker and a configurable Audiveris worker pool; the engine wrapper also locks oemer so immediate
and job-based calls cannot overlap. A worker publishes through `ReviewJobs` under a cancellation
gate; terminal transition and reference publication are checked as one race with cancellation.
Canceled queued work is removed from its queue, while canceled active work is
publication-blocked. Canceled and expired identities discard review artifacts.

`recognition_metadata.py` is the MCP-independent publication boundary for recognition summaries.
It validates the explicit metadata allowlist and removes malformed values before presenter output
or terminal job status can retain engine source paths.

Audiveris jobs use a process group so cancellation can terminate the JVM. oemer is in-process and
cannot be force-stopped safely; cancellation marks its event and blocks the returned result from
being registered or read.

---

## Module Responsibilities

### `server.py`

Entry point and MCP protocol layer. Contains no business logic.

- Registers the immediate recognition, job-control, review and capability tools with their JSON
  schemas
- Dispatches `call_tool` to the appropriate engine function, threading the optional `engine`
  argument through unchanged (default `"oemer"` applied at the `omr_engine.py` layer, not here)
- Handles format detection: determines whether an input is a file path or base64 string via `_detect_input_format`
- Confines every caller path to the read roots at the tool boundary (`_confine_image`, the core
  `paths.confine_input_path` over `read_roots(client_roots(ctx))`): `_resolve_images` checks all
  paths of a request before it decodes, rasterizes or starts anything, and
  `recognize_sheet_to_file` checks `input_path` before the engine. Each path is then read once
  (`_private_copy`): the core `paths.open_confined_input` opens it without following a symlink
  swapped in after the check, and `utils.copy_to_private_file` copies the open file into a private
  temporary folder (`omr-src-*`, 0700), stopping at `MAX_IMAGE_SIZE`. The engines and the PDF
  rasterizer receive that copy, owned and removed like decoded inline inputs; `page_sources` and
  `metadata.source` keep naming the caller's file. A missing, wrongly typed or oversized page is
  handed on as a `utils.RefusedInput` (a never-created private path carrying the error), so the
  engine reports it for that page as before; `utils.check_image_file` still applies its type and
  content checks to the copy
- Resolves strict raw base64 and explicit base64 data URLs to owned temporary files, tracks those
  files separately from caller paths, and removes them after previews or publication no longer
  need them (including cancellation, expiry and partial decode failure)
- Runs the (blocking, multi-second-to-multi-minute) engine call via `_run_with_progress`, which
  offloads it to a worker thread (the core's `run_blocking`, Core C6) and — if the client supplied an MCP
  `progressToken` — sends periodic elapsed-time heartbeat notifications until it completes
- Converts engine results and exceptions into `TextContent` JSON responses
- Delivers `recognize_sheet` / `recognize_sheets` successes through the core's
  `references.deliver_score` (`_deliver_recognized`): inline `musicxml`, or for large results
  (`return="auto"`) and `return="path"` a file under `<SHEET_MUSIC_OUTPUT_ROOT>/scores/` returned as
  `musicxml_path` + `score_summary` with a `ResourceLink`. The engine's error dicts skip this and
  stay inline
- Adds `score_summary` to `recognize_sheet_to_file` results by reading the written file with the
  core's `scores.read_score_file` + `score_summary` (`_written_score_summary`; `null` on failure)
- Starts the server with `mcp.server.stdio.stdio_server()`

### `recognition_jobs.py`

MCP-independent lifecycle manager for `queued`, `running`, `succeeded`, `partial`, `failed` and
`canceled` recognition. Job records retain the resolved page list and engine, report per-page
progress and expire one hour after they finish (never while queued or running); `partial` is set
only when the result carries page errors. An injectable `clock` drives the lifetime. Bounded per-engine queues serialize oemer
and allow the configured Audiveris concurrency without creating one waiting thread per request.
Cancellation is atomic with status publication; late worker completion cannot create a readable
score or preview reference. Owned decoded inputs are cleaned when queued work is canceled or
evicted, and when active work finishes.

### `recognition_metadata.py`

MCP-independent allowlist validator for the metadata exposed by recognition results and job status.
It accepts only the documented engine/count/timing fields with their expected types and ranges;
unknown path-bearing diagnostics, including `source`, cannot cross the publication boundary.

**Format detection heuristic in `_detect_input_format`:**
- If the string starts with `data:` → `"base64"`
- Otherwise, if an existing file resolves there → `"path"`
- Otherwise, if strict standard-base64 decoding succeeds (with padding added when needed) and the
  bytes start like an image or PDF file (PNG, JPEG, GIF, BMP, TIFF, WebP, `%PDF-`): `"base64"`
- Otherwise: `"path"`, so a missing path is `FILE_NOT_FOUND` even when its characters happen to
  be valid base64

### `omr_engine.py`

Core processing logic. No MCP imports.

| Function | Description |
|----------|-------------|
| `recognize_image(image_path, engine="oemer")` | Run the selected engine on a single image; return MusicXML string + metadata |
| `recognize_image_to_file(input_path, output_path, engine="oemer", *, committer=None)` | Same as above but write MusicXML to disk: the target comes from `score_output.output_target()` before recognition, and the file is published through the core `OutputCommitter` |
| `recognize_images(image_paths, engine="oemer")` | Process multiple pages with the selected engine; merge into one MusicXML document |
| `_run_oemer(image_path)` | Call `oemer.ete.extract()` in-process; return path to output MusicXML file |
| `_run_audiveris(image_path)` | Invoke the Audiveris subprocess (`-batch -export`), unpack its `.mxl` output within the score size limit (core `read_score_file`), return path to the extracted MusicXML |
| `_ensure_audiveris_installed()` | Lazily download + extract Audiveris (`dpkg-deb -x`, no root) into `~/.cache/omr-mcp/audiveris/` on first use |
| `_ENGINE_RUNNERS` | `{"oemer": _run_oemer, "audiveris": _run_audiveris}` — dispatch table `recognize_image*` looks up `engine` in; an unknown key returns `INVALID_PARAMETER` |
| `_merge_pages(pages)` / `_merge_musicxml_pages(pages)` | Merge per-page MusicXML through `page_merge.PageMerger` (with or without its warnings) |
| `_engine_workspace()` / `_engine_output_dir(prefix)` | A per-recognition `omr-engine-*` temporary folder that holds the engines' output folders and is removed once the MusicXML is read (OMR-12) |
| `_run_audiveris_process()` / `_stop_process_group()` | Run Audiveris in its own process group; on cancel or timeout SIGTERM the group, wait `_AUDIVERIS_TERM_GRACE_SECONDS`, then SIGKILL it (OMR-13); without `os.killpg` kill the launcher |
| `_input_error(path)` | The FR-5 checks (`utils.check_image_file`) before any engine runs |
| `_extract_musicxml_metadata(xml)` | Part count (regex) and measure count: the longest part's measures counted by position, so labels such as `X1` or a pickup numbered 0 do not change it |

### `utils.py`

Input validation and helper utilities. No engine logic.

| Function | Description |
|----------|-------------|
| `check_image_file(path)` | The FR-5 checks with their codes: regular file (`FILE_NOT_FOUND`), PNG/JPEG suffix and content (`UNSUPPORTED_FORMAT`; PDF suffix only when pypdfium2 imports), size at most 50 MB (`FILE_TOO_LARGE`), readable by Pillow (`INVALID_INPUT`); raises `ProcessingError`, messages without paths |
| `validate_image_path(path)` | `check_image_file` as `(is_valid, message)` |
| `decode_base64_to_file(data)` | Strictly decode raw base64 or a data URL to an owned temporary file and run `check_image_file` on it; nothing is left behind on an error |
| `rasterize_pdf(path, dpi=300)` | PDF rasterizer: one PNG per page in a fresh temporary folder, paths in page order; `PDF_SUPPORT_MISSING` without the `pdf` extra, `UNSUPPORTED_FORMAT` for an encrypted, damaged or empty PDF. pypdfium2 is imported lazily |
| `inline_pdf_bytes(value)` | Decoded bytes when a value is inline PDF data (`data:application/pdf` or a `%PDF-` magic), else `None` |
| `rasterize_pdf_bytes(data)` | Inline PDF: size check on the decoded bytes, a temporary `.pdf` (removed at once), then `rasterize_pdf` |
| `cleanup_pdf_pages(pages)` | Remove rasterized pages and their folder |
| `pdf_support_available()` | Whether pypdfium2 imports; gates `.pdf` input, `input_formats` and the health row |
| `decode_base64_image(data, output_path)` | Strictly decode raw base64 or a base64 data URL, write to an owned temp file (or the caller's explicit path), and verify with Pillow |
| `get_image_info(path)` | Return width, height, format, mode, file size via Pillow |
| `format_file_size(bytes)` | Human-readable string (KB / MB) |
| `confine_output_path(path, suffixes)` | Re-export of `sheet_music_mcp_core.paths.confine_output_path` (UX Wave 2); the engine uses it for a caller-chosen `output_path` |

---

## Data Flow

### Single image recognition

```
call_tool("recognize_sheet", {image_path: "/path/scan.png"})
  │
  ├─ server.py: _detect_input_format → "path"
  ├─ server.py: _confine_image → resolved path, or INVALID_PARAMETER outside the read roots
  ├─ utils.py: validate_image_path ──→ error if invalid
  ├─ omr_engine.py: recognize_image
  │     ├─ _run_oemer(image_path) → oemer.generate → "/tmp/oemer_out/score.xml"
  │     ├─ read MusicXML from output file
  │     └─ _extract_musicxml_metadata → {staves_detected, measures}
  └─ return {"musicxml": "...", "metadata": {...}}
```

### Base64 image input

```
call_tool("recognize_sheet", {image_base64: "<data>", mime_type: "image/jpeg"})
  │
  ├─ server.py: _detect_input_format → "base64"
  ├─ utils.py: decode_base64_image → /tmp/omr_XXXXX.jpg
  └─ (same as above from validate_image_path onwards)
```

### PDF input

`server._resolve_images` expands each `.pdf` path, once confined to the read roots, through `utils.rasterize_pdf` (on a worker thread;
about 2 s per A4 page at 300 DPI) before any engine runs. The page PNGs and their folder join
`owned_paths`, so `_cleanup_owned_paths` removes them after the request or with the job. The
resolver also records `page_sources`, which `presenter.present_recognition`, the job status and the
`recognize_sheets` text content publish. Inline PDFs (`data:application/pdf`) are detected first and go through `utils.rasterize_pdf_bytes`, labeled `inline PDF` (numbered when several). Previews (`get_source_preview`) are made from the page PNGs.

### Multi-page recognition

```
call_tool("recognize_sheets", {image_paths: ["/p1.png", "/p2.png"]})
  │
  ├─ omr_engine.py: recognize_images
  │     ├─ recognize_image("/p1.png") → musicxml_1
  │     ├─ recognize_image("/p2.png") → musicxml_2
  │     └─ _merge_pages([musicxml_1, musicxml_2])  (page_merge.PageMerger)
  │           ├─ Parse each page with defusedxml.ElementTree
  │           ├─ Match each page's parts to the known parts (name, else order)
  │           ├─ Append its measures; rest-pad missing and short parts, warn
  │           ├─ Renumber every measure by position
  │           └─ Return merged XML string + MEASURE_COUNT_MISMATCH warnings
  └─ return {"musicxml": "...", "page_count": 2, "metadata": {...}}
```

---

## Multi-Page Merge Algorithm

`page_merge.py` (no MCP imports) holds `PageMerger`, built on the core `MeasureIndex` (remediation
OMR-1, OMR-2). The merged score grows one part ("track") at a time:

```
tracks = []; bars = 0
for page in pages:
    match = by_name(page.parts, tracks) or by_order(page.parts, tracks)
    length = longest part on the page; bar lengths = longest measure per position (quarters)
    for each unmatched page part: new track, rest-padded for `bars` bars (+ its own clef)
    for each page part: append its measures; rest-pad to `length` if shorter
    for each track not on the page: rest-pad `length` bars (key/time copied from the page)
    bars += length
renumber every track by position: from 0 if page 1 opens with a pickup, else from 1
```

- Name matching uses `part-name` and `part-abbreviation` (case-folded, trailing dot ignored). It
  applies when every page part has a name, each name belongs to at most one known part and at least
  one is known; an unknown name is a new part. Otherwise parts match by order.
- Rest bars are `<rest measure="yes"/>` of the reference bar's length, in the track's own
  divisions. When that length needs finer divisions, the rest bar declares them and the track's
  next recognized bar gets its own divisions back.
- Every padding, and every by-order match with a different part count, adds a
  `MEASURE_COUNT_MISMATCH` warning. Its sentences hold page numbers, part positions and counts
  only; `recognition_metadata` lets exactly those sentences through to job status.
- The first page's header (work, credits, part-list) is kept; part-list entries are added for new
  parts. A page that is not a partwise score raises `ValueError` (the call fails).

`recognize_images()` treats a page with no parts in a multi-page batch as a failed page, so it can
never vanish from the score without an error or a `PAGE_RECOGNITION_FAILED` warning.

---

## OMR Engine Integration

Both engines are reached through the same `_ENGINE_RUNNERS` dispatch table — each entry is a
function taking an image path and returning a path to a MusicXML file on disk. `recognize_image()`
et al. don't otherwise care which engine produced it.

### oemer

`_run_oemer(image_path)` calls `oemer.ete.extract(args)` directly as a library function (not a
subprocess) — this is the real entry point; an earlier version of this wrapper called a
`oemer.generate()` API that never existed in the installed package (100%-blocking bug, fixed
2026-08-15, see docs/HANDOVER.md). oemer:

1. Runs staffline detection (UNet segmentation model)
2. Runs symbol segmentation (UNet model)
3. Classifies symbols (SVM)
4. Writes a MusicXML file to a subdirectory near the input image
5. Returns the path to that file

Model checkpoints are downloaded on first call (~100 MB) and cached inside oemer's own installed
package directory (not `~/.cache/oemer/`, despite that being a natural-seeming guess — see
`_oemer_checkpoint_path()`). Subsequent calls use the cached models.

**Known architectural limitation**: oemer's `build_system.py::MeasureContainer.align_symbols()`
hard-asserts at most 2 simultaneous tracks per staff-group. A 4–5 voice SATB score either gets
force-flattened to 1 track (`further_infer_track_nums()`) or crashes outright with
`AssertionError: <n>`. This is why `engine="audiveris"` exists.

### Audiveris

`_run_audiveris(image_path)` invokes the Audiveris binary as a subprocess:

```
Audiveris -batch -export -output <temp_dir> <image_path>
```

`_ensure_audiveris_installed()` lazily downloads a self-contained Ubuntu `.deb` release (bundles
its own JRE — no system Java dependency) on first use and extracts it directly with
`dpkg-deb -x` into `~/.cache/omr-mcp/audiveris/` (override via `OMR_AUDIVERIS_HOME`) — never a
system-wide `dpkg -i`/`apt install`, so it needs no root and never touches system package state.

Audiveris writes a compressed `.mxl` (zip containing one `.xml` entry) named after the input
file's stem into the output directory. `_run_audiveris()` unzips it, extracts the MusicXML, and
writes it back out as a plain `.musicxml` file so the rest of the pipeline (which expects a path
to a readable MusicXML file, matching oemer's return contract) doesn't need to know the
difference.

**Failure detection is output-based, not exit-code-based**: Audiveris can exit `0` while rejecting
every sheet in a batch (e.g. resolution too low for reliable staff-line detection) — a rejected
sheet's warning is `WARN ... too low interline value ... try 300 DPI`, but the process itself
still "succeeds." `_run_audiveris()` checks for the expected output `.mxl` file's existence rather
than trusting the subprocess return code.

**Resolution pre-check**: before dispatching to `_run_audiveris()`, `recognize_image`,
`recognize_image_to_file` and `recognize_images` call `utils.check_resolution(path)`, a pure
function that reads only the image header and classifies the longest side against
`RESOLUTION_MIN_LONG_SIDE_PX` (1500) and `RESOLUTION_RECOMMENDED_LONG_SIDE_PX` (2500) into
`ok` / `low` / `too_small`. `too_small` returns `INVALID_INPUT` with a `hint` in milliseconds,
where Audiveris would otherwise start a JVM and then reject the sheet; `low` adds a top-level
`warnings` entry. `recognize_images` checks every page first and fails fast, naming the page.
oemer is never checked. An image Pillow can't read is refused by the FR-5 checks before this.

Verified 2026-08-16 against both a case oemer crashes on (`Ave_verum_corpus_-_William_Byrd`, 5
simultaneous tracks) and a case oemer silently flattens (a single-page PDMX SATB sample): Audiveris
correctly exported 4 separate parts in both, matching the ground-truth Soprano/Alto/Tenor/Bass
structure and measure ranges. Runs took ~7–15 seconds per page in testing — comparable to or
faster than oemer's ~90–100s, despite the larger subprocess/JVM-startup overhead per call.

Metadata (stave count, measure count) is extracted by scanning the returned MusicXML with regexes rather than a full parse, for speed — shared between both engines.

---

## Error Handling

All errors are returned as JSON text content rather than raising MCP protocol errors.

```json
{"error": "File not found: /path/scan.png", "error_code": "FILE_NOT_FOUND"}
```

| Scenario | Code |
|----------|------|
| Image or PDF path outside the read roots (with `hint`) | `INVALID_PARAMETER` |
| File not found, or the path is a folder | `FILE_NOT_FOUND` |
| Unsupported image format (suffix or content) | `UNSUPPORTED_FORMAT` |
| Unknown `engine` value (with `choices`) | `INVALID_PARAMETER` |
| A page of `recognize_sheets` fails | that page's own code (the first failing page's) |
| `start_recognition` while all job slots are queued or running (with `hint`) | `PROCESSING_FAILED` |
| PDF input without the `pdf` extra | `PDF_SUPPORT_MISSING` |
| Encrypted, damaged or empty PDF | `UNSUPPORTED_FORMAT` |
| Image too large (> 50 MB) | `FILE_TOO_LARGE` |
| Base64 decode failure | `INVALID_INPUT` |
| Pillow cannot open image | `INVALID_INPUT` |
| `engine="audiveris"` and the image's long side is < 1500 px (pre-check, with `hint`) | `INVALID_INPUT` |
| oemer processing error | `PROCESSING_FAILED` |
| Audiveris rejects the sheet (e.g. resolution too low) or any other Audiveris failure | `PROCESSING_FAILED` |

---

## Key Dependencies

| Package | Role |
|---------|------|
| `oemer` | Default OMR engine — UNet + SVM, ONNX Runtime |
| `Pillow` | Image validation and info extraction |
| `defusedxml` | Safe XML parsing (prevents XXE attacks) |
| `mcp` | MCP protocol SDK |
| `sheet-music-mcp-core>=0.3.3,<0.4.0` | Shared error envelope, `ProcessingError`, handler wiring, score references and MCP Apps UI resources; see [docs/conventions.md](../../docs/conventions.md#shared-core-library) |

No system libraries are required for the default (`oemer`) path. ONNX Runtime is bundled with the
oemer pip package. `engine="audiveris"` is not a Python dependency — it's a self-contained binary
(bundling its own JRE) downloaded lazily into `~/.cache/omr-mcp/audiveris/` on first use of that
engine; `dpkg-deb` (part of `dpkg`, present on virtually all Debian/Ubuntu systems) is required to
extract it.

---

## Server Startup

```python
# server.py main()
async def _run():
    async with mcp.server.stdio.stdio_server() as (read_stream, write_stream):
        await app.run(read_stream, write_stream, app.create_initialization_options())

asyncio.run(_run())
```

Before the event loop starts, `main()` calls `stale_temp.sweep_stale_temp_folders()` once. It
removes private folders that a stopped or killed server left in the temporary folder (input copies,
PDF pages, engine workspaces): one `scandir` of `tempfile.gettempdir()`, and only direct children
whose name starts with one of `stale_temp.TEMP_PREFIXES`, that `lstat` shows as a real directory
owned by the current user with mode bits for the owner only, last modified more than
`STALE_AFTER_SECONDS` (24 hours; 0 or less turns it off) ago, and whose tagged process id is not a
running process. The server names these folders `<prefix><pid>-<random>`
(`stale_temp.private_temp_prefix`), so one server never removes the folders of another that is
still running, however long its job queue; folders from before the tag are judged by age alone.
Removal is `shutil.rmtree` only where `rmtree.avoids_symlink_attacks` is true (it never follows a
symlink inside the folder); elsewhere, and off POSIX, nothing is removed. Errors are logged as
warnings without file names and never stop startup.

The server process is single-threaded, but engine calls no longer block the asyncio event loop:
`_run_with_progress()` (added 2026-08-16) runs them via the core's `run_blocking` (Core C6), so the stdio
transport stays responsive during a multi-second-to-multi-minute recognition call. Each tool call
is still handled one at a time end-to-end from the caller's perspective — there's no concurrent
tool execution, just a non-blocked event loop during the wait.

---

## File Layout

```
omr-mcp/
├── pyproject.toml
├── src/
│   └── omr_mcp/
│       ├── __init__.py
│       ├── server.py        ← MCP layer (tool registration, dispatch)
│       ├── omr_engine.py    ← Business logic (oemer, merge)
│       ├── presenter.py     ← content + structuredContent, output schemas (MCP Apps)
│       ├── page_merge.py    <- multi-page merge (PageMerger)
│       ├── previews.py      ← source-preview JPEG and job-id table
│       ├── score_output.py  ← target file of recognize_sheet_to_file (default name, checks)
│       ├── staff_estimate.py ← staves per system from the image
│       ├── recognition_warnings.py ← structured warnings[]
│       ├── health.py        ← health_check report
│       ├── onnx_compat.py   ← ConvTranspose pad fix for onnxruntime
│       ├── stale_temp.py    ← startup sweep of abandoned private temporary folders
│       ├── ui/assets/       ← built recognition-review.html (gitignored, packaged)
│       └── utils.py         ← Input validation, base64, image info
└── tests/
    ├── test_server.py
    ├── test_omr.py
    ├── test_utils.py
    ├── test_recognition_review.py ← structuredContent, job table, app-only tools
    ├── test_staff_estimate.py
    └── test_samples/
        └── pdmx_satb_samples/  ← PNG + MXL fixture pairs
```

---

## MCP Apps: Recognition Review

| Module | Role |
|---|---|
| `presenter.py` | `present_recognition` / `present_score` / `present_preview`: `content` plus `structuredContent`; the output schemas |
| `score_output.py` | `encode_score(target, musicxml)`: the bytes for the target (an `.mxl` becomes a compressed MusicXML archive, OMR-8). `output_target(input_path, output_path)`: without `output_path` a new `<output root>/scores/<input stem>-<timestamp>.musicxml` (core `new_output_path`); with it, the path confined to the output root, free (no symlink either), in an existing writable folder, else `PathPolicyError` (`INVALID_PARAMETER`, with a hint). No MCP imports |
| `previews.py` | `write_source_preview()` (JPEG of at most 1600 px into the output root, created through the core `OutputCommitter`) and `ReviewJobs` (job id to the score, per-page artifact ids and preview files; immediate recognitions in a core `ExpiringTable`, bounded with a TTL; Studio jobs with `keep=True` until `discard`, so they live exactly as long as their job; `artifact_id(..., store)` stores a preview again when the artifact store dropped its id) |
| `page_merge.py` | `PageMerger` / `MergedScore`: the multi-page merge (see Multi-Page Merge Algorithm). No MCP imports |
| `staff_estimate.py` | `estimate_staves()`: staves in the largest system of the image, with numpy; no engine run (see below) |
| `server.py` | `ui_registry`, `artifact_store`, `review_jobs`; `call_tool_result` returns `CallToolResult` |

Runtime flow of `recognize_sheet`: decode or take the image path, run the engine off the event loop
(`_run_with_progress`), then on success build `content` as before. Only if the client advertises MCP
Apps (`client_supports_ui(ctx)`): `_prepare_review` (preview JPEG and staff count per page, in a
worker thread) and `ReviewJobs.register` (stores each preview and the score, returns `job_id`); then
`present_recognition`. Other clients get `{metadata, pages}` and nothing is written. The app later
calls `get_recognized_score(job_id)` and `get_source_preview(job_id, page, offset, length)`, which
resolve the id and return the score or `chunk_payload(...)`. Neither the table nor the store hands
out a path, and the score is not re-sent in results.

### Staff estimate

`estimate_staves()` feeds `metadata.staff_systems_estimate` and the `PARTS_FEWER_THAN_STAVES` check.
Pages longer than 2500 px are counted on a copy scaled down to 2500 px, which bounds time and memory.
Any failure in the analysis gives None (unknown), never a failed recognition. The steps:

1. Ink: pixels darker than the page's median (paper) by a quarter of the paper-to-ink contrast, so
   one-pixel lines smoothed to gray by scaling or rotation still count, and gray paper does not.
2. Deskew: the small rotation (up to ±3°, 0.025° steps) that makes the row profile of the ink
   sharpest; a level page is left as it is.
3. Staff lines: rows inked across at least 35 % of the width. Lines closer than 2.5 line spacings
   form a staff; strays too close to the line above (long beams) are dropped; a staff needs 3+
   evenly spaced, unbroken lines (title lettering and frame rules fail this).
4. Systems: two neighboring staves belong to one system when a vertical line (the system line,
   a bracket or a barline) covers 90 % of the rows between them, within their shared width plus
   two line spacings. The result is the largest system.

Per-sample results (60 sample pages, all correct) are in
[staff-estimate-evidence.md](staff-estimate-evidence.md).

`recognize_images()` adds an internal `_pages` list (per-page `staves_detected` and `measures`); the
server moves it into `structuredContent.pages` and drops it from the text, so `content` is unchanged.

### The page

`ui/apps/recognition-review/` is the `ui://omr/recognition-review` page (built to
`recognition-review.html`, copied to `omr_mcp/ui/assets/`). It shows the source photo
(`get_source_preview`, read in chunks into a data URL), the recognized score drawn with Verovio
(`get_recognized_score`), the issue list from `warnings[]`, advice from the staff estimate, the engine
switch and Accept. Pure modules: `issues.ts` (warnings to issues), `advice.ts` (estimate to advice),
`messages.ts` (fixed texts), `review.ts` (result reading), `preview.ts`; behavior in `reviewer.ts`
over the host bridge. See `ui/README.md`.
