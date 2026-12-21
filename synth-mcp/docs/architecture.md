# synth-mcp — Technical Architecture

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Overview

synth-mcp is an MCP server that synthesizes WAV audio from MusicXML. It uses music21 to parse the score and extract MIDI, then pyfluidsynth to render MIDI to a WAV file using a soundfont. Every tool call is independent. The only state is the Practice Player's: an artifact store of finished WAVs and a score book of their MusicXML, both expiring after one hour and lost on restart.

Hosts that support MCP Apps also get the **Practice Player** (`ui://synth/practice-player`,
linked from `synthesize`) and **Setup Doctor** (`ui://synth/setup-doctor`, linked from
`health_check`). All HTML is built in `ui/` and packaged with this server. The Rehearsal Studio
page is not served here (STU-1); the local Studio host calls these tools instead.

---

## Component Diagram

```mermaid
flowchart TD
  client["<b>MCP Client</b>"]
  server["<b>server.py</b><br/>list_tools() → 8 tool definitions (2 app-only)<br/>call_tool() → load_score(), then dispatches to engine"]
  core["<b>sheet_music_mcp_core</b><br/>references → paths, scores"]
  engine["<b>engine.py</b><br/>parse_parts()<br/>extract_midi()<br/>synthesize_midi()<br/>_get_wav_duration()<br/>ProcessingError"]
  helpers["<b>practice.py</b>: gains, repeat, clicks, timbre, tune_midi()<br/><b>clip.py</b>: starting_pitches(), clip_midi(), render_clip(), downmix_wav()<br/>(both MCP-free)"]
  utils["<b>utils.py</b><br/>validate_tempo_factor()<br/>generate_output_path()"]
  music21["<b>music21</b><br/>parseData<br/>converter<br/>MIDI export"]
  fluidsynth["<b>pyfluidsynth</b><br/>Synth()<br/>sfload()<br/>play_midi_file()<br/>fluid_player_join"]
  libfluidsynth["<b>libfluidsynth.so.3</b><br/>(system library)"]
  client -->|stdio JSON-RPC| server
  server -->|"references.load_score()<br/>references.describe_score_tool()"| core
  server --> engine
  engine -->|"extract_midi()"| utils
  engine -.- helpers
  engine --> music21
  engine --> fluidsynth
  fluidsynth --> libfluidsynth
```

---

## Module Responsibilities

### `server.py`

MCP protocol layer. Contains no business logic.

- Registers eight tools: `get_parts`, `synthesize`, `starting_pitches`, `describe_score` (shared,
  from `sheet_music_mcp_core.references`), `list_capabilities`, `health_check` and the app-only
  `read_audio_chunk` and `get_score_xml`
- Passes only the practice options the caller gave (`PRACTICE_PARAMETERS`) to `extract_midi` and
  echoes them in the result, so a call without them is unchanged
- Takes the score as `musicxml` or `musicxml_path` (`oneOf`). `references.load_score()` returns
  the inline text after the same size limit and safe parse a file gets, or reads a confined path (`.musicxml`, `.xml`, `.mxl`); the handlers then
  run the same validation and engine calls either way. `make_handlers(..., pass_context=True)`
  passes the request context so `load_score` can use the client's MCP roots
- Validates parameters (delegates to `utils.py`) before calling engine
- Converts engine results and `ProcessingError` exceptions to `TextContent` JSON (always `content[0]`)
- After a successful `synthesize`, appends a `resource_link` to the written WAV (`file://` URI,
  `audio/wav`) via `sheet_music_mcp_core.content.file_link`
- Checks `SYNTH_SOUNDFONT_PATH` at `list_capabilities` time to report soundfont status, and reads
  the FluidSynth version through the binding (`health.fluidsynth_version`), never a subprocess
- Runs music21 and FluidSynth work off the event loop through the core's `run_blocking` (Core C6):
  part resolution, `_midi_for` (`extract_midi` plus `check_length`), rendering and the
  starting-pitches clip
- Entry point via `mcp.server.stdio.stdio_server()`
- Registers the Practice Player and Setup Doctor in one `UiRegistry` over this
  package's own `ui/assets` directory.

