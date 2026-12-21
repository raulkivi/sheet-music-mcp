# omr-mcp Requirements

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Purpose

Convert photographs or scans of printed sheet music into MusicXML documents. This is the entry point of the sheet-music-mcp pipeline — its output feeds every other server.

Covers **Goal 1**: Digitize paper sheet music (photograph → digital score).

---

## Functional Requirements

### FR-1 — Single image recognition

The server MUST accept a single sheet music image and return a valid MusicXML string.

- Accepted input forms: path to a PNG or JPEG file inside the read roots (FR-5); base64-encoded image data with MIME type
- The returned MusicXML MUST be a complete `<score-partwise>` document
- Processing time is measured, not promised: about 90 to 100 seconds per page for `oemer` (once its model checkpoints are cached) and 7 to 15 seconds per page for `audiveris` on CPU hardware (README, Performance notes). The first `oemer` run also downloads its model checkpoints

### FR-2 — Save result to file

The server MUST accept an output file path and write the MusicXML to disk, returning the written path.
The result also carries a `score_summary` of the written file (FR-7).

### FR-3 — Multi-page recognition

The server MUST accept a list of image paths (one per page) and merge the results into a single MusicXML document.

- Pages MUST be merged in the order supplied
- The merged document MUST be a single `<score-partwise>` with all pages' measures appended
- No page's music may be misplaced or dropped silently (remediation OMR-1, OMR-2):
  - Parts are matched by part name (or abbreviation) when every part of a page has a distinct
    name and at least one is known; a name no earlier part has is a new part. Otherwise parts are
    matched by order, and a page whose part count differs says so in a warning.
  - A part with no music on a page gets whole-bar rests of that page's bar lengths (and its key
    and time changes); a part that first appears on a later page gets rests for all bars before
    it (with its own clef); a part shorter than the others on its page gets rests at the end.
    Every case adds a `MEASURE_COUNT_MISMATCH` warning (severity `warning`, with `part`), so all
    parts keep the same measure count and each page starts at the same bar in every part.
  - Measures are renumbered by position: from 0 when the score opens with a pickup (an implicit
    first measure, or one numbered 0), else from 1. Printed labels such as `X1` are never parsed
    as numbers; `implicit` flags are kept. A single page is returned unchanged.
  - A page that yields no part in a batch of several pages is a failed page (`recognize_sheets`
    fails; a job reports it as `PAGE_RECOGNITION_FAILED`), never a page that silently vanishes.
- `metadata.measures` is the measure count of the longest part, counted by position.

### FR-4 — Capability reporting

The server MUST expose a tool that returns:

- Server name and version
- Supported input formats (PNG, JPEG)
- Output format (MusicXML)
- OMR engine name and version (primary/default engine)
- Availability status of each selectable OMR engine (see FR-6)
- List of available tools

### FR-6 — Engine selection

`recognize_sheet`, `recognize_sheet_to_file`, and `recognize_sheets` MUST accept an optional
`engine` parameter selecting the OMR backend:

- `"oemer"` (default) — fast, in-process; flattens multi-staff (SATB) scores into a single
  sequential part instead of separate simultaneous parts (see docs/HANDOVER.md for the confirmed
  root cause) — real data loss for choir scores, not a benign modeling difference.
- `"audiveris"` — correctly separates multi-staff scores into simultaneous parts. Requires 300+ DPI
  source images (unlike oemer, which is DPI-insensitive — see docs/HANDOVER.md); downloads a
  larger engine (~80 MB) on first use; runs as a subprocess rather than in-process.

An unrecognized `engine` value MUST return `{"error": ..., "error_code": "INVALID_PARAMETER"}`.

#### FR-6a — Audiveris resolution pre-check

With `engine="audiveris"`, every recognize tool MUST check each input image's pixel size before
running Audiveris. DPI metadata is ignored because it is unreliable (phone JPEGs usually claim
72 DPI). The check uses the image's longest side:

| Longest side | Behaviour |
|---|---|
| < 1500 px | Fail at once, without starting Audiveris: `error_code` `INVALID_INPUT`, `hint` "Audiveris needs about 300 DPI: rescan or photograph closer (at least 2500 px on the long side)" |
| 1500–2499 px | Run as normal; `warnings` carries a `LOW_RESOLUTION` item with the message "low resolution; recognition may fail" |
| ≥ 2500 px | Run as normal, no warning |

