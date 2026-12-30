# synth-mcp Requirements

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Purpose

Synthesize audio from a MusicXML score. Enable choir singers to hear their individual voice part (Soprano, Alto, Tenor, Bass) or any combination, at an adjustable tempo.

Covers **Goal 3**: Play sheet music in individual voices or combined.

---

## Functional Requirements

### FR-1 — Part listing

The server MUST parse a MusicXML document and return a list of all voice parts it contains.

Each part entry MUST include:

- Part ID (as used by `synthesize`)
- Part name (e.g. "Soprano")
- Number of measures

### FR-2 — Full-score synthesis

The server MUST synthesize a WAV file from a MusicXML score using all parts when no part selection is specified.

### FR-3 — Part selection

The server MUST accept a list of part IDs and synthesize only those parts.

- If a supplied part ID does not exist in the score, the server MUST return an error identifying the invalid ID and listing valid IDs.
- An empty list (`parts: []` or `part_ids: []`) MUST be rejected (`minItems: 1`;
  `INVALID_PARAMETER` with the part `choices` from the engine), never rendered as silence (SYN-5).
- The ID and name `describe_score` reports for a multi-staff part (a piano: `P2`, `Piano`) MUST
  select every staff of it, in `parts`, `part_gains` and `focus_part` (core `PartInfo.score_part`,
  `resolve_one_part`; SYN-6). A staff ID (`P2-Staff1`) still selects one staff.

### FR-3a - What the track plays

- **Sounding pitch.** Every selected part MUST play at sounding pitch: each note gets the
  transposition in force at it (core `sounding.sounding_pitches`) before MIDI export, so a tenor
  written in treble clef with `octave-change -1` sounds an octave below the written note, the
  pitch `starting_pitches` reports (SYN-1).
- **Repeats.** The whole score MUST play its written repeats and volta endings in every part.
  Repeat barlines and endings written in some parts only are copied from the first part that has
  any to the same bars of the others (`repeats.align_repeats`); parts that would still repeat
  different bars (a jump such as D.C. in one part only), or repeats music21 cannot expand, are
  `INVALID_INPUT` with a hint (SYN-10). So is a score whose repeats would play more bars than the
  core allows (`repeats.check_played_length`), before anything is expanded.
- **Chord symbols** (`<harmony>`) MUST NOT be played (SYN-11).
- **Length limit.** A track whose MIDI lasts longer than `SYNTH_MAX_AUDIO_SECONDS` (default 1200 s,
  20 minutes; an invalid or non-positive value falls back to the default) MUST be rejected with
  `INVALID_PARAMETER` and a hint before rendering; nothing is written (SYN-7). The length is read
  from the MIDI's tempo map up to the last note-off (`engine.expected_seconds`); the WAV adds
  FluidSynth's release tail, about 3 s.

### FR-4 — Tempo control

The server MUST accept a `tempo_factor` parameter and scale the score tempo accordingly.

- Range: 0.25–4.0 (inclusive)
- Default: 1.0 (score tempo)
- The score tempo applies to every part selection, including a lower part exported alone when
  the tempo marking is written only in the top part. Every tempo mark of the score is played,
  whichever part it is written in: the first selected part gets a copy of each mark at every
  offset it lacks (topmost part wins at a shared offset; SYN-4)
- When the score's first tempo mark comes after its start, the bars before it play at quarter =
  120 x `tempo_factor` (a default mark is put at the start, so the count-in and repeat passes
  use it too; SYN-3). A score without any mark plays at 120 x `tempo_factor`
- Values below 1.0 slow down the playback; values above 1.0 speed it up
- Pitch MUST NOT be affected by tempo changes
- Values outside the valid range MUST be rejected with a clear error

### FR-5 — Output path

The server MUST write the WAV file to the specified output path, which MUST end in `.wav`
(`.mid` and `.midi` were accepted but received WAV data; they are now `INVALID_PARAMETER`, SYN-8). If no path is provided, the server MUST auto-generate a new, unused path `audio/output-<timestamp>.wav` inside the output root (the artifact store only accepts files there).

