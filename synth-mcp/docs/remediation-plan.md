# synth-mcp remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Done (2026-12-21); see Outcome. Index: [docs/remediation/README.md](../../docs/remediation/README.md).

## Scope

Defects and shortcomings found in `synth-mcp/` by the 2026-12-20 audit. FluidSynth and a soundfont
were not available, so evidence is at MIDI level; nothing audible (clipping, release tails) was
checked. Priorities and working rules are defined in the index.

## Goals

- A practice track sounds the pitches and tempo the score defines, for every part selection.
- Any bar range can be practiced, also inside a repeated section.
- A request that selects nothing is an error.

## Phase 1: wrong audio reported as success (P0)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| SYN-1 | Transposing parts play at written pitch; a tenor part with an octave-down transpose sounds an octave high, while `starting_pitches` reports the sounding pitch (`engine.py:181-199`). | Convert each selected part to sounding pitch before MIDI export, using the shared helper (Core C5). | Written D4 with a major-second-down transpose exports MIDI 60; the octave tenor exports 48 and matches `starting_pitches`. |
| SYN-2 | A `measures` cut that splits a repeat fails with `PROCESSING_FAILED` or plays a bar twice (`engine.py:158`). | Remove repeat barlines, endings and jump marks from a cut score before parsing, as the conventions state for ranges. | For bar 1, repeat of bars 2 to 3, bar 4: `[1,2]` exports two bars; `[3,4]` exports bars 3 and 4 once each. |
| SYN-3 | `tempo_factor` is not applied before the first tempo mark; the count-in then also runs unscaled (`practice.py:215-225`). | Insert a scaled default mark at offset 0 when none is there. | No mark in bar 1, 80 in bar 2, factor 2.0: tempo events are 240 at 0 and 160 at bar 2. |
| SYN-4 | A part exported alone loses the opening tempo when it has any tempo mark of its own (`engine.py:237-238`). | Merge marks by offset; copy every source offset the target lacks. | Soprano 90 at bar 1, Alto 60 at bar 3, `parts=["A"]`: tempo events are 90 at 0 and 60 at bar 3. |
| SYN-5 | `parts: []` renders silence and reports success (`server.py:409-417`). | `minItems: 1` in the schema and `INVALID_PARAMETER` in the engine. | An empty list returns `INVALID_PARAMETER` and writes no file. |

## Phase 2: common-flow failures (P1)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| SYN-6 | The IDs and names `describe_score` returns for a multi-staff part (piano) are rejected by `synthesize`, `part_gains` and `focus_part` (`engine.py:170-175`; `practice.py:91-120`). | Let a part ID or name that covers all staves of one part resolve to those staves, in the shared resolver. | `parts=["P2"]`, `part_gains={"P2": 0.5}` and `focus_part="Piano"` all succeed on an alto plus piano score. |
| SYN-7 | Synthesis runs on the event loop and output length is unbounded (`server.py:428,436,654`). From code. | Run MIDI extraction and rendering through `asyncio.to_thread` (Core C6); reject an expected duration above a documented limit. | A ticker keeps running during a slow fake render; `repeat=20` at factor 0.25 on a long score returns `INVALID_PARAMETER`. |
| SYN-8 | `output_path` accepts `.mid` and `.midi` but writes WAV data. | Accept only `.wav`, or add real MIDI output (see improvements). | A `.mid` path returns `INVALID_PARAMETER`, or the file starts with `MThd`. |
| SYN-9 | A count-in before a pickup bar is a full bar, so the singer hears one beat too many (`practice.py:244-262`). | Shorten the last count-in bar by the missing part of the pickup; update FR-5c. | 4/4 with a one-beat pickup and one count-in bar: three clicks, pickup on the fourth beat. |

## Phase 3: robustness (P2)

| ID | Defect | Fix | First failing test |
|----|--------|-----|--------------------|
| SYN-10 | Repeats written in one part only make the parts different lengths. | Compare part lengths after expansion; copy the first part's repeat structure or return a clear error. | A score with repeats in P1 only exports equal-length parts or returns `INVALID_INPUT` with a hint. |
| SYN-11 | Chord symbols are exported as zero-length notes on the voice channel (`engine.py:199`). | Remove chord symbols from the copied parts before export. | A score with a harmony element exports only the melody notes. |
| SYN-12 | `list_capabilities` runs the `fluidsynth` command, against the "no subprocess" requirement (`server.py:569-582`). From code. | Read the version from the library binding. | With no command on the path and a fake binding, the version is reported. |
| SYN-13 | Output WAV files are never deleted. | Delete on expiry (Core C3). | An expired audio entry leaves no file. |

## Improvements (P3)

- Verify clipping with a real FluidSynth run of a full mix at maximum gains; add a limiter or
  normalization if it clips.
- Define `part_gains` in decibels or document the real curve (2.0 is about +4 dB today).
- Real MIDI output as a second format.
- Return `count_in_seconds` and the tempo map in the result, so the Practice Player does not guess
  (MCP Apps plan, APP-8).
