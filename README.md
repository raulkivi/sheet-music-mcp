# sheet-music-mcp

**Last changed:** 2026-12-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

[![Tests](https://github.com/raulkivi/sheet-music-mcp/actions/workflows/tests.yml/badge.svg)](https://github.com/raulkivi/sheet-music-mcp/actions/workflows/tests.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/raulkivi/sheet-music-mcp/badge)](https://scorecard.dev/viewer/?uri=github.com/raulkivi/sheet-music-mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Six MCP servers that let an AI assistant work with sheet music: read a photo of a score, render it, play single voice parts, edit it as text, compare editions and follow a singer in real time. Built for choir rehearsal.

> "Here is a photo of page 1. Convert it to MusicXML and play me the alto part at 80% tempo."

The assistant calls `omr-mcp` to recognise the page, then `synth-mcp` to render the alto line to a WAV file.

## Servers

Each server is a separate PyPI package, listed in the [MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.raulkivi) as `io.github.raulkivi/<server>`.

| Server | What it does | Run | Needs |
|---|---|---|---|
| [omr-mcp](omr-mcp/) | Photo or scan of printed sheet music → MusicXML (oemer, or Audiveris for SATB scores) | `uvx omr-mcp` | ~100 MB model download on first use |
| [render-mcp](render-mcp/) | MusicXML → PDF, PNG or SVG | `uvx render-mcp` | Cairo (`libcairo2`) |
| [synth-mcp](synth-mcp/) | MusicXML → WAV practice tracks: selected voice parts, bars, tempo, learning-track mix, count-in, loops; starting pitches | `uvx synth-mcp` | FluidSynth, an SF2 soundfont |
| [musicxml-abc-mcp](musicxml-abc-mcp/) | MusicXML ↔ ABC notation, so the model can read and edit the score as text | `uvx musicxml-abc-mcp` | |
| [pitch-mcp](pitch-mcp/) | Follows a singer through a score from the microphone; reports position, pitch accuracy and plain-language highlights | `uvx pitch-mcp` | Python 3.12+, PortAudio, a microphone |
| [comparer-mcp](comparer-mcp/) | Music-aware diff of two MusicXML files: editions, arrangements, OMR output against a reference | `uvx comparer-mcp` | |

All servers use stdio and need Python 3.11+ (3.12+ for `pitch-mcp`) and [uv](https://docs.astral.sh/uv/).

**Platforms.** CI runs on Linux only, so Linux is the supported platform. Windows is not supported: no job tests it and the 2026-12-20 audit reported that `render-mcp` does not import there. The path rules in `docs/conventions.md` name Windows folders so a later port stays consistent, not because it works today. macOS is not tested in CI either.

## Quick start

Add the servers you need to your MCP client configuration (`claude_desktop_config.json`, Cursor's `mcp.json` and similar):

```json
{
  "mcpServers": {
    "omr": { "command": "uvx", "args": ["omr-mcp"] },
    "render": { "command": "uvx", "args": ["render-mcp"] },
    "synth": {
      "command": "uvx",
      "args": ["synth-mcp"],
      "env": { "SYNTH_SOUNDFONT_PATH": "/path/to/soundfont.sf2" }
    }
  }
}
```

Claude Code:

```sh
claude mcp add omr -- uvx omr-mcp
```

Each server's `SETUP.md` walks through installation for non-developers, and `examples/` has ready-made configs for Claude Desktop, Cursor, Windsurf, Continue and Zed. Every server has a `health_check` tool that reports missing system libraries or files.

## Interactive pages (MCP Apps)

Hosts that support MCP Apps show these pages inline. Other clients keep using the text and file results.

| Page | Server | Shows |
|---|---|---|
| Score Viewer | render-mcp | Score pages, part filter and highlight, SVG and PDF download |
| Practice Player | synth-mcp | Practice track playback |
| Diff Viewer | comparer-mcp | `compare_scores` result |
| ABC Workbench | musicxml-abc-mcp | ABC text of a score |
| Practice Coach | pitch-mcp | Position and pitch feedback, "Ask Claude for tips" |
| Recognition Review | omr-mcp | Recognized score next to the source image, with warnings |
| Setup Doctor | all six servers | The `health_check` report |

The pages live in [ui/](ui/README.md); `ui/apps.config.mjs` lists them.

The Rehearsal Studio, one page for library, score, practice, coaching, recognition, editing,
comparison, export and setup workflows, is built and tested in `ui/` but shipped in no server
wheel: it needs tools of several servers at once, which one MCP App cannot call. A local Studio
host serves it instead ([design](ui/docs/rehearsal-studio-host-design.md)): from a checkout,
`npm run studio-host` in `ui/` starts the servers and serves the page on `http://127.0.0.1` only,
and its Setup tab shows each server's health. View, PDF export, Practice (with starting pitches),
the Coach (with the browser microphone), import from scans, editing and comparing work through
it, and a library keeps scores between runs; the assistant does not yet. It is not released: the
release waits on one complete run in a real browser recorded as release evidence. To try it from
a checkout, follow
[Run the Rehearsal Studio on this computer](ui/docs/run-rehearsal-studio.md).

## Security

The file and path rules below describe this repository. The server versions on PyPI today predate
the security hardening release (see [CHANGELOG.md](CHANGELOG.md)): with no `SHEET_MUSIC_OUTPUT_ROOT`
they use the working directory as the output and read root, so set that variable until the next
release.

- PyPI releases use [Trusted Publishing](https://docs.pypi.org/trusted-publishers/) from GitHub Actions and carry PEP 740 attestations; no API tokens are stored.
- Workflow actions are pinned to commit SHAs; Dependabot keeps them and the Python dependencies current.
- Pull requests run a Claude security review and [unicode-smuggling-guard](https://github.com/raulkivi/unicode-smuggling-guard), which blocks hidden Unicode in code, docs and agent files.
- Tools that write files (`output_path`) accept only paths inside `SHEET_MUSIC_OUTPUT_ROOT` (default: a per-user data folder such as `~/.local/share/sheet-music-mcp`; see [docs/conventions.md](docs/conventions.md#read-policy)), with the expected file extension, and never overwrite an existing file.
- Tools that read scores by path (`musicxml_path`, `reference_path`, `target_path`) read only `.musicxml`, `.xml` or `.mxl` files inside the output root, the client's MCP roots or the folders in `SHEET_MUSIC_INPUT_ROOTS`, up to `SHEET_MUSIC_MAX_SCORE_BYTES` (16 MiB). omr-mcp reads sheet-music images and PDFs, and pitch-mcp reads recordings (`audio_path`, up to `PITCH_MAX_AUDIO_BYTES`, 200 MiB, and `PITCH_MAX_AUDIO_SECONDS`, 30 minutes), by path only inside the same folders. Every file read by path, score, image or recording, is opened once without following a symlink swapped in after the check. Error messages never include file contents. A folder the MCP client shares as a root counts as permission to read scores in it, so share only folders you mean to. Scores the servers write go to `<output root>/scores/`, readable only by your user. See [docs/conventions.md](docs/conventions.md#score-references). The omr-mcp Audiveris download is verified against a pinned SHA-256.
- Secret scanning and push protection are on.
- Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

---

## Background

The project started as a choir assistant: help singers digitize, practice with, and navigate sheet music on their phones.

### Goals

1. Digitize paper sheet music (photograph → digital score)
2. Export sheet music as a PDF
3. Play sheet music in individual voices (Soprano, Alto, Tenor, Bass) or combined
4. Show the current position in the score while singing (tempo tracking)
5. Show pitch accuracy in real time (too high / too low / on pitch)
6. Identify where in a score a singer currently is based on a hummed or sung melody (so far: pitch-mcp follows a singer from the start of a part or of the chosen bars; it cannot yet find the place of an arbitrary phrase)
7. Compare two scores (editions, arrangements, OMR output vs. reference) and report structured diffs

### Delivery phases

| Phase | Description | Status |
|-------|-------------|--------|
| **Phase 1 — MCP servers** | Six independent MCP servers, each covering one capability | ✅ All six are on PyPI, but the published versions are older than this repository: omr, synth, musicxml-abc and comparer 0.3.0, pitch 0.3.1, render 0.2.2. The versions in [CHANGELOG.md](CHANGELOG.md) under "Unreleased" are not published yet; see known limitation below |
| **Phase 1.5 — MCP Apps** | Seven host-rendered pages served by the six MCP servers | ✅ All seven built and tested here. Published on PyPI so far: Recognition Review, Practice Player, Diff Viewer, ABC Workbench, and Setup Doctor in those four servers. Score Viewer (render-mcp) and Practice Coach (pitch-mcp) ship with the next release of their servers |
| **Phase 2 — Web PoC** | A separate web application orchestrating the MCP servers for full end-to-end UX validation | Rehearsal Studio page and local host built (setup, view, export, practice, coach, import, edit, compare, library); not released: the assistant is not connected and the release waits on a recorded run in a real browser |
| **Phase 3 — Android app** | Native Kotlin app for rehearsal use on phones | Planned |

Known limitation: `omr-mcp`'s default engine (oemer) flattens multi-staff SATB scores into one part. Pass `engine="audiveris"` for choir scores; it needs 300+ DPI images.

### Data flow

```mermaid
flowchart TD
  paper(["Paper score"]) -->|photo| omr["omr-mcp"]
  omr -->|MusicXML| render["render-mcp"] --> pdf[/"PDF or PNG (goal 2)"/]
  omr -->|MusicXML| synth["synth-mcp"] -->|voice selection + tempo| audio[/"Audio file (goal 3)"/]
  omr -->|MusicXML| abc1["musicxml-abc-mcp"] -->|ABC text| claude["Claude (reads / edits)"]
  claude -->|ABC text, edited| abc2["musicxml-abc-mcp"] -->|MusicXML, AI-edited| back(["back into pipeline"])
  omr -->|MusicXML, loaded as reference score| pitch["pitch-mcp"]
  mic(["Microphone audio stream"]) --> pitch
  pitch --> position[/"Score position + pitch accuracy (goals 4, 5, 6)"/]
  omr -->|MusicXML, reference score| comparer["comparer-mcp"]
  second(["Second MusicXML: edition, arrangement or OMR output<br/>(comparer-mcp also compares any two MusicXML scores)"]) --> comparer
  comparer --> diff[/"Structured diff (goal 7)"/]
```

### Why ABC notation?

ABC is a compact, text-based music notation format that LLMs can read and edit directly (unlike the
verbose XML of MusicXML). The `musicxml-abc-mcp` server enables AI-assisted score editing:
MusicXML → ABC → Claude edits → ABC → MusicXML.

---

## Technology stack

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Language | Python 3.11+ (3.12+ for pitch-mcp) | Best library ecosystem for music, audio, and ML |
| Package manager | uv | Fast, reproducible builds |
| MCP framework | `mcp` Python SDK 2.x | Official SDK; stdio transport for local deployment |
| OMR | oemer on ONNX Runtime; Audiveris (opt-in) | Sheet music recognition; Audiveris keeps SATB parts apart |
| Rendering | Verovio + cairosvg + pypdf | No external CLI dependency |
| Synthesis | pyfluidsynth + music21 | In-process, no subprocess |
| Pitch detection | librosa pYIN + sounddevice | Pure Python, excellent for singing voice |
| Comparison | music21 | Structural / musical diffing of scores |
| Testing | pytest + pytest-asyncio | Standard async-capable testing |

---

## Development

Each server has its own virtual environment managed by [uv](https://docs.astral.sh/uv/). Never share venvs between servers, and use `uv sync` / `uv add` rather than `pip install`.

```bash
cd synth-mcp
uv sync --extra dev
uv run pytest -m "not integration"   # what CI runs, on Python 3.12 and 3.13
uv run pytest -m integration         # needs the real OMR/audio backends
```

System libraries for local development:

| Library | Package (Debian/Ubuntu) | Used by |
|---------|-------------------------|---------|
| FluidSynth | `libfluidsynth3` | synth-mcp |
| Cairo | `libcairo2` | render-mcp |
| PortAudio | `libportaudio2` | pitch-mcp |

Free SF2 soundfonts are listed in [synth-mcp/README.md](synth-mcp/README.md).

Releases: [publish.yml](.github/workflows/publish.yml) publishes each tag to PyPI, and server tags to the MCP Registry too. Push one tag per push.

1. If the servers need a new core version, release `sheet-music-mcp-core` first: bump `pyproject.toml`, `__init__.py` and `uv.lock`, push a `sheet-music-mcp-core/vX.Y.Z` tag, and wait until the version is on PyPI. A server released before its core version cannot be installed.
2. For each server, bump `pyproject.toml`, `__init__.py`, `uv.lock` and `server.json`, then push a `<server>/vX.Y.Z` tag.

---

## Documentation

- [docs/conventions.md](docs/conventions.md) — coding and structural conventions shared across all servers
- [docs/sources.md](docs/sources.md) — references and sources
- [docs/SETUP_UX_PLAN.md](docs/SETUP_UX_PLAN.md) — completed historical record of the packaging/setup initiative
- Each server has its own `docs/` folder with `PLAN.md`, `HANDOVER.md` (both local, gitignored), `requirements.md` and `architecture.md`
- [docs/mcp-tools.md](docs/mcp-tools.md) — every server's tools and the MCP Apps page each opens
- [ui/README.md](ui/README.md) — the MCP Apps pages

## License

[MIT](LICENSE)
