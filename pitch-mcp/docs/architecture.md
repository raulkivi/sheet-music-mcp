# pitch-mcp — Technical Architecture

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

> The Practice Coach page lives in `ui/apps/practice-coach/` (not in this package): `coach.ts`
> (behavior over ports), `audioCapture.ts` (AudioWorklet PCM capture), `polling.ts` (adaptive
> scheduler), `status.ts` / `meter.ts` / `history.ts` (pure), `scoreStage.ts` + `scoreMap.ts`
> (score and cursor), `dom.ts` / `scoreDom.ts` (markup).
> See requirements IR-5b. The Setup Doctor page (`ui://pitch/setup-doctor`) is the shared one from
> `ui/apps/setup-doctor/`; `health_check` links it.
> The Rehearsal Studio page is not served here (STU-1); the local Studio host calls these tools
> instead.

## Overview

pitch-mcp is the most complex server in the sheet-music-mcp pipeline. It has two modes of operation:

- **Phase A — Offline analysis:** accepts a pre-recorded WAV file and a reference MusicXML score; returns a per-note pitch accuracy report
- **Phase B — Real-time monitoring:** opens the microphone, tracks the singer's position in the score live, and reports pitch accuracy on demand via polling

The server is stateful in Phase B: sessions live in a module-level `SessionRegistry` until they are stopped, the idle timeout closes them (`PITCH_SESSION_IDLE_MINUTES`, default 10), or the process ends.

---

## Component Diagram

```mermaid
flowchart TD
  client["<b>MCP Client</b>"]
  server["<b>server.py</b><br/>list_tools() → 12 tool definitions<br/>call_tool() → dispatches to engine<br/>_active_backend() → reads PITCH_BACKEND env var<br/>_check_microphone() → queries sounddevice devices"]
  engine["<b>engine.py</b><br/><i>Phase A (offline)</i><br/>analyze_recording()<br/><i>Phase B (real-time)</i><br/>AudioSource: SoundDeviceSource (server mic),<br/>PushedChunkSource (browser mic)<br/>PitchFrames (rolling YIN, one frame per hop)<br/>ScoreSession: start(source) / get_position() / stop()<br/>load_score() / start_monitoring(source)<br/>push_audio_chunk() (app-only, pushed mode)<br/>start_practice() (both, no orphan on error)<br/>get_position() / stop_monitoring()<br/>list_sessions()<br/>_registry: SessionRegistry (+ Reaper thread)"]
  detector["<b>pitch_detector</b><br/>detect_pitches<br/>_detect_librosa<br/>_detect_crepe"]
  utils["<b>utils.py</b><br/>extract_part_notes()<br/>_build_metronome_map()<br/>_offset_to_seconds()<br/>hz_to_note()<br/>note_name_to_hz()<br/>validate_audio_path()<br/>validate_musicxml()"]
  aligner["<b>aligner.py</b><br/>align()<br/>detect_octave_shift()<br/>summarize()<br/>highlights()"]
  warping["<b>warping.py</b><br/>assign_frames()<br/>time_warp()<br/>note_in_time()"]
  follower["<b>follower.py</b><br/>NoteFollower"]
  take["<b>take.py</b><br/>TakeHistory"]
  core["<b>sheet_music_mcp_core</b><br/>tempos.tempo_map<br/>sounding.sounding_pitches<br/>measures.select_measures"]
  subgraph libs["Python libraries"]
    librosa["librosa (pYIN)"]
    sounddevice["sounddevice"]
    music21["music21"]
    numpy["numpy / scipy"]
  end
  client -->|stdio JSON-RPC| server
  server --> engine
  engine --> detector
  engine --> utils
  engine --> aligner
  engine --> follower
  engine --> take
  aligner --> warping
  utils --> core
```

---

## Module Responsibilities

### `server.py`

MCP protocol layer. Contains no analysis logic.

