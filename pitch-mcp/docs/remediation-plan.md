# pitch-mcp remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Proposed. Index: [docs/remediation/README.md](../../docs/remediation/README.md).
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