### `engine.py`

Core synthesis logic. No MCP imports.

| Function | Description |
|----------|-------------|
| `parse_parts(musicxml_str)` | Parse MusicXML with music21; return list of `{id, name, measure_count}` |
| `resolve_part_ids(musicxml_str, requested)` | Resolve part IDs, names or voices to stable MusicXML part IDs |
| `extract_midi(musicxml_str, part_ids, tempo_factor, *, measures, repeat, count_in_bars, metronome, timbre, part_gains, preset, focus_part)` | Cut bars, align repeats, filter parts, sounding pitch, practice steps, apply tempo, export to MIDI bytes; an empty `part_ids` is INVALID_PARAMETER |
| `drop_chord_symbols(part)` | Removes `<harmony>` chord symbols, which music21 would export as notes (SYN-11) |
| `to_sounding_pitch(part)` | Rewrites a copied part at sounding pitch with core `sounding_pitches`, then marks it so (SYN-1) |
| `expected_seconds(midi_bytes)` / `count_in_seconds(midi_bytes)` | Seconds to the last note-off / to the `music` marker, following the MIDI's tempo events |
| `check_length(midi_bytes, limit=None)` / `max_audio_seconds()` | INVALID_PARAMETER over `SYNTH_MAX_AUDIO_SECONDS` (default 1200 s), before rendering (SYN-7) |
| `synthesize_midi(midi_bytes, output_path)` | Write MIDI to temp file; render to WAV via pyfluidsynth |
| `_get_wav_duration(wav_path)` | Read WAV header; return duration in seconds |
| `ProcessingError(message, error_code)` | Structured exception for all engine errors |

### `practice.py`

