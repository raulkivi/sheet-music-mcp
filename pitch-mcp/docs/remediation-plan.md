# pitch-mcp remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** PIT-1 to PIT-15 done (see Outcome); some P3 items open. Index: [docs/remediation/README.md](../../docs/remediation/README.md).
Open work that predates the audit stays in [todo.md](todo.md).

## Scope

Defects and shortcomings found in `pitch-mcp/` by the 2026-12-20 audit, reproduced with synthetic
harmonic tones against the MCP-free modules. No microphone or real voice was used. Priorities and
working rules are defined in the index.

## Goals

- Correct singing is graded correct when the singer starts late, breathes, or drifts in tempo.
- The live tracker follows repeated notes, wrong notes and a late start without losing the take.
- Live and offline summaries list the same notes and are comparable.

## Phase 1: correct singing graded wrong (P0)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| PIT-1 | Offline analysis gates frames by raw recording time against nominal score time, discarding the DTW warp. A one-second lead-in, a breath or 20% tempo drift grades notes `no_signal` (`aligner.py:181-185`). | Gate in warped time: take each note's frame span from the DTW path, then apply the margin. | A perfectly sung scale with 1 s lead-in, with a 1 s breath, at 80% and at 120% tempo is all `on_pitch`. |
| PIT-2 | The live tracker stays on the first of several equal-pitch notes, so repeated and tied notes vanish and later frames are graded against the wrong note (`engine.py:606-617`). | Merge ties at extraction; among equal-pitch candidates choose by score time and a detected re-onset. | C4 four times, then D4, E4, C4 sung perfectly yields seven graded notes, all `on_pitch`. |
| PIT-3 | The clock starts at stream open and the pointer only moves forward, so one off-pitch blip after a late start jumps ahead and never recovers (`engine.py:622-630,657`). | Start the clock at the first voiced frame; require several consecutive mismatching frames before the time fallback; allow re-acquisition backward. | A scale started 6 s late with an 80 ms scoop is graded 24 of 24 `on_pitch`. |
| PIT-4 | A wrong note that equals a later note is graded `on_pitch` and the notes between are dropped (`engine.py:603-617`). | Add a skip cost to the match; report skipped notes as `no_signal`. | Singing G instead of E in a scale reports E as wrong or missed and keeps F in the summary. |
| PIT-5 | Tempo ignores the beat unit, so 6/8 with dotted quarter 60 is timed 1.5 times too slow (`utils.py:270`). | Use quarter tempo from the shared tempo map (Core C5). | Eighths in 6/8 at dotted quarter 60 are 0.333 s apart; half note 60 gives quarters 0.5 s apart. |
| PIT-6 | Restarting monitoring keeps the previous take's history and position (`engine.py:566-582`). | Stop the old source first, then clear history and position under the lock. | After a restart, the position is empty and the summary holds only the second take. |

## Phase 2: common-flow failures (P1)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| PIT-7 | `analyze_recording`, `push_audio_chunk` and `stop_monitoring` block the event loop (`server.py:457`; `engine.py:306`). | Run them through `asyncio.to_thread` (Core C6). | A ticker keeps running during a slow fake analysis. |
| PIT-8 | Score extraction ignores repeats, interleaves two voices of one part, keeps grace notes as zero-length notes and ignores octave transposition (`utils.py:155-190`). | Expand repeats, select one voice, skip grace notes, use sounding pitch (Core C5). | A repeated bar yields its notes twice; a two-voice part yields one singable line; the octave tenor yields sounding frequencies. |
| PIT-9 | Singing an octave below the written part gives arbitrary live grades and -1200 cents offline (`engine.py:614-630`; `aligner.py:243`). | Add `octave_shift` (auto, -1, 0, +1): detect a consistent octave offset and grade relative to it; report the detected shift. | A scale sung an octave down is all `on_pitch` with `octave_shift: -1` in the result. |
| PIT-10 | Live confidence is always 0 or above about 0.85, so the documented `uncertain` range never occurs; there is no level gate, so mains hum is graded (`engine.py:175-195`). | Fall back to the global minimum with its real confidence; add an RMS gate. | A noisy tone yields `uncertain`; a 60 Hz hum at low level yields no pitch. |
| PIT-11 | A session that is singing but not polled is closed after ten minutes (`engine.py:851-873`). From code. | Count incoming audio frames as activity. | A session receiving audio and no polls for the idle period is still monitoring. |
| PIT-12 | `tempo_bpm` has no lower bound; a negative value corrupts the timeline (`server.py:188,217`). | Schema minimum and engine check. | `tempo_bpm=-60` and `0` return `INVALID_PARAMETER`. |

