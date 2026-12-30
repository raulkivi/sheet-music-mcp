# pitch-mcp Requirements

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## Purpose

Detect a singer's pitch from microphone audio and compare it against a reference MusicXML score. Report the singer's current position in the score and their pitch accuracy in real time.

Covers **Goal 4** (show current score position while singing), **Goal 5** (show pitch accuracy), and **Goal 6** (identify position from hummed/sung melody; in part: the singer is followed from the start of the part or of the chosen `measures`, and finding the place of an arbitrary phrase is not implemented).

---

## Functional Requirements

### FR-1 — Offline recording analysis

The server MUST accept a pre-recorded WAV file and a reference MusicXML score, and return a note-by-note analysis of the singer's pitch accuracy.

The response MUST include:

- Total measures covered
- Average pitch deviation in cents
- Per-note breakdown: measure number, beat position, expected note name, detected frequency in Hz, deviation in cents, status
- Accuracy histogram: counts of on-pitch, sharp, flat, and no-signal notes

Grading rules for the per-note breakdown:

- An octave slip (a note sung a whole octave up or down) MUST be graded `sharp` / `flat` near
  ±1200 cents against its own note, not against a neighbour's frames. When the slipped note's
  detections are weak (median pYIN confidence below 0.6) it is `uncertain` instead, with
  `accuracy_cents` null: the octave may be the detector's error.
- A note that repeats the previous note's pitch MUST be graded on the frames inside its own time,
  so vibrato on it grades on its centre pitch.
- Voiced audio before the first note or after the last (a long release, a room tail, a singer
  holding the final note) MUST NOT turn a well-sung first or last note into `no_signal`. Only frames
  within a note's time widened by max(0.15 s, 75% of its length) count for that note.
- A note's deviation MUST be the median of its stable middle (FR-15), not of every frame.
- The recording MUST NOT be assumed to start with the first note or to keep the written tempo
  (PIT-1). Frames are assigned to notes in order by pitch, a time warp is fitted from the frames
  that match their note within 50 cents, and the note windows above are applied in warped time.
  A lead-in, a breath, a take 20% slow or fast, or a take stopped early grades the sung notes on
  their own frames; a wrong note stays graded against its own note. When under 20% of the frames
  match, the written timing is used unchanged.
- `octave_shift` (`"auto"` by default, or -1, 0, 1) grades a take sung whole octaves away from the
  part against the part moved by that many octaves (PIT-9); `"auto"` picks the shift that matches
  clearly more frames than no shift. The result reports the shift used.
- The reference notes MUST be the part's sounding pitches (a transposing part, such as a tenor
  written an octave up, through `sheet_music_mcp_core.sounding`), with repeats expanded, tied notes
  merged, grace notes skipped and the first voice of a part with several (PIT-8). If repeats cannot
  be expanded, or would play more bars than the core allows (`repeats.check_played_length`), the
  written order is used and a warning is logged.

### FR-2 — Score loading

The server MUST accept a MusicXML document (inline, or as a file path: FR-8) and a part (ID, name or voice), parse the reference note sequence, and return a session ID.

The session MUST persist in server memory until it is explicitly stopped, it has been idle longer
than the idle timeout (FR-7), or the server restarts.

At most 32 sessions (`MAX_SESSIONS`) MAY be open at once. A further `load_score` or `start_practice`
MUST return `PROCESSING_FAILED` with a `hint` to stop one; open sessions are never closed for it.

### FR-3 — Real-time monitoring start

The server MUST open the system microphone and begin pitch detection for the given session.

If no microphone is available or access is denied, the server MUST return a clear error.

With `source: "pushed"` the server MUST NOT open its microphone; the session instead analyses the
audio the Practice Coach pushes from the browser (FR-12).

### FR-12 — Browser microphone (MCP Apps option B, decision D2 Phase 3)

A pushed session MUST accept chunks of 16-bit little-endian mono PCM (base64) at any stated rate
from 8 000 to 48 000 Hz, resample them to the tracker's 22 050 Hz and feed the same pitch tracker
as the server microphone. Each push MUST return the position snapshot that chunk leads to (FR-4
shape). The server MUST refuse, with `INVALID_PARAMETER` and the limit in the `hint`, a chunk over
1.25 s of audio at its stated rate and more than 25 pushes per second per session. Pushed audio
MUST NOT be written anywhere, and MUST be dropped once analysed (only the ~93 ms analysis window is
held, and it is cleared when the take stops). A push counts as session activity (FR-7).

The Practice Coach MUST feature-detect AudioWorklet and `getUserMedia`, capture 16 kHz mono PCM
in roughly 100 ms chunks, and use the snapshot returned by `push_audio_chunk` as live feedback.
Stopping the take MUST stop all browser tracks and close the audio context. If the host denies
permission, lacks an input device, or does not support the capture path, the page MUST show a
notice, select the server microphone, and fall back to server-side capture.