**Behavior change (MCP Apps):** the default output moved from `/tmp/synth-mcp-<uid>/output_*.wav` to `<output root>/audio/output-<timestamp>.wav`, where the output root is `SHEET_MUSIC_OUTPUT_ROOT` (default: a per-user data folder such as `~/.local/share/sheet-music-mcp`). Callers that read the default location must use the `audio_path` in the result. Each render is written to a temporary file beside the target and published there only if the name is still free (core `OutputCommitter`); a file or symlink that appeared at the target in the meantime is never replaced or followed, and the call fails with `INVALID_PARAMETER`. A stored WAV, and so an `audio_id`, therefore never changes.

The response MUST include the final output path.

### FR-5a — Score references

`get_parts`, `synthesize`, `starting_pitches` and `describe_score` MUST accept the score either inline (`musicxml`) or
as a file path (`musicxml_path`: `.musicxml`, `.xml` or compressed `.mxl`). Exactly one of the two
is required. Paths are read through `sheet_music_mcp_core.references.load_score`, which confines
them to the read roots (output root, the client's MCP roots, `SHEET_MUSIC_INPUT_ROOTS`) and never
echoes file contents in errors ([conventions: Score References](../../docs/conventions.md#score-references)).
A path call MUST give the same result as the inline call with the same score.

### FR-5b — Score description

The server MUST expose the shared `describe_score` tool (`sheet_music_mcp_core.references`):
title, composer, key, time, tempo, parts (ID, name, abbreviation, clef, range), measures, lyrics
presence and duration, parsed without music21.

### FR-5c — Practice tracks (UX Wave 3)

`synthesize` MUST accept these optional practice options
([conventions: Practice Audio](../../docs/conventions.md#practice-audio),
[Measure Ranges](../../docs/conventions.md#measure-ranges)). Each default MUST give the same MIDI
as without the option: no CC7, no program change, no clicks, the whole score.

- **`measures: [start, end]`** (B2): inclusive printed bar numbers (pickup = 0). The score is cut
  with core `select_measures` before music21 parses it, keeping the key, time, clef,
  transposition and tempo (the score's, whichever part set it) in force at `start`. The cut plays
  each bar once, in written order: repeat barlines, volta brackets and jump marks inside it are
  removed (`practice.written_order`; SYN-2), so a cut that splits a repeat, or holds a whole one,
  plays its bars once (use `repeat` to hear it again). Out of range or reversed →
  `INVALID_PARAMETER` with the score's range as hint.
- **`repeat`** 1–20 (C9): the selected bars are played this many times; ties are cut at the joins.
- **`count_in_bars`** 0–4 and **`metronome`** (C10): wood-block clicks on MIDI channel 10, GM 76
  on beat 1 and 77 on other beats, beats as music21 counts them (6/8 has two). The count-in uses
  the time signature and scaled tempo in force at the first played bar and moves the music later
  by its length; `metronome` clicks every beat of the music too. Before a pickup bar the last
  count-in bar is shortened to the beats the pickup lacks, so count-in and pickup make one full
  bar (4/4, one-beat pickup, one count-in bar: clicks on 1, 2, 3, the pickup on 4; SYN-9). A MIDI
  marker (`music`) on the conductor track marks where the music starts, and `synthesize` returns
  the count-in length as `count_in_seconds`. No melodic track uses channel 10.
- **`timbre`** `score | piano | choir | organ` (C11): GM program 0, 52 or 19, one program change
  at tick 0 on every melodic channel; `score` keeps the score's instruments.
- **`part_gains`**, **`preset`** and **`focus_part`** (C8): one CC7 at tick 0 per selected part,
  `round(100 × gain)` up to 1.0, then `round(100 + 27 × (gain − 1))` (0 → 0, 0.5 → 50, 1.0 → 100, 1.5 → 114, 2.0 → 127): gain 1.0 is MIDI's default channel volume 100, the level of a render without gains. Presets: learning focus 1.5 / others 0.5, karaoke focus 0 / others 1.0,
  equal 1.0; `part_gains` entries (part ID, name or voice, 0.0–2.0) override them, other parts get
  1.0. FluidSynth's CC7 curve is 40 log10(CC7 / 127) dB, so relative to gain 1.0 a gain of 2.0 is
  about +4 dB and 0.5 about -12 dB. With gains each melodic part gets its own MIDI channel (at most 15 pitched parts).
  `learning` / `karaoke` without `focus_part`, an unknown `focus_part` or `part_gains` key, or
  `focus_part` without a preset → `INVALID_PARAMETER` (with the part `choices` where a part is
  missing or unknown).
- `tempo_factor` also scales a tempo given only as `<sound tempo>` (music21 `numberSounding`),
  which is how `select_measures` carries the tempo into a cut score.

### FR-5d — Starting pitches (UX Wave 3 C13)

`starting_pitches` MUST return each selected part's first sounding note as text
(`"S: D5, A: A4, T: F#4, B: D3"`, from core `scores.first_pitches`, parts without notes left out)
and, when FluidSynth and a soundfont work, a piano clip: each note for 1 s in score order, then
the chord for 2 s, velocity 80, written as mono 16 kHz 16-bit WAV. The render is cut 0.25 s after
the chord (faded out), dropping FluidSynth's long release tail. Without audio the result MUST
still succeed, with `"audio_path": null` and `"audio_unavailable"` (decision W3-6).

### FR-6 — Capability reporting

The server MUST expose a tool that returns:

- Server name and version
- Supported input and output formats
- FluidSynth availability flag and version
- Soundfont load status and path
- List of available tools

### FR-7 — Setup Doctor UI resource (MCP Apps)

The server MUST serve the Setup Doctor as `ui://synth/setup-doctor`
(`synth_mcp/ui/assets/setup-doctor.html`, built in `ui/`) and link it from `health_check`
(`_meta.ui.resourceUri`) while the HTML is packaged. The page shows the `health_check` report
(Soundfont, FluidSynth, music21) and a copyable fix for each failing check; it asks only for
`clipboardWrite`. `health_check` declares `HEALTH_OUTPUT_SCHEMA` and returns the report as
`structuredContent`; its text `content` is unchanged.

`health_check` adds a "UI pages" row (`warn`, hint naming the pages and a copyable `cd ui && npm ci && npm run build && npm run copy-assets`) while any of the server's pages is not packaged (a source or git install, or a wheel built without the copy step), so the report is `degraded`; with every page packaged there is no such row. The server also logs one warning at startup naming the missing pages (`UiRegistry.missing()`, `pages_check()`, `add_pages_check()`, `log_missing()` in the core `ui` module).

### FR-8 — Rehearsal Studio integration

The server MUST NOT serve or list the Rehearsal Studio page (`ui://synth/rehearsal-studio`),
even when a stale `rehearsal-studio.html` sits in its package assets (STU-1). The page needs
tools of several servers at once, so the local Studio host serves it
([design](../../ui/docs/rehearsal-studio-host-design.md)). The Studio's
playback adapter and audio export use the opaque score reference with `synthesize`, then
page `read_audio_chunk` for playback or deliver the returned audio reference for export.
The Studio MUST never expose a local output path or report export success without a
synthesized artifact reference. Its current mixer, tempo, count-in, timbre and optional
measure range are the `synthesize` inputs.

---

## Non-Functional Requirements

### NFR-1 — Output format

Audio output MUST be WAV (PCM, 44100 Hz sample rate). MP3 output is out of scope; callers may convert using ffmpeg.

### NFR-2 — Audio quality

Output audio MUST be usable for choir practice. The synthesized notes MUST correspond to the correct pitches at the correct durations. Loss of dynamics and complex articulations is acceptable.

### NFR-3 — Performance

Synthesis of a typical 32-measure SATB score MUST complete within 30 seconds on standard hardware.

### NFR-4 — Offline operation

All synthesis MUST run locally using the locally-installed FluidSynth library and the soundfont file at `SYNTH_SOUNDFONT_PATH`. No network access is permitted.

### NFR-5 — Transport

The server MUST communicate via MCP stdio transport.

---

## Interface Requirements

### IR-1 — MCP protocol

The server MUST implement MCP using `mcp.server.stdio.stdio_server()`.

### IR-1a — Tool metadata and server instructions

Every tool sets a human-readable `title` and an annotation preset from `sheet-music-mcp-core`
(see [conventions: Tool Annotations and Titles](../../docs/conventions.md#tool-annotations-and-titles)).
The per-tool table of titles and presets is `tests/test_tool_metadata.py`. The server sends
`instructions` at initialize ([conventions: Server Instructions](../../docs/conventions.md#server-instructions)).

### IR-2 — Tool: `get_parts`

```
Input (exactly one of musicxml / musicxml_path, JSON Schema oneOf):
  musicxml       string  MusicXML document as a string
  musicxml_path  string  path to a .musicxml, .xml or .mxl file inside the read roots

Output:
  parts  list[object]
    id             string   MusicXML score-part id (e.g. "P1"), stable across calls
    name           string   e.g. "Soprano"
    measure_count  integer
```

### IR-3 — Tool: `synthesize`

```
Input (exactly one of musicxml / musicxml_path, JSON Schema oneOf):
  musicxml      string        MusicXML document as a string
  musicxml_path string        path to a .musicxml, .xml or .mxl file inside the read roots
  parts         list[string]  optional  parts to include as IDs, names or voices
                                        (e.g. "P1", "Soprano", "S"); at least one; default: all parts
  part_ids      list[string]  optional  deprecated alias of `parts` (removed next minor)
  tempo_factor  float         optional  0.25–4.0; default: 1.0
  output_path   string        optional  path to write WAV inside SHEET_MUSIC_OUTPUT_ROOT
                                        (.wav only; .mid and .midi are INVALID_PARAMETER);
                                        auto-generated as <output root>/audio/output-<timestamp>.wav if omitted
                                        (behaviour change: earlier releases used /tmp/synth-mcp-<uid>/)
  measures      [int, int]    optional  inclusive printed bar numbers; default: whole score
  repeat        integer       optional  1–20; default: 1
  count_in_bars integer       optional  0–4; default: 0
  metronome     boolean       optional  default: false
  timbre        string        optional  score | piano | choir | organ; default: score
  part_gains    object        optional  part (ID, name or voice) → number 0.0–2.0
  preset        string        optional  learning | karaoke | equal
  focus_part    string        optional  part (ID, name or voice); required by learning/karaoke

Output:
  audio_path        string   path of written WAV file
  format            string   "wav"
  duration_seconds  float
  parts_included    list[string]
  tempo_factor      float
  <practice option> as given  each practice option the caller passed, echoed back
```

Content blocks: `content[0]` is the JSON text above. On success it is followed by a
`resource_link` to the WAV file (`file://` URI of the resolved path, MIME type `audio/wav`;
[conventions](../../docs/conventions.md#result-content)). Errors return only the error JSON.

### IR-3c — MCP Apps: Practice Player (`structuredContent`)

`synthesize` and `get_parts` declare an `output_schema` and return `structuredContent` next to the
unchanged `content` (`tests/test_content_golden.py` pins `content`, AC-S4). Errors keep the
`{error, error_code}` content, set `isError: true` and carry no `structuredContent`. Shapes
(`presenter.py`):

```
synthesize (SYNTH_OUTPUT_SCHEMA):
  audio_id          opaque handle of the stored WAV (kind audio/wav); never a path
  duration_seconds  as in content (rounded to 0.01)
  sample_rate, channels, byte_length   read from the written WAV file
  parts[]           every part of the score, in score order:
                    {id, name, included, gain}
                    included = the engine rendered it; gain = the volume it used (1.0 without
                    part_gains/preset; preset and part_gains resolved as for the MIDI). A part left
                    out reports gain 0.0.
  tempo_factor      number (1.0 when not given)
  count_in_seconds  number   seconds of count-in before the music (0 without one), read from the
                             MIDI; the Practice Player places the music with it (SYN-9)
get_parts: {parts: [{id, name, measure_count}]}, the same data as content
```

`synthesize` links `ui://synth/practice-player` (`_meta.ui.resourceUri`) only while
`src/synth_mcp/ui/assets/practice-player.html` is packaged; otherwise it carries no `_meta.ui` and the
resource is not listed. After the WAV is written, `synthesize` stores it (`artifact_store.put`) and
remembers the score the audio was made from (the `measures` cut, if any) in `ScoreBook`.

**`read_audio_chunk`** (app-only, `_meta.ui.visibility: ["app"]`, listed only to clients that support
MCP Apps; `tools/call` still finds it). It reads a `synthesize` track or a `starting_pitches` clip
(IR-3b). Input `{audio_id, offset >= 0, length 1..1 MiB}` and nothing
else (`additionalProperties: false`, no paths). Output `chunk_payload(...)`:
`{artifact_id, offset, length, byte_length, eof, data_b64}`; chunks over `[0, byte_length)` reassemble
to the WAV (AC-S3). `content` is one short line, never the base64. Unknown or expired id, or a WAV that
vanished: `INVALID_PARAMETER` (AC-S2).

**`get_score_xml`** (app-only). Input `{audio_id}`; output `{audio_id, musicxml}`. Unknown or expired
id: `INVALID_PARAMETER`. `content` is a one-line note, not the document.

Ids and scores live for one hour (`DEFAULT_TTL_SECONDS`), at most 64 at a time, and are lost on restart.

### IR-3d — MCP Apps: the Practice Player page

`ui/apps/practice-player/` builds `practice-player.html`, the page `ui://synth/practice-player`
serves (`npm run build && npm run copy-assets` in `ui/`). It opens on the `synthesize` result and
uses only what this server already offers:

- Audio: `read_audio_chunk` paged into a Blob (`loadAudio`, AC-S3); score: `get_score_xml`, drawn in
  the page with Verovio. Where the host refuses WebAssembly the audio still plays, without a score.
- Playhead: Verovio's timemap, mapped to track time with the rendered `tempo_factor` and the
  count-in length `synthesize` returns (`count_in_seconds`; estimated from the score's first meter
  and tempo only when an older server leaves it out) (AC-S5: a track rendered at 0.5 places a point at 2x its
  score time). With `prefers-reduced-motion` the page marks the bar and jumps by bar.
- Tempo (25 % to 400 %) and loop change locally: `playbackRate` with `preservesPitch`, no call
  (decision DA4). The loop covers the track, which is the call's `measures`, without its count-in.
- Solo, mute, volume per part and the presets (all equal, learning track, karaoke with "My part")
  render a new track with one `synthesize` call: the arguments of the opening call, plus
  `part_gains` for every part, the current `tempo_factor`, `count_in_bars` and `timbre`. A volume
  slider renders when released. The new audio is swapped in at the same place in the music.
- Count-in toggle (`count_in_bars`), sound selector (`timbre`: score, piano, choir, organ) and a
  "Starting pitches" button (`starting_pitches`: text and the inline clip).
- The Rehearsal Studio imports these pure modules and the controller through a
  `StudioHostBridge`; it does not embed this page. The bridge resolves the score as a
  `StudioHost` reference and keeps tempo, loop and playback controls local.
- After a change the page tells the model a fixed line over part IDs and numbers
  (`ui/update-model-context`), never score text.

The page tries a `blob:` URL for the audio and falls back to a `data:` URL, because the spec's
default CSP allows `media-src data:` and a resource cannot ask for `blob:`.

AC-S1 (a muted part has CC7 0 on its channel) is `tests/test_practice_midi.py`
`test_muted_part_has_cc7_zero_on_its_channel`.

### IR-3b — Tool: `starting_pitches`

Title "Play starting pitches", `WRITES_FILE`.

```
Input (exactly one of musicxml / musicxml_path, JSON Schema oneOf):
  musicxml       string        MusicXML document as a string
  musicxml_path  string        path to a .musicxml, .xml or .mxl file inside the read roots
  parts          list[string]  optional  parts as IDs, names or voices; at least one;
                                         default: all parts
  part_ids       list[string]  optional  deprecated alias of `parts`
  output_path    string        optional  .wav inside SHEET_MUSIC_OUTPUT_ROOT; default:
                                         <output root>/audio/starting-pitches-<timestamp>.wav

Output (content[0]):
  text               string         "S: D5, A: A4, T: F#4, B: D3"
  parts              list[{id, name, label, pitch}]   pitch null for a part without notes
  audio_path         string | null
  duration_seconds   number | null
  audio_id           string | null  opaque id of the clip for read_audio_chunk; null without one
  byte_length        integer | null size of the WAV clip; null without one
  audio_unavailable  string         only when there is no audio: the reason

structuredContent (output schema STARTING_PITCHES_OUTPUT_SCHEMA): text, parts,
  duration_seconds; audio_id and byte_length only when there is a clip; audio_unavailable
  only when there is none. Never audio_path.
```

Then, with audio: an `audio` block (`audio/wav`) when the WAV is at most 200 KB (a 4-part clip
is 6.25 s, about 200,000 bytes; 5 or more parts are only linked), and a `resource_link` to the WAV. Without audio: no other blocks, not an error.

The finished clip, at the default path or a caller's `output_path`, is also stored in the same
artifact store as `synthesize` tracks (`artifact_store.put`, kind `audio/wav`), so a host or app
that passes no paths reads it with `read_audio_chunk` by `audio_id`: the same 1 MiB chunk limit,
the same errors and the same expiry (one hour from `put`; an expired id never deletes the file).
If the store refuses the clip, `audio_id` and `byte_length` are null and the rest of the result is
unchanged. Errors (bad score, unknown part, `output_path` outside the root) are `isError` results
with the `{error, error_code}` envelope.

### IR-3a — Tool: `describe_score`

The shared tool from `sheet_music_mcp_core.references` (`DESCRIBE_SCORE_TOOL`, title "Describe
score", `READ_ONLY`). Input: exactly one of `musicxml` / `musicxml_path`. Output:

```
  title, composer          string | null
  key, time                string | null   e.g. "D major", "3/4"
  tempo_bpm                number | null
  parts                    list[{id, name, abbreviation, clef, range: {low, high} | null}]
  measures                 integer
  has_lyrics               boolean
  duration_quarters        number
  duration_seconds         number | null
```

### IR-4 — Tool: `list_capabilities`

```
Output:
  server               string
  version              string
  input_formats        list[string]   ["musicxml", "mxl"]   (.mxl via musicxml_path only)
  input_parameters     list[string]   ["musicxml", "musicxml_path"] (give exactly one), then
                                      synthesize's practice options: measures, repeat,
                                      count_in_bars, metronome, timbre, part_gains, preset,
                                      focus_part
  output_formats       list[string]   ["wav"]
  tools                list[string]
  backend              string         "fluidsynth"
  backend_version      string         libfluidsynth's version through the binding's
                                      fluid_version ("2.3.4"); "unknown" without it. No
                                      process is started (SYN-12)
  fluidsynth_available boolean
  soundfont_loaded     boolean
  soundfont_path       string | null
```

### IR-5 — Environment variable

| Variable | Required | Description |
|----------|----------|-------------|
| `SYNTH_SOUNDFONT_PATH` | Yes | Path to an SF2 soundfont file; a leading `~` is expanded to the home folder |
| `SHEET_MUSIC_OUTPUT_ROOT` | No | Folder `output_path` must be inside, and the first read root for `musicxml_path` (default: a per-user data folder such as `~/.local/share/sheet-music-mcp`) |
| `SHEET_MUSIC_INPUT_ROOTS` | No | Extra folders `musicxml_path` may read from (`:`-separated; `;` on Windows) |
| `SHEET_MUSIC_MAX_SCORE_BYTES` | No | Largest score file read, including an `.mxl` member uncompressed (default 16 MiB) |
| `SYNTH_MAX_AUDIO_SECONDS` | No | Longest track `synthesize` renders, in seconds (default 1200; an invalid or non-positive value falls back to it) |
| `SHEET_MUSIC_OUTPUT_RETENTION_DAYS` | No | Age after which WAVs written under generated names are deleted (core artifact store; default 30, 0 or less keeps them) |

If `SYNTH_SOUNDFONT_PATH` is unset or points to a non-existent file, the server MUST start successfully but MUST return a `PROCESSING_FAILED` error with download instructions when `synthesize` is called.

### IR-6 — Error response format

```json
{"error": "<human-readable message>", "error_code": "<CODE>"}
```

| Code | Condition |
|------|-----------|
| `INVALID_INPUT` | MusicXML cannot be parsed or declares entities or external references (inline or path); no parts found; bad `.mxl`; repeats that cannot be expanded or that differ between parts (SYN-10) |
| `INVALID_PARAMETER` | Unknown part ID; empty part list; tempo_factor out of range; track longer than `SYNTH_MAX_AUDIO_SECONDS`; `output_path` not `.wav`; a practice option out of range or inconsistent (see FR-5c); `measures` outside the score (with a `hint`); both or neither of `musicxml` / `musicxml_path`; path outside the read roots or with another suffix |
| `FILE_NOT_FOUND` | `musicxml_path` inside the roots does not exist |
| `FILE_TOO_LARGE` | `musicxml` (UTF-8 bytes) or `musicxml_path` larger than `SHEET_MUSIC_MAX_SCORE_BYTES` |
| `PROCESSING_FAILED` | FluidSynth not installed; soundfont not found; synthesis error |
| `UI_ASSET_MISSING` | `resources/read` of a page without a UI build (JSON-RPC `-32603`, envelope in `data`) |
| `RESOURCE_NOT_FOUND` | `resources/read` of an unknown URI (JSON-RPC `-32602`, envelope in `data`) |

---

## Constraints

- Language: Python 3.11+
- Package manager: uv
- Score parsing: music21
- Synthesis: pyfluidsynth (Python bindings for libfluidsynth)
- No subprocess calls to a FluidSynth CLI binary; synthesis runs in-process via pyfluidsynth
- `audio.driver=file` mode + `fluid_player_join()` for file rendering (not raw PCM streaming)
- Parts are identified by their MusicXML `<score-part id>` through core `music21_part_infos`, never
  by music21's `part.id` (see the Part Selection convention)
- music21 and FluidSynth work runs off the event loop (the core's `run_blocking`; SYN-7, Core C6)

---

## Testing Requirements

### TR-1 — Unit tests

Unit tests MUST cover:

- Part extraction from a SATB MusicXML fixture
- `tempo_factor` validation (boundary values: 0.24, 0.25, 4.0, 4.01)
- Unknown part error path (`INVALID_PARAMETER` with `choices` and `hint`)
- Part selection by ID, name and voice, same-named and unnamed parts (`tests/test_part_selection.py`)
- Missing soundfont error path
- `list_capabilities` response schema
- Output path auto-generation
- Score references (`tests/test_score_references.py`): a `musicxml_path` call (`.musicxml` and
  `.mxl`) gives the same result as the inline call; both or neither → `INVALID_PARAMETER`; paths
  outside the roots → `INVALID_PARAMETER` without file content; `describe_score`
- Practice tracks at MIDI level with `music21.midi.MidiFile` (`tests/test_practice_midi.py`,
  `tests/test_practice_server.py`): gains and presets (CC7), measures, repeat, count-in and
  metronome clicks, timbre, defaults byte-identical
- `starting_pitches` (`tests/test_starting_pitches.py`): text, clip MIDI, downmix, inline audio vs
  link, no-soundfont result; the clip by id (`tests/test_starting_pitches_audio.py`): `audio_id` and
  `byte_length`, chunks reassembling to the file, unknown, expired and out-of-range reads, the chunk
  limit, unchanged content; its UI contract fixture (`tests/test_ui_contract_fixtures.py`)
- Remediation SYN-1 to SYN-13: sounding pitch (`test_transposition.py`), measure cuts
  (`test_measure_cuts.py`), tempo marks (`test_tempo_marks.py`), empty and multi-staff selection
  (`test_part_selection.py`, `test_multi_staff.py`), event loop and length limit
  (`test_blocking_and_limits.py`), `.wav` only (`test_utils.py`), pickup count-in
  (`test_practice_midi.py`), repeats in one part (`test_part_repeats.py`), chord symbols
  (`test_chord_symbols.py`), backend version (`test_server.py`), retention
  (`test_output_retention.py`); real audio in `test_remediation_audio.py` (integration)

Unit tests MUST mock pyfluidsynth. They MUST NOT synthesize real audio.

- Practice Player (`tests/test_practice_player.py`, `tests/test_scorebook.py`, `tests/test_content_golden.py`): tool linking with and
  without a packaged page, resource list/read, `structuredContent` against the schemas, the app-only tools (no paths,
  unknown/expired id), chunk reassembly, `content` identical to the pre-Apps golden file
- Health report (`tests/test_health_report.py`, `tests/test_health_mapping.py`): probe to report
  mapping, `health_check` `structuredContent` against `HEALTH_OUTPUT_SCHEMA`, the Setup Doctor
  link with and without a UI build

### TR-2 — Integration tests

Integration tests MUST:

- Be marked `@pytest.mark.integration`
- Require `SYNTH_SOUNDFONT_PATH` to be set; skip automatically if unset
- Synthesize a real WAV from an MXL fixture
- Assert the output WAV file exists and has non-zero size
- Assert `duration_seconds > 0` in the response

### TR-3 — Test fixtures

MXL fixtures SHOULD be shared from `../tests/fixtures/scores/`. Do not duplicate them.