- Accept the deprecated `part_ids` alias in `starting_pitches`; add `starting_pitches` to FR-5a.
- Lift the 15-part limit for `part_gains` and `preset`, or return a hint that names the limit.
- Remove the stale "part.id is the part name" constraint from the requirements.

## Dependencies

- Core C5 (sounding pitch, tempo map) for SYN-1, SYN-3 and SYN-4.
- Core C4 (measure identity) for SYN-2.
- Core C3 and C6 for SYN-13 and SYN-7.

## Outcome

FluidSynth 2.3.4 and TimGM6mb were available for this round, so results were also checked on
rendered audio (`tests/test_remediation_audio.py`, integration).

| ID | Outcome | Commit subject |
|----|---------|----------------|
| SYN-1 | Fixed. Parts play at sounding pitch (core `sounding_pitches`); satb08's tenor matches `starting_pitches`; a rendered octave-tenor A4 has its fundamental at A3. | synth: play transposing parts at sounding pitch (SYN-1) |
| SYN-2 | Fixed. A cut plays its bars once in written order (repeats, endings, jumps removed). A cut that holds a whole repeat now plays it once too (was twice). | synth: play a measures cut once in written order (SYN-2) |
| SYN-3 | Fixed. Quarter = 120 at the start when the first mark comes later; also restores the opening tempo on repeat passes. | synth: scale the tempo before the first mark (SYN-3) |
| SYN-4 | Fixed, with a core change: every mark goes into the first part (a lower part's change was dropped even from the full score), and `select_measures` carries the score's tempo into a cut. | core: carry the score's tempo into a measure cut, whichever part set it; synth: play every tempo mark of the score for any part selection (SYN-4) |
| SYN-5 | Fixed. `minItems: 1` on `parts` / `part_ids` (also in `starting_pitches`), INVALID_PARAMETER in the engine. On main the empty list crashed (PROCESSING_FAILED) or rendered silence. | synth: reject an empty part selection (SYN-5) |
| SYN-6 | Fixed, with a core change (`PartInfo.score_part`, `resolve_one_part`). | core: select every staff of a multi-staff part by its part ID or name; synth: accept a multi-staff part's described ID and name (SYN-6) |
| SYN-7 | Fixed. `asyncio.to_thread` at one call site; `SYNTH_MAX_AUDIO_SECONDS` (default 1200 s) checked on the MIDI before rendering. | synth: render off the event loop and bound the track length (SYN-7) |
| SYN-8 | Fixed: `.wav` only (no MIDI output added). | synth: accept only a .wav output_path (SYN-8) |
| SYN-9 | Fixed. Last count-in bar shortened by the pickup; `count_in_seconds` returned and used by the Practice Player. | synth: shorten the count-in before a pickup and report its length (SYN-9) |
| SYN-10 | Fixed. Repeat barlines copied from the first repeating part; mismatched jumps or unexpandable repeats are INVALID_INPUT. | synth: keep parts in step when repeats are written in one part only (SYN-10) |
| SYN-11 | Fixed. music21 exported chord symbols as full chords, not zero-length notes; they are removed. | synth: do not play chord symbols (SYN-11) |
| SYN-12 | Fixed. Version through the binding's `fluid_version`. | synth: read the FluidSynth version from the library binding (SYN-12) |
| SYN-13 | Not reproduced: the core artifact store (C3) already deletes generated WAVs after the retention age and never a caller's file; expiry of an `audio_id` alone deletes nothing, by the core's design, so this plan row's test does not apply. Pinned with tests. | synth: pin the retention of generated WAVs (SYN-13, not reproduced) |
| Follow-up: `_store_clip` | Fixed. It caught every exception; now only the store's `ArtifactError` and `OSError` degrade to a clip offered by path (logged), anything else propagates and the core wiring returns `PROCESSING_FAILED`. Added tests that an `output_path` outside the root, a symlinked file and a symlinked folder leading out are refused and never stored (already refused before). | synth: degrade only on store errors when offering the clip by id |
| Follow-up: repeat expansion | Done: a score whose repeats would play too many bars is `INVALID_INPUT` before music21 copies them (core `repeats.check_played_length`); it used to hang the call. A `measures` range plays its bars once and is not affected. Tested in `tests/test_repeat_limit.py` | synth: refuse a score whose repeats play for ever |

Improvements done: real-audio clipping check (four parts at gain 2.0: peak about 0.90 with
TimGM6mb, 0.97 to 0.98 with FluidR3_GM, no clipping; no limiter added), the CC7 curve documented
in decibels, `count_in_seconds` in the result (APP-8, partly: no tempo map), `part_ids` in
`starting_pitches`, `starting_pitches` in FR-5a, the stale `part.id` constraint removed. Not done:
real MIDI output, lifting the 15-part gain limit.

## Done when

- All items have MIDI-level tests in the default run.
- One integration run with FluidSynth renders a transposing SATB score with a repeat and a pickup,
  and the result is checked by ear and recorded as release evidence.
- `docs/requirements.md`, `docs/architecture.md` and `AGENTS.md` are updated.