## Phase 3: robustness (P2)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| PIT-13 | An exception in the sink kills the pump thread silently; the queue and the per-frame history are unbounded (`engine.py:243,284-290,674`). | Catch and log in the pump and mark the session failed; bound the queue; aggregate history per note. | A raising sink puts the session in an error state; a slow sink keeps the queue at its limit. |
| PIT-14 | The input stream is opened at 22050 Hz only (`engine.py:266`). Not testable without hardware. | Fall back to the device rate and resample. | A fake device that offers only 48 kHz starts monitoring. |
| PIT-15 | "16-bit PCM WAV only" is checked by extension (`utils.py:26`). | Check the header and bit depth. | A 24-bit WAV and a renamed MP3 return `UNSUPPORTED_FORMAT`. |

## Improvements (P3)

- Let the live tracker acquire an arbitrary entry point, not only the first notes.
- Make the live summary list unsung notes as `no_signal` and count notes, as the offline one does.
- Describe the browser-microphone flow (`load_score`, then `start_monitoring` with pushed audio) in
  the server instructions; `start_practice` fails on a host without PortAudio.
- Resolve the README claim that the browser-microphone option is disabled.
- Return a session reference from `analyze_recording`, so the Practice Coach can show it (MCP Apps
  plan, APP-5).
- Add a human-voice fixture; the real-microphone release evidence in `todo.md` is still open.

## Dependencies

- Core C5 for PIT-5 and PIT-8; Core C6 for PIT-7.
- PIT-2 depends on tie merging from PIT-8.

## Done when

- A synthetic-singer matrix (lead-in, breath, tempo drift, octave down, repeated notes, wrong
  note, late start) runs in the default suite for both the live and the offline path.
- The real-microphone evidence is recorded.
- `docs/requirements.md`, `docs/architecture.md`, `AGENTS.md` and `todo.md` are updated.

## Outcome (2026-12-21)

Every item's first failing test was written and seen failing before the fix. "Synthesized" means
verified on numpy harmonic tones fed through the real detector (pYIN offline, YIN live); "fake"
means verified with a fake collaborator only.