Practice-track steps for `extract_midi` (UX Wave 3, [conventions: Practice Audio](../../docs/conventions.md#practice-audio)).
No MCP imports; each step is a no-op at its default.

| Function | Description |
|----------|-------------|
| `validate_options(repeat, count_in_bars, metronome, timbre)` | Bounds for direct engine calls; returns the timbre's GM program (None for `score`) |
| `resolve_gains(parts, part_gains, preset, focus_part)` | One gain per selected part (preset base, `part_gains` overrides via `resolve_parts`), or None |
| `cc7_value(gain)` | 0 → 0, 1.0 → `DEFAULT_CC7` (100, MIDI's default channel volume), 2.0 → 127; linear on each side of 1.0 |
| `written_order(score)` | For a `measures` cut: repeat barlines become plain, volta brackets and jump marks go, so every bar plays once (SYN-2) |
| `ensure_start_tempo(score)` | A quarter = 120 mark at the start when the first mark comes later, so scaling, the count-in and repeat passes use it (SYN-3) |
| `has_repeats(score)` / `expand_repeats(score)` | Written repeats played out whenever there are any, before clicks are laid; `ExpanderException` becomes INVALID_INPUT |
| `count_in_quarters(score, count_in_bars)` | The count-in length: the last bar shortened to the beats a pickup lacks (SYN-9) |
| `repeat_music(score, times)` | Appends each part's bars `times − 1` more times; ties cut at the joins |
| `scale_tempo(score, factor)` | Scales `number` and `numberSounding` of every MetronomeMark; default 120 × factor when none |
| `add_clicks(score, count_in_bars, metronome)` | Shifts the music by the count-in, adds the wood-block click part (appended last) |
| `tune_midi(midi_file, *, percussion, gains, program, clicks, music_start=0.0)` | After export: click track on channel 10 (program 0), one channel per melodic part with gains, program changes for timbre, CC7 at tick 0, and the `music` marker where a count-in ends |

### `repeats.py`

Repeat structure shared by every part (SYN-10). No MCP imports. `align_repeats(text)` copies the
repeat barlines and volta endings of the first part that has any to the same measure positions of
the other parts (defusedxml parse through core `scores.parse_score`; the text is returned
unchanged when the parts already agree). `check_aligned(before, after)` raises INVALID_INPUT when
expansion lengthened the parts by different amounts (a jump written in one part only).

### `clip.py`

`starting_pitches` pieces (UX Wave 3 C13). No MCP imports.

| Function | Description |
|----------|-------------|
| `starting_pitches(musicxml, parts)` | Core `scores.first_pitches`, filtered with `resolve_parts` against the core's part list |
| `pitches_text(entries)` | `"S: D5, A: A4, T: F#4, B: D3"` (parts without notes left out) |
| `clip_midi(midi_numbers)` | Piano, 60 BPM: each note 1 quarter (1 s), then the chord for 2 s, velocity 80, no end delay |
| `clip_seconds(note_count)` | `note_count × 1 s + 2 s` (the chord) |
| `render_clip(midi_bytes, output_path, *, seconds)` | `synthesize_midi` into a temp WAV, then `downmix_wav(..., max_seconds=seconds + RELEASE_SECONDS)` to the target (new `audio/starting-pitches-<timestamp>.wav` only after rendering worked) |
| `downmix_wav(source, target, *, max_seconds)` | numpy: average channels, 63-tap windowed-sinc low-pass, linear resample to 16 kHz, cut at `max_seconds` with the last `RELEASE_SECONDS` (0.25 s) faded out, 16-bit mono via stdlib `wave`. FluidSynth renders about 2.6 s of release tail after the chord, which would push a 4-part clip to 275 KB |

### `presenter.py`

Turns results into `(content, structured_content)` for `get_parts`, `synthesize` and the two app-only
tools, and holds their output schemas. `content` of `get_parts`/`synthesize` is what the tools always
returned. No engine logic.

### `health.py`

`probe()` checks the soundfont, FluidSynth and music21; `health_text()` renders the text `health_check`
always returned, and `build_health_report()` maps the same probe to the shared report
(`sheet_music_mcp_core.health`: Soundfont, FluidSynth, music21, each `fail` when missing).
`health_check` returns it as `structuredContent` (`HEALTH_OUTPUT_SCHEMA`); the Setup Doctor page
shows it. No MCP imports.

### `scorebook.py`

`ScoreBook`: MusicXML per `audio_id` for `get_score_xml`. It is kept in step with the artifact store by
construction: `get()` calls `store.info(id)` first (same TTL, same unknown-id error), entries
live in a core `ExpiringTable` with the store's default TTL (3600 s) and cap (64), so they go when their WAV
does. It takes the store through a
getter, so tests can swap the store. No MCP imports.

### Practice Player flow

```mermaid
flowchart LR
  synthesize["synthesize"] --> synth_midi["synthesize_midi"] --> wav["WAV file"] --> put["artifact_store.put"] --> audio_id["audio_id"]
  synthesize --> mix["describe_mix (engine)"] --> parts["parts[{id, name, included, gain}]"]
  synthesize --> remember["score_book.remember(audio_id, cut MusicXML)"]
  read_chunk["app: read_audio_chunk(audio_id, offset, length)"] --> chunk["chunk_payload(store)"] --> slice["base64 slice"]
  get_xml["app: get_score_xml(audio_id)"] --> book_get["score_book.get"] --> musicxml["MusicXML"]
```

The page is `ui/apps/practice-player/` (see requirements IR-3d): `player.ts` (controller over a
`HostBridge` and small ports), `mixer.ts`, `tempo.ts`, `playhead.ts`, `track.ts` (pure),
`follower.ts` (score and playhead), `audio.ts` and `dom.ts` (browser). Tempo and loop are local;
a change of voices, volumes, count-in or timbre is one `synthesize` call.
The shared Rehearsal Studio composes this same controller with a `StudioHostBridge`.
Its score-bearing calls replace inline MusicXML with an opaque `StudioReference`; audio is
still paged through `read_audio_chunk` and displayed by the Studio's own score pane. Audio
export takes the controller's current tempo, gains, count-in and timbre snapshot and receives
the same opaque audio artifact from `synthesize` for `StudioHost.deliver`.

`server.py` registers `PRACTICE_PLAYER` (`ui://synth/practice-player`) and `SETUP_DOCTOR`
(`ui://synth/setup-doctor`, core `setup_doctor_resource("synth")`) in a `UiRegistry` over
`PackageAssetSource("synth_mcp")`; `meta_for()` drops the link while the HTML is not packaged.
`synthesize` links the Practice Player, `health_check` the Setup Doctor.
`call_tool_result()` returns `CallToolResult` for the six structured tools (`_RESULT_TOOLS`: `get_parts`, `synthesize`, `starting_pitches`, `read_audio_chunk`, `get_score_xml`, `health_check`);
`call_tool()` keeps returning the content blocks. `engine.describe_mix()` resolves part selection and
gains with the same functions as `extract_midi`, so the mixer shows what was rendered.

### `utils.py`

Input validation and path generation.

| Function | Description |
|----------|-------------|
| `validate_tempo_factor(value)` | Check 0.25 ≤ value ≤ 4.0 |
| `generate_output_path(path)` | Return the caller's path confined by `confine_output_path`, or a new `audio/output-<timestamp>.wav` in the output root (`paths.new_output_path`) |
| `confine_output_path(path, suffixes)` | Re-export of `sheet_music_mcp_core.paths.confine_output_path` (Wave 2) |

---

## Data Flow

### `synthesize` tool

```
call_tool("synthesize", {musicxml | musicxml_path, parts, tempo_factor, output_path})
  │
  ├─ references.load_score → MusicXML text (size limit and defusedxml parse for inline and path;
  │    path: confined, .mxl unzipped)
  ├─ utils: validate_tempo_factor (if provided)
  ├─ utils: generate_output_path
  │
  ├─ params.aliased(parts, part_ids)       (deprecated alias)
  ├─ engine: resolve_part_ids(musicxml, parts) → stable IDs ("P1", …)
  │     └─ PartSelectionError (INVALID_PARAMETER + choices) if a part matches nothing
  │
  ├─ engine: extract_midi(musicxml, part_ids, tempo_factor, **practice options given)
  │     ├─ practice.validate_options(repeat, count_in_bars, metronome, timbre)
  │     ├─ core measures.select_measures(musicxml, measures)   (B2)
  │     ├─ repeats.align_repeats(musicxml)                                  (SYN-10)
  │     ├─ music21.converter.parseData(musicxml)
  │     ├─ select parts by position against music21_part_infos(score.parts)
  │     │     └─ empty selection -> INVALID_PARAMETER                        (SYN-5)
  │     ├─ practice.resolve_gains(selected infos, part_gains, preset, focus_part)   (C8)
  │     ├─ deep-copy selected parts into new Score
  │     ├─ per part: drop_chord_symbols, to_sounding_pitch                  (SYN-11, SYN-1)
  │     ├─ if measures: practice.written_order(score)                       (SYN-2)
  │     ├─ _carry_over_tempo_marks: every mark of the score into the first part (SYN-4)
  │     ├─ practice.ensure_start_tempo(score)                               (SYN-3)
  │     ├─ if repeats, count-in, metronome or repeat > 1:
  │     │     practice.expand_repeats(score), repeats.check_aligned(...)    (SYN-10)
  │     ├─ practice.repeat_music(score, repeat)                             (C9)
  │     ├─ practice.scale_tempo(score, tempo_factor)
  │     │     └─ mark.number and mark.numberSounding *= tempo_factor
  │     │     └─ if no marks: insert MetronomeMark(120 * tempo_factor) at measure 1
  │     ├─ practice.count_in_quarters(score, count_in_bars)                 (SYN-9)
  │     ├─ practice.add_clicks(score, count_in_bars, metronome)             (C10)
  │     ├─ music21.midi.translate.streamToMidiFile(score)
  │     ├─ practice.tune_midi(...) if gains, timbre or clicks               (C8, C10, C11)
  │     └─ return MIDI bytes
  ├─ engine: check_length(midi_bytes) -> INVALID_PARAMETER over the limit   (SYN-7)
  │   (extract_midi and check_length run in one run_blocking call)
  │
  ├─ engine: synthesize_midi(midi_bytes, output_path)
  │     ├─ write MIDI bytes to /tmp/synth_XXXXX.mid
  │     ├─ check SYNTH_SOUNDFONT_PATH
  │     ├─ pyfluidsynth.Synth(
  │     │     gain=1.0,
  │     │     samplerate=44100.0
  │     │  )
  │     ├─ fs.setting("audio.driver", "file")
  │     ├─ fs.setting("audio.file.name", output_path)
  │     ├─ fs.setting("audio.file.type", "wav")
  │     ├─ fs.setting("player.timing-source", "sample")
  │     ├─ sfid = fs.sfload(soundfont_path)
  │     ├─ fs.program_select(chan=0, sfid, bank=0, preset=52)  [choir aahs]
  │     ├─ fs.start(driver="file")
  │     ├─ fs.play_midi_file(tmp_midi_path)
  │     ├─ fluidsynth.fluid_player_join(fs.player)  ← BLOCKING
  │     ├─ fs.delete()
  │     └─ return _get_wav_duration(output_path)
  │
  └─ return {audio_path, format, duration_seconds, parts_included, tempo_factor}
```

### `starting_pitches` tool

```
call_tool("starting_pitches", {musicxml | musicxml_path, parts, output_path})
  │
  ├─ references.load_score; confine_output_path(output_path, .wav)
  ├─ clip.starting_pitches(musicxml, parts) → first_pitches entries (score order)
  ├─ payload = {text, parts, audio_path: null, duration_seconds: null, audio_id: null, byte_length: null}
  ├─ no pitched part → payload.audio_unavailable, return [json]
  ├─ run_blocking(clip.render_clip(clip.clip_midi(midis), output_path, seconds=clip.clip_seconds(len(midis))))
  │     └─ ProcessingError (no soundfont / FluidSynth / render failure)
  │           → payload.audio_unavailable = reason, return [json]   (not an error, W3-6)
  ├─ _store_clip(path): artifact_store.put(path, "audio/wav") → audio_id, byte_length
  │     (null on ArtifactError or OSError, logged; the clip is still returned;
  │      any other exception propagates: PROCESSING_FAILED from the core wiring)
  └─ return [json, audio_block(path) if ≤ 200 KB, file_link(path, "audio/wav")]
       + structuredContent from presenter.present_starting_pitches (no audio_path)
```

The clip is read back with `read_audio_chunk`, the same handler and core `chunk_payload` as a
`synthesize` track; nothing in the core changed.

---

## Practice Track MIDI

- **Channels.** music21 gives parts with the same instrument one MIDI channel (keyed by program),
  so CC7 could not tell them apart. With gains, `tune_midi` moves every melodic track to its own
  channel (1–9, 11–16; more than 15 pitched parts → `INVALID_PARAMETER`). Score percussion stays on
  10. Without gains, a melodic track music21 put on channel 10 (it does when a score percussion
  part shares the "no program" key) moves to a free channel whenever `tune_midi` runs.
- **Track order.** Track 0 is music21's conductor track, then one per selected part in order,
  then the click part, which `add_clicks` appends last.
- **Count-in tempo.** music21's conductor track keeps a tempo or time signature only when met in
  ascending offset order, reading the first part first. The count-in's meter and tempo (the
  already scaled mark at the first bar) therefore go at offset 0 of the first part, not in the
  click part.
- **Clicks.** One click bar per music bar (after repeat expansion), beats from
  `TimeSignature.beatCount` / `beatDuration`; a pickup's missing start (`paddingLeft`) aligns its
  beats to the end of the bar. Notes 76 (beat 1) and 77; the track's program is set to 0.
- **Count-in before a pickup.** `count_in_quarters` shortens the last count-in bar to the beats
  the pickup bar lacks (its `paddingLeft`), so the pickup comes on its own beat. `tune_midi` puts
  a MIDI marker `music` on the conductor track at that tick; `count_in_seconds` reads it back with
  the tempo events, and `synthesize` returns it as `count_in_seconds` for the Practice Player.
- **Ties at repeat joins.** `repeat_music` drops the tie side that would cross a join (a
  `continue` becomes `start` or `stop`), so music21's `stripTies` never merges two passes.

### `get_parts` tool

```
call_tool("get_parts", {musicxml | musicxml_path})
  │
  ├─ references.load_score
  ├─ engine: parse_parts(musicxml)
  │     ├─ music21.converter.parseData(musicxml)
  │     └─ for each part:
  │           id = <score-part id> via core music21_part_infos ("P1"; music21's part.id is the
  │                part name, so it is never used)
  │           name = the part name
  │           measure_count = len(part.getElementsByClass("Measure"))
  └─ return {parts: [{id, name, measure_count}, ...]}
```

---

## Tempo Factor Application

music21 represents tempo as `MetronomeMark` objects embedded in the score. The engine modifies them in-place on the deep-copied score before MIDI export:

```python
for mark in score.flatten().getElementsByClass(MetronomeMark):
    mark.number = mark.number * tempo_factor                  # when set
    mark.numberSounding = mark.numberSounding * tempo_factor  # when set

if no marks found:
    score.parts[0].measure(1).insert(0, MetronomeMark(number=120 * tempo_factor))
```

This scales time uniformly. Pitch is not affected because the MIDI note numbers are unchanged.
A bare `<sound tempo>` (how `select_measures` carries the tempo into a cut score) gives a mark with
`number` None and `numberSounding` set, and music21's MIDI export prefers `numberSounding`, so
both are scaled.

MusicXML usually carries the tempo marking only in the top part, and sometimes a change in a
lower part. music21's conductor track keeps marks only in ascending offset order, reading the
first part first, so `_carry_over_tempo_marks()` gives the first selected part a copy of every
mark of the full score at each offset it lacks (topmost part wins at a shared offset). A part
exported alone, and the full score, then play every tempo change (SYN-4). When the first mark comes
after the start, `ensure_start_tempo()` puts quarter = 120 at the start before scaling, so the bars
before it follow `tempo_factor` and a repeat back to the start restores the opening tempo (SYN-3).
The core's `select_measures` carries the score's tempo (whichever part set it) into a cut.

---

## FluidSynth File Rendering

Rather than using FluidSynth's interactive audio driver, the engine uses `audio.driver=file` mode which writes directly to a WAV file without any audio hardware:

```
pyfluidsynth.Synth settings
  audio.driver      = "file"       ← write to file, not speakers
  audio.file.name   = output.wav   ← destination path
  audio.file.type   = "wav"
  player.timing-source = "sample"  ← sample-accurate timing
  EFFECT_SETTINGS                  ← reverb + chorus set explicitly (FluidSynth 2.3 defaults)

fs.start(driver="file")            ← starts file writer
fs.play_midi_file(midi_path)       ← queues MIDI
fluid_player_join(fs.player)       ← BLOCKS until MIDI playback complete
fs.delete()                        ← cleanup
```

Reverb and chorus are never left to the library: FluidSynth 2.4 changed their defaults (reverb room size 0.2 -> 0.5, level 0.9 -> 0.7, ...), which made a Choir Aahs tail ring about a second longer on Ubuntu 26.04 than on 24.04. `EFFECT_SETTINGS` pins the 2.3 values, so a render sounds the same on both. Num settings must be Python floats and int settings ints: pyfluidsynth picks the setter by type and FluidSynth ignores a mismatch.

`fluid_player_join` is a C-level blocking call. It blocks its Python thread until synthesis is complete, so `server.py` runs it (and the music21 work before it) through the core's `run_blocking` and the event loop keeps answering (SYN-7).

---

## Part Identification

music21 replaces `part.id` with the part's *name* (e.g. `"Soprano"`), repeats it for same-named
parts, and gives unnamed parts a new integer on every parse. The engine therefore never uses
`part.id`: `sheet_music_mcp_core.parts.music21_part_infos` gives each part its MusicXML
`<score-part id>` (`"P1"`), and parts are selected by position against that list.
`get_parts` reports these IDs. Requests are resolved with the shared resolver (ID, name or voice;
see [docs/conventions.md](../../docs/conventions.md#part-selection)).

---

## Error Handling

Engine errors are raised as `ProcessingError(message, error_code)`. The server layer catches these and returns JSON error objects.

```json
{"error": "Invalid tempo_factor 5.0; must be between 0.25 and 4.0", "error_code": "INVALID_PARAMETER"}
```

| Scenario | Code |
|----------|------|
| MusicXML parse failure | `INVALID_INPUT` |
| No parts found in score | `INVALID_INPUT` |
| Unknown part ID | `INVALID_PARAMETER` |
| tempo_factor out of range | `INVALID_PARAMETER` |
| Practice option out of range or inconsistent; `measures` outside the score (with hint) | `INVALID_PARAMETER` |
| `SYNTH_SOUNDFONT_PATH` not set | `PROCESSING_FAILED` |
| Soundfont file not found | `PROCESSING_FAILED` |
| libfluidsynth not installed | `PROCESSING_FAILED` |
| FluidSynth synthesis error | `PROCESSING_FAILED` |

---

## Key Dependencies

| Package | Role |
|---------|------|
| `music21` ≥9.0 | MusicXML parsing, part/note model, MIDI export |
| `pyfluidsynth` ≥1.3 | Python bindings for libfluidsynth |
| `mcp` | MCP protocol SDK |
| `sheet-music-mcp-core>=0.3.3,<0.4.0` | Shared error envelope, `ProcessingError`, handler wiring, score references and MCP Apps UI resources; see [docs/conventions.md](../../docs/conventions.md#shared-core-library) |

**System library:** `libfluidsynth.so.3` (Linux) / `libfluidsynth.dylib` (macOS) must be installed separately. pyfluidsynth loads it via ctypes at import time; if missing, import fails and the server exits.

---

## Output Files

Auto-generated WAV paths use a timestamp, inside the output root (`SHEET_MUSIC_OUTPUT_ROOT`, default
a per-user data folder such as `~/.local/share/sheet-music-mcp`), because the artifact store only accepts files there:

```
<output root>/audio/output-YYYYmmdd-HHMMSS-ffffff.wav
```

The folder is created (mode 0700) if needed; an existing name, or one already handed out in this
process, gets a counter. Every WAV (`synthesize` and the starting-pitches clip) is written to a
temporary file beside the target and published with the core's `OutputCommitter`, which fails
(`INVALID_PARAMETER`) instead of replacing a file or following a symlink at the target, so a stored
WAV is never overwritten.

---

## File Layout

```
synth-mcp/
├── pyproject.toml
├── src/
│   └── synth_mcp/
│       ├── __init__.py
│       ├── server.py     ← MCP layer (tool registration, dispatch)
│       ├── engine.py     ← Business logic (music21, pyfluidsynth)
│       ├── practice.py   ← Practice-track steps (gains, repeat, clicks, timbre)
│       ├── repeats.py    <- Repeat barlines aligned across parts (MCP-free)
│       ├── clip.py       ← starting_pitches (text, clip MIDI, downmix)
│       ├── presenter.py  ← content + structuredContent, output schemas
│       ├── scorebook.py  ← MusicXML per audio_id, in step with the artifact store
│       ├── health.py     ← probes mapped to the shared health report
│       ├── ui/assets/    ← practice-player.html, setup-doctor.html; built by ui/ (gitignored, packaged)
│       └── utils.py      ← Validation, path generation
└── tests/
    ├── test_server.py
    ├── test_engine.py
    ├── test_utils.py
    ├── test_practice_midi.py, test_practice_server.py, test_starting_pitches.py
    ├── test_practice_player.py, test_scorebook.py, test_content_golden.py (+ golden/)
    ├── test_health_report.py, test_health_mapping.py   ← health report, Setup Doctor link
    ├── midi_helpers.py   ← MIDI bytes → events for assertions
    ├── score_builder.py  <- small MusicXML scores built inline for MIDI-level tests
    ├── test_transposition.py, test_measure_cuts.py, test_tempo_marks.py, test_multi_staff.py,
    │   test_blocking_and_limits.py, test_part_repeats.py, test_chord_symbols.py,
    │   test_output_retention.py   <- remediation SYN-1 to SYN-13
    ├── test_remediation_audio.py  <- the same results on real FluidSynth audio (integration)
    └── fixtures/         ← satb_4bars, six_eight, pickup_sound_tempo (.musicxml)
```