`recognize_sheets` checks all pages before recognizing any of them: if one page is too small the
whole call fails, and the error names the page (`Page 2 (/path/p2.png): ...`). Warnings for
low-resolution pages are prefixed the same way (`Page 2: low resolution; recognition may fail`).

`warnings` is a top-level array of structured items (FR-6b), always present on the success result.
`engine="oemer"` images are never checked (oemer is resolution-insensitive). An image
Pillow cannot read never reaches the pre-check: the FR-5 checks refuse it first (`INVALID_INPUT`).

### FR-6b — Structured warnings

Success results of `recognize_sheet`, `recognize_sheets` and `recognize_sheet_to_file` carry
`warnings`: an array, empty when there is nothing to report, in the JSON text of `content[0]` and
(for the first two) in `structuredContent.warnings`. Items follow the contract in
`docs/conventions.md` (Warnings): `{code, severity, message, measure?, part?}`.

| Code | Emitted when |
|------|--------------|
| `PARTS_FEWER_THAN_STAVES` | The recognized score has fewer staves (per part its `<staves>`, 1 when absent, summed) than the staves per system on the busiest page image (`staff_estimate`); a one-part grand staff counts 2; severity `info`; every client, not only app clients |
| `EMPTY_MEASURE` | A `<measure>` in a part has no `<note>` (rests are notes); `measure` is the printed number, `part` the part ID |
| `LOW_RESOLUTION` | The engine's low-resolution note (FR-6a), kept as an item |
| `MEASURE_COUNT_MISMATCH` | The multi-page merge added rest bars to keep the parts aligned, or matched a page's parts by order while its part count differed (FR-3); severity `warning`; `part` names the padded part |
| `PAGE_RECOGNITION_FAILED` | A page failed while another page produced a valid partial job result; severity `error`. A failed page is reported only this way, never as a `LOW_RESOLUTION` item |

Job status (`get_recognition_job`) publishes the same items through an allowlist: known codes with
fixed or pattern-checked messages, `measure` for `EMPTY_MEASURE`, a validated part id for
`EMPTY_MEASURE` and `MEASURE_COUNT_MISMATCH`, and the `Page N: ` prefix of a low-resolution note.

The other codes of the contract are not emitted yet.

### FR-3a — PDF handouts

With the optional `pdf` extra (`uv sync --extra pdf`, pypdfium2), `images` entries (`recognize_sheet`,
`recognize_sheets`, `start_recognition`) may name a PDF path.

- Each PDF page is rasterized at 300 DPI to a PNG in an owned temporary folder and recognized in
  page order; a mixed list (`["a.pdf", "b.png"]`) keeps the supplied order.
- Results and job status carry `page_sources: [{"file": "handout.pdf", "page": 1}, ...]`, one entry
  per recognized page and in the same order as `pages` (file name only, no folder). The field is
  absent when no input was a PDF.
- `recognize_sheet` takes a one-page PDF only; a longer one answers `INVALID_PARAMETER`.
- The rasterized files are removed with the request, or with the job.
- Inline PDF: an entry (or the `image` of `recognize_sheet`, one page only) may be a
  `data:application/pdf;base64,<...>` URL, or base64 data that decodes to bytes starting with `%PDF-`.
  The Rehearsal Studio page is sandboxed and can only send files this way. The decoded bytes pass
  through the same rasterizer, limits and cleanup as a path; the 50 MB limit applies to the decoded
  size (`FILE_TOO_LARGE`), invalid base64 is `INVALID_INPUT`, and the missing extra is
  `PDF_SUPPORT_MISSING`.
- `page_sources[].file` of an inline PDF is `"inline PDF"` when the request has one inline PDF and
  `"inline PDF 1"`, `"inline PDF 2"`, ... (request order) when it has several. The real file name is
  not sent, so the caller keeps it and matches by order.
- Limits: at most 50 pages (`INVALID_INPUT`), at most 50 MB (`FILE_TOO_LARGE`), and no page renders
  beyond 6000 px on its long side (the scale drops for oversized pages). Rasterizing is serialized
  because pdfium is not thread-safe.
- Without the extra, a PDF input answers `PDF_SUPPORT_MISSING` with a hint naming the extra, and
  `pdf` is absent from `input_formats`. Image recognition is unaffected.