| Item | Outcome | Commit subject |
|------|---------|----------------|
| PIT-1 | Fixed, synthesized: ordered assignment plus time warp replaces the DTW; lead-in, breath, 80% and 120% tempo, early stop all `on_pitch`, a wrong note still caught | pitch: grade offline takes in warped time, not raw recording time (PIT-1) |
| PIT-2 | Fixed, synthesized: `NoteFollower`; ties merged at extraction; repeated notes graded separately | pitch: follow repeated and tied notes in the live tracker (PIT-2) |
| PIT-3 | Fixed by the PIT-2 follower (clock from the first matching frame, mismatch fallback, back re-acquisition to notes without frames); tests seen failing on the pre-PIT-2 code | pitch: pin late start, scoops and wrong notes in the live tracker (PIT-3, PIT-4) |
| PIT-4 | Fixed by the PIT-2 follower (skip cost, skipped notes `no_signal`); same commit as PIT-3 | pitch: pin late start, scoops and wrong notes in the live tracker (PIT-3, PIT-4) |
| PIT-5 | Fixed: core `tempos.tempo_map`, quarter notes per minute | pitch: time notes by the core quarter-note tempo map (PIT-5) |
| PIT-6 | Fixed, synthesized: old source released first, take and position cleared | pitch: start a restarted take from a clean history and position (PIT-6) |
| PIT-7 | Fixed, fake (slow fakes, ticker): `asyncio.to_thread` at the call sites | pitch: run blocking engine work off the event loop (PIT-7) |
| PIT-8 | Fixed: repeats expanded, one voice, grace notes skipped, sounding pitch from the core `sounding` helper (pitch-mcp had no transposition code of its own) | pitch: extract the line a singer sings: repeats, one voice, sounding pitch (PIT-8) |
| PIT-9 | Fixed, synthesized offline and live: `octave_shift` `auto` / -1 / 0 / 1, reported in results | pitch: detect and grade a take sung a whole octave away (PIT-9) |
| PIT-10 | Fixed, synthesized: noisy tone `uncertain`, quiet hum gated at -50 dBFS, quiet singer still graded; a loud hum is still graded (see risks) | pitch: give live frames a real confidence and a level gate (PIT-10) |
| PIT-11 | Fixed, synthesized: voiced audio counts as activity, silence does not | pitch: count singing as session activity (PIT-11) |
| PIT-12 | Fixed: schema and engine bounds 20..400 | pitch: bound tempo_bpm to 20-400 quarter notes per minute (PIT-12) |
| PIT-13 | Fixed, fake device: failed state surfaced, bounded queue, per-note history (4096 frames per note) | pitch: surface audio-path failures and bound live memory (PIT-13) |
| PIT-14 | Fixed, fake 48 kHz device only; not run on hardware | pitch: open the server microphone at the device rate when 22050 Hz fails (PIT-14) |
| PIT-15 | Fixed: WAV header and bit depth checked | pitch: read the WAV header to accept 16-bit PCM only (PIT-15) |
| P3 summary | Done: live summary counts notes and lists unsung notes as `no_signal` | pitch: live summary counts notes and lists unsung ones (P3) |
| P3 instructions | Done: server instructions name the browser-microphone flow; README claim fixed | pitch: instructions name the browser-microphone flow and octave_shift (P3) |
| P3 entry point | Open: the follower still starts from the first note of the selection (use `measures`) | - |
| P3 APP-5 | Open: `analyze_recording` returns no session reference | - |
| P3 human voice | Open: needs a consent-cleared recording and the real-microphone evidence | - |
| Follow-up: audio-path confinement (W2-3) | Done 2026-12-21: `analyze_recording` reads `audio_path` only inside the read roots through the core `paths.confine_input_path`, before the file is opened; outside is `INVALID_PARAMETER`, the same whether or not the file exists. Tested in `tests/test_audio_roots.py`. | pitch: read audio_path only inside the allowed folders |
| Follow-up: audio error messages | Done: `audio_path` errors name the parameter only ("audio_path: file not found", "audio_path: the file could not be read"), never the path or the operating system's text, which are logged at warning level; codes unchanged. Tested in `tests/test_audio_errors.py`. | pitch: audio_path errors name the parameter, never the path |
| Follow-up: recording limits | Done: `analyze_recording` refuses a recording over `PITCH_MAX_AUDIO_BYTES` (default 200 MiB, by `stat`) or `PITCH_MAX_AUDIO_SECONDS` (default 30 minutes, from the WAV header) with `FILE_TOO_LARGE`, before any sample is read. Tested in `tests/test_audio_limits.py`. | pitch: limit the size and duration of a recording |
| Follow-up: check-then-open gap | Done: `analyze_recording` opens the recording once through the core `paths.open_confined_input` (no symlink followed, open file verified against the checked path) and gives the open file to the header check, the limits and the analysis; the name is never opened again. Tested in `tests/test_audio_open_once.py`. | core, omr, pitch: open confined inputs once, without following a swapped symlink |
| Follow-up: session and repeat bounds | Done: at most 32 sessions are open at once (`PROCESSING_FAILED` with a hint; open sessions are kept), and a score whose repeats would play too many bars is used as written with a warning (core `repeats.check_played_length`). Tested in `tests/test_session_limits.py`. | pitch: limit open sessions and repeat expansion |
| Follow-up: missing and unreadable recordings | Open, rated low: inside the read roots, `audio_path` errors still tell a missing file (`FILE_NOT_FOUND`) from an unreadable one (`UNSUPPORTED_FORMAT`), kept for compatibility. | - |

Remaining risks: a loud mains hum (above the 50 Hz floor and the level gate) is graded; the live
`auto` octave shift is fixed by the first 6 confirming frames; under 20% matching frames the
offline warp falls back to the written timing; dropped device blocks shift live timing.