### FR-4 — Real-time position polling

While monitoring is active, the server MUST return the current score position and pitch accuracy in response to poll requests.

Each response MUST include:

- Session ID
- Current measure number and beat position
- Expected note name at that position
- Detected pitch in Hz
- Deviation in cents from expected pitch
- Status: `on_pitch`, `sharp`, `flat`, `uncertain`, or `no_signal`

### FR-5 — Real-time monitoring stop

The server MUST stop the microphone stream, clean up the session, and return a summary when requested.

The summary MUST include total measures sung, average accuracy in cents, and an accuracy histogram.
The histogram counts notes, one per note of the selection, as `analyze_recording` does; a note the
take never reached counts as `no_signal`. `measures_covered` counts measures where the take was
heard (a note not `no_signal`), on both paths.

### FR-16 - Following a live take (remediation 2026-12)

- The follower (`follower.NoteFollower`) MUST move by pitch, not by the clock alone (PIT-2..PIT-4):
  equal pitches in a row are separate notes, a tied note is one note, a late start or a scoop does
  not skip notes, and a wrong note that equals a later note does not jump the take ahead. It goes
  back only to a note that has no frames yet.
- Its clock starts at the first matching voiced frame and follows the singer's tempo; the score's
  tempo map (`sheet_music_mcp_core.tempos`, quarter notes per minute, compound meters included)
  sets the expected note lengths (PIT-5). `tempo_bpm` overrides it, in quarter notes per minute,
  20 to 400; anything else is `INVALID_PARAMETER` (PIT-12).
- A restarted take (a second `start_monitoring`) starts from nothing: the old source is released
  first and the previous take's frames are cleared (PIT-6).
- `octave_shift` (`"auto"` by default) works live too; `"auto"` settles after 6 confirming frames
  at the start of the take and then stays (PIT-9).
- The live detector MUST NOT report audible singing as `no_signal`: its level gate is -50 dBFS RMS
  (`MIN_RMS`), and a noisy frame gets a lower confidence (`uncertain`) rather than a wrong pitch
  (PIT-10).
- Frames are kept per note, at most 4096 per note (older ones decimated), so a long take has
  bounded memory (PIT-13). A failure in the audio callback marks the session `failed`: the next
  `get_current_position` returns `PROCESSING_FAILED` and `list_sessions` shows `failed`. The device
  queue is bounded (128 blocks); dropped blocks are counted, not queued forever.
- A device that refuses 22 050 Hz is opened at its own rate and resampled (PIT-14).
- Blocking work (analysis, score loading, opening and closing the device, pushed chunks) MUST run
  off the event loop (PIT-7).

### FR-6 — Capability reporting

The server MUST expose a tool that returns:

- Server name and version
- Supported input formats
- Active pitch detection backend and version
- Microphone availability flag
- List of available tools

### FR-13 — Setup Doctor UI resource (MCP Apps)

The server MUST serve the Setup Doctor as `ui://pitch/setup-doctor`
(`pitch_mcp/ui/assets/setup-doctor.html`, built in `ui/`) and link it from `health_check`
(`_meta.ui.resourceUri`) while the HTML is packaged. The page shows the `health_check` report
(librosa, server microphone, microphone) and a copyable fix for each problem; it asks only for
`clipboardWrite`. `health_check` declares `HEALTH_OUTPUT_SCHEMA` and returns the report as
`structuredContent`; its text `content` is unchanged.

`health_check` adds a "UI pages" row (`warn`, hint naming the pages and a copyable `cd ui && npm ci && npm run build && npm run copy-assets`) while any of the server's pages is not packaged (a source or git install, or a wheel built without the copy step), so the report is `degraded`; with every page packaged there is no such row. The server also logs one warning at startup naming the missing pages (`UiRegistry.missing()`, `pages_check()`, `add_pages_check()`, `log_missing()` in the core `ui` module).

### FR-14 — Rehearsal Studio integration

The server MUST NOT serve or list the Rehearsal Studio page (`ui://pitch/rehearsal-studio`),
even when a stale `rehearsal-studio.html` sits in its package assets (STU-1). The page needs
tools of several servers at once, so the local Studio host serves it
([design](../../ui/docs/rehearsal-studio-host-design.md)). The Studio
composes the Practice Coach controller through `StudioHost`: it uses `load_score` for an
opaque score reference, `start_monitoring` / pushed chunks for capture, and the structured
`stop_monitoring` summary for part/bar findings. It never embeds the focused Practice Coach page.

### FR-7 — Idle session timeout

A session that sees no activity for `PITCH_SESSION_IDLE_MINUTES` (IR-8, default 10) MUST be
closed: its microphone stream stopped and its memory freed. Activity is `load_score` (creation),
`start_monitoring`, `get_current_position`, and voiced audio reaching the session (a singer who
never polls is not timed out mid-take, PIT-11); silence alone is not activity. Sessions that were loaded but never started expire
too. `0` disables the timeout.