- Registers twelve tools: `analyze_recording`, `load_score`, `start_practice`, `describe_score` (shared, from `sheet_music_mcp_core.references`), `start_monitoring` (`source: server_mic | pushed`), `get_current_position`, `stop_monitoring`, `list_sessions`, `get_score_for_session` (app-only), `push_audio_chunk` (app-only), `list_capabilities`, `health_check`
- MCP Apps: `PRACTICE_COACH` (`ui://pitch/practice-coach`, with the `microphone` permission) and `SETUP_DOCTOR` (`ui://pitch/setup-doctor`, core `setup_doctor_resource("pitch")`) in a `UiRegistry` over `PackageAssetSource("pitch_mcp")`, served with `make_resource_handlers`; `meta_for()` drops the links while the HTML is not packaged. `call_tool_result()` returns `CallToolResult` for the tools in `_RESULT_TOOLS`: structured tools include `stop_monitoring` through `STOP_OUTPUT_SCHEMA`; `start_monitoring` and `list_sessions` remain JSON-text tools. `call_tool()` keeps returning the content blocks
- `analyze_recording`, `load_score` and `start_practice` take `measures` (`MEASURES_PROPERTY` from `sheet_music_mcp_core.measures`); `_measures(arguments)` passes it to the engine only when given, so calls without it are unchanged
- Resolves the score of `analyze_recording`, `load_score` and `start_practice` with `_reference_score()`: the core's `references.load_score()` (inline `musicxml`, or `musicxml_path` confined to the read roots, `.mxl` unpacked) followed by the same `validate_musicxml()` check inline text always had. The engine still receives MusicXML text, so it is unchanged
- `call_tool(name, arguments, ctx=None)` is wired with `make_handlers(..., pass_context=True)` so `load_score` can ask the client for its MCP roots
- Reads `PITCH_BACKEND` environment variable; defaults to `"librosa"`
- Checks microphone availability via `sounddevice.query_devices()`
- Converts engine results and `ProcessingError` exceptions to `TextContent` JSON
- Entry point via `mcp.server.stdio.stdio_server()`

### `presenter.py`

Turns engine results into `(content, structured_content)` for the Practice Coach tools. `content`
is the JSON text the tools always returned; `structured_content` carries the same data (for the
session openers, `engine.describe_session()`, which adds `tempo_bpm`). Output schemas live here.
No engine logic. `present_pushed_position()` gives `push_audio_chunk` the position snapshot as
`structured_content` and one short line of text, never the audio. `present_stop()` keeps the
legacy summary JSON in `content` and publishes the same `{session_id, timed_out, summary}` in
`structured_content` for the Studio's opaque host boundary.

The Rehearsal Studio imports the `PracticeCoach`, `PollScheduler`, `ScoreStage`,
`AudioWorkletCapture`, history and report readers. Its adapter calls every pitch tool through
`StudioHost`, drops late position replies, pauses pushed chunks while hidden and switches an
interrupted browser stream to server capture. The bounded per-bar history is translated into
structured findings without putting score XML or microphone audio in assistant text.

### `engine.py`

Session management and offline analysis orchestration.

**Phase A:**

| Function | Description |
|----------|-------------|
| `analyze_recording(audio_path, musicxml_str, part_id, measures=None, octave_shift=None)` | Full offline pipeline: validate -> cut to `measures` -> extract notes -> detect pitches -> detect the octave shift (`None`) -> align -> summarize (with highlights); reports `octave_shift` |
| `check_tempo_bpm(tempo_bpm)`, `parse_octave_shift(value)` | Input checks: tempo 20..400 quarter notes per minute; octave shift `"auto"`, -1, 0, 1 (`INVALID_PARAMETER` otherwise) |
| `_select(musicxml_str, measures)` | `select_measures(text, measures)`; unchanged text for `None`, `INVALID_PARAMETER` + hint for a bad range |

**Phase B:**

