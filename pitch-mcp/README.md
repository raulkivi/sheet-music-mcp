# pitch-mcp

**Last changed:** 2026-12-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

<!-- mcp-name: io.github.raulkivi/pitch-mcp -->

MCP server for real-time pitch detection and score alignment. Listens to a singer via microphone and reports their current position in a score and whether they are singing in tune.

## What it does

Covers three goals:
- **Goal 4** — Show the current measure/beat position while singing
- **Goal 5** — Report pitch accuracy (too high / too low / on pitch)
- **Goal 6** — Identify where in the score a singer is based on a hummed or sung phrase. In part: the singer is followed from the start of the part or of the chosen `measures`; finding the place of an arbitrary phrase is not implemented

Supports both offline analysis of pre-recorded audio and real-time microphone input.

## Tools

| Tool | Description |
|------|-------------|
| `analyze_recording` | Offline: analyze a 16-bit PCM WAV file against a reference MusicXML score; returns per-note accuracy and `highlights` ("flat on E5 in m.12–14 (-35 cents avg)") |
| `start_practice` | Load a score and open the microphone in one call; returns a `session_id` |
| `load_score` | Load a MusicXML score into a named session; returns a `session_id` |
| `describe_score` | Summarize a score cheaply: title, key, tempo, parts with IDs and ranges |
| `start_monitoring` | Open the microphone and begin real-time pitch detection |
| `get_current_position` | Poll the current score position and pitch accuracy |
| `stop_monitoring` | Stop the microphone and return a session summary with `highlights` |
| `list_sessions` | List open practice sessions with their part, state (`loaded` / `monitoring` / `failed`) and idle time |
| `list_capabilities` | Return server metadata: pitch backend, microphone availability |
| `health_check` | Check that runtime dependencies (librosa, sounddevice/portaudio) are available |

### MCP Apps pages

Hosts that support MCP Apps show two pages, built in `ui/` and packaged with the server (without a
UI build the tools carry no `_meta.ui`):

- **Practice Coach** (`ui://pitch/practice-coach`, linked from `start_practice` and `load_score`): the score with a cursor, a cents meter and a status per note while the
  singer sings, Start and Stop, and a Report with a per-bar heat strip after Stop. "Ask Claude for
  tips" sends a fixed-template message built from the page's own numbers. The singer picks the server
  microphone or, where the host allows capture, the browser microphone (pushed audio); when the
  browser microphone cannot open, the page falls back to the server microphone and says so.
- **Setup Doctor** (`ui://pitch/setup-doctor`, linked from `health_check`): shows the health report
  with a copyable fix for each problem.
- **Rehearsal Studio** (not served by this server; the local Studio host serves it): composes the Practice Coach controller
  through `StudioHost`, including browser/server capture fallback, hidden-tab handling, stale
  analysis rejection and structured part/bar findings.

Two app-only tools are hidden from clients without MCP Apps: `get_score_for_session` (the session's
MusicXML, so the page can draw it) and `push_audio_chunk` (browser microphone audio for a session
started with `start_monitoring` `source: "pushed"` by the Practice Coach browser-microphone
path). Neither takes a path.
`stop_monitoring` now returns its unchanged JSON text and matching `structuredContent`, so both
Practice Coach and Studio can read the same report. `start_monitoring` and `list_sessions` retain
their JSON-text results.

Scores are given as `musicxml_path` (a `.musicxml`, `.xml` or `.mxl` file, preferred) or as
inline `musicxml` text, never both. Paths must lie inside the output root
(`SHEET_MUSIC_OUTPUT_ROOT`, default a per-user data folder such as `~/.local/share/sheet-music-mcp`), the client's MCP roots or a folder in
`SHEET_MUSIC_INPUT_ROOTS`.

`analyze_recording`, `load_score` and `start_practice` take an optional `measures: [start, end]`
(printed bar numbers, inclusive; a pickup is 0) to practise or analyse only those bars. Reported
measures keep their printed numbers.

## Installation

```bash
cd pitch-mcp
uv sync
```

For real-time monitoring (`start_monitoring`), PortAudio is required:

```bash
# Ubuntu / Debian
sudo apt install libportaudio2
```