- An encrypted, damaged or empty PDF answers `UNSUPPORTED_FORMAT`.
- `health_check` has a "PDF pages (optional)" row: `ok` with the pypdfium2 version, else `warn`.
- `health_check` adds a "UI pages" row (`warn`, hint naming the pages and a copyable `cd ui && npm ci && npm run build && npm run copy-assets`) while any of the server's pages is not packaged (a source or git install, or a wheel built without the copy step), so the report is `degraded`; with every page packaged there is no such row. The server also logs one warning at startup naming the missing pages (`UiRegistry.missing()`, `pages_check()`, `add_pages_check()`, `log_missing()` in the core `ui` module).

### FR-5 — Input validation

The server MUST reject input that fails the following checks and return a descriptive error:

| Check | Condition | Code |
|-------|-----------|------|
| Read roots | After resolving `~`, relative paths (against the output root), `..` and symlinks, the path lies inside the output root, the client's MCP roots or a folder in `SHEET_MUSIC_INPUT_ROOTS` | `INVALID_PARAMETER` |
| File existence | File path must point to an existing regular file (a folder is not one) | `FILE_NOT_FOUND` |
| File format | File extension must be PNG or JPEG (or PDF with the `pdf` extra, FR-3a), and the image content PNG or JPEG (a GIF renamed `.png` is refused) | `UNSUPPORTED_FORMAT` |
| File size | At most 50 MB | `FILE_TOO_LARGE` |
| Base64 validity | Base64 string must decode without error | `INVALID_INPUT` |
| Image readability | Pillow must be able to open the image | `INVALID_INPUT` |

The checks run on every path and every decoded inline image of `recognize_sheet`,
`recognize_sheet_to_file`, `recognize_sheets` and `start_recognition`, before any engine starts
(remediation OMR-11). Messages name no path.

The read-root check comes first and applies to every caller path, including each path of a
multi-page request and a PDF before it is rasterized (owner decision 2026-12-21, W2-3). It is the
core `paths.confine_input_path`, the same rule and code as for score paths (`docs/conventions.md`,
Read policy). With no `SHEET_MUSIC_INPUT_ROOTS` and no client roots, only the output root is
readable. A path outside every root is refused before any page is decoded, rasterized or recognized
and before a job starts, with `"<param> must be inside one of the allowed folders"` (`image`,
`input_path` or `images[<index>]`) and a `hint` that lists the allowed folders and names
`SHEET_MUSIC_INPUT_ROOTS`. The error is the same whether or not the path exists, and it never
echoes the path. A symlink inside a root that points outside is refused. Inline data is not a path
and is not affected.

Each caller path MUST be read once, through the core `paths.open_confined_input()`: the file is
opened without following a symlink swapped in after the check (refused with the same
`INVALID_PARAMETER`), and its bytes are copied from the open file into a private temporary folder,
with `MAX_IMAGE_SIZE` enforced while copying. The engines and the PDF rasterizer read only that
copy, which is removed like a decoded inline input. Error codes are unchanged: a missing file is
`FILE_NOT_FOUND` ("Image file not found"), a wrong suffix `UNSUPPORTED_FORMAT`, an oversized image
or PDF `FILE_TOO_LARGE`; for a multi-page request they stay the failing page's error.
`page_sources` and `metadata.source` name the caller's file, not the copy.

A process that is stopped or killed mid-call cannot remove its private folders, so at startup the
server MUST remove abandoned ones from the temporary folder: only direct children named with one of
its own prefixes (`omr-src-`, `omr-pdf-`, `omr-pdf-src-`, `omr-engine-`) that are real directories
(not symlinks) owned by the current user with no group or other permissions, older than 24 hours,
and not tagged with the process id of a server that is still running. Startup never fails because
of the sweep, and it does nothing on platforms where removal could follow a symlink.

Raw standard base64 is accepted regardless of length or path-separator characters, including
unpadded standard base64, when it decodes to the bytes of an image (or PDF) file; many paths are
valid base64 too, so other text is taken as a path (a missing one is `FILE_NOT_FOUND`). Explicit
`data:<media type>;base64,<payload>` values are always inline data.
Server-created decoded files are owned by the request or job and are deleted after presentation,
publication, cancellation or expiry. Caller-supplied paths are never deleted.

---

### FR-7 — Score references (UX Wave 2)