The summary of a timed-out session MUST stay available to `stop_monitoring` for 1 hour (IR-6), and
`get_current_position` / `start_monitoring` on it MUST say that it timed out (IR-9).

### FR-8 — Session listing

The server MUST list the open sessions with their part, state and idle time (IR-6a), so a client
that lost a `session_id` can find it and stop it.

### FR-8 — Score references (UX Wave 2)

`analyze_recording` and `load_score` MUST accept the score as inline text (`musicxml`) or as a
file path (`musicxml_path`, `.musicxml`, `.xml` or `.mxl`), exactly one of the two
([conventions: Score References](../../docs/conventions.md#score-references)). A path is read
through `sheet_music_mcp_core.references.load_score()`, which confines it to the read roots
(`SHEET_MUSIC_OUTPUT_ROOT`, the client's MCP roots, `SHEET_MUSIC_INPUT_ROOTS`) and never echoes
file contents in an error. A score loaded by path then gets the same checks and gives the same
result as the same score inline: `load_score` creates the same session (part, notes, tempo).

`audio_path` MUST be read only inside the same read roots (owner decision 2026-12-21, W2-3). It
is opened once through the core `paths.open_confined_input()` (the root check of
`confine_input_path()` and an open that follows no symlink swapped in after the check); the header
check, the limits and the analysis read that open file and never open the name again:
`~`, a relative path (against the output root), `..` and symlinks are resolved first, so a link
inside a root that points outside is refused. Outside every root is `INVALID_PARAMETER`
("audio_path must be inside one of the allowed folders", with a `hint` naming the allowed folders
and `SHEET_MUSIC_INPUT_ROOTS`); the error is the same whether or not the file exists and never
echoes the path. The resolved path then gets the existing checks (`FILE_NOT_FOUND`,
`UNSUPPORTED_FORMAT`). Inline audio (`push_audio_chunk`) has no path and is not affected.

Errors about the recording MUST name the parameter only, never a path or the operating system's
error text: a missing file is "audio_path: file not found" (`FILE_NOT_FOUND`), a file that cannot
be read is "audio_path: the file could not be read" (`UNSUPPORTED_FORMAT`). The detail (resolved
path, reason) is logged at warning level on the server.

A recording MUST be refused with `FILE_TOO_LARGE`, after the folder and format checks and before
any sample is read, when its file size (by `stat`) exceeds `PITCH_MAX_AUDIO_BYTES` (default 200
MiB) or its duration (frames / rate from the WAV header) exceeds `PITCH_MAX_AUDIO_SECONDS`
(default 1800, 30 minutes; fractions allowed). The message states the limit and the `hint` names
the variable; neither names the path. An unset or empty variable gives the default; an invalid or
non-positive value gives the default with a logged warning.

The server MUST expose the shared `describe_score` tool (title, composer, key, time, tempo,
parts with IDs, names, clefs and ranges, measures, lyrics, duration) so a client can learn the
part IDs without loading the score into a session.

### FR-9 — Measure ranges (UX Wave 3, B2)

`analyze_recording`, `load_score` and `start_practice` MUST accept an optional
`measures: [start, end]` of printed, inclusive bar numbers
([conventions: Measure Ranges](../../docs/conventions.md#measure-ranges)). The engine cuts the score
with `sheet_music_mcp_core.measures.select_measures()` before extracting the part's notes, so a
session's timeline starts at `start` (at the tempo in force there) and every reported `measure`
keeps its printed number. `measure_count` counts bars from `start` (bar 1 without `measures`) to
the last note. A range outside the score, reversed or malformed is `INVALID_PARAMETER` with a
`hint` naming the score's first and last bars. Without `measures` the whole score is used, as
before.

### FR-10 — One-call practice start (UX Wave 3, C19)

`start_practice` MUST do `load_score` then `start_monitoring` in one call and return both results'
fields (`session_id` once). If the microphone fails to open, the session it just loaded MUST be
removed before the error is returned, so `list_sessions` shows no orphan.

### FR-11 — Highlights (UX Wave 3, C22)

`analyze_recording` and the `stop_monitoring` summary MUST carry `highlights`: up to 3 runs of at
least 2 consecutive notes that are all flat (< −25 cents) or all sharp (> +25 cents), ranked by
notes × |average cents|, each with a plain-words `text` such as
`"flat on E5 in m.12–14 (-35 cents avg)"` (one pitch) or
`"flat in m.12–14 (-35 cents avg over 4 notes)"`; sharp averages carry a `+`. Consecutive live
entries for the same note (note index, measure, beat, expected pitch) count as one note with their
stable-middle median cents (FR-15), so the per-frame live history and the per-note offline results give the same highlights.
A `no_signal` or on-pitch note ends a run. A summary with no data has `highlights: []`.
Each highlight also carries `pitch`: the expected pitch name when every note of the run has the
same one (`"E5"`), else `null`, so a client can say "on E5" without parsing `text` (COACH-18).

### FR-15 — Note deviation and per-note summary (Coach decision Q3, 2026-12-04)

A note's deviation in cents MUST be the median of its **stable middle**: its time-ordered readings
without the onset (the first quarter of them, so a scoop into the note does not count; a note with
fewer than four readings keeps them all), whose median averages across vibrato
(`aligner.stable_median`). `analyze_recording` grades each note on it, and the live summary merges
a note's frames with it, for the highlights (FR-11) and for `notes` below.

The `stop_monitoring` summary MUST carry `notes`: one entry per note sung, in order,
`{measure, beat, expected, cents, status}` (`aligner.note_summaries`; `analyze_recording` already
lists every note in `note_accuracy`, and its per-note results are never merged). `cents` is the rounded stable-middle median, or null when no
reading was graded; `status` is `on_pitch` (within ±25 cents), `sharp` or `flat`, else `uncertain`
(only uncertain readings) or `no_signal`. Every note of the selection is listed; a note the
singer never reached is `no_signal`. The field is
additive: every other summary field keeps its meaning. The Rehearsal Studio
Coach counts notes from it (percentage on pitch, evidence per bar); the "possibly wrong note"
threshold and the evidence minimum are the UI's policy, not the server's.

---

## Non-Functional Requirements

### NFR-1 — Pitch detection accuracy

The pitch detector MUST return the correct note name (within ±25 cents) for a clearly sung note at typical choir singing levels. This threshold defines the `on_pitch` boundary.

### NFR-2 — Latency

In real-time mode, the lag between a singer producing a note and the server reporting the detected pitch via `get_current_position` MUST be under 500 milliseconds.

### NFR-3 — Audio format

The offline analysis tool (`analyze_recording`) MUST accept 16-bit PCM WAV files. Anything else
(MP3, FLAC, 8-, 24- or 32-bit WAV, an empty file) MUST be rejected with a clear
`UNSUPPORTED_FORMAT` error. The format is read from the file header, not the extension (PIT-15).

### NFR-4 — Session isolation

Multiple concurrent sessions MUST be supported. Each session MUST maintain independent state (loaded score, audio buffer, current position).

### NFR-5 — Offline analysis independence

`analyze_recording` MUST work without a microphone or PortAudio. It MUST NOT fail or skip due to missing audio hardware.

### NFR-6 — Transport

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

`load_score`, `start_practice`, `start_monitoring` and `stop_monitoring` use the `SESSION_STATE` preset, never
`READ_ONLY`, so hosts that auto-approve read-only tools still ask before the microphone opens.
`list_sessions` and `describe_score` only read and are `READ_ONLY`. The instructions mention that idle
sessions close after `PITCH_SESSION_IDLE_MINUTES` (default 10).

### IR-2 — Tool: `analyze_recording`

```
Input:
  audio_path     string  required  path to a 16-bit PCM WAV file inside the read roots (output
                                   root, client MCP roots, SHEET_MUSIC_INPUT_ROOTS); a relative
                                   path is read from the output root (FR-8, W2-3)
  musicxml       string            MusicXML text of the reference score
  musicxml_path  string            path to the score (.musicxml, .xml, .mxl) inside the read roots;
                                   exactly one of musicxml / musicxml_path (schema oneOf)
  part        string  required  part to compare against: ID, name or voice (e.g. "P1", "Soprano", "S")
  part_id     string            deprecated alias of `part` (removed next minor); one of the two is required
  measures    [int, int]        optional printed bar range [start, end]; the recording covers those bars (FR-9)
  octave_shift "auto"|-1|0|1    optional, default "auto": octaves the take is sung away from the part (FR-1)

Output:
  part_id             string   MusicXML score-part id of the analysed part (e.g. "P1")
  part_name           string   its name, or the ID when the part is unnamed
  measures_covered    integer
  avg_accuracy_cents  float
  note_accuracy       list[object]
    measure          integer
    beat             float
    expected         string   note name, e.g. "G4"
    sung_hz          float
    accuracy_cents   float
    status           string   "on_pitch" | "sharp" | "flat" | "uncertain" | "no_signal"
  accuracy_histogram  object
    on_pitch   integer
    sharp      integer
    flat       integer
    uncertain  integer   voiced frames the engine would not grade; not in the average
    no_signal  integer
  highlights          list[object]   up to 3 worst flat/sharp runs (FR-11)
    direction  string        "flat" | "sharp"
    measures   [int, int]    first and last measure of the run
    notes      integer
    avg_cents  integer       signed mean of the notes' cents
    text       string        e.g. "flat on E5 in m.12–14 (-35 cents avg)"
  octave_shift        integer   the shift used (-1, 0 or 1)
```

### IR-3 — Tool: `load_score`

```
Input:
  musicxml       string            MusicXML text of the score to practise
  musicxml_path  string            path to the score (.musicxml, .xml, .mxl) inside the read roots;
                                   exactly one of musicxml / musicxml_path (schema oneOf)
  part           string  required  part to monitor: ID, name or voice (e.g. "P1", "Soprano", "S")
  part_id        string            deprecated alias of `part` (removed next minor); one of the two is required
  measures       [int, int]        optional printed bar range [start, end] to practice (FR-9)
  octave_shift   "auto"|-1|0|1     optional, default "auto" (FR-16)

Output:
  session_id       string
  part_id          string   MusicXML score-part id (e.g. "P1")
  part_name        string   the part's name, or its ID when unnamed
  measure_count    integer  bars from the first practised bar to the last note
  duration_seconds float
```

### IR-3a — Tool: `start_practice`

`load_score` + `start_monitoring` in one call (FR-10), `SESSION_STATE`, title "Start practice".

```
Input:
  musicxml       string            MusicXML text of the score to practise
  musicxml_path  string            path to the score; exactly one of musicxml / musicxml_path
  part           string  required  part to sing: ID, name or voice (no deprecated `part_id`)
  tempo_bpm      integer optional  override score tempo, quarter notes per minute, 20..400
  measures       [int, int]        optional printed bar range [start, end] (FR-9)
  octave_shift   "auto"|-1|0|1     optional, default "auto" (FR-16)

Output: load_score's fields plus start_monitoring's
  session_id, part_id, part_name, measure_count, duration_seconds, status ("started")
```

### IR-4 — Tool: `start_monitoring`

```
Input:
  session_id  string   required
  tempo_bpm   integer  optional  override score tempo, quarter notes per minute, 20..400
  source      string   optional  "server_mic" (default) | "pushed"

Output:
  status      string  "started"
  session_id  string
  source      string  "pushed"   only for a pushed session; the server-mic output is unchanged
```

An unknown `source` is `INVALID_PARAMETER` (with `choices`). Errors set `isError: true`; so do
`stop_monitoring` and `list_sessions` errors (content unchanged).

### IR-4a — Tool: `push_audio_chunk` (app-only)

```
Input (additionalProperties: false):
  session_id   string   required
  pcm_b64      string   required  16-bit little-endian mono PCM, base64 (empty = just poll)
  sample_rate  integer  required  8000..48000

Output: structuredContent = the get_current_position snapshot (POSITION_OUTPUT_SCHEMA);
        content = one line, e.g. "Measure 1, beat 1: A3 expected, on pitch (+0 cents)."
```

`_meta.ui.visibility: ["app"]`, hidden from clients without MCP Apps. Errors (`isError: true`):

| Case | Code |
|---|---|
| Unknown, stopped or timed-out session | `SESSION_NOT_FOUND` |
| Session on the server microphone, or loaded but not started | `INVALID_PARAMETER` (hint: start with `source: "pushed"`) |
| `sample_rate` outside 8000..48000 | `INVALID_PARAMETER` (hint names the range) |
| Chunk over `int(sample_rate * 1.25) * 2` bytes | `INVALID_PARAMETER` (hint names the byte limit) |
| More than 25 pushes in one second for the session | `INVALID_PARAMETER` (hint names the limit) |
| Not base64, or an odd byte count | `INVALID_INPUT` |
| Empty `session_id` | `INVALID_INPUT` |

A refused push feeds nothing. The Practice Coach resource declares
`_meta.ui.permissions.microphone` (`resources/list` and `resources/read`), for the browser
microphone capture implemented by IR-5b.

### IR-5 — Tool: `get_current_position`

```
Input:
  session_id  string  required

Output:
  session_id      string
  measure         integer
  beat            float
  expected_note   string   e.g. "E4"
  sung_pitch_hz   float
  accuracy_cents  float
  status          string   "on_pitch" | "sharp" | "flat" | "uncertain" | "no_signal"
  octave_shift    integer  the shift in use (-1, 0 or 1)
```

A session whose audio processing failed returns `PROCESSING_FAILED` (FR-16).

Before the first detected pitch, `measure`, `beat` and `expected_note` are those of the
session's first note (with `measures`, a note in the first selected bar or later).

Status thresholds:
- `on_pitch`: deviation within ±25 cents
- `sharp`: deviation > +25 cents
- `flat`: deviation < −25 cents
- `uncertain`: voiced, but not graded: YIN confidence 0.3-0.6, or the sung pitch within 100 cents of a whole number of octaves from the matched note (octave slip or true note unknown). `accuracy_cents` is null; summaries count it in `accuracy_histogram.uncertain` only, never in the average or highlights
- `no_signal`: unvoiced (YIN confidence < 0.3) or no detectable pitch in the audio window

### IR-6 — Tool: `stop_monitoring`

```
Input:
  session_id  string  required

Output:
  session_id  string
  summary     object
    measures_covered     integer
    avg_accuracy_cents   float
    accuracy_histogram   object (same structure as analyze_recording)
    highlights           list[object] (same structure as analyze_recording; [] with no data)
    notes                list[object] one per note of the selection (FR-15)
      measure  integer
      beat     float
      expected string
      cents    integer|null  stable-middle median; null when nothing was graded
      status   string        "on_pitch" | "sharp" | "flat" | "uncertain" | "no_signal"
    octave_shift         integer the shift used (-1, 0 or 1)
  timed_out   boolean  true when the idle timeout had already closed the session (FR-7)
```

If the idle timeout closed the session less than 1 hour ago, `stop_monitoring` returns the summary
taken at that moment with `timed_out: true`. Like a normal stop, it does so once; a second call,
or a call after the hour, gives `SESSION_NOT_FOUND`.

### IR-5a — MCP Apps: Practice Coach (`structuredContent`)

`load_score`, `start_practice`, `get_current_position`, `stop_monitoring` and `analyze_recording` declare an
`output_schema` and return `structuredContent` next to the unchanged `content` text
(`tests/test_content_golden.py` pins `content`). Errors keep the `{error, error_code}` content, set
`isError: true` and carry no `structuredContent`. Shapes (`presenter.py`):

```
load_score, start_practice (SESSION_OUTPUT_SCHEMA):
  session_id, part_id, part_name, measure_count, duration_seconds, tempo_bpm
  tempo_bpm is a number: the score's tempo, or the start_practice override. It is not in
  `content` (kept byte-identical); `status` from start_practice is not in structuredContent.
get_current_position: the snapshot `content` already carries
  session_id, measure, beat, expected_note, sung_pitch_hz|null, accuracy_cents|null, status
analyze_recording: the result `content` already carries, every note included
  part_id, part_name, measures_covered, avg_accuracy_cents, note_accuracy[], accuracy_histogram, highlights[]
stop_monitoring: the unchanged JSON text result
  session_id, timed_out, summary{measures_covered, avg_accuracy_cents,
  accuracy_histogram, highlights[], notes[]}
```

`load_score` and `start_practice` link `ui://pitch/practice-coach` (`_meta.ui.resourceUri`)
only while `src/pitch_mcp/ui/assets/practice-coach.html` is packaged; otherwise they carry no
`_meta.ui` and the resource is not listed (AC-P1, AC-P2). `analyze_recording` is not linked: its
result has no session, so the page could not show it (MCP Apps plan, APP-5); link it again once it
returns a session reference. The app can
either poll a server-microphone session or capture in the browser and push audio (IR-4a, option B).

**`get_score_for_session`** (app-only, `_meta.ui.visibility: ["app"]`, listed only to clients that
support MCP Apps; `tools/call` still finds it). Input `{session_id}` and nothing else (no paths,
`additionalProperties: false`); output `{session_id, musicxml}`, the session's score cut to its
`measures`. Unknown or timed-out session: `SESSION_NOT_FOUND`. `content` is a one-line note, not
the document.

### IR-5b — The Practice Coach page (`ui/apps/practice-coach/`)

The page (`ui://pitch/practice-coach`, asset `practice-coach.html`) is built by `ui/` and copied in
with `npm run copy-assets`. It reads only tool results:

- Opening: the session from `start_practice` (`structuredContent`: `session_id`, `part_name`,
  `measure_count`, `tempo_bpm`); `get_score_for_session` draws the score; `list_sessions` says
  whether the microphone is already on (`monitoring`) or not (`loaded`, the Start button opens it).
- Live with the server microphone: `get_current_position` polled at 10 Hz, backing off to 5 Hz
  while the median round trip exceeds 80 ms, no request while the document is hidden. Live with
  the browser microphone: `push_audio_chunk` carries roughly 100 ms of 16 kHz mono PCM and its
  returned position drives the UI, so no `get_current_position` polls are sent. The cursor sits
  at (`measure`, `beat`).
- States shown: `on_pitch`, `sharp`, `flat`, `uncertain` ("Not sure", neutral, no needle, never an
  error) and `no_signal` ("No sound"). An unknown state shows as "Unknown".
- Stop: `stop_monitoring` returns the unchanged JSON text plus `structuredContent` with
  `summary` and `timed_out`. A `SESSION_NOT_FOUND` poll (idle timeout) ends the take
  and fetches the kept summary. The per-bar heat strip is built from the polled history.
- Report mode: after Stop the page shows the summary, the heat strip and "Practice again".
  "Ask Claude for tips" sends a fixed-template message with `ui/message`; Stop also sends
  a `ui/update-model-context` line. Both hold only the page's own numbers (bar numbers, cents,
  status counts, a part name stripped of tags), never score text or lyrics.
- Microphone: server capture is the default; the browser option uses AudioWorklet capture behind
  feature detection. It has an opening/recording indicator, and permission, device, unsupported,
  and capture failures explicitly fall back to the server microphone. A stream ending or audio
  context interruption follows the same fallback. Browser chunks are not sent while the document is
  hidden. Position replies that settle after Stop or after a newer session are discarded.
- Studio report adaptation: the existing bounded per-bar history becomes structured findings with
  part ID/name, inclusive bar range, signed deviation in cents and a confidence derived from the
  graded-sample share. Assistant tips use those findings plus the unchanged local playback
  and loop state.

### IR-6a — Tool: `list_sessions`

```
Input: none

Output:
  idle_timeout_minutes  integer   the PITCH_SESSION_IDLE_MINUTES in force; 0 = no timeout
  sessions              list[object]   open sessions, in load order (timed-out ones are not listed)
    session_id    string
    part_id       string   MusicXML score-part id
    part_name     string
    state         string   "loaded" (no microphone) | "monitoring" (microphone open) | "failed" (audio processing failed)
    idle_seconds  float    seconds since the last activity, one decimal
```

### IR-6b — Tool: `describe_score`

The shared tool from `sheet-music-mcp-core` (`references.DESCRIBE_SCORE_TOOL`), `READ_ONLY`.

```
Input:
  musicxml       string  MusicXML text
  musicxml_path  string  path to the score; exactly one of the two

Output:
  title, composer, key, time, tempo_bpm, measures, has_lyrics, duration_quarters, duration_seconds
  parts  list[object]   id ("P1" …, the IDs `part` accepts), name, abbreviation, clef, range {low, high}
```

### IR-7 — Tool: `list_capabilities`

```
Output:
  server                  string
  version                 string
  input_formats           list[string]   ["musicxml", "mxl", "wav"]
  input_parameters        list[string]   ["musicxml", "musicxml_path", "measures", "octave_shift"]
  output_formats          list[string]   ["json"]
  tools                   list[string]
  pitch_backend           string         "librosa"
  pitch_backend_version   string
  microphone_available    boolean
```

### IR-8 — Environment variable

| Variable | Default | Description |
|----------|---------|-------------|
| `PITCH_BACKEND` | `librosa` | Pitch detection backend: `librosa` or `crepe` |
| `PITCH_SESSION_IDLE_MINUTES` | `10` | Close sessions idle this many minutes (whole number); `0` disables the timeout. An invalid value logs a warning and uses 10. |

Score paths follow the shared variables ([conventions: Score References](../../docs/conventions.md#score-references)):
`SHEET_MUSIC_OUTPUT_ROOT` (default: a per-user data folder such as `~/.local/share/sheet-music-mcp`), `SHEET_MUSIC_INPUT_ROOTS` (extra read
folders, `os.pathsep`-separated) and `SHEET_MUSIC_MAX_SCORE_BYTES` (default 16 MiB).

`crepe` requires a manual TensorFlow install and is not tested in CI.

### IR-9 — Error response format

```json
{"error": "<human-readable message>", "error_code": "<CODE>"}
```

| Code | Condition |
|------|-----------|
| `FILE_NOT_FOUND` | `audio_path` inside the read roots does not exist; `musicxml_path` inside the read roots does not exist |
| `FILE_TOO_LARGE` | `musicxml_path` (or an `.mxl` member) is larger than `SHEET_MUSIC_MAX_SCORE_BYTES`; the `audio_path` recording is larger than `PITCH_MAX_AUDIO_BYTES` or longer than `PITCH_MAX_AUDIO_SECONDS` |
| `UNSUPPORTED_FORMAT` | Audio file is not 16-bit PCM WAV |
| `INVALID_INPUT` | MusicXML cannot be parsed (inline or from `musicxml_path`) |
| `INVALID_PARAMETER` | Part name not found in score; both or neither of `musicxml` / `musicxml_path`; `audio_path` outside the read roots; `musicxml_path` outside the read roots or with a wrong suffix; `measures` reversed, malformed or outside the score (with a `hint` naming its first and last bars) |
| `SESSION_NOT_FOUND` | session_id is unknown; call `load_score` first. If the idle timeout closed it, the error adds a `hint`: "The session timed out after N minutes idle; call stop_monitoring for the summary, then load_score to start again." |
| `PROCESSING_FAILED` | Microphone unavailable; no pitch detected; audio hardware error; a live session whose audio processing failed; 32 sessions already open |

---

## Constraints

- Language: Python 3.12+
- Package manager: uv
- Score parsing: music21
- Primary pitch detection backend: librosa pYIN (`librosa.pyin`) — pure Python, no system deps.
  A frame pYIN reads an octave low (periodic at half the period, normalised difference < 0.1) is
  moved up an octave (`pitch_detector.undo_subharmonics`)
- Real-time audio: sounddevice — installs without a build step; requires `libportaudio2` at runtime
- Real-time pitch detection in the audio callback thread uses YIN autocorrelation — no heavy libraries in the audio thread
- Score alignment: an ordered frame-to-note assignment with a capped pitch cost and a time warp
  (`warping.py`); an octave slip stays with its own note because the pitch cost is capped
- `aubio` is excluded: no Python 3.13 wheel
- `crepe` is excluded from default install: build failure in uv due to missing `pkg_resources`
- Audio callback MUST NOT perform I/O, locking, or heavy computation — keep it minimal
- `ScoreSession` depends on the `AudioSource` protocol (`start(sink)`, `stop()`, `close()`), never on
  sounddevice directly; `SoundDeviceSource` and `PushedChunkSource` implement it

---

## Testing Requirements

### TR-1 — Unit tests

Unit tests MUST cover:

- Hz-to-note conversion including cents deviation
- Note sequence extraction from a SATB MusicXML fixture
- Session lifecycle: create, start, poll, stop, verify cleanup
- `FILE_NOT_FOUND` error for missing audio file
- `UNSUPPORTED_FORMAT` error for anything but 16-bit PCM WAV, by header (`tests/test_audio_format.py`)
- Remediation (PIT-1..PIT-15) on synthesized takes: offline timing (lead-in, breath, 80% and
  120% tempo, early stop, wrong note), live following (repeats, ties, late start with scoops, wrong
  and skipped notes, restart), octave shift, tempo map and 6/8, sounding pitch, repeats and voices,
  quiet and noisy singers, singing as activity, bounded history, failures surfaced, device rate,
  handlers off the event loop
- Unknown part error with `choices`; selection by ID, name and voice, same-named and unnamed parts (`tests/test_part_selection.py`)
- Unknown session ID error
- Idle timeout with a fake clock (`tests/test_session_timeout.py`): no reap before the timeout,
  reap closes the stream and keeps the summary, `stop_monitoring` / `get_current_position` after a
  reap, activity resets idle time, `0` disables, env parsing, the `Reaper` loop with an injected
  sleep, summaries dropped after 1 hour, `list_sessions` shape and states. No test waits on real time.
- `list_capabilities` response schema
- Score references (`tests/test_score_references.py`): a path gives the same result as inline
  text (same session for `load_score`), `.mxl` paths, both or neither parameter, paths outside
  the read roots (absolute, `/etc/passwd`, `..`, symlink) without echoing the file, `describe_score`
- Practice (`tests/test_practice.py`): `measures` on `load_score` / `analyze_recording` (measure
  count, printed numbers, timeline and carried tempo, range errors with hint), `start_practice`
  fields, tempo and orphan-free mic failures with a fake `sounddevice` module, `<sound tempo>`-only
  scores
- Practice Coach (`tests/test_practice_coach.py`, `tests/test_content_golden.py`): tool linking with
  and without a packaged page (`InMemoryAssetSource`), resource list/read, `structuredContent`
  shapes against their schemas, `get_score_for_session` (app-only, no paths, unknown session), errors
  as `isError` without `structuredContent`, `content` identical to the pre-Apps golden file
- Highlights (`tests/test_highlights.py`): runs, splitting, ranking, text, frame-level history
- Audio sources (`tests/test_audio_source.py`): an injected source feeds the session, stop then
  close, the module default factory, a failing source leaves the session loaded,
  `SoundDeviceSource` stream settings and worker hand-off, `PitchFrames` hop framing and YIN
  accuracy (within 3 cents, E2 to A5)
- Browser microphone (`tests/test_pushed_audio.py`): AC-P4 (1 s of 220 Hz in 100 ms chunks on an A3
  is `on_pitch`), other rates, silence, sharp and flat, size / rate / sample-rate refusals,
  malformed PCM, session errors, activity, no file I/O, the tool's schema, visibility and protocol
  round trip
- Health report (`tests/test_health_report.py`, `tests/test_health_mapping.py`): check mapping,
  `health_check` `structuredContent` against `HEALTH_OUTPUT_SCHEMA`, the Setup Doctor link with
  and without a UI build

Unit tests MUST mock sounddevice (no real audio hardware in CI). Alignment tests run the real
assignment and warp on synthesized audio or frames rather than mocking them.

### TR-2 — Integration tests

Integration tests MUST:

- Be marked `@pytest.mark.integration`
- Run `analyze_recording` on a committed fixture WAV with a matching MXL
- Assert the response contains `note_accuracy` with at least one entry
- Assert `avg_accuracy_cents` is a finite number
- Run without a microphone (offline analysis only)
- Round trip (`tests/test_round_trip.py`): render each part of a SATB score with synth-mcp (its own
  venv, `tests/synth_bridge.py`) and read it back with `analyze_recording`; skipped without
  `SYNTH_SOUNDFONT_PATH`

### TR-3 — Manual tests

Real-microphone tests MUST:

- Be marked `@pytest.mark.manual`
- Be excluded from CI runs
- Test the full `load_score` → `start_monitoring` → `get_current_position` → `stop_monitoring` lifecycle

### TR-4 — Test fixtures

A short (~10–20 second) soprano vocal WAV file and a matching reference MusicXML MUST be committed to `tests/fixtures/` for integration tests.
