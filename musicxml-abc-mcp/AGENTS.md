# musicxml-abc-mcp — Agent Instructions

**Last changed:** 2026-12-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## What This Server Does

Converts between MusicXML and ABC notation. ABC is compact and text-based, so an LLM can read and edit it directly in its context window, which is impractical with verbose MusicXML.

**Status:** Phase 1 + UX Wave 1 + UX Wave 2 (score references) + UX Wave 3 (`measures`) complete.
Remediation ABC-1 to ABC-15 done ([docs/remediation-plan.md](docs/remediation-plan.md)).
The default run (`-m "not integration"`) passes; the integration tests are separate. MCP Apps ABC Workbench server side done (`structuredContent`, output schemas, app-only `get_abc`); the page is built (`ui/apps/abc-workbench/`: hunk review, live `validate_abc`, accept via `apply_abc_edit` with the export's `abc_id`, else `abc_to_musicxml`). `apply_abc_edit` (C16) replaces bars of one part and keeps the rest of the score byte-identical.
The Rehearsal Studio page is not served by this server (STU-1); the local Studio host will serve it.

---

## Before You Write Any Code

Read these documents in order:
1. [`docs/requirements.md`](docs/requirements.md) — functional and non-functional requirements, error codes
2. [`docs/architecture.md`](docs/architecture.md) — component diagram, data flow, module responsibilities
3. `docs/HANDOVER.md` and `docs/PLAN.md`, when present — local status and rationale; both are gitignored

Repo-wide rules: [`../AGENTS.md`](../AGENTS.md).

---

## Project Structure

```
musicxml-abc-mcp/
├── pyproject.toml
├── .python-version          # "llm311"
├── src/musicxml_abc_mcp/
│   ├── server.py            # MCP tool definitions and async handlers
│   ├── presenter.py         # structuredContent + output schemas (ABC Workbench)
│   ├── abc_store.py         # AbcStore: bounded, expiring abc_id handles to musicxml_to_abc results — NO mcp imports
│   ├── engine.py            # Conversion pipeline + custom ABC serializer — NO mcp imports
|   |-- abc_prepare.py       # ABC text music21 cannot read (&, x, {graces}, chord ties, inline fields) -> marks
|   |-- abc_check.py         # validate_abc static checks with line numbers (key, letters, bar lengths)
|   |-- loss_report.py       # LossReport: one warning per kind of marking ABC drops
|   |-- abc_clef.py          # K: field clef names (clef=treble-8) and transpose= <-> MusicXML clefs
│   ├── abc_edit.py          # apply_abc_edit: splice edited bars into the score — NO mcp imports
|   |-- abc_carry.py         # apply_abc_edit: keep notations of unchanged notes, count what is dropped
|   |-- abc_staff.py         # apply_abc_edit: edit one staff of a multi-staff part (P2-Staff1)
│   ├── abc_bars.py          # split ABC at its bar lines, one tune per bar — NO mcp imports
│   ├── health.py            # health_check raw dict -> Setup Doctor report (the self-test is in engine.py)
│   └── utils.py             # Input validation helpers
├── tests/
│   ├── test_server.py       # protocol tests
│   ├── test_score_references.py  # musicxml_path, return modes, describe_score
│   ├── test_measures.py     # measures ranges (Wave 3)
│   ├── test_engine.py       # unit + integration tests
|   |-- test_abc_fidelity.py # ABC-1..12 round-trip fidelity
|   |-- test_round_trip_corpus.py  # the 12 SATB scores round-trip (assert_same_content)
│   ├── test_utils.py        # unit tests
│   ├── golden/abc_content.json  # pinned tool `content`
│   └── fixtures/
├── examples/                # client configs (claude_desktop_config.json, ...)
└── docs/
    ├── HANDOVER.md
    ├── PLAN.md
    ├── requirements.md
    └── architecture.md
```

- MXL fixtures: `../tests/fixtures/scores/` (12 SATB files, original, generated). The default
  run round-trips every one of them (`tests/test_round_trip_corpus.py`) and applies an unchanged
  export of bars 2-3 of every part with `apply_abc_edit` (`tests/test_abc_edit_notations.py`).

---

## Implemented Tools

| Tool | Description |
|------|-------------|
| `musicxml_to_abc` | MusicXML (`musicxml` text or `musicxml_path`, `.mxl` too) → ABC notation (all parts or one specific part; `measures` [start, end] for a range of printed bars) |
| `abc_to_musicxml` | ABC notation → MusicXML; `return` `auto` (default) / `path` / `inline` — large scores come back as `musicxml_path` + `score_summary` (`WRITES_FILE`) |
| `apply_abc_edit` | Replace bars `measures` [start, end] of one `part` with edited ABC; other parts, the header and all other bars stay byte-identical; `warnings[]` for lost dynamics, lyrics, articulations or changed bar lengths; `return` `auto` / `path` / `inline` (`WRITES_FILE`) |
| `validate_abc` | Check ABC syntax; returns `valid`, `errors`, `warnings` (static checks carry "Line N:") |
| `list_capabilities` | Server metadata and format support |
| `health_check` | MusicXML -> ABC -> MusicXML round-trip self-test; compares pitches, durations and ties per measure |
| `describe_score` | Shared core tool: title, key, time, tempo, parts (`P1`…), ranges, measures, duration |
| `get_abc` | App-only (`visibility: ["app"]`): the ABC of an earlier `musicxml_to_abc` by `abc_id` (omit for the latest); no paths |

---

## Environment

- **No system dependencies** — pure Python.
- **Backend:** music21 (parsing + `abc_to_musicxml`) + custom ABC serializer in `engine.py` for MusicXML → ABC.
- **Python 3.11+**; `asyncio_mode = "auto"` in pytest config.

---

## Running Tests

```bash
# From this directory
VIRTUAL_ENV= .venv/bin/pytest tests/ -v               # default run (integration deselected)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration # round-trip conversion tests
```

Install dependencies: `uv sync --extra dev` (`--extra dev`, not `--group dev`).

---

## Known Gotchas

- **music21 9.x has NO ABC write support.** `ConverterABC.registerOutputExtensions = ()`, so
  `music21.converter.toData(score, fmt='abc')` fails silently or errors. The engine uses a custom
  ABC serializer that walks music21's note model directly; do not replace it with that call.
- **ABC octave convention (v2.1):** uppercase `C` = C4 (middle C); lowercase `c` = C5.
  `C D E F G A B` = C4–B4; `c d e f g a b` = C5–B5; `c' d'...` = C6+; `C, D,...` = C3–B3.
  music21 parses ABC with the same convention, so the serializer must match it or
  ABC → MusicXML → ABC round-trips drift by an octave.
- **Round-trips keep the notes, not the markings.** Pitches, durations, ties, voices (as `&`
  overlays), grace notes, keys and modes, meter/key/tempo changes, repeats and voltas, title and
  part names, clefs (`K:C clef=treble-8`, `[K:clef=bass]`) and transposition (`transpose=-12`)
  round-trip; `tests/staff_setup.py` compares clefs and `<transpose>` on the corpus, because the
  core content digest compares notes only. Dynamics, hairpins, lyrics, slurs, articulations, fermatas, ornaments,
  segno/coda/D.C. and text directions are not exported yet (P3); `loss_report.LossReport` names
  each kind once in `warnings`. Other known limits: grace notes come back slashed; hidden rests
  come back as `<forward>`; voices are renumbered 1..n; locrian is written by its signature;
  mid-bar K:/M:/Q: in user ABC moves to the bar start; music21 does not read `||` back; a clef
  change inside a bar is written at the bar start, a transposition keeps only its semitones and
  only the first one of a part, and TAB clefs are dropped (each warned); a clef or `transpose=`
  on a `V:` line is not read.
- **music21's ABC reader needs help.** Every parse goes through `engine.parse_abc`: it puts
  `%abc-2.1` in the first 100 characters (else accidentals do not carry in a bar), and
  `abc_prepare.prepare_abc` takes out what music21 ignores or misreads (`&` overlays, `x`
  spacers, chord ties, inline `[K:]`/`[M:]`/`[Q:]`, modes, clefs and `transpose=` on K:) and puts
  it back afterward. music21 alone reads only the treble and bass clefs and reads a `clef=bass`
  tune two octaves too low; never let it see a clef.
- **Score references (Wave 2).** Read scores with `sheet_music_mcp_core.references.load_score`,
  never open a path yourself; return `abc_to_musicxml` through `deliver_score` so inline output
  stays byte-identical. Paths are confined to `SHEET_MUSIC_OUTPUT_ROOT` (default: a per-user
  data folder), the client's roots and `SHEET_MUSIC_INPUT_ROOTS`; files are written under
  `<output root>/scores/`. Tests must set `SHEET_MUSIC_OUTPUT_ROOT` to `tmp_path` before a call
  that may write (any ABC giving over 8 KB of MusicXML in `auto` mode).
- **Measure ranges (Wave 3).** `musicxml_to_abc(measures=[start, end])` cuts the MusicXML text
  with core `select_measures` *before* music21 parses it (printed numbers, pickup 0); never filter
  music21 measures by `.number`. The cut score carries its tempo as a bare `<sound tempo>`, which
  music21 reads as a MetronomeMark with only `numberSounding`, so `Q:` falls back to it
  (`_tempo_field` writes it with its beat unit, e.g. `Q:3/8=60`). The serializer has no pickup or bar-number logic, so a cut starting at bar 3
  needs no special case.
- **MCP Apps ABC Workbench.** `musicxml_to_abc` and `abc_to_musicxml` link `ui://abc/workbench`
  only when `musicxml_abc_mcp/ui/assets/abc-workbench.html` is packaged (gitignored, shipped via
  hatch `artifacts`); tests use the `packaged_ui` fixture in `conftest.py`. `content` is pinned by
  `tests/golden/abc_content.json` (`ABC_GOLDEN_UPDATE=1` re-records it; music21's random part ids
  are masked). `structuredContent` never holds a MusicXML score: `abc_to_musicxml` reports
  `{warnings, delivery, musicxml_bytes}`. Every `musicxml_to_abc` success stores its result in
  `server.abc_store` under a fresh `abc_id` (in `content` too since APP-10, masked in the golden file); the
  app-only `get_abc` returns it. An export of one part and a range keeps its score, so
  `apply_abc_edit` takes `abc_id` instead of score, part and measures. Tests get a fresh store from an autouse fixture.
- **`apply_abc_edit` (C16).** Never re-serialize the whole score: `abc_edit._splice` finds each
  `<measure>` byte span with `expat` (after defusedxml parsed the score) and swaps only the edited
  bars, so other parts stay byte-identical. music21 re-bars ABC by its `M:` meter (overfull bars
  split, short bars merged), so `abc_bars.split_bars` cuts the ABC at its own bar lines and each bar
  is converted alone under `M:64/4` (a much longer meter such as 1024/4 makes music21 take seconds
  per bar). Edited bars keep the original shell (`<print>`, leading `<attributes>`, bar lines,
  tempo); durations are rescaled to the part's divisions, and finer divisions are restored on the
  next untouched bar. `abc_carry.carry_notations` gives a new note whose onset, pitch and duration
  match an original note that note's ties, notations, lyrics and directions back, and reports
  what the edit dropped per bar (`TIES_DROPPED`, `SLURS_DROPPED`, `NOTATION_DROPPED`, ...). Staff
  IDs (`P2-Staff1`) edit one staff and keep the others (`abc_staff`). Warnings use the structured contract (`code`, `severity`, `message`,
  `measure`, `part`), unlike the string `warnings` of the older tools.
- **Accidentals follow ABC 2.1.** The serializer writes an accidental (including `=`) whenever
  the pitch differs from what the key and the earlier notes of the bar imply, for every octave of
  the letter, so both ABC 1.x and 2.1 readers get the right pitch (ABC-1).
- **`X:` header required.** music21's ABC parser requires the tune-number header. It adds it
  automatically on output but may reject input that lacks it.
- **Blocking work goes through the core's `blocking.run_blocking`** (Core C6): every engine call
  in a handler (`musicxml_to_abc`, `abc_to_musicxml`, `validate_abc`, `apply_abc_edit`,
  `health_check`). Route new engine calls through it.

---

## ABC Quick Reference

Minimal valid ABC:
```
X:1
T:Test Tune
M:4/4
L:1/8
K:G
GABG DEFD | GABc d4 |]
```

Standard: https://abcnotation.com/wiki/abc:standard:v2.1

---

## Claude Desktop Config

```json
{
  "mcpServers": {
    "musicxml-abc": {
      "command": "uv",
      "args": ["--directory", "/path/to/musicxml-abc-mcp", "run", "musicxml-abc-mcp"]
    }
  }
}
```

---

## When You Finish Work

Update these so the next session starts with accurate information:
- `docs/HANDOVER.md`, when present — check off done items, add new gotchas, update status
- `docs/PLAN.md`, when present — check off phase items, note changed decisions
- `docs/requirements.md` — update if behavior or interfaces changed
- `docs/architecture.md` — update if implementation structure changed
- `AGENTS.md` — update status, tools and gotchas if they changed