`recognize_sheet` and `recognize_sheets` MUST accept `return: "auto" | "path" | "inline"` (default
`auto`) and deliver the score through `sheet_music_mcp_core.references.deliver_score`
([conventions: Score References](../../docs/conventions.md#score-references)):

- `inline`: `musicxml` holds the text, byte-identical to the pre-Wave-2 result.
- `path`: the score is written to `<SHEET_MUSIC_OUTPUT_ROOT>/scores/recognized-<timestamp>.musicxml`;
  in the JSON `musicxml` is replaced by `musicxml_path` and a `score_summary` is added, and a
  `ResourceLink` to the file follows.
- `auto`: `inline` up to `SHEET_MUSIC_INLINE_MAX_BYTES` (default 8192 bytes of UTF-8), else `path`.

Error results (the engine returns error dicts) are returned inline unchanged in every mode. Because
both tools may write a file, they use the `WRITES_FILE_DOWNLOADS` annotation preset (plan decision
W2-5). The server takes no score input, so it has no `musicxml_path` parameters and no
`describe_score` tool.

### FR-8 — Rehearsal Studio page not served

The server MUST NOT serve or list the Rehearsal Studio page (`ui://omr/rehearsal-studio`),
even when a stale `rehearsal-studio.html` sits in its package assets (STU-1). The page needs
tools of several servers at once, so the local Studio host serves it
([design](../../ui/docs/rehearsal-studio-host-design.md)).

### FR-9 — Rehearsal Studio recognition jobs

The server MUST provide the backward-compatible job-control tools frozen by the Studio contract:

- `start_recognition(images, engine?)` returns an opaque `job_id` and `state="queued"`.
- `get_recognition_job(job_id)` returns one of `queued`, `running`, `succeeded`, `partial`,
  `failed` or `canceled`, with page progress and a terminal recognition summary.
- `cancel_recognition(job_id)` transitions an active job to `canceled`.

The job identity MUST outlive the MCP request for its bounded artifact lifetime and MUST be safe
to poll after a Studio page reload. Job records and artifact publication MUST be concurrency-safe:
canceling while a worker is finishing MUST prevent `get_recognized_score` and
`get_source_preview` from exposing a late result. Job dispatch MUST use a bounded engine queue:
oemer execution is serialized because its in-process module state is not thread-safe, while
Audiveris jobs may run within its bounded concurrency limit. Audiveris subprocess work MUST be
terminated on cancellation. In-process oemer work that cannot be interrupted MUST be rejected and
publication-blocked after it returns. Evicted queued work MUST never start.

`start_recognition` preserves page order and supports partial success: pages that fail are reported
with `PAGE_RECOGNITION_FAILED` warnings when at least one valid part remains. A batch with no
recognized parts fails. Preview artifacts and the recognized score become readable only after the
job reaches `succeeded` or `partial`. `partial` means at least one page failed; a job whose pages
were all recognized is `succeeded`, whatever its warnings (OMR-10).

Job lifetime (OMR-3, OMR-4, OMR-5):

- A queued or running job never expires and is never evicted. A finished job (`succeeded`,
  `partial`, `failed`, `canceled`) is kept for one hour after it finished.
- The table holds at most 16 jobs. A new job takes the place of the oldest finished one; when all
  16 are queued or running, `start_recognition` answers `PROCESSING_FAILED` with a hint to wait or
  cancel, and its decoded inputs are removed.
- A reported job's score and previews stay readable as long as the job: later recognitions do not
  push them out, and a preview whose artifact id the store dropped is stored again from its file.
  When the job goes, its score goes with it.

Published job metadata is an explicit allowlist of `engine`, `page_count`, `staves_detected`,
`measures`, `processing_time_ms` and `staff_systems_estimate`. Values with malformed types or
ranges are omitted. Engine metadata never includes `source`, local paths, or other unrecognized
keys for single-page or multi-page jobs.

## Non-Functional Requirements

### NFR-1 — Accuracy

The OMR engine MUST correctly recognize standard Western staff notation including: noteheads, stems, beams, rests, clefs, key signatures, time signatures, bar lines, and accidentals.

Accuracy on clean, printed scores (300+ DPI) MUST be sufficient for practical choir practice use. Handwritten scores and low-quality scans may produce degraded output; this is acceptable but SHOULD be documented.

This 300+ DPI floor is a hard requirement for `engine="audiveris"` specifically — it explicitly
rejects sheets whose staff-line spacing implies lower resolution rather than degrading gracefully
(surfaces as `PROCESSING_FAILED`, not a garbled result). The pixel-size pre-check (FR-6a)
catches clearly too-small images up front as `INVALID_INPUT` with a `hint`. `engine="oemer"` (default) is DPI-insensitive
in practice: it normalizes every input to a fixed internal pixel budget before recognition, so
source resolution below 300 DPI doesn't measurably change its output (confirmed empirically —
see docs/HANDOVER.md).

### NFR-2 — Offline operation

All processing MUST run locally. No network requests to external APIs or cloud services are permitted during recognition.

### NFR-3 — Model bootstrapping

On first run, the server MAY download model checkpoints (~100 MB for oemer; ~80 MB for Audiveris,
only on first use of `engine="audiveris"`). Subsequent runs MUST use the cached models/binaries.
Download MUST be automatic and require no manual intervention beyond internet access.

### NFR-4 — Output correctness

The returned MusicXML MAY not pass strict schema validation, but MUST be functionally correct and parseable by music21, MuseScore, and Finale.

### NFR-5 — Determinism tolerance

oemer output may vary slightly between runs on the same image. Callers MUST NOT assert byte-identical output across runs.

### NFR-6 — Transport

The server MUST communicate via MCP stdio transport. It MUST NOT require any network port or GUI.

---

## Interface Requirements

### IR-1 — MCP protocol

The server MUST implement the Model Context Protocol using `mcp.server.stdio.stdio_server()`. Tools MUST be registered with correct input schemas.

### IR-1a — Tool metadata and server instructions

Every tool sets a human-readable `title` and an annotation preset from `sheet-music-mcp-core`
(see [conventions: Tool Annotations and Titles](../../docs/conventions.md#tool-annotations-and-titles)).
The per-tool table of titles and presets is `tests/test_tool_metadata.py`. The server sends
`instructions` at initialize ([conventions: Server Instructions](../../docs/conventions.md#server-instructions)).

The recognize tools set `openWorldHint` because first use downloads the oemer models or the
Audiveris engine.

### IR-2 — Tool: `recognize_sheet`

```
Input:
  image   string  required  file path (inside the read roots, FR-5) or base64-encoded image data
  format  string  (optional) "path" or "base64" hint; auto-detected if omitted
  engine  string  (optional) "oemer" (default) or "audiveris" — see FR-6
  return  string  (optional) "auto" (default), "path" or "inline" — see FR-7

Output:
  musicxml       string  MusicXML document (inline results)
  musicxml_path  string  written MusicXML file, in place of musicxml (path results, FR-7)
  metadata     object
    source              string   original image path
    staves_detected     integer
    measures            integer
    processing_time_ms  integer
    engine              string   "oemer" | "audiveris"
  warnings     list[object]  always present, empty when none (FR-6b)
  score_summary  object  path results only: {title, parts: [{id, name, range}], measures, key,
                         time, tempo_bpm}; null if the score does not parse
```

Path results are followed by a `ResourceLink` to the written file.

### IR-3 — Tool: `recognize_sheet_to_file`

```
Input:
  input_path   string  required  path to input PNG/JPEG inside the read roots (FR-5)
  output_path  string  optional  new MusicXML file inside the output root (see below)
  engine       string  optional  "oemer" (default) or "audiveris" — see FR-6

Output:
  output_path    string  path of the file actually written
  metadata       object  same structure as recognize_sheet
  warnings       list[object]  as recognize_sheet
  score_summary  object  summary of the written file, as recognize_sheet; null if it cannot be
                         read or parsed
```

Without `output_path` the score goes to a new file
`<SHEET_MUSIC_OUTPUT_ROOT>/scores/<input stem>-<timestamp>.musicxml`, never next to the input image.
An explicit `output_path` (relative paths are taken against the output root) MUST be checked before
recognition starts: a path outside the output root, without a `.musicxml`, `.xml` or `.mxl` suffix,
that already exists (also as a symlink), or whose folder is missing or not writable fails with
`INVALID_PARAMETER` and a `hint`, without running the engine. The file is created exclusively
([conventions: Output files](../../docs/conventions.md#output-files)): an existing file is never
replaced and a symlink at the target is never followed; a target taken during recognition is
`INVALID_PARAMETER`.

An `.mxl` target receives a compressed MusicXML archive (a stored `mimetype` member first, then
`META-INF/container.xml` naming `score.musicxml`), so it loads like any other `.mxl` (OMR-8);
`.musicxml` and `.xml` targets receive the MusicXML text.

On success the JSON text block is followed by a `ResourceLink` to the written file (`file://` URI,
MIME type `application/vnd.recordare.musicxml+xml`), so clients can offer to open it
([conventions: Result Content](../../docs/conventions.md#result-content)). Error results carry no
extra blocks.

### IR-4 — Tool: `recognize_sheets`

```
Input:
  images       list[string]  required  ordered list of image paths (each inside the read roots, FR-5) or base64 images
  engine       string        optional  "oemer" (default) or "audiveris" — see FR-6
  return       string        optional  "auto" (default), "path" or "inline" — see FR-7

Output:
  musicxml     string  merged MusicXML document (inline results)
  musicxml_path, score_summary  path results, as recognize_sheet (FR-7)
  page_count   integer
  metadata     object
  warnings     list[object]  as recognize_sheet; LOW_RESOLUTION messages prefixed "Page N: " (FR-6a);
                             MEASURE_COUNT_MISMATCH items from the merge (FR-3)
```

An unknown `engine` is `INVALID_PARAMETER` (with `choices`) before any page runs. When a page
fails, the call fails with that page's own code (the first failing page's code when several fail:
`FILE_NOT_FOUND`, `UNSUPPORTED_FORMAT`, `FILE_TOO_LARGE`, `INVALID_INPUT` or `PROCESSING_FAILED`),
and the message names each failed page with a fixed reason and no path (OMR-7).

### IR-5 — Recognition job tools

`start_recognition` requires ordered `images` and accepts optional `engine`. It returns
`{job_id, state}`. `get_recognition_job` and `cancel_recognition` require only `job_id`. Status
results always carry `{job_id, state, progress, total, message}`; terminal results may additionally
carry `metadata`, `pages`, `page_sources` (PDF inputs only), `warnings`, `error` and `error_code`. All three tools reject extra inputs
through their JSON schemas.

`get_recognized_score` and `get_source_preview` accept the same opaque job identity from either the
legacy immediate recognition tools or the job-control tools. They return `PROCESSING_FAILED` for a
known job that is not publishable and `INVALID_PARAMETER` for an unknown or expired identity.

### IR-6 — Tool: `list_capabilities`

```
Output:
  server          string
  version         string
  input_formats   list[string]   ["png", "jpeg"], plus "pdf" when pypdfium2 imports
  output_formats  list[string]   ["musicxml"]
  tools           list[string]
  backend         string         "oemer" (primary/default engine)
  backend_version string
  engines         object         per-engine availability, keyed "oemer" | "audiveris":
                                    status  string  "ok" | "not_installed" (oemer: its real
                                                    import status, as health_check reports it)
                                    note    string  human-readable description
```

(Corrected 2026-08-16: this previously documented `engine`/`engine_version` fields that never
matched the actual implementation, which has always used `backend`/`backend_version` — unrelated
drift found while adding the `engines` field for FR-6.)

### IR-6 — Error response format

All error responses MUST follow this structure:

```json
{"error": "<human-readable message>", "error_code": "<CODE>"}
```

| Code | Condition |
|------|-----------|
| `FILE_NOT_FOUND` | Input file does not exist |
| `UNSUPPORTED_FORMAT` | File extension is not PNG/JPEG, or a PDF is encrypted, damaged or empty |
| `PDF_SUPPORT_MISSING` | A PDF was supplied but the `pdf` extra is not installed (hint names it) |
| `FILE_TOO_LARGE` | Image exceeds the maximum allowed size |
| `INVALID_INPUT` | Image cannot be decoded or opened |
| `INVALID_PARAMETER` | A tool argument is malformed (e.g. `images` is not a list), or an image or PDF path lies outside the read roots (FR-5, with a `hint`) |
| `PROCESSING_FAILED` | OMR engine error; also `start_recognition` while all 16 job slots are queued or running (with a `hint`) |

---

### IR-7 — MCP Apps: Recognition Review

`recognize_sheet` and `recognize_sheets` link `ui://omr/recognition-review` (`_meta.ui.resourceUri`)
when the HTML is packaged under `omr_mcp/ui/assets/`; without a UI build the tools carry no link and
the resource is not listed. `recognize_sheet_to_file` stays text-only.

- `content` is byte-identical to the pre-Apps output for every client (golden test
  `tests/test_content_golden.py`).
- `structuredContent` (declared as the tools' `output_schema`) never carries the MusicXML; the app
  fetches it with `get_recognized_score`.
  - Every client: `{metadata, pages: [{index, staves_detected, measures}]}`. `pages[].index` is
    1-based; `staves_detected` and `measures` are null when the engine gave no per-page detail.
  - Clients that advertise MCP Apps (`client_supports_ui(ctx)`) also get `job_id`,
    `pages[].has_preview` and `metadata.staff_systems_estimate` (staves in the largest system on the
    busiest input page image, `estimate_staves()`; absent when no image was readable). An SATB page
    counts 4 however many systems it holds; a melody page counts 1. It counts staves, not
    parts, so it hints at a flattened SATB score without proving it. A direct call without a
    context counts as a client without apps.
  - Only these clients cause work: preview JPEGs, the staff count and a job table entry are
    prepared for them alone.
- Errors keep the `{"error", "error_code"}` content, set `isError: true` and carry no
  `structuredContent`.
- App-only `get_recognized_score(job_id)` (visibility `["app"]`, `additionalProperties: false`)
  returns `{job_id, musicxml}`; its text is one short line.
- App-only `get_source_preview(job_id, page=1, offset=0, length<=1 MiB)` (same visibility rules)
  returns the shared `chunk_payload` shape plus `job_id` and `page`: a JPEG of at most 1600 px on its
  long side, base64 in `data_b64`. It takes no path.
- For both, an unknown or expired `job_id` returns `INVALID_PARAMETER`; so do a page outside the job
  and a page without a preview.
- The job table (`ReviewJobs`) keeps the score and the per-page artifact ids. Each input image is
  rewritten as a downscaled JPEG under `<SHEET_MUSIC_OUTPUT_ROOT>/previews/` and stored in the
  shared `FileArtifactStore`. Jobs of immediate recognitions and artifacts expire after an hour;
  the table holds at most 16 such jobs (each a whole score); Studio jobs are kept as long as the
  job itself (FR-9); all are lost on restart. Preview files stay until the core retention sweep. A page whose image cannot be read still
  recognises, with `has_preview: false`.

The page (`ui/apps/recognition-review/`, T2.3) reads only this contract:

- The issue list is `warnings[]` and nothing else (errors first, then warnings, then notes), each
  with its severity in words, its bar and part; selecting one scrolls the score to that bar. A result
  with no warnings shows no issues.
- `metadata.staff_systems_estimate` greater than `metadata.staves_detected` shows advice built from
  those two numbers (and, for oemer, a pointer to the Audiveris engine); nothing is assumed beyond them.
- The engine switch calls `recognize_sheet` (or `recognize_sheets` for an `images` request) again with
  the original tool input and the other `engine`, and shows the new result.
- Accept sends one fixed `ui/message` (no score, path or warning text) and a `ui/update-model-context`
  with counts only.
- A multi-page result offers every source page in a Page select; the photo follows the choice
  (`get_source_preview` with that page) and the score pane draws every score page (APP-12).

## Constraints

- Language: Python 3.11+
- Package manager: uv
- OMR engines: oemer (default, in-process) and Audiveris (opt-in via `engine="audiveris"`,
  implemented 2026-08-16 — see FR-6). oemer flattens multi-staff scores into one part; Audiveris
  correctly separates them but requires 300+ DPI input and runs as a subprocess.
- Audiveris is invoked via subprocess (a self-contained JVM bundle, downloaded lazily on first
  use — see docs/HANDOVER.md); oemer remains in-process. Not a blanket "no subprocess" rule.
- No shared state between tool calls; each call is independent

---

## Testing Requirements

### TR-1 — Unit tests

Unit tests MUST cover:

- Input validation (invalid path, bad format, bad base64, missing required fields)
- Error response format and error codes
- `list_capabilities` response schema
- MusicXML string return path vs file write path
- `return` modes of the producers and `score_summary` (`tests/test_score_references.py`)

Unit tests MUST mock the oemer engine and MUST NOT perform real OMR.

### TR-2 — Integration tests

Integration tests MUST:

- Be marked `@pytest.mark.integration`
- Be skipped by default (`pytest tests/ -v` skips them)
- Run a real oemer recognition on at least one fixture PNG from `test_samples/pdmx_satb_samples/png/`
- Assert that the returned MusicXML contains `<score-partwise>`
- Assert that music21 can parse the returned MusicXML without error

Integration tests MAY be slow (up to 10 minutes per page on CPU). This is acceptable.

### TR-3 — Test fixtures

Test fixtures MUST be committed to the repository. The primary fixture source is `test_samples/pdmx_satb_samples/` (SATB a cappella scores from the PDMX dataset).