| Class / Function | Description |
|-----------------|-------------|
| `AudioSource` (protocol) | Where a session's audio comes from: `start(sink)` delivers mono float32 chunks at 22 050 Hz to `sink`, `stop()`, `close()` (both idempotent). Raises `ProcessingError` if it cannot open |
| `SoundDeviceSource(max_queued_blocks=128)` | Server microphone (option A): `sd.InputStream(22050 Hz, mono, float32, blocksize 512)`; if the device refuses 22 050 Hz it opens at the device's default rate and resamples (`_LinearResampler`, PIT-14). The callback only queues blocks (bounded; full queue drops and counts the block); a daemon worker hands them to the sink and records a sink error in `error` instead of dying silently. A stream that opened but failed to start is closed before the error |
| `PushedChunkSource(clock, max_pushes_per_second)` | Browser microphone (option B): `push(pcm_b64, sample_rate)` checks the limits, decodes 16-bit LE PCM, resamples (`_LinearResampler`, streaming, continuous across chunks) and calls the sink on the caller's thread |
| `server_mic_source`, `pushed_source` | Module-level factories (dependency inversion); tests replace them |
| `PitchFrames(min_rms=MIN_RMS)` | The analysis every source feeds: a 2048-sample rolling window, one `(freq, confidence, elapsed_sec)` per 512-sample hop, elapsed = hops x 512 / 22 050 (audio time). A window below `MIN_RMS` (0.003, about -50 dBFS) is unvoiced |
| `_yin_pitch(buf, sr)` | Vectorized (FFT) YIN: difference function, CMND, first dip below 0.15, else the first dip within 0.05 of the deepest (noisy audio, lower confidence); the raw difference minimum inside the dip, parabolic interpolation |
| `ScoreSession(musicxml, part_id, measures=None, octave_shift=None)` | One active monitoring session (UUID, note sequence, audio source). Cuts the score to `measures` first; `measure_count` = last note's measure - first practiced bar (`measures[0]`, else 1) + 1. `state` is `loaded`, `monitoring` or `failed`; `on_singing` is called for each voiced chunk (the registry marks activity) |
| `ScoreSession.start(tempo_bpm, source=None)` | Releases a previous source first, then a fresh `NoteFollower`, `TakeHistory` and `PitchFrames` (PIT-6); `source.start(self._feed)` (default `server_mic_source()`); the session keeps the source only once it started |
| `ScoreSession._feed(chunk)` | The sink: `PitchFrames.feed` -> `_process_pitch_frame` per frame; an exception marks the session failed (`get_position` then raises `PROCESSING_FAILED`) |
| `ScoreSession.audio_source`, `is_monitoring` | The started source (None when loaded); monitoring = a source is set |
| `ScoreSession.get_position()` | Thread-safe read of current position dict; before any pitch, the first note's measure, beat and name |
| `ScoreSession.stop()` | Take the source under the lock; `stop()` then `close()` (each attempted); drop the analysis window; summarize the take, every note of the selection listed |
| `ScoreSession._process_pitch_frame(freq, confidence, elapsed_sec)` | Per-frame update: `NoteFollower.voiced` / `unvoiced` picks the note; the frame is stored in `TakeHistory` under it (with any frames the follower hands to the new note) and graded for `_current_position` |
| `SessionRegistry` | Open sessions, their last-activity times and the timed-out summaries; `add`, `get`, `touch`, `remove`, `list`, `reap(now)`, `expired_minutes`, `pop_expired`. Injected `clock` (default `time.monotonic`) |
| `Reaper` | Daemon thread: `registry.reap(clock())` every 30 s; injected `sleep` and `stop_event` |
| `idle_minutes_from_env()` | Parse `PITCH_SESSION_IDLE_MINUTES` (default 10, `0` = off, invalid → warning + 10) |
| `load_score(musicxml, part_id, measures=None)` | Create ScoreSession; `_registry.add`; start the reaper on first use; return session_id |
| `start_monitoring(session_id, tempo_bpm, source="server_mic")` | Unknown `source` → `INVALID_PARAMETER`; `_registry.touch`; `session.start(tempo_bpm)` (server mic) or `session.start(tempo_bpm, source=pushed_source())`; touch again. A pushed result adds `source: "pushed"` |
| `push_audio_chunk(session_id, pcm_b64, sample_rate)` | `_registry.touch`; the session's source must be a `PushedChunkSource` (else `INVALID_PARAMETER`); `source.push(...)`; return `session.get_position()` |
| `start_practice(musicxml, part_id, tempo_bpm=None, measures=None)` | `load_score` then `start_monitoring`; their fields merged. If starting fails, `_discard` removes and stops the session, then the error is re-raised |
| `get_position(session_id)` | `_registry.touch`; session.get_position() |
| `stop_monitoring(session_id)` | `_registry.remove` + session.stop() (`timed_out: false`), else the timed-out summary (`timed_out: true`), else `SESSION_NOT_FOUND` |
| `list_sessions()` | `{idle_timeout_minutes, sessions: _registry.list()}` |

### `pitch_detector.py`

Pitch detection from audio files.

| Function | Description |
|----------|-------------|
| `detect_pitches(audio_path)` | Dispatch to librosa or crepe backend |
| `_detect_librosa(audio_path)` | librosa pYIN pitch detection; returns voiced frames only |
| `_detect_crepe(audio_path)` | crepe CNN pitch detection (optional; requires TensorFlow) |
| `get_backend()` | Return `PITCH_BACKEND` env var or `"librosa"` |

