# MCP Server Conventions

**last changed:** 2026-12-21 · **source:** https://github.com/raulkivi/sheet-music-mcp

Shared standards for all MCP servers in this project. Every server must follow these conventions
so they compose cleanly in Phase 2 and are consistent for contributors.

---

## Directory Structure

Each MCP server lives in its own top-level directory and is independently deployable.

```
<name>-mcp/
├── pyproject.toml              # Package config and dependencies
├── README.md                   # Installation, usage, tool reference
├── .python-version             # Pins Python version (3.11)
├── src/
│   └── <name>_mcp/
│       ├── __init__.py
│       ├── server.py           # MCP server entry point, tool registration
│       ├── engine.py           # Core business logic (no MCP dependency)
│       └── utils.py            # Validation, format helpers, shared utilities
├── tests/
│   ├── __init__.py
│   ├── test_server.py          # Tool schema and MCP protocol tests
│   ├── test_engine.py          # Unit tests for engine.py (mocked I/O)
│   ├── test_utils.py           # Unit tests for utils.py
│   └── fixtures/               # Static test data (images, XML files, audio)
│       └── README.md           # Documents what fixtures are available and why
├── test_samples/               # Larger real-world samples (not committed if >10MB)
├── docs/
│   ├── HANDOVER.md             # Status, remaining work, definition of done (local, gitignored)
│   ├── PLAN.md                 # Architecture decisions and rationale (local, gitignored)
│   ├── requirements.md         # Functional and non-functional requirements
│   └── architecture.md         # Component diagram and data-flow
└── examples/
    └── claude_desktop_config.json  # Ready-to-use Claude Desktop config snippet
```

### Naming

- Directory: `<name>-mcp/` (kebab-case)
- Python package: `<name>_mcp` (snake_case)
- Entry point command: `<name>-mcp` (matches directory name)

---

## pyproject.toml Template

```toml
[project]
name = "<name>-mcp"
version = "0.1.0"
description = "<One sentence description>"
requires-python = ">=3.11"
dependencies = [
    "sheet-music-mcp-core>=0.3.11,<0.4.0",
    "mcp>=2.3.0,<3.0.0",
    # add server-specific dependencies here
]

[project.optional-dependencies]
dev = [
    "pytest>=8.4.0",
    "pytest-asyncio>=0.23.0",
]

[project.scripts]
<name>-mcp = "<name>_mcp.server:main"

[build-system]
requires = ["hatchling"]
build-backend = "hatchling.build"

[tool.pytest.ini_options]
asyncio_mode = "auto"
```

---

## Required Tool: `list_capabilities`

Every MCP server must expose a `list_capabilities` tool. This is the discovery contract between
servers and the orchestration layer (Phase 2 web app).

**Returns:**
```json
{
  "server": "<name>-mcp",
  "version": "0.1.0",
  "input_formats": ["<format>", ...],
  "output_formats": ["<format>", ...],
  "tools": ["tool_name_1", "tool_name_2", "list_capabilities"],
  "backend": "<library or engine name>",
  "backend_version": "<version string>"
}
```

---

## Health Reports

