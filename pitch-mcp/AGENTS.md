# pitch-mcp — Agent Instructions

**Last changed:** 2026-12-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## What This Server Does

Real-time pitch detection from microphone input compared against a reference MusicXML score.
Reports current score position (measure + beat), pitch accuracy in cents, and sharp/flat/on-pitch
status while a singer sings. This is the most complex server in the project: it is stateful.

**Status:** Phase A (offline analysis) + Phase B (real-time, audio-driven position tracking)
complete, plus:
- UX Wave 2: score references (`musicxml_path`, `describe_score`).
- UX Wave 3: `measures` ranges, `start_practice`, `highlights` (each with `pitch`, the expected pitch of a one-pitch run, else null).
- MCP Apps Practice Coach (`ui://pitch/practice-coach`, server or browser microphone;
  `structuredContent`, app-only `get_score_for_session`; page in `ui/apps/practice-coach/`,
  see requirements IR-5b).
- Setup Doctor (`ui://pitch/setup-doctor`, `health_check`).
- Browser-microphone mode (`start_monitoring` `source: "pushed"`, app-only
  `push_audio_chunk`, the `AudioSource` refactor). The page captures 16 kHz mono PCM through an
  AudioWorklet and pushes roughly 100 ms chunks; permission failure falls back to the server mic.
- Remediation 2026-12 (PIT-1..PIT-15, [docs/remediation-plan.md](docs/remediation-plan.md)): offline
  grading in warped time, a pitch-driven live follower, core tempo map and sounding pitches,
  `octave_shift`, a -50 dBFS gate, bounded per-note take history, WAV header check.