### `aligner.py`

Maps detected pitch sequence against the reference note sequence.

| Function | Description |
|----------|-------------|
| `align(detected, note_sequence, octave_shift=0)` | Frames assigned to notes in order (`warping.assign_frames`), placed in warped time, gated per note; per-note accuracy |
| `detect_octave_shift(detected, note_sequence)` | -1, 0 or +1: the shift whose assignment matches clearly more frames (1.5 times and at least 30% of frames) than no shift |
| `summarize(results)` | Aggregate per note (`note_summaries`): measures where the take was heard, average cents, histogram, `highlights(results)`, `notes` |
| `stable_middle(readings)` / `stable_median(cents)` | A note's time-ordered readings without the onset (first quarter, kept whole below four readings); their median is the note's deviation (FR-15) |
| `note_summaries(results)` | One `{measure, beat, expected, cents, status}` per note; consecutive live entries of one note (same `note_index`, measure, beat, pitch) merged with the stable median; per-note offline results never merged |
| `highlights(results, *, threshold=25, min_run=2, limit=3)` | Merge consecutive entries of one note (same measure, beat and `expected` / `expected_note`) into its stable-middle median cents; runs of ≥ `min_run` notes all flat or all sharp (no_signal or on-pitch ends a run); top `limit` by notes × \|avg cents\| as `{direction, measures, notes, avg_cents, text}` |
| `_hz_to_cents_deviation(sung, expected)` | `1200 * log2(sung / expected)` |
| `_classify(cents, threshold=25)` | `"on_pitch"` / `"sharp"` / `"flat"` |

### `warping.py`

Offline frame-to-note assignment and time warp (PIT-1). No MCP imports.