Every `health_check` tool returns the core's standard report as `structuredContent`, for the shared
Setup Doctor app ([proposal §5.7](research/mcp-apps-ux-proposal.md#57-all-servers-setup-doctor)).
Its text `content` stays as it is.

When a server's `ui://` pages are not packaged, `ui_registry.add_pages_check(report)` adds a `UI pages` row (`warn`, with the build command as `fix_snippet`) and `ui_registry.log_missing(logger)` logs one startup warning, so a source install does not silently lose its UI links (UIP-9).

```json
{
  "status": "ready | degraded | not_ready",
  "checks": [{"name": "Soundfont", "status": "ok | warn | fail", "version": "…", "hint": "…", "fix_snippet": "…", "doc_url": "…"}]
}
```

Wiring: build `[HealthCheck(...)]` with MCP-free code (engine or presenter), return
`health_report(checks)`, declare `output_schema=HEALTH_OUTPUT_SCHEMA`, register
`setup_doctor_resource("<uri name>")` in the server's `UiRegistry` and link the tool with
`meta=ui_registry.meta_for(SETUP_DOCTOR)`. Unset fields are omitted, never `null`.

**Where the page is served from.** One page, `ui/apps/setup-doctor/`, built to `setup-doctor.html` and copied by
`npm run copy-assets` into each server's own package (`<server>/src/<pkg>/ui/assets/`, listed in `ui/apps.config.mjs`).
Each server serves it through its `PackageAssetSource`, not from core: core stays free of built artifacts and of any
knowledge of the other servers, a server wheel is self-contained, and each page shows only its own server's report
(it reads the `health_check` result the host delivers and calls the same server's `health_check` on *Check again*;
it never names or calls another server). Without the built file the registry hides the resource and the tool link, and
`health_check` stays a text and `structuredContent` tool.

Mapping rules:

- **One check per thing a user installs or configures**: a package, a system library, a file or
  environment variable, a smoke test. `name` is what the user recognises, not an internal key.
- **`status`**: `fail` when the main tools cannot work without it; `warn` when an optional feature is
  off or the first use will be slow but the main tools work; `ok` when it works, or is optional and
  in its expected default state.
- **`version`**: the dependency's version when known; sentinels ("unknown", "unavailable") become unset.
- **`hint`**: one sentence for `warn`/`fail`: what is wrong and what stops working, with the old
  error text. On `ok` only when the user must know something (a download on first use).
- **`fix_snippet`**: only text to paste verbatim, a shell command or a client-config fragment.
- **`doc_url`**: on `warn`/`fail`, `https://github.com/raulkivi/sheet-music-mcp/blob/main/<dir>/TROUBLESHOOTING.md`.
- **Overall status** is derived, never set: any `fail` is `not_ready`, else any `warn` is
  `degraded`, else `ready`.

Per server (source → checks, in this order; "omit" means the row is left out):

| Server (URI name) | Source field | Check `name` | `ok` when | otherwise | `hint` (not ok) | `fix_snippet` |
|---|---|---|---|---|---|---|
| omr (`omr`) | `omr_engine.health_check()["checks"]["oemer"]` | `oemer` | `status == "ok"`; `version` | `fail` | `oemer is not installed: {error}` | `uv sync` |
| | `…["model_cache"]` | `oemer model cache` | `status == "ok"` | `warn` | `note` | – |
| | `…["audiveris"]` | `Audiveris (optional)` | `status` `ok` (with `version`) or `not_installed` (`hint` = `note`) | – | – | – |
| render (`render`) | `engine.get_health_status()["backend"]` | `Rendering backend` | not None; `version` = `importlib.metadata.version("verovio")` if `"verovio"` | `fail` | `No rendering backend found; render_to_pdf and render_to_image fail.` | `uv add verovio cairosvg` |
| | `["cairosvg_available"]`, only if `verovio_available` | `cairosvg` | true | `warn` | `PNG and PDF output via Verovio will fail; SVG still works.` | `sudo apt install libcairo2` |
| synth (`synth`) | `SYNTH_SOUNDFONT_PATH` (probes now inline in `server.py`; move them to an MCP-free function, text unchanged) | `Soundfont` | set and the file exists | `fail` | unset: `SYNTH_SOUNDFONT_PATH is not set; download an SF2 soundfont such as TimGM6mb.sf2 (https://sourceforge.net/projects/timidity/files/).` Missing file: `No soundfont file at {path!r}.` | `"env": {"SYNTH_SOUNDFONT_PATH": "/path/to/TimGM6mb.sf2"}` |
| | `import fluidsynth` | `FluidSynth` | imports; `version` = `importlib.metadata.version("pyfluidsynth")` | `fail` (`ImportError`/`OSError`) | `FluidSynth could not be loaded: {e}` | `sudo apt install libfluidsynth-dev` |
| | `import music21` | `music21` | imports; `music21.__version__` | `fail` | `music21 is not installed: {e}` | `uv sync` |
| abc (`abc`) | `engine.health_check()["checks"]["music21"]` | `music21` | `ok`; `version` | `fail` | `music21 is not installed: {error}` | `uv sync` |
| | `…["round_trip"]` (omit if absent) | `ABC round trip` | `ok` | `fail` | `MusicXML → ABC → MusicXML smoke test failed: {error}` | – |
| comparer (`comparer`) | `engine.health_check()["checks"]["music21"]` | `music21` | `ok`; `version` | `fail` | `music21 is not installed: {error}` | `uv sync` |
| | `…["self_compare"]` (omit if absent) | `Self-comparison` | `ok` | `fail` | `Comparing a score with itself failed: {error}` | – |
| pitch (`pitch`) | `engine.health_check()["offline_analysis"]` | `librosa (offline analysis)` | `available`; `librosa_version` | `fail` | `librosa is not installed; analyze_recording fails.` | `uv sync` |
| | `["realtime_monitoring"]` | `Server microphone (PortAudio)` | `available`; `sounddevice_version` | `warn` | `{sounddevice is not installed \| libportaudio2 is missing}; start_monitoring with the server microphone fails. The Practice Coach can still use the browser microphone.` | `uv sync` if not `sounddevice_available`, else `sudo apt install libportaudio2` |
| | `["realtime_monitoring"]["microphone_detected"]`, only if `available` | `Microphone` | true | `warn` | `No input device found on the server; use the browser microphone instead.` | – |

Overall status changes against today's output: omr with `oemer` missing, abc and comparer
`degraded` become `not_ready` (nothing works); render with Verovio but no cairosvg, and pitch
with PortAudio but no input device, become `degraded` (they used to say `ok`).

---

## Error Response Format

All tools must return errors in this consistent structure (never raise unhandled exceptions to the
MCP client):

```json
{
  "error": "Human-readable description of what went wrong",
  "error_code": "SCREAMING_SNAKE_CASE_CODE"
}
```

### Standard error codes

| Code | When to use |
|------|-------------|
| `FILE_NOT_FOUND` | Input file path does not exist |
| `UNSUPPORTED_FORMAT` | File extension or MIME type not supported |
| `FILE_TOO_LARGE` | Input exceeds size limit |
| `INVALID_INPUT` | Input is present but malformed (bad XML, corrupt image, etc.) |
| `PROCESSING_FAILED` | Backend engine error during processing |
| `INVALID_PARAMETER` | A tool parameter value is out of range or logically invalid |
| `SESSION_NOT_FOUND` | Referenced session ID does not exist (for stateful tools) |
| `RESOURCE_NOT_FOUND` | `resources/read` for a URI the server does not offer (sent as JSON-RPC `-32602`, envelope in `data`) |
| `UI_ASSET_MISSING` | A registered MCP Apps UI whose HTML was not built or packaged; the message says to run `npm run build` in `ui/` (sent as JSON-RPC `-32603`, envelope in `data`) |

### Optional fields: `hint` and `choices`

An error may add two optional fields, so the model can recover in one step without a lookup call:

| Field | Type | When to use |
|-------|------|-------------|
| `hint` | string | The fix, written as an instruction: "Re-run with engine='audiveris'", "Scan at 300+ DPI". |
| `choices` | list of strings | The valid values when a parameter did not match: part names, engines. |

```json
{
  "error": "Part 'Sopran' not found",
  "error_code": "INVALID_PARAMETER",
  "hint": "Pass one of the listed part names or IDs",
  "choices": ["Soprano (P1)", "Alto (P2)", "Tenor (P3)", "Bass (P4)"]
}
```

Build errors with `sheet_music_mcp_core.errors.error_payload()` or
`sheet_music_mcp_core.content.error_content()` (see [Shared core library](#shared-core-library)),
never by hand.

Never put the raw text of a caught exception into an error message (`f"Failed to parse: {e}"`,
`str(e)`): library errors name files on the server. Use
`errors.public_message(e, "Failed to parse MusicXML", logger=logger)`, which logs the full detail
with its traceback and returns `"<prefix>: <detail>"` with every absolute, home or Windows path and
`file://` URI replaced by `<path>`. The error code stays the caller's choice. `make_handlers` does
the same for exceptions a tool did not handle.

---

## Warnings

Success results of a tool that defines `warnings` report non-fatal quality problems as structured
items, so a client (or the Recognition Review UI) can act on them without parsing prose.

- Field: `warnings`, an array on the success result.
- Always present on tools that define it; an empty array when there is nothing to report.
- Appears in the JSON text of `content[0]` and, when the tool returns `structuredContent`, in
  `structuredContent.warnings` (same items).
- Additive: clients that ignore it keep working. Errors still use the [error envelope](#error-response-format).

| Field | Type | Notes |
|-------|------|-------|
| `code` | string | `SCREAMING_SNAKE_CASE`, from the list below |
| `severity` | `"info"` \| `"warning"` \| `"error"` | See the severity rule |
| `message` | string | Plain text. Never interpolate free text from score metadata (titles, lyrics, part names) as instructions |
| `measure` | integer, optional | Printed bar number |
| `part` | string, optional | Part ID (`P1`), see [Part Selection](#part-selection) |

```json
{"code": "EMPTY_MEASURE", "severity": "warning", "message": "Measure 12 has no notes or rests", "measure": 12, "part": "P2"}
```

### Severity

- `error`: the result is unusable for its purpose.
- `warning`: check the result before use.
- `info`: for awareness.

### Warning codes

| Code | When to use |
|------|-------------|
| `PARTS_FEWER_THAN_STAVES` | Fewer parts recognized than staves per system on the page (voices may be merged); severity `info` |
| `EMPTY_MEASURE` | A measure holds no notes or rests |
| `MEASURE_COUNT_MISMATCH` | Parts differ in measure count |
| `LOW_NOTE_DENSITY` | Far fewer notes than the source suggests |
| `DYNAMICS_DROPPED` | Dynamics in the source are missing from the result |
| `ARTICULATION_DROPPED` | Articulations in the source are missing from the result |
| `LOW_RESOLUTION` | Source image resolution too low for reliable recognition |
| `LYRICS_DROPPED` | Lyrics in the source are missing from the result |
| `MEASURE_DURATION_MISMATCH` | A replaced measure's length differs from the measure it replaces |

Add a code to this table in the same change that first emits it.

---

## Part Selection

Every parameter that names a voice part uses the shared resolver in `sheet_music_mcp_core.parts`.

**Part IDs.** A part's ID is its MusicXML `<score-part id>` (`P1`, `P2`, …), never music21's
`part.id`. music21 replaces `part.id` with the part name, repeats it for same-named parts, and
gives unnamed parts a new integer on every parse. Build the part list with
`music21_part_infos(score.parts)` and select parts **by position** against that list. Staves of one
multi-staff part (a piano) keep music21's staff IDs (`P3-Staff1`, `P3-Staff2`) and carry the part's
score-part ID as `PartInfo.score_part` (`P3`), so the ID and name `describe_score` reports for the
part (`P3`, `Piano`) select every staff of it. Report the same IDs from tools that list parts
(`get_parts`).

A requested string is matched in tiers, and the first tier that matches wins:

1. **Exact part ID**, case-sensitive (`P2`), else the exact score-part ID of a multi-staff part
   (`P3` selects `P3-Staff1` and `P3-Staff2`).
2. **Part name, abbreviation or ID** after normalising: casefold, strip punctuation, collapse
   spaces, and turn Roman numerals `I`/`II`/`III`/`IV` into `1`/`2`/`3`/`4`. So `"alto ii"`
   matches `Alto 2`, `"q"` matches a part abbreviated `Q.` and `"p2"` matches `P2`.
3. **Voice role**, from the alias table below. A role matches every part whose normalised name is
   one of the role's aliases, optionally followed by a divisi number.

| Role | Aliases (normalised) |
|------|----------------------|
| soprano | `s`, `sop`, `soprano`, `soprani`, `sopran`, `cantus`, `canto`, `tr`, `treble`, `trebles` |
| mezzo-soprano | `ms`, `mez`, `mezzo`, `mezzo soprano`, `mezzosoprano` |
| alto | `a`, `alt`, `alto`, `alti`, `contralto`, `altus` |
| countertenor | `ct`, `countertenor`, `counter tenor`, `countertenors`, `contratenor`, `contra tenor` |
| tenor | `t`, `ten`, `tenor`, `tenori` |
| baritone | `bar`, `bari`, `bariton`, `baritone`, `baritono` |
| bass | `b`, `bas`, `bass`, `bassi`, `basso`, `bassus` |

- Mezzo-soprano, countertenor and baritone are roles of their own: `"Alto"` never selects a mezzo
  or countertenor part, and `"Bass"` never selects a baritone part. Treble is a soprano alias.
- A divisi request (`A1`, `Alto 1`, `Alt I`) matches only that division. A role without a
  number (`Alto`) matches every division (`Alto 1`, `Alto 2`).
- Tools that take several parts call `resolve_parts` and get the IDs in request order, without
  duplicates. Tools that take one part call `resolve_part`, which rejects a request matching
  more than one part, or `resolve_one_part`, which returns every staff of the one part matched
  (a piano's two staves) and rejects a request matching more than one part.
- No match, or an ambiguous single-part match, returns `INVALID_PARAMETER` with `choices` listing
  `"<name> (<id>)"` for the candidate parts.

### Parameter names

| Meaning | Name | Type |
|---------|------|------|
| One part | `part` | string |
| Several parts | `parts` | array of strings |

Describe them in tool schemas as "part ID, name or voice (e.g. 'P1', 'Soprano', 'S')".

---

## Deprecated Parameter Names

When a parameter is renamed, the old name stays as an alias for **one minor release** and is then
removed. Use `sheet_music_mcp_core.params.aliased`:

- List both names in the schema. Start the old name's description with
  "(Deprecated: use `<new>`)". If the parameter is required, use
  `anyOf: [{"required": ["<new>"]}, {"required": ["<old>"]}]`.
- If only the old name is passed, accept it and log one deprecation warning per process.
- If neither is passed, `make_handlers` reports "one of these parameters is required: '<new>',
  '<old>'" and never echoes the arguments (which would put a whole score into the model's context).
- If both are passed with equal values, accept. If they differ, return `INVALID_PARAMETER`.
- Note the removal in the changelog of the release that removes it.

---

## Tool Annotations and Titles

Every tool sets a human-readable `title` and `annotations` from one of the presets in
`sheet_music_mcp_core.annotations`. Hosts use these to auto-approve read-only tools and to
label tools in their UI. They are hints, not security: path confinement and the no-overwrite
rule still apply.

| Preset | `readOnlyHint` | `destructiveHint` | `idempotentHint` | `openWorldHint` | Use for |
|--------|----------------|-------------------|------------------|-----------------|---------|
| `READ_ONLY` | true | – | – | false | Queries, conversions returned as text, comparisons, `list_capabilities`, `health_check` |
| `READ_ONLY_DOWNLOADS` | true | – | – | true | Read-only tools that may download models or engines on first use |
| `WRITES_FILE` | false | false | false | false | Tools that write an output file (they never overwrite) |
| `WRITES_FILE_DOWNLOADS` | false | false | false | true | The same, with a first-use download |
| `SESSION_STATE` | false | false | false | false | Tools that create, change or end server-side sessions, or open a device |

A tool that opens the microphone or another device is never `READ_ONLY`, so hosts still ask
before using it.

---

## Result Content

- `content[0]` is the JSON text response described in each server's requirements. Never change or
  reorder it. Extra blocks are only appended after it.
- A tool that writes a file appends a `ResourceLink` with a `file://` URI and the file's MIME type,
  using `sheet_music_mcp_core.content.file_link`.
- A tool that writes a PNG appends an `ImageContent` block when the file is at most 1 MB, using
  `sheet_music_mcp_core.content.png_block`. SVG gets no image block.
- A tool that writes a short WAV clip appends an `AudioContent` block (`audio/wav`) when the file
  is at most 200 KB, using `sheet_music_mcp_core.content.audio_block`. Full practice tracks are
  only linked.

---

## Server Instructions

Each server passes `instructions` to `Server(...)`: 3–6 lines the client gives the model at
initialize. Use them for routing knowledge the model would otherwise learn only by failing. For
example: which engine suits choir scores, the call order of a stateful flow, and accepted part
formats. Keep `list_capabilities` as the machine-readable discovery contract.

---

## Score References

Scores can be passed by **file path** instead of inline text, so the model never copies a whole
MusicXML document between tools ([wave 2 plan](research/ux-wave2-plan.md)).

### Inputs

- Every inline score parameter has a path sibling: `musicxml` / `musicxml_path`, and in
  comparer-mcp `reference_xml` / `reference_path` and `target_xml` / `target_path`.
- Exactly one of each pair is required: `{"oneOf": [{"required": ["musicxml"]}, {"required": ["musicxml_path"]}]}`.
  A tool with two pairs combines them with `allOf`. Build both with
  `sheet_music_mcp_core.references.score_input_properties()` and `exactly_one()`.
- Paths may end in `.musicxml`, `.xml` or `.mxl` (compressed). Load them with
  `references.load_score()`; never open a score path yourself.
- Inline text gets the same checks as a file: `SHEET_MUSIC_MAX_SCORE_BYTES` counted in UTF-8 bytes
  (`FILE_TOO_LARGE`) and the defusedxml parse (`INVALID_INPUT`, entity declarations refused).
  `load_score()` applies them; a tool that takes inline MusicXML without `load_score()` calls
  `scores.check_score_text()`. Never parse untrusted MusicXML with `xml.etree` or `lxml` directly.
- Both return the text without a byte-order mark or whitespace before the first tag, and with an
  XML declaration that names another encoding (ISO-8859-1, UTF-16) rewritten to `UTF-8`, the
  encoding the text is written in from then on; the same for inline text and files. Pass on the
  text they return, not the argument.

### Read policy

A path is read only if, after resolving `~`, relative paths (against the output root) and symlinks,
it lies inside one of the **read roots**:

1. the output root, `SHEET_MUSIC_OUTPUT_ROOT`; when unset, a per-user data folder
   (`paths.default_output_root()`): `$XDG_DATA_HOME/sheet-music-mcp` or
   `~/.local/share/sheet-music-mcp` on Linux, `~/Library/Application Support/sheet-music-mcp` on
   macOS, `%LOCALAPPDATA%\sheet-music-mcp` on Windows. Never the working directory: a server
   started in `/` would otherwise read every score on the disk. To read scores from another
   folder, add it to `SHEET_MUSIC_INPUT_ROOTS` or set `SHEET_MUSIC_OUTPUT_ROOT`;
2. the client's MCP roots (`roots/list`, when the client declares the capability);
3. the folders in `SHEET_MUSIC_INPUT_ROOTS` (separated by `:` on Linux and macOS, `;` on Windows).

| Check, in order | Error code |
|---|---|
| Outside every read root | `INVALID_PARAMETER`, with a `hint` naming the roots and `SHEET_MUSIC_INPUT_ROOTS` |
| Suffix not allowed | `INVALID_PARAMETER` |
| Missing or not a file | `FILE_NOT_FOUND` |
| Larger than `SHEET_MUSIC_MAX_SCORE_BYTES` (default 16 MiB), or an `.mxl` member that would decompress beyond it | `FILE_TOO_LARGE` |
| Not well-formed XML, not MusicXML (including a root element in an XML namespace), a bad `.mxl`, or a declared encoding other than UTF-8/16/32, ASCII, ISO-8859-x or windows-125x | `INVALID_INPUT` |

The root check comes first, so a path outside the roots never reveals whether it exists. Error
messages give a line and column at most and **never echo file contents**, so a misdirected read
cannot leak another file into the conversation.

Every file read by path is opened once, and everything is read from that open file. Score paths
go through `paths.open_confined_read()` (`load_score()` calls it): the checks above, in the same
order and with the same codes and messages, then the open below; the size is taken from the open
file and enforced again while reading, so a file that grows after the open is `FILE_TOO_LARGE`
without being read past the limit. The size, encoding and parse checks and `.mxl` unpacking read
that one file (`read_score_file()` takes it open). Other inputs read by path use the same read
roots and are opened once through `paths.open_confined_input()`, then get their own type and size
checks: omr-mcp's image and PDF paths and pitch-mcp's `audio_path` do. The open runs
`confine_input_path()` (the root check alone) and opens the resolved file read-only without
following a symlink (`O_NOFOLLOW`, walking from the root one folder at a time where the platform
allows), then requires a regular file that is still the one the path names (device and inode) and
still resolves inside the roots. A symlink swapped in after the check, or any mismatch, is the same
`INVALID_PARAMETER` as an outside path. For other inputs a missing or unreadable file is
`FILE_NOT_FOUND` without the path; for scores it keeps the score messages above. Read the input
through the returned file only: never reopen its name. An engine that needs a path gets a private
copy made from that file (omr-mcp). On Windows (no `O_NOFOLLOW`) the last component is checked with
`lstat` before the open and the identity after it, which leaves a short window for a swap that is
undone in between. The read roots themselves are trusted: whoever can replace a root, or a folder
above it, is not stopped. A hard link placed inside an allowed folder to a file outside it is
accepted, because it is a regular file inside the roots; making one needs write access to an
allowed folder, and this is a known limit.

### Outputs

Tools that produce a score take `return: "auto" | "path" | "inline"` (default `auto`):

- `inline`: the score text in `content[0]`, as before.
- `path`: the score is written to `<output root>/scores/<stem>-<timestamp>.musicxml`. In
  `content[0]` the text field (e.g. `musicxml`) is replaced by `<field>_path` plus a
  `score_summary`, and a `ResourceLink` to the file is appended.
- `auto`: `inline` up to `SHEET_MUSIC_INLINE_MAX_BYTES` (default 8192 bytes of UTF-8), otherwise
  `path`. If the file cannot be written (read-only output root, full disk), the score is returned
  `inline` instead, so the computed result is not lost.

In `path` mode a failed write is `PROCESSING_FAILED`, with a `hint` to set a writable
`SHEET_MUSIC_OUTPUT_ROOT` or call again with `return: "inline"`.

### Output files

`confine_output_path()` checks that an `output_path` is free when the call starts (a path it
cannot resolve or check, such as `~nosuchuser/x.pdf`, a name too long for the file system or one
with a NUL byte, is `INVALID_PARAMETER` "output_path is not a usable path"); that is not
enough, because another call (or a planted symlink) can take the name before the file is written.
Create every output file exclusively:

- Default names come only from `paths.new_output_path(stem, suffix, subdir=...)`: unique even for
  two calls in the same instant, never an existing file.
- Published files keep mode 0600: only the account that runs the server can read them. Another
  local account or a tool running under one needs a copy or a changed mode.
- Folders are private too. `new_output_path` creates every missing level (the output root
  included) with mode 0700, one level at a time, and makes every existing level below the root
  0700 (a store folder such as `scores/` left at 0777 is fixed on the next delivery); a level owned
  by another user raises `PermissionError`. An existing output root keeps its mode, since it may be
  a folder the user chose. `OutputCommitter` creates missing folders of a caller-chosen
  `output_path` the same way (`paths.make_private_folders()`) and leaves existing ones alone.
- Write through `output_commit.OutputCommitter().commit(target, write)`: `write(temporary)` fills
  a temporary file (mode 0600, same folder and suffix as the target), which is then published with
  a hard link that fails if the name exists and never follows a symlink there; where hard links are
  unsupported it falls back to an `O_CREAT | O_EXCL | O_NOFOLLOW` copy. A taken name is
  `INVALID_PARAMETER` (`output_path already exists`), a folder that cannot be written
  `PROCESSING_FAILED` with a hint. The temporary file is removed on success and on every failure.
  `commit_bytes(target, data)` publishes bytes.
- Never write an `output_path` with replace semantics (`open(path, "w")`, `os.replace`).

Use `references.deliver_score()`. Because these tools may write a file, they use the
`WRITES_FILE` or `WRITES_FILE_DOWNLOADS` annotation preset.

`score_summary` is `{title, parts: [{id, name, range}], measures, key, time, tempo_bpm}`.

### `describe_score`

Every server that takes a score exposes the shared `describe_score` tool
(`references.DESCRIBE_SCORE_TOOL`). It returns title, composer, key, time, tempo, parts (ID, name,
abbreviation, clef, range), measures, lyrics presence and duration as small JSON, parsed with the
standard library (`defusedxml`), not music21. Part IDs are the MusicXML `score-part` IDs, the same
ones the part selector accepts.

---

## Measure Ranges

Tools that play, show, export or practise part of a score take `measures: [start, end]`
([wave 3 plan](research/ux-wave3-plan.md)).

- **Printed numbers, inclusive.** `[17, 24]` means the bars numbered 17 to 24 on the page. A pickup
  bar is 0 (a first measure marked `implicit="yes"` is always 0). A suffixed number (`"12a"`)
  belongs to its integer (12); a number with no leading integer takes the previous bar's number.
- **Written order.** Repeats are not expanded and voltas are not skipped.
- **Cut, don't filter.** Use `sheet_music_mcp_core.measures.select_measures(text, measures)` on the
  MusicXML text before the engine parses it. The cut score keeps the key, time, clef, divisions,
  transposition and tempo in force at `start`, so the engine needs no range logic of its own. The
  tempo is the score's, whichever part wrote the change (each part that had a tempo before `start`
  carries it).
- **Schema.** Add `measures.MEASURES_PROPERTY`. Values arriving outside the top-level schema (direct
  engine calls, an `options` object) go through `measures.parse_range()`.
- **Numbering that restarts.** A run of bar numbers ends where the number goes down (a second
  movement numbered from 1). A range is bounded by the score's lowest and highest number; a range
  printed in more than one run is `INVALID_PARAMETER` with a `hint` listing the runs, unless the
  caller names the run (`select_measures(..., run=N)`, 1-based).
- **Measure identity.** Use `sheet_music_mcp_core.measure_index.MeasureIndex` instead of parsing
  `number` yourself. Build it with `from_measures(elements)` (raw `<measure>` elements),
  `from_score(root)` (first part) or `from_music21(part_or_score)`. Each `MeasureRef` holds
  `position` (0-based written order), `label` (printed text, may be `"12a"`, `"X1"` or `""`),
  `number` (leading integer or `None`), `implicit`, `bar` (the number ranges use) and `run`.
  `positions(start, end, run=None)` returns the positions a range keeps.
- **Errors.** `start > end`, a range outside the score or a range holding no bar is
  `INVALID_PARAMETER` with a `hint` naming the score's lowest and highest bar numbers.
- **Name.** Always `measures`. comparer-mcp's `options.measure_range` is a deprecated alias.

---

## Practice Audio

Parameter names for practice tracks (synth-mcp `synthesize`, [wave 3 plan](research/ux-wave3-plan.md#32-synth-mcp)):

| Parameter | Type | Default | Meaning |
|---|---|---|---|
| `part_gains` | object: part (ID, name or voice) → number 0.0–2.0 | none | Per-part volume as MIDI CC7: `round(100 × gain)` up to 1.0, then `round(100 + 27 × (gain − 1))` (0 → 0, 0.5 → 50, 1.0 → 100, 1.5 → 114, 2.0 → 127): gain 1.0 is MIDI's default channel volume 100, the level of a render without gains. Parts not listed get 1.0. |
| `preset` | `learning` \| `karaoke` \| `equal` | none | Base gains: learning focus 1.5 / others 0.5; karaoke focus 0 / others 1.0; equal 1.0. `part_gains` overrides per part. |
| `focus_part` | string (part ID, name or voice) | none | The part a `learning` or `karaoke` preset is for; required by those presets. |
| `repeat` | integer 1–20 | 1 | Play the (selected) music this many times. |
| `count_in_bars` | integer 0–4 | 0 | Bars of clicks before the music, in its first time signature and tempo. |
| `metronome` | boolean | false | Clicks on every beat of the music too. |
| `timbre` | `score` \| `piano` \| `choir` \| `organ` | `score` | GM program 0, 52 or 19 on every melodic channel; `score` keeps the score's instruments. |

Clicks use MIDI channel 10: GM 76 (hi wood block) on beat 1 and 77 (low wood block) on other beats,
with beats as music21 counts them (6/8 has two). Every default reproduces the MIDI of earlier
releases.

---

## Shared Core Library

`sheet-music-mcp-core` (directory `sheet-music-mcp-core/`, import `sheet_music_mcp_core`) holds the
code every server needs, so it is written and tested once.

| Module | Purpose | Imports `mcp`? |
|--------|---------|----------------|
| `errors` | `ProcessingError` (with optional `hint` and `choices`), `error_payload()` dict, `public_message(error, prefix=None, *, logger=None)` (exception text without file-system paths; the detail is logged) | no |
| `parts` | `PartInfo` (`id`, `name`, `abbreviation`, `score_part`), `music21_part_infos()`, `resolve_parts()`, `resolve_part()`, `resolve_one_part()`, `PartSelectionError` (also for a request that is not a string; music21 objects are duck-typed, not imported) | no |
| `params` | `aliased()` for deprecated parameter names | no |
| `annotations` | Annotation presets | no |
| `blocking` | `run_blocking(function, *args, **kwargs)` (await it: the call on the shared bounded pool), `submit_background(function, *args, **kwargs) -> Future`, `DEFAULT_MAX_WORKERS`, `THREAD_NAME_PREFIX` (see [Blocking work](#blocking-work)); `wiring` re-exports `run_blocking` | no |
| `content` | `error_content()`, `processing_error_content()`, `file_link()`, `png_block()`, `audio_block()` | yes |
| `output_commit` | `OutputCommitter(link=os.link, copy=copy_exclusive)`: `commit(target, write)` and `commit_bytes(target, data)` publish an output file exclusively (see [Output files](#output-files)); `copy_exclusive()` is the fallback for file systems without hard links | no |
| `paths` | Output root (`default_output_root()`: the per-user data folder), read roots, `confine_read_path()` (the score checks alone), `open_confined_read(path, *, roots, suffixes, max_bytes, param)` (the score checks and the same single open as `open_confined_input`, with the size limit enforced while reading; how score paths are read), `confine_input_path()` (the root check alone), `open_confined_input(path, *, roots, param, missing_message=None)` (the root check and a read-only open that follows no symlink and verifies the open file is the checked one, for images, PDFs, audio and other non-score inputs that keep their own type and size checks; see [Read policy](#read-policy)), `confine_output_path()`, `new_output_path()`, `make_private_folders()` (each missing level 0700), `is_generated_output()` (whether `new_output_path` minted a path in this process; the artifact store owns only those), `output_retention_seconds()` (`SHEET_MUSIC_OUTPUT_RETENTION_DAYS` in seconds, default 30 days, None when 0 or less), `PathPolicyError` (see [Score References](#score-references)) | no |
| `scores` | `read_score_file()` (`.musicxml`, `.xml`, `.mxl`; a file name or an open binary file), `check_score_text()` (inline text), `parse_score()`, `describe_score()`, `score_summary()`, `first_pitches()`, `ending_count()`, `ScoreFormatError`; parses with `defusedxml`, not music21, and refuses an ending numbered for more than 100 times (music21 lists every number) | no |
| `repeats` | `check_played_length(musicxml)`: call it before music21 `expandRepeats()`. `INVALID_INPUT` when the repeats would play more than `MAX_PLAYED_BARS` (5000) bars in a part or `MAX_PLAYED_NOTES` (500,000) notes in all; a score that long as written passes. `played_size(musicxml) -> PlayedSize(bars, notes)` counts as music21 plays (a repeat end without its start goes back to the beginning), without jumps | no |
| `sounding` | `sounding_pitches(element) -> list[Pitch]`: new music21 pitches a note (one), chord (each) or rest (none) sounds, after the `<transpose>` in force at it (music21 keeps one `Instrument.transposition` per change, found through the element's context); nothing is applied when the enclosing part is already `atSoundingPitch`, and the input is never changed. `transposition_at(element)` returns that written-to-sounding interval or `None`. An octave clef alone needs no shift: MusicXML writes those notes at sounding octave. music21 objects are duck-typed, not imported | no |
| `tempos` | `tempo_map(score_or_part) -> [(offset_ql, quarter_bpm), ...]`: tempo changes in offset order, starting at 0.0 with `DEFAULT_QUARTER_BPM` (120) until the first mark; marks repeated across parts count once and a mark that does not change the tempo adds no entry. `quarter_bpm(mark)` converts one `MetronomeMark`: `numberSounding` as is, else `number` times the referent's quarter length (dotted quarter = 60 is 90); a number music21 implies from text only ("Allegro") is ignored, so the tempo in force continues. music21 objects are duck-typed, not imported | no |
| `measures` | `MEASURES_PROPERTY`, `parse_range()`, `printed_numbers()`, `select_measures(text, measures, *, run=None)`, `MeasureRangeError` (see [Measure Ranges](#measure-ranges)) | no |
| `measure_index` | `MeasureIndex` (immutable; `from_measures()`, `from_score()`, `from_music21()`, `bars`, `runs`, `positions()`) and `MeasureRef(position, label, number, implicit, bar, run)`: measure identity for labels, pickups and numbering that restarts (see [Measure Ranges](#measure-ranges)) | no |
| `artifacts` | Opaque ids for output files that an MCP App reads back in chunks (proposal §5.2, §6.3 rule 3): the `ArtifactStore` protocol (`put(path, kind) -> id`, `info(id) -> ArtifactInfo(artifact_id, kind, byte_length)`, `read_chunk(id, offset, length)`), `FileArtifactStore(output_root=None, ttl_seconds=3600, max_entries=64, clock=time.monotonic, wall_clock=time.time, deleter=None, auto_sweep=True, retention_seconds=None, background=None)`, `InMemoryArtifactStore` (tests; also `put_bytes`), `chunk_payload()` (`{artifact_id, offset, length, byte_length, eof, data_b64}`, the result of every app-only chunk tool), `MAX_CHUNK_BYTES` (1 MiB), `ArtifactError`. The producing tool calls `put` on a file it wrote inside the output root; symlinks anywhere in the path are refused. Ids are random (`secrets.token_urlsafe`), never paths, and live for a fixed TTL from `put` (reads do not extend it), oldest evicted past `max_entries`, all lost on restart. Each read reopens the file with `O_NOFOLLOW` and checks it is the same inode and size inside the root. Dropping an id (expiry, eviction) never deletes its file. The store owns a file only if `new_output_path` minted its name in this process (never a caller-chosen `output_path` or a file a user placed in the root) and lists it, with its creation time, in `<output root>/.sheet-music-artifacts.jsonl`. With `auto_sweep`, the first `put` per root and then at most one `put` per 24 hours start a sweep of that ledger, judged by the clocks at that `put` and run by `background(job)` (default `blocking.submit_background`, so `put` never waits; lines appended during a sweep are kept): the injectable `FileDeleter` (default `SafeFileDeleter`) deletes listed files older than the retention age if each is still the same regular file (device, inode, size) reached from the root without symlinks; nothing else is deleted. Retention is `SHEET_MUSIC_OUTPUT_RETENTION_DAYS` (default 30, fractions allowed; 0 or less disables deletion; an invalid value falls back to 30 with a warning), overridden by `retention_seconds`. A sweep reads at most 10,000 ledger lines, drops lines of deleted, vanished or replaced files and keeps the rest. Failed deletes are logged and skipped. Unknown, expired or no longer valid ids, a negative or non-integer `offset`/`length`, or `length` over the limit (named in the `hint`) are `INVALID_PARAMETER`; `put` of a missing or non-regular file is `FILE_NOT_FOUND`. Reading at or past the end returns no bytes. The id table is an `expiring.ExpiringTable` | no |
| `expiring` | `ExpiringTable[K, V](*, ttl_seconds, max_entries, clock=time.monotonic, on_evict=None)`: a bounded, thread-safe map for server state an MCP App refers to by handle. `put(value) -> token` (`secrets.token_urlsafe(24)`), `set(key, value)` (replacing restarts the TTL), `get(key) -> value`, `discard(key)` (never raises), `len()`. The TTL is fixed at insert (reads do not extend it); past `max_entries` the oldest goes first. Every miss (never stored, expired, evicted, discarded, unhashable key) raises `EntryNotFound` (a `KeyError` that carries no key), which the caller maps to its own error, usually `INVALID_PARAMETER`. `on_evict(key, value)` runs for entries the table drops on its own (expiry, cap), not for `discard` or replacement, after the lock is released; its exceptions are logged, not raised | no |
| `health` | The standard `health_check` report (see [Health Reports](#health-reports)): `HealthCheck(name, status, version=None, hint=None, fix_snippet=None, doc_url=None)` (frozen; `status` is `ok`, `warn` or `fail`, else `ValueError`; `to_dict()` omits unset fields), `health_report(checks) -> {status, checks}` (duplicate names are a `ValueError`), `HEALTH_OUTPUT_SCHEMA`, `setup_doctor_resource(server) -> UiResource` (`ui://<server>/setup-doctor`, asset `setup-doctor.html`, `permissions={"clipboardWrite": {}}`; imports `ui`, and so `mcp`, only when called) | no |
| `references` | Score input schema helpers, `client_roots()`, `load_score()` (reads and parses off the event loop), `deliver_score()`, the shared `describe_score` tool | yes |
| `wiring` | `make_handlers()`: input-schema validation and error results for `Server(...)`; pass the server's own `logger=`. A tool name the server does not list (`INVALID_PARAMETER`, `Unknown tool: <name>`; the server's `call_tool` is not called), schema failures (`INVALID_PARAMETER`) and exceptions a tool did not handle (`PROCESSING_FAILED`, or a `ProcessingError`'s own code, hint and choices) come back as `isError` results in the `{error, error_code}` envelope. `make_resource_handlers()` serves a resource provider (a `UiRegistry`) as `on_list_resources` / `on_read_resource`; a failed read is logged and raised as an `MCPError` whose `data` is the envelope plus `uri` (`RESOURCE_NOT_FOUND` as `-32602`, anything else as `-32603`). `on_list_tools` hides app-only tools from clients that do not advertise MCP Apps (`client_supports_ui`); `tools/call` still validates and runs them | yes |
| `ui` | MCP Apps UI resources: `UI_MIME`, `UI_EXTENSION`, `UiResource(uri, asset, name, description=None, permissions=None, csp=None)` (with `tool_meta(app_only=False)` and `resource_meta()`), `UiRegistry` (`meta_for(resource, app_only=False)`, `list_resources()`, `read()`), `is_app_only(tool)`, the `AssetSource` protocol with `PackageAssetSource` (built HTML under `<package>/ui/assets/`) and `InMemoryAssetSource` (tests), `UiAssetMissing`, `UiResourceNotFound`, `client_supports_ui()`. An app whose HTML is not packaged is hidden: `meta_for()` returns `None` and it is not listed. `app_only=True` adds `visibility: ["app"]` for tools only an app calls (proposal §6.5); without the HTML such a tool keeps the visibility but loses the link, so the model never sees it. `permissions` (`microphone`, `camera`, `geolocation`, `clipboardWrite`) and `csp` (`connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains`) follow the ext-apps `McpUiResourceMeta`: pass the SDK's `mcp.server.apps.ResourcePermissions` / `ResourceCsp` or the same JSON as a mapping (unknown keys are a `ValueError`). The registry sends them as `_meta.ui` on both the `resources/list` entry and the `resources/read` contents; an app that declares neither gets no `_meta` | yes |
| `testing` | Test support, not for runtime code: `score_digest(score, *, enharmonic=False, ignore_part_names=False, round_places=6)` (a music21 score or a path to a plain JSON-compatible digest), `diff_digests(expected, actual, *, limit=5)` (readable differences) and `assert_same_content(expected, actual, **options)` (raises `ScoreDigestMismatch`), plus `check_ui_contract(path, result, *, normalize=volatile_ids)` and `volatile_ids(data, *patterns)` for UI contract fixtures (below). See [Test Support](#test-support) | no |

- Engines may import only the modules without `mcp` (`errors`, `parts`, `params`, `annotations`, `blocking`, `paths`, `output_commit`, `scores`, `measures`, `measure_index`, `repeats`, `sounding`, `tempos`, `artifacts`, `expiring`, `health`). This keeps `engine.py` free of MCP imports.
- Servers depend on `sheet-music-mcp-core>=X.Y,<X.(Y+1)` while the core is 0.x. For development,
  they point uv at the local copy, which `uv build` leaves out of published wheels:

  ```toml
  [tool.uv.sources]
  sheet-music-mcp-core = { path = "../sheet-music-mcp-core", editable = true }
  ```

- The core is released before any server release that needs a new core version.

---

## Tooling Standards

| Concern | Standard |
|---------|----------|
| Python version | 3.11+ (pin in `.python-version`) |
| Package manager | `uv` — use `uv sync` to install, `uv run pytest` to test |
| MCP transport | `stdio` — local deployment, compatible with Claude Desktop |
| Async | All MCP tool handlers must be `async def`; blocking work in them goes through `blocking.run_blocking` (see [Blocking work](#blocking-work)) |
| Logging | Use Python `logging` module; logger name = package name |

### MCP stdio startup and handler wiring

MCP 2.x servers use the stdio context manager. Do not use `run_server()` or the removed
`@app.list_tools()` and `@app.call_tool()` decorators.

```python
import asyncio
import mcp.server.stdio

from sheet_music_mcp_core.wiring import make_handlers

_on_list_tools, _on_call_tool = make_handlers(list_tools, call_tool, logger=logger)
app = Server(name, on_list_tools=_on_list_tools, on_call_tool=_on_call_tool)

async def _run():
    async with mcp.server.stdio.stdio_server() as (read_stream, write_stream):
        await app.run(read_stream, write_stream, app.create_initialization_options())

asyncio.run(_run())
```

Tools that need progress or other request context accept a `ctx` argument. Pass
`pass_context=True` when creating their shared handlers; `app.request_context` does not exist.

### Blocking work

Parsing, rendering, synthesis, analysis and file reads block for seconds to minutes, and a blocked
event loop stops the server from answering anything else (a ping, a progress request, another
tool). A handler awaits `sheet_music_mcp_core.blocking.run_blocking(function, *args, **kwargs)`
instead of calling such work inline, and never `asyncio.to_thread` or its own executor:

- One thread pool per process, shared by every caller, of `blocking.DEFAULT_MAX_WORKERS` threads
  (`min(32, CPUs + 4)`, the size of the loop's default executor that `asyncio.to_thread` used); calls
  beyond it wait for a free thread.
- The function runs in a copy of the caller's `contextvars` context, as with `asyncio.to_thread`.
  Canceling the await does not stop a call that already started.
- A tool that must not run two calls at once (render: Verovio) adds its own `asyncio.Lock` around
  `run_blocking`.
- `load_score()` and the shared `describe_score` tool already read and parse off the loop; the
  artifact store's retention sweep runs on the same pool (`blocking.submit_background`), so `put`
  never waits for it.
- Prove it with a test: a ticker task keeps running while a slow fake of the work executes.

### Common commands

```bash
# Install dependencies
uv sync

# Run tests
uv run pytest tests/ -v

# Start the server (for manual testing with Claude Desktop)
uv run <name>-mcp
```

---

## Testing Requirements

Each server must have tests in three categories before it is considered complete:

| Category | Location | Coverage required |
|----------|----------|------------------|
| Unit tests | `tests/test_engine.py`, `tests/test_utils.py` | All validation logic, all error paths, metadata extraction |
| Protocol tests | `tests/test_server.py` | Tool schemas, `list_capabilities` response, error propagation |
| Integration tests | `tests/test_engine.py` (marked `@pytest.mark.integration`) | At least one real end-to-end test with a fixture file |

Integration tests should be skipped by default and opt-in via a marker:

```bash
# Unit tests only (default, fast)
uv run pytest tests/ -v

# Include integration tests (slow, requires real backends)
uv run pytest tests/ -v -m integration
```

---

### Test Support

Use `sheet_music_mcp_core.testing` in any test that converts, renders, edits or round-trips a score
and must show that no note changed: a count of notes or a "file exists" check does not. Build the
score in code with music21, convert it, then call `assert_same_content(before, after, ...)`, or
compare `score_digest()` values yourself and read `diff_digests()` for the part, measure, event,
expected and actual values. A digest covers per-part measure numbers, pitch spelling with accidental
and octave, quarter-length durations, ties and voices. Options relax what a format legitimately
loses: `enharmonic=True` ignores spelling (C-sharp equals D-flat), `ignore_part_names=True` ignores
part names. The module needs music21 only in tests (it is in the core `dev` extra); servers must
not import it at runtime.

**UI contract fixtures.** A tool that a `ui://` page is linked to has a test in its server that runs
the real tool in-process and calls `check_ui_contract(ui/test/fixtures/contracts/<server>/<tool>.json,
result, normalize=...)`. The helper compares the result (`content` and `structuredContent`) with the
committed JSON; pass `normalize` to give random ids, dates and paths stable names. After an intended
change run the test with `UPDATE_UI_CONTRACTS=1` and commit the fixture. `ui/test/ui-contracts.test.ts`
reads the same files: the keys must match the Studio inventory and each page's reader must accept
them. Python writes the fixtures and TypeScript reads them; neither imports the other.

## Separation of Concerns

Keep MCP protocol logic out of the engine:

| File | Responsibility | Must NOT contain |
|------|---------------|-----------------|
| `server.py` | MCP tool definitions, parameter parsing, calling engine, formatting responses | Business logic, file I/O beyond path resolution |
| `engine.py` | Core processing logic (OMR, synthesis, rendering, etc.) | MCP SDK imports |
| `utils.py` | Input validation, format conversion helpers, file size formatting | Business logic |

This separation makes `engine.py` independently testable without any MCP infrastructure.

---

## Claude Desktop Config Snippet

Every server's `examples/claude_desktop_config.json` must use this format:

```json
{
  "mcpServers": {
    "<name>": {
      "command": "uv",
      "args": ["--directory", "/path/to/<name>-mcp", "run", "<name>-mcp"],
      "env": {}
    }
  }
}
```

Users merge this into `~/.config/claude/claude_desktop_config.json`.

---

## Diagrams

Draw diagrams in documentation with [Mermaid](https://mermaid.js.org/) in a fenced `mermaid`
code block, so GitHub renders them and they stay editable as text:

````markdown
```mermaid
flowchart LR
  client([MCP client]) --> server[omr-mcp] --> engine[engine.py]
```
````

- Use Mermaid for component, data-flow, sequence, state and use-case diagrams.
- Do not add ASCII box-drawing or arrow diagrams.
- Directory trees, such as the one under [Directory Structure](#directory-structure), and
  annotated call traces (`call_tool(...)` followed by an indented outline of the calls it makes)
  are text, not diagrams: keep them as plain-text code blocks.

The Diagrams workflow enforces this on every tracked Markdown file: it reports ASCII diagrams and
any mermaid block that does not render. To run it locally:

```bash
(cd .github/mermaid && npm ci)
python3 -m unittest discover -s .github/scripts/tests
git ls-files -z '*.md' | xargs -0 python3 .github/scripts/check_diagrams.py \
  --mmdc .github/mermaid/node_modules/.bin/mmdc
```
