# synth-mcp remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Proposed. Index: [docs/remediation/README.md](../../docs/remediation/README.md).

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

## Done when

- All items have MIDI-level tests in the default run.
- One integration run with FluidSynth renders a transposing SATB score with a repeat and a pickup,
  and the result is checked by ear and recorded as release evidence.
- `docs/requirements.md`, `docs/architecture.md` and `AGENTS.md` are updated.