| Function | Description |
|----------|-------------|
| `monotonic_assignment(query_midi, ref_midis, skip_cost, extra_cost)` | Left-to-right dynamic program: each frame goes to a note at or after the previous frame's note; pitch cost capped at 1 semitone, skipping a note costs 3 |
| `assign_frames(...)` | Two passes: a strict pass anchors the warp, a second pass adds a time cost against it |
| `time_warp(...)` / `piecewise_linear` | From frames matching their note within 50 cents, one anchor per run of equal pitches (median frame time to the run's middle), slopes 0.5..2; identity when under 20% of frames match |
| `place_frames`, `note_in_time` | Frames that do not match are placed by warped time; a note's frames count only inside its window widened by max(0.15 s, 75% of its length) |

### `follower.py`

`NoteFollower(notes, tempo_ratio, octave_shift)` follows a live take by pitch (PIT-2..PIT-4, PIT-9):
`voiced(elapsed, hz)` returns a `FollowStep(index, reassign, skipped)`; `unvoiced(elapsed)` marks
breaths and re-onsets. Its clock starts at the first matching frame and re-anchors on each move.
A move ahead needs 2 confirming frames within 75 cents (lookahead 4 notes, a cost per skipped
note); repeated pitches move by the clock or a re-onset; after 8 mismatching frames it falls back
to the clock; it goes back (lookback 2, 8 frames) only to a note without frames. With
`octave_shift=None` it picks -1, 0 or +1 from the first 6 confirming frames and keeps it.

### `take.py`

`TakeHistory` keeps a live take's voiced frames as `(freq, confidence)` per note (PIT-13), at most
4096 per note (every other one dropped past that). `move_last` hands frames to another note,
`skip` marks a note passed over, and `entries(grade, unsung, notes)` grades the frames when the
summary is built and lists every note without frames as unsung.

### `utils.py`

Score parsing, time conversion, and validation.

| Function | Description |
|----------|-------------|
| `extract_part_notes(musicxml, part, voice=None)` | Parse score; resolve the part (ID, name or voice) by position against stable MusicXML IDs; expand repeats (written order and a logged warning if that fails), keep one voice (the first by default), merge ties, skip grace notes, take each note's sounding pitch (`sheet_music_mcp_core.sounding`); return `(PartInfo, notes)` |
| `extract_note_sequence(musicxml, part)` | Notes only (`extract_part_notes(...)[1]`) |
| `_build_metronome_map(score)` | List of `(offset_ql, sec_per_ql)` from the core `tempos.tempo_map` (quarter notes per minute, so a dotted-quarter beat in 6/8 is converted; `<sound tempo>` included), else 120 |
| `_offset_to_seconds(offset_ql, map)` | Convert score offset (quarter notes) to wall-clock seconds |
| `_offset_to_measure_beat(element, part)` | Extract `(measure_number, beat)` from element context |
| `hz_to_note(hz)` | Convert Hz to `(note_name, cents_deviation)` |
| `note_name_to_hz(name)` | Convert `"A4"` → 440.0 Hz |
| `classify_accuracy(cents, threshold)` | `"on_pitch"` / `"sharp"` / `"flat"` |
| `validate_audio_path(path)` | Exists; the header says 16-bit PCM WAV (the `wave` module), whatever the extension |
| `validate_musicxml(xml)` | Non-empty; contains score element |
| `validate_session_id(sid)` | Non-empty string |

---

## Phase A: Offline Analysis Data Flow

```mermaid
flowchart TD
  start["analyze_recording(audio_path, musicxml, part, measures, octave_shift)"]
  confine["server._open_audio: core open_confined_input<br/>(read roots, opened once, no symlink followed)"]
  check["validate_audio_source: 16-bit PCM WAV header<br/>check_audio_limits: size and duration"]
  select["_select: core select_measures (bars start..end)"]
  extract["utils.extract_part_notes: repeats expanded, one voice,<br/>ties merged, sounding pitch, core tempo map"]
  detect["pitch_detector.detect_pitches: librosa pYIN C2..C7, hop 512"]
  shift["aligner.detect_octave_shift (octave_shift auto)"]
  assign["warping.assign_frames: ordered DP, then time warp from matching frames"]
  grade["per note: frames inside the warped window,<br/>stable-middle median, cents, status"]
  summary["aligner.summarize: per-note histogram, measures heard,<br/>average cents, highlights, notes"]
  start --> confine --> check --> select --> extract --> detect --> shift --> assign --> grade --> summary
```

`server._open_audio` opens `audio_path` inside the read roots (output root, client MCP roots,
`SHEET_MUSIC_INPUT_ROOTS`) at the tool boundary with the core `open_confined_input`, and every later
step reads that one open file: the header check (`utils.validate_audio_source`), the limits
(`utils.check_audio_limits`) and the analysis (`engine.analyze_recording` and
`pitch_detector.detect_pitches` accept a binary file object as well as a path; librosa and the
`wave` module read it from its start). Outside the roots, or a symlink swapped in after the check,
is `INVALID_PARAMETER`. The engine does not confine: call it only with a confined path or a file
opened by the server.

A note whose frames fall outside its window (max(0.15 s, 75% of its length) either side, in warped
time) is `no_signal`; a note with weak detections that slipped an octave is `uncertain`.

---

## Phase B: Real-Time Monitoring Architecture

### Session Lifecycle

```
load_score(musicxml, part_id, measures=None)
  → create ScoreSession(musicxml, part_id, measures)
       ├─ session_id = str(uuid4())
       ├─ musicxml = select_measures(musicxml, measures)   ← timeline starts at start
       └─ info, note_sequence = extract_part_notes(musicxml, part_id)
  → _registry.add(session)            ← creation counts as activity
  → _ensure_reaper()                  ← first call starts the Reaper thread (not if timeout = 0)
  → return {session_id, part_id, part_name, measure_count, duration_seconds}

start_monitoring(session_id, tempo_bpm, source="server_mic")
  → session = _registry.touch(session_id)   ← activity
  → session.start(tempo_bpm[, source=pushed_source()])
       ├─ _frames = PitchFrames()
       ├─ source.start(sink=session._feed)
       │    SoundDeviceSource: open sounddevice.InputStream(
       │       samplerate=22050, channels=1, blocksize=512, callback=_audio_callback)
       │       stream.start(); spawn the worker thread (queue → sink)
       │    PushedChunkSource: remember the sink; audio arrives with push_audio_chunk
       └─ session._stream = source        ← only once it started
  → return {status: "started", session_id[, source: "pushed"]}

push_audio_chunk(session_id, pcm_b64, sample_rate)      ← app-only, pushed sessions
  → session = _registry.touch(session_id)   ← activity
  → source = session.audio_source; not a PushedChunkSource → INVALID_PARAMETER
  → source.push(pcm_b64, sample_rate)       ← under the source's lock, on the handler's thread
       ├─ sample_rate in 8000..48000, base64 length ≤ the byte limit, ≤ 25 pushes in the last second
       ├─ base64 → int16 LE → float32 / 32768
       ├─ _LinearResampler → 22050 Hz
       └─ sink(samples) = session._feed → PitchFrames → _process_pitch_frame
  → return session.get_position()           ← already reflects this chunk

start_practice(musicxml, part_id, tempo_bpm, measures)
  → loaded = load_score(musicxml, part_id, measures)
  → started = start_monitoring(loaded.session_id, tempo_bpm)
       on any error: _discard(session_id)  ← _registry.remove + session.stop(); no orphan
  → return {**loaded, **started}

get_current_position(session_id)
  → session = _registry.touch(session_id)   ← activity
  → session._lock.acquire()
  → return copy of session._current_position
  → session._lock.release()

stop_monitoring(session_id)
  → session = _registry.remove(session_id)
  → session.stop()
       ├─ take _stream (the source) under session._lock (safe if the reaper races us)
       ├─ source.stop(); source.close()   ← SoundDeviceSource: stop event, stream stop/close, join worker
       ├─ _frames = PitchFrames()          ← no audio outlives the take
       └─ summarize(take entries): per-note counts plus highlights; unsung notes are no_signal
  → return {session_id, summary, timed_out: false}
  (not open but timed out < 1 h ago → return the stored summary with timed_out: true, once)
```

### Idle Timeout (Registry and Reaper)

```
Reaper thread (daemon, started by the first load_score)
  loop:
    sleep(30 s)                      ← default: stop_event.wait, so stop() wakes it at once
    if stop_event set: exit
    registry.reap(clock())

SessionRegistry.reap(now)
  with registry lock:
    drop _expired entries older than 1 h
    if idle_minutes == 0: return []
    idle = sessions with now − last_active > idle_minutes × 60
    move each from _sessions to _expired[sid] = (now, idle_minutes, session)
  without the lock (streams close slowly; tool calls are not held up):
    result = session.stop()          ← closes the microphone stream, joins the worker
    _expired[sid].result = result    ← the session object itself is dropped
```

- **Activity** is creation, `start_monitoring`, `get_current_position` (`touch`) and voiced audio
  reaching the session (`on_singing`, PIT-11). Loaded but never started sessions expire too.
- **After a reap**, `get_current_position` and `start_monitoring` raise `SESSION_NOT_FOUND` with a
  `hint` ("timed out after N minutes idle; call stop_monitoring for the summary …").
  `stop_monitoring` pops the stored summary and adds `timed_out: true`. If it arrives while the
  reap is still closing the stream, it calls `session.stop()` itself; `stop()` is safe to call twice.
- **`PITCH_SESSION_IDLE_MINUTES`** is read once at import. `0` disables reaping and the thread.
- **Testing:** the clock, the sleep and the stop event are injected, so unit tests call
  `reap(now)` and `Reaper.run()` directly with a fake clock and never wait on real time.

### Audio Sources and Pitch Frames (YIN Autocorrelation)

`ScoreSession` depends on the `AudioSource` protocol (proposal §6.4: L and D). Both sources deliver
mono float32 at 22 050 Hz to the same sink, `ScoreSession._feed`:

| Source | Thread that runs the analysis | Why |
|---|---|---|
| `SoundDeviceSource` | its daemon worker (callback → `queue.Queue` → worker → sink) | the PortAudio callback must stay deadline-safe |
| `PushedChunkSource` | the `push_audio_chunk` handler, synchronously | the push's reply already reflects its chunk (one round trip pushes and polls), and no queue can grow behind a slow analysis |

The proposal sketched the pushed source as a queue for the existing worker; feeding synchronously
was chosen instead for the two reasons in the table. Analysis costs about 5 ms per hop, so a
100 ms push (about 4 hops) takes about 20 ms.

```mermaid
flowchart TD
  chunk["chunk (float32, 22 050 Hz)"]
  frames["PitchFrames.feed: window 2048, hop 512"]
  gate{"RMS below -50 dBFS?"}
  yin["_yin_pitch: FFT difference, CMND,<br/>dip below 0.15 or the noisy-dip fallback"]
  follow["NoteFollower.voiced / unvoiced"]
  take["TakeHistory.add under the note"]
  position["_current_position (graded frame)"]
  chunk --> frames --> gate
  gate -- yes --> follow
  gate -- no --> yin --> follow --> take --> position
```

Interpolating from the dip's first sample below the threshold rather than its minimum read every
note 30-50 cents flat; the minimum of the raw difference inside the whole dip is used instead.
When no dip falls below 0.15 (noise), the first dip within 0.05 of the deepest is taken, with
confidence `1 - cmnd`, so noisy frames grade `uncertain` instead of reporting a subharmonic.

The follower, not the clock, decides the note (`follower.py` above). The score's tempo map gives
the expected note lengths; a `tempo_bpm` override scales them by `tempo_bpm / nominal_bpm`. A
frame is graded against the chosen note moved by the octave shift in use. Frames above 2100 Hz or
below 50 Hz, or with confidence under 0.3, are unvoiced.

**The audio callback is minimal** — it only puts chunks into `SoundDeviceSource`'s queue and returns immediately. All computation happens in the worker thread, keeping the PortAudio callback deadline-safe.

**Pushed audio limits** (proposal §7): `sample_rate` 8 000–48 000 Hz; a chunk at most
`int(sample_rate × 1.25) × 2` bytes, checked on the base64 length before decoding; at most 25
accepted pushes per second per session (sliding one-second window on an injected clock; refused
pushes do not count). Violations are `INVALID_PARAMETER` with the limit in the `hint`; undecodable
or odd-length PCM is `INVALID_INPUT`. Nothing is written to disk; the source keeps only the
resampler's last sample and phase, and the session only the 2048-sample window, cleared at stop.

---

## Pitch Detection Algorithms

### Primary: librosa pYIN (offline)

Probabilistic YIN — a state-of-the-art algorithm for singing voice pitch tracking.

```python
f0, voiced_flag, voiced_prob = librosa.pyin(
    y,
    fmin=librosa.note_to_hz("C2"),   # 65 Hz (low bass)
    fmax=librosa.note_to_hz("C7"),   # 2093 Hz (high soprano)
    sr=sr,
    hop_length=512                    # ~23 ms frame step at 22050 Hz
)
```

Returns one frequency estimate per hop. Only voiced (singing) frames are returned; unvoiced/silent frames are filtered.

### Real-time: YIN autocorrelation (Phase B)

Simple YIN with parabolic interpolation at the dip's minimum. Runs in the server-mic worker thread, or in the `push_audio_chunk` handler for pushed audio, with no external library dependencies.

**Why not pYIN for real-time?** librosa.pyin is batch-only (processes entire files). The real-time worker uses the simpler YIN algorithm which operates on short rolling windows.

### Optional: crepe (requires manual install)

A CNN-based pitch detector with excellent accuracy in noisy environments. Requires TensorFlow (~500 MB). Not installed by default because `pkg_resources` is missing from the build environment and the download is large.

```python
time, frequency, confidence, _ = crepe.predict(audio, sr, viterbi=True)
# filter by confidence >= 0.5
```

---

## Frequency / Note Conversion

All pitch arithmetic uses semitones and cents relative to A4 = 440 Hz:

```
MIDI float:    midi = 69 + 12 * log2(hz / 440)
Nearest MIDI:  midi_int = round(midi)
Cents dev:     cents = round(1200 * (midi - midi_int))
Note name:     MIDI_NAMES[midi_int % 12] + str(midi_int // 12 - 1)

Cents deviation between sung and expected:
  cents = round(1200 * log2(sung_hz / expected_hz))
```

Accuracy classification threshold: ±25 cents = `"on_pitch"`.

---

## Metronome Map and Time Conversion

`_build_metronome_map` reads the core `tempos.tempo_map(score)`: one `(offset_ql, quarter_bpm)`
per tempo change, in quarter notes per minute, so a 6/8 mark of 60 dotted quarters is 90 quarter
notes per minute (PIT-5). Each becomes `(offset_ql, 60 / quarter_bpm)` seconds per quarter note;
a score without a mark uses 120. `_offset_to_seconds` sums the segments up to an offset.

---

## Session State and Thread Safety

```
_registry: SessionRegistry             ← module-level
  _sessions: dict[str, ScoreSession]
  _last_active: dict[str, float]       (clock() of the last activity)
  _expired: dict[str, _Expired]        (timed-out summaries, kept 1 h)
  _lock: threading.Lock                (guards the three maps; held only for dict operations)
_reaper: Reaper | None                 ← daemon thread, started lazily

ScoreSession:
  session_id: str                  (UUID4)
  note_sequence: list[dict]        (immutable after load)
  _stream: AudioSource | None      (the started source; SoundDeviceSource owns stream, queue, worker)
  _frames: PitchFrames             (rolling YIN window; replaced at start and stop)
  _current_position: dict          (latest position, mutated by the sink)
  _lock: threading.Lock            (guards _current_position/_take)
  _follower: NoteFollower          (which note the take is on; replaced at start)
  _take: TakeHistory               (voiced frames per note, bounded; feeds stop()'s summary)
  _failure: Exception | None       (set when the sink failed; state "failed")
  _nominal_bpm: float              (score's own tempo, from its first MetronomeMark)
  _tempo_bpm: int | None           (start()'s override, 20..400 quarter notes per minute)
```

`_current_position` is written only by the sink (the server-mic worker, or the push handler under the source's lock) and read by `get_position()` (called from the MCP handler). Access is guarded by `_lock` to prevent torn reads.

Neither the registry lock nor `session._lock` is ever taken in the audio callback, which only
queues chunks. The reaper takes the registry lock briefly and stops sessions outside it.

---

## Error Handling

```json
{"error": "<message>", "error_code": "<CODE>"}
```

| Scenario | Code |
|----------|------|
| Audio file not found ("audio_path: file not found"; the path only in the server log) | `FILE_NOT_FOUND` |
| Audio that is not 16-bit PCM WAV (by header), or cannot be read ("audio_path: the file could not be read") | `UNSUPPORTED_FORMAT` |
| Recording over `PITCH_MAX_AUDIO_BYTES` (size by `stat`) or `PITCH_MAX_AUDIO_SECONDS` (WAV header), checked before any sample is read (`utils.check_audio_limits`) | `FILE_TOO_LARGE` |
| `tempo_bpm` outside 20..400, bad `octave_shift` | `INVALID_PARAMETER` |
| Audio processing failed in a live session | `PROCESSING_FAILED` |
| MusicXML parse failure | `INVALID_INPUT` |
| Part name not found | `INVALID_PARAMETER` |
| Unknown session ID | `SESSION_NOT_FOUND` |
| Session closed by the idle timeout (position / start) | `SESSION_NOT_FOUND` with a `hint` naming the timeout and `stop_monitoring` |
| Microphone unavailable / access denied | `PROCESSING_FAILED` |
| No pitch detected in recording | `PROCESSING_FAILED` |

---

## Key Dependencies

| Package | Role |
|---------|------|
| `librosa` ≥0.10 | pYIN offline pitch detection |
| `sounddevice` ≥0.4 | Real-time microphone input (requires `libportaudio2`) |
| `music21` ≥9.0 | MusicXML parsing, note sequence extraction |
| `numpy` ≥1.24 | Audio buffers, DSP arithmetic |
| `scipy` ≥1.10 | WAV file reading (crepe backend) |
| `mcp` | MCP protocol SDK |
| `sheet-music-mcp-core>=0.3.3,<0.4.0` | Shared error envelope, `ProcessingError`, handler wiring, score references and MCP Apps UI resources; see [docs/conventions.md](../../docs/conventions.md#shared-core-library) |

`crepe` (optional): CNN pitch detection. Manual install only. Requires TensorFlow.

---

## File Layout

```
pitch-mcp/
├── pyproject.toml
├── src/
│   └── pitch_mcp/
│       ├── __init__.py
│       ├── server.py          ← MCP layer (tool registration, dispatch, UI resource)
│       ├── presenter.py       ← content + structuredContent, output schemas
│       ├── health.py          ← health checks mapped to the shared report
│       ├── ui/assets/         ← practice-coach.html, setup-doctor.html; built by ui/ (gitignored, packaged)
│       ├── engine.py          ← Session management, offline analysis orchestration
│       ├── pitch_detector.py  ← librosa / crepe pitch detection
│       ├── aligner.py         <- Per-note grading, octave shift, summaries
│       ├── warping.py         <- Offline frame assignment and time warp
│       ├── follower.py        <- Live note follower
│       ├── take.py            <- Live take history per note
│       └── utils.py           ← Note sequence extraction, Hz↔note, metronome map
└── tests/
    ├── conftest.py         ← skips @integration/@manual unless requested via -m
    ├── test_server.py
    ├── test_engine.py
    ├── test_pitch_detector.py
    ├── test_aligner.py
    ├── test_utils.py
    ├── test_integration.py ← @pytest.mark.integration, runs against the fixture pair
    ├── test_manual.py      ← @pytest.mark.manual, requires a real microphone
    └── fixtures/
        ├── soprano_phrase.wav   ← synthetic (sine-tone) proxy, not a real recording
        └── reference.musicxml
```