**Quick install:** on Ubuntu/Debian/Linux Mint, `bash install.sh` checks for `uv` and handles the optional
`libportaudio2` install for you — see [SETUP.md](SETUP.md) for the full non-technical walkthrough.
Ready-made client configs (Claude Desktop, Cursor, Windsurf, Continue, Zed) are in
[`examples/`](examples/). If something goes wrong, check [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

## Running

```bash
uv run pitch-mcp
```

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `PITCH_BACKEND` | `librosa` | Pitch detection algorithm: `librosa` or `crepe` |
| `SHEET_MUSIC_INPUT_ROOTS` | none | Folders that `audio_path` recordings and `musicxml_path` scores may be read from (`:`-separated; `;` on Windows). Paths are read only inside these, the client's MCP roots and the output root |
| `SHEET_MUSIC_OUTPUT_ROOT` | a per-user data folder such as `~/.local/share/sheet-music-mcp` | Also readable; a relative `audio_path` or `musicxml_path` is read from here |
| `PITCH_MAX_AUDIO_BYTES` | `209715200` (200 MiB) | Largest recording `analyze_recording` reads; a larger one is refused with `FILE_TOO_LARGE`. Invalid or non-positive values use the default |
| `PITCH_MAX_AUDIO_SECONDS` | `1800` (30 minutes) | Longest recording `analyze_recording` reads, by the WAV header; fractions allowed. A longer one is refused with `FILE_TOO_LARGE`. Invalid or non-positive values use the default |
| `PITCH_SESSION_IDLE_MINUTES` | `10` | Close a practice session (and its microphone) after this many idle minutes; `0` never closes. `stop_monitoring` still returns the summary of a closed session for an hour, with `"timed_out": true`. |

### Let pitch-mcp read your recordings

Since 0.6.0 `analyze_recording` reads `audio_path` only inside the same folders as scores: the
output root, the client's MCP roots and the folders in `SHEET_MUSIC_INPUT_ROOTS`. A recording
anywhere else is refused with `INVALID_PARAMETER` ("audio_path must be inside one of the allowed
folders"), whether or not the file exists. Add the folder where you keep your takes to the server's
configuration:

```json
"env": {"SHEET_MUSIC_INPUT_ROOTS": "/absolute/path/to/your/recordings"}
```

Or move the WAV file into the output root. The browser microphone of the Practice Coach pushes audio
inline and is not affected.

`crepe` requires a manual TensorFlow install (~500 MB) and downloads ~50 MB of model weights on first use. The default `librosa` backend (pYIN algorithm) works well for singing voice with no extra setup.

## Usage examples

```json
// Offline analysis of a recording
{
  "tool": "analyze_recording",
  "arguments": {
    "audio_path": "/path/to/recording.wav",
    "musicxml_path": "/path/to/score.mxl",
    "part": "Soprano"
  }
}

// Real-time session
{"tool": "describe_score", "arguments": {"musicxml_path": "/path/to/score.mxl"}}
// → returns parts with IDs ("P1" …), names and ranges

{"tool": "start_practice", "arguments": {"musicxml_path": "/path/to/score.mxl", "part": "Alto", "measures": [17, 24]}}
// → returns {"session_id": "abc123", "measure_count": 8, ..., "status": "started"}
// (the same as load_score followed by start_monitoring)

{"tool": "get_current_position", "arguments": {"session_id": "abc123"}}
// → returns measure, beat, expected pitch, detected pitch, accuracy

{"tool": "stop_monitoring", "arguments": {"session_id": "abc123"}}
// → summary with accuracy_histogram and highlights, e.g. "flat in m.19–21 (-32 cents avg over 5 notes)"
```

Audio must be 16-bit PCM WAV. MP3 and FLAC are not supported.

## Testing

```bash
# Unit tests (no microphone or audio required)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v

# Integration tests (offline analysis against a committed fixture pair)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration

# Manual tests (real microphone required — skip in CI)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m manual
```

The default run uses mocks and synthetic (in-memory) WAV data; none of it requires real audio
hardware or pre-recorded fixtures. The others are marked `integration` or `manual` and are excluded from a plain `pytest tests/` run by
`tests/conftest.py`; select them explicitly with `-m integration` / `-m manual`:

- `integration`: offline-analysis tests against the committed `tests/fixtures/` pair, and
  synth-to-pitch round-trip tests that render each part with synth-mcp (they skip without
  `SYNTH_SOUNDFONT_PATH` and synth-mcp's own venv)
- `manual`: full real-microphone session tests

## Dependencies

- [librosa](https://librosa.org/) — pYIN pitch detection (primary backend, pure Python)
- [music21](https://web.mit.edu/music21/) — score parsing and pitch calculations
- [sounddevice](https://python-sounddevice.readthedocs.io/) — real-time microphone input
- [numpy](https://numpy.org/), [scipy](https://scipy.org/) — numerics
- [mcp](https://github.com/modelcontextprotocol/python-sdk) — MCP protocol

## System requirements

- Python 3.12+
- `libportaudio2` — required for real-time microphone input (`start_monitoring`)
- No system libraries required for offline analysis

## Phase status

| Phase | Status |
|-------|--------|
| Phase A - offline analysis | Complete. Frames are assigned to notes in order and graded in warped time, so a lead-in, breaths, tempo drift or an early stop do not mark sung notes `no_signal`; `octave_shift` (default `auto`) grades a take sung an octave away. Covered by unit tests on synthesized takes plus `-m integration` tests (fixture pair and the synth-to-pitch round trip) |
| Phase B - real-time monitoring | Complete. A pitch-driven note follower (repeated notes, ties, late starts, wrong notes, skipped notes); `tempo_bpm` override in quarter notes per minute (20-400). Covered by unit tests on synthesized audio with in-memory sources and a fake `sounddevice`; full-lifecycle `-m manual` tests exist for real-microphone verification but require real hardware to run |