Tests: unit tests by default; integration tests (`-m integration`: offline analysis, and
synth-to-pitch round trips that need a soundfont and synth-mcp's venv); manual mic tests
(`-m manual`) need real hardware. At most 32 sessions are open at once; a further `load_score` or
`start_practice` answers `PROCESSING_FAILED`.

---

## Before You Write Any Code

Read these documents in order:
1. `docs/requirements.md`: functional and non-functional requirements, error codes
2. `docs/architecture.md`: component diagram, data flow, module responsibilities
3. `docs/todo.md`: open work. `docs/HANDOVER.md` and `docs/PLAN.md`, when present: local status and rationale; these two are gitignored

Project-wide rules are in [../AGENTS.md](../AGENTS.md).

---

## Running Tests

```bash
# From this directory
VIRTUAL_ENV= .venv/bin/pytest tests/ -v                 # unit tests (integration/manual skipped by default)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration   # offline analysis + synth round trip (round trip needs SYNTH_SOUNDFONT_PATH=/usr/share/sounds/sf2/TimGM6mb.sf2)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m manual        # real mic tests; skip in CI
```

Install dependencies: `uv sync --frozen --extra dev`

---

## Project Structure

```
pitch-mcp/
├── pyproject.toml
├── .python-version          # "llm311"
├── src/pitch_mcp/
│   ├── server.py            # MCP tool definitions and async handlers
│   ├── presenter.py         # content + structuredContent, output schemas
│   ├── health.py            # health checks for the shared report
│   ├── ui/assets/           # practice-coach.html, setup-doctor.html (built by ui/, gitignored)
│   ├── engine.py            # Sessions, offline/real-time orchestration, AudioSource, PitchFrames — NO mcp imports
│   ├── pitch_detector.py    # librosa pYIN backend (+ optional crepe)
│   ├── aligner.py           # per-note grading, octave shift, summaries
│   ├── warping.py           # offline frame assignment and time warp
│   ├── follower.py          # live note follower (NoteFollower)
│   ├── take.py              # live take history per note (TakeHistory)
│   └── utils.py             # Note sequence extraction, metronome map, Hz↔note conversion
├── tests/
│   ├── conftest.py          # skips @integration/@manual unless requested via -m
│   ├── test_server.py, test_mcp_protocol.py  # protocol tests
│   ├── test_engine.py, test_aligner.py, test_pitch_detector.py, test_utils.py  # unit tests
│   ├── test_score_references.py  # musicxml_path, read confinement, describe_score (Wave 2)
│   ├── test_practice.py     # measures, start_practice, <sound tempo> (Wave 3; fake sounddevice)
│   ├── test_highlights.py   # aligner.highlights and summaries (Wave 3)
│   ├── test_practice_coach.py, test_content_golden.py  # MCP Apps: _meta.ui, structuredContent
│   ├── test_audio_source.py, test_pushed_audio.py      # AudioSource, pushed browser audio
│   ├── test_simulated_singer.py, test_round_trip.py    # grading faults; synth-to-pitch round trip
│   ├── test_offline_timing.py, test_warping.py, test_live_follow.py, test_octave_shift.py,
│   │   test_live_signal.py, test_tempo*.py, test_extraction.py, test_robustness.py,
│   │   test_device_rate.py, test_event_loop.py, test_audio_format.py  # remediation (synthesized audio)
│   ├── score_builder.py, live_singer.py, simulated_singer.py, wav_files.py  # test support
│   ├── test_health_*.py     # health report mapping, health_check wiring, Setup Doctor link
│   ├── test_integration.py  # @pytest.mark.integration, runs against the fixture pair
│   ├── test_manual.py       # @pytest.mark.manual, requires a real microphone
│   └── fixtures/
│       ├── soprano_phrase.wav   # synthetic sine-tone proxy, not a real recording; see fixtures/README.md
│       ├── reference.musicxml   # matching score
│       └── README.md
└── docs/
    ├── HANDOVER.md, PLAN.md  # local, gitignored
    ├── requirements.md
    └── architecture.md
```

MXL test fixtures are in `../tests/fixtures/scores/` (12 SATB files, original, generated).

---

## Key Files

| File | Purpose |
|------|---------|
| `src/pitch_mcp/server.py` | MCP tool definitions and handlers |
| `src/pitch_mcp/presenter.py` | `structuredContent` + output schemas for the Practice Coach tools |
| `src/pitch_mcp/health.py` | Health checks mapped to the shared report (core `health`) |
| `src/pitch_mcp/ui/assets/` | `practice-coach.html`, `setup-doctor.html`; built by `ui/` (`npm run copy-assets`), gitignored |
| `src/pitch_mcp/engine.py` | Session management, offline/real-time orchestration, `AudioSource` (`SoundDeviceSource`, `PushedChunkSource`), `PitchFrames` (no MCP imports) |
| `src/pitch_mcp/pitch_detector.py` | librosa pYIN backend (+ optional crepe) |
| `src/pitch_mcp/aligner.py` | Per-note grading, `detect_octave_shift`, summaries and highlights |
| `src/pitch_mcp/warping.py` | Offline frame-to-note assignment and time warp (no MCP imports) |
| `src/pitch_mcp/follower.py` | `NoteFollower`: the live take's note, by pitch |
| `src/pitch_mcp/take.py` | `TakeHistory`: a live take's frames per note, bounded |
| `src/pitch_mcp/utils.py` | Note sequence extraction, metronome map, Hz↔note conversion |
| `docs/HANDOVER.md` | Status, remaining work, definition of done |
| `docs/PLAN.md` | Architecture decisions and rationale |
| `docs/requirements.md` | Functional/non-functional requirements |
| `docs/architecture.md` | Component diagram and data flow |

---

## Implemented Tools

| Tool | Phase | Description |
|------|-------|-------------|
| `analyze_recording` | A | Pre-recorded WAV (`audio_path`, inside the read roots) + MusicXML (`musicxml` or `musicxml_path`, optional `measures`) → per-note accuracy report + `highlights` |
| `load_score` | B | Load MusicXML (`musicxml` or `musicxml_path`, optional `measures`) into a session, return session_id |
| `start_practice` | W3 | `load_score` + `start_monitoring` in one call (`part`, `tempo_bpm`, `measures`); no orphan session if the mic fails |
| `describe_score` | W2 | Shared core tool: title, key, tempo, parts with IDs and ranges, without loading a session |
| `start_monitoring` | B | Open mic stream for a session (JSON text only, no `structuredContent`); `source: "pushed"` takes Practice Coach browser audio instead (option B) |
| `get_current_position` | B | Current measure/beat/pitch/accuracy from active session |
| `stop_monitoring` | B | Stop stream, return summary (with `highlights` and per-note `notes`), clean up session (`timed_out: true` if the idle timeout closed it); JSON text plus matching `structuredContent` |
| `list_sessions` | B | Open sessions: part, state (`loaded`/`monitoring`/`failed`), idle seconds; JSON text only, no `structuredContent` |
| `get_score_for_session` | Apps | App-only (`visibility: ["app"]`): the session's MusicXML for the Practice Coach (`session_id` only, no paths) |
| `push_audio_chunk` | Apps | App-only: `{session_id, pcm_b64, sample_rate}` (16-bit LE mono PCM) for a pushed session → position snapshot |
| `list_capabilities` | — | Server metadata, pitch backend and version |
| `health_check` | — | Runtime dependency status; `structuredContent` health report, linked to `ui://pitch/setup-doctor` |

---

## Environment

- **Primary pitch backend:** `librosa.pyin`: pure Python, no system deps, excellent for voice
- **Real-time (Phase B):** `sounddevice` + YIN autocorrelation in worker thread, or audio the
  Practice Coach pushes from the browser (no PortAudio needed)
- **System dep:** `libportaudio2` required at runtime for real-time streams (Phase B only).
  Offline analysis (Phase A / `analyze_recording`) has no system deps.
- **Python 3.12+**; `asyncio_mode = "auto"` in pytest config
- **MXL fixtures:** `../tests/fixtures/scores/` (12 SATB files, original, generated)

---

## Additional Server Rules

- Manual microphone tests use `@pytest.mark.manual` and require real hardware.
- The audio callback must never do I/O, locking or heavy computation; queue chunks to a
  `queue.Queue` only.

---

## Known Gotchas

- **`crepe` fails to build under uv** (missing `pkg_resources`) — keep as manual opt-in only;
  do not add it to default dependencies.
- **`aubio` has no Python 3.13 wheel** and requires `libportaudio2` + `libsamplerate` — use
  `librosa` instead for all pitch detection.
- **`sounddevice` streams fail at runtime** if `libportaudio2` is absent. Phase B real-time
  features simply won't work on machines without it; Phase A is unaffected.
- **This is the only stateful server.** Sessions are held in the module-level `SessionRegistry`
  (`engine._registry`), which has its own lock. Use `threading.Lock` to protect shared state accessed
  by the worker thread and tool handlers. Never do I/O or take a lock inside the audio callback —
  only queue chunks.
- **Idle sessions are reaped.** A `Reaper` daemon thread (started by the first `load_score`) calls
  `registry.reap(clock())` every 30 s and closes sessions idle longer than
  `PITCH_SESSION_IDLE_MINUTES` (default 10, `0` = off, read once at import). Activity = creation,
  `start_monitoring`, `get_current_position`, and voiced audio reaching the session
  (`ScoreSession.on_singing`, set by `SessionRegistry.add`). Timed-out summaries are kept 1 h for
  `stop_monitoring` (`timed_out: true`). Test with an injected fake clock and `reap(now)`, never
  with real waits; `tests/conftest.py` stops the reaper thread at the end of the run.
- **Score paths go through the core.** `server._reference_score()` calls
  `sheet_music_mcp_core.references.load_score()` (read roots: `SHEET_MUSIC_OUTPUT_ROOT`, client
  MCP roots, `SHEET_MUSIC_INPUT_ROOTS`), then the same `validate_musicxml()` inline text gets.
  Never open a score path yourself. The core function is imported as `read_score` because
  `engine.load_score` (the session tool) has the same name. The schemas of `analyze_recording` and `load_score` carry both `anyOf` (`part` / `part_id`; `start_practice` takes `part` only) and
  `oneOf` (`musicxml` / `musicxml_path`) at the top level.
- **`audio_path` is confined to the read roots (W2-3, owner decision 2026-12-21).** Output root,
  client MCP roots and `SHEET_MUSIC_INPUT_ROOTS`, through the core `paths.open_confined_input` in
  `server._open_audio`, which opens the file once without following a symlink swapped in after the
  check; outside (or swapped) is `INVALID_PARAMETER` ("audio_path must be inside one of the allowed
  folders"). The header check, limits and analysis read that open file; never reopen the name
  (`engine.analyze_recording` and `detect_pitches` take a binary file object or a path). Cases are
  in `tests/test_audio_open_once.py` too. Tests that write audio to `tmp_path` take the
  `audio_root` fixture (`tests/conftest.py`), which sets `SHEET_MUSIC_INPUT_ROOTS` to `tmp_path`;
  cases are in `tests/test_audio_roots.py`. Engine functions (`analyze_recording`,
  `detect_pitches`) do not confine: call them only with a confined path.
- **`analyze_recording` accepts 16-bit PCM WAV only**, judged by the header (`wave` module), not the
  extension. Then `utils.check_audio_limits` refuses (`FILE_TOO_LARGE`) a file over
  `PITCH_MAX_AUDIO_BYTES` (default 200 MiB, by `stat`) or longer than `PITCH_MAX_AUDIO_SECONDS`
  (default 1800, from the header), read per call; invalid values fall back with a warning, like
  `PITCH_SESSION_IDLE_MINUTES`. Errors name `audio_path`, never the path (logged instead). Tests that only need an accepted path write one with `tests/wav_files.pcm_wav`.
- **`measures` cuts the score in the engine** (`_select` / `ScoreSession.__init__`: core
  `select_measures(text, measures)` before `extract_part_notes`). The timeline starts at
  0 s at `start`; measures keep printed numbers; `measure_count` counts from `start` (bar 1 without
  `measures`). The server passes `measures` only when given (`_measures(arguments)`), so existing
  engine calls and fakes are untouched.
- **Tempo comes from the core `tempos.tempo_map`**, in quarter notes per minute (a 6/8 dotted-quarter
  mark is converted; a cut score's bare `<sound tempo>` is read), else 120. `tempo_bpm` overrides
  are quarter notes per minute too, 20..400.
- **`start_practice` must not leave an orphan.** If `start_monitoring` raises, `_discard` removes
  the session and calls `stop()`. A stream that opened but failed to start is closed by
  `SoundDeviceSource.start()` itself before it raises.
  Tests fake `sounddevice` via `sys.modules` (`tests/test_practice.py`); never open a real mic.
- **Highlights take both result shapes.** Offline results use `expected` and are one per note
  (never merged); live entries use `expected_note`, carry `note_index` and are one per frame;
  consecutive live entries of the same note are merged into one note with the median of its stable middle (the
  onset skipped, `aligner.stable_median`, FR-15). The summary lists those notes as `notes`; the
  Rehearsal Studio Coach counts them.
- **Audio comes through an `AudioSource`.** `ScoreSession.start(tempo_bpm, source=None)` takes
  any object with `start(sink)` / `stop()` / `close()`; the default is the module factory
  `engine.server_mic_source` (`SoundDeviceSource`, which owns the stream, the queue and the worker).
  `start_monitoring(..., source="pushed")` opens `engine.pushed_source()` (`PushedChunkSource`)
  instead. The server-mic call stays `session.start(tempo_bpm=...)` with no `source` keyword, so
  fakes of `ScoreSession.start` written for it keep working. Tests inject a recording source or
  `PushedChunkSource(clock=FakeClock())` (`tests/test_audio_source.py`, `tests/test_pushed_audio.py`).
- **Pushed audio is analyzed on the handler's thread**, not queued: the `push_audio_chunk` reply
  already reflects its chunk, and nothing can pile up. Limits: 8 000–48 000 Hz, a chunk at most
  `int(rate * 1.25) * 2` bytes (checked on the base64 length before decoding), 25 pushes per second
  per session. Never persist pushed audio; `stop()` replaces the analysis window.
- **The live YIN must interpolate at the dip's minimum.** It used to interpolate at the first lag
  below the threshold and read every note ~40 cents flat; `test_audio_source.py` pins E2–A5 within
  3 cents. With no dip below 0.15 it takes the first dip within 0.05 of the deepest (not the global
  minimum, which is often a subharmonic) and reports a lower confidence. Windows under -50 dBFS RMS
  (`MIN_RMS`) are unvoiced; do not raise that gate without the quiet-singer tests.
- **The Practice Coach declares `permissions={"microphone": {}}`** on `PRACTICE_COACH`; the registry
  sends it as the resource's `_meta.ui.permissions.microphone` in `resources/list` and `resources/read`
  (pinned in `tests/test_practice_coach.py`).
- **Accuracy thresholds:** on_pitch = ±25 cents; sharp = >+25 cents; flat = <−25 cents.
- **Session cleanup:** `stop_monitoring` must delete the session. A second call returns
  `SESSION_NOT_FOUND`.
- **Offline grading is in warped time, not raw recording time** (PIT-1). `warping.assign_frames`
  assigns frames to notes in order with a capped pitch cost and a skip cost (no DTW: a full-coverage
  path forced unsung notes onto frames and tied wrong notes to later ones), fits a warp from frames
  within 50 cents of their note, and gates each note in warped time. Under 20% matching frames the
  warp is the identity, the old behavior.
- **Phase B position is audio-driven, not wall-clock.** `follower.NoteFollower` picks the note by
  pitch (confirmed over 2 frames), moves repeated pitches by its clock or a re-onset, and goes back
  only to a note that has no frames yet. Frames live per note in `take.TakeHistory`; the summary
  grades them at stop and lists every note, unsung ones as `no_signal`.
- **`octave_shift` defaults to `"auto"`.** Offline it is chosen from the whole take; live it settles
  after 6 confirming frames at the start of the take and stays for the take.
- **Blocking work leaves the event loop** through the core's `blocking.run_blocking` (Core C6): analysis,
  score loading, starting and stopping, pushed chunks.

---

## Claude Desktop Config

```json
{
  "mcpServers": {
    "pitch": {
      "command": "uv",
      "args": ["--directory", "/path/to/pitch-mcp", "run", "pitch-mcp"]
    }
  }
}
```

---

## When You Finish Work

Update these documents so the next session starts with accurate information:
1. `docs/HANDOVER.md`, when present: check off done items, add new gotchas, update status
2. `docs/PLAN.md`, when present: check off phase items, note changed decisions
3. `docs/requirements.md`: update if behavior or interfaces changed
4. `docs/architecture.md`: update if implementation structure changed
5. `AGENTS.md` (this file): update status markers
