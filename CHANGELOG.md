# Changelog

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

Notable changes per release. Publish `sheet-music-mcp-core` first, then the servers.

## Unreleased

Versions: `sheet-music-mcp-core` 0.3.4; `musicxml-abc-mcp` 0.4.0. The other servers pick the core
up through their existing bound.

### Added

- **Retention of generated files (C3).** Files a server generates under a default name (render
  PDFs and images, synth audio, omr source previews) are deleted once they are older than
  `SHEET_MUSIC_OUTPUT_RETENTION_DAYS` (default 30; fractions allowed; 0 or a negative number turns
  automatic deletion off). The check runs when a server first stores a file and then at most once
  a day. Files written to an `output_path` the caller chose, files a user placed in the folder,
  and delivered scores in `scores/` are never deleted. The core keeps a small ledger,
  `.sheet-music-artifacts.jsonl`, in the output root to know which files it may delete.

### musicxml-abc-mcp 0.4.0 (ABC-1 to ABC-15)

The round trip MusicXML -> ABC -> MusicXML now keeps the notes of every fixture score. Details
per item are in `musicxml-abc-mcp/docs/remediation-plan.md`.

- **Export format.** The ABC starts with `%abc-2.1`; naturals are written where needed; the `K:`
  line carries `clef=...` and, for transposing parts, `transpose=N`; `T:` is "Title - Part";
  `Q:` carries the beat unit (for example `Q:3/8=60`). Anything that parses the old output will
  see these differences.
- **Now preserved.** Accidentals within a bar, two voices on one staff (`&` overlays), grace
  notes, ties, modal keys, meter, key and tempo changes, repeats and endings, titles and part
  names, clefs and transposition.
- **Import.** Measures are numbered from 1 (0 only for a real pickup); the tunes of a multi-tune
  ABC start together; parts get stable IDs P1..Pn; ABC with `clef=bass` keeps its pitches.
- **`apply_abc_edit`.** Notes whose onset, pitch and duration are unchanged keep their ties,
  slurs, articulations, lyrics and directions; new warning codes `TIES_DROPPED`, `SLURS_DROPPED`
  and `NOTATION_DROPPED`; a single staff of a multi-staff part can be edited (`P2-Staff1`).
- **`validate_abc`.** Unknown keys and non-note letters are errors and overfull bars are
  warnings, each with its line number; ABC with neither `L:` nor `M:` is accepted.
- **Warnings.** Markings ABC export does not write yet (dynamics, hairpins, lyrics, slurs,
  articulations, ornaments, text directions) are named once per kind with the first measure.
- **`health_check`** reports `degraded` when its own round trip changes notes.

### Changed

- **Rehearsal Studio (STU-1, STU-2).** The six server wheels no longer contain the Rehearsal
  Studio page and the servers no longer list `ui://<server>/rehearsal-studio`; the page shipped
  disabled before, because one page cannot call several servers. It will be served by a local
  Studio host instead (see `ui/docs/rehearsal-studio-host-design.md`). The core keeps
  `rehearsal_studio_resource` for servers already published.

### Fixed

- omr: `recognize_sheet_to_file` decodes the engine output before publishing it, so output that
  is not UTF-8 leaves no file behind.

## Security hardening release (core 0.3.3, merged in #294, not yet published)

Versions: `sheet-music-mcp-core` 0.3.3; `omr-mcp`, `render-mcp`, `synth-mcp`, `musicxml-abc-mcp`
and `comparer-mcp` 0.3.1; `pitch-mcp` 0.4.1. Every server now requires
`sheet-music-mcp-core>=0.3.3,<0.4.0`.

All items are local weaknesses that need a crafted score or a misled assistant to trigger. No
exploitation is known.

### Security

- **Default output root (C1).** With no `SHEET_MUSIC_OUTPUT_ROOT`, the output and read root is now
  a per-user data folder (`~/.local/share/sheet-music-mcp` on Linux, honoring `XDG_DATA_HOME`;
  `~/Library/Application Support/sheet-music-mcp` on macOS; `%LOCALAPPDATA%\sheet-music-mcp` on
  Windows), not the working directory. A server started in `/` no longer treats the whole disk as
  readable.
- **Exclusive output files (C2).** render and synth publish output files through the core
  `OutputCommitter`: a file is never replaced and a symlink at the target is never followed.
  Default file names are unique even within one instant.
- **omr default output (OMR-6).** `recognize_sheet_to_file` without `output_path` writes to
  `<output root>/scores/<input name>-<timestamp>.musicxml`, not next to the input image, and never
  replaces a file. An explicit `output_path` is checked before recognition starts. Source previews
  are written the same way.
- **Inline scores (C7, REN-8).** Inline MusicXML gets the same size limit
  (`SHEET_MUSIC_MAX_SCORE_BYTES`, default 16 MiB, counted in UTF-8 bytes) and the same safe parser
  as score files, in every tool that takes a score.
- **Declared encodings (C8).** Score files may declare only UTF-8, UTF-16, UTF-32, ASCII,
  ISO-8859-x or windows-125x. Other encodings are refused quickly with `INVALID_INPUT`.

### Changed behavior to check when upgrading

- Scores kept in the folder the server starts in are refused unless that folder is configured:
  set `SHEET_MUSIC_OUTPUT_ROOT` to it or add it to `SHEET_MUSIC_INPUT_ROOTS`. Explicit settings
  behave as before. A relative `output_path` now resolves inside the data folder.
- omr: `recognize_sheet_to_file` no longer writes `<input>.musicxml` beside the input; read the
  path from the result.
- render default outputs moved from `/tmp/render-mcp-<uid>/` to `<output root>/render/`.
- Writing to an `output_path` that appears while the file is being produced now fails with
  `INVALID_PARAMETER`; before, synth replaced the file.
- render and synth output files are created with mode 0600.
- In `auto` delivery mode an unwritable output root returns the score inline; in `path` mode it
  returns `PROCESSING_FAILED` with a hint.
- Inline scores that are oversize, malformed, declare entities or are not MusicXML are refused by
  the core. Error codes are unchanged except that render's `render_page_svg` and `get_pdf` return
  `FILE_TOO_LARGE` (was `INVALID_PARAMETER`) for an oversize score. Message texts changed and now
  start with the parameter name.

### Added (from the remediation plan, wave 1)

- Core modules `measure_index`, `sounding`, `tempos` and the test helper `testing`
  (`score_digest`).
- `select_measures` rejects a range that is ambiguous because measure numbers restart
  (`INVALID_PARAMETER` with a hint).
- Original SATB fixtures in `tests/fixtures/scores/` for integration tests.
