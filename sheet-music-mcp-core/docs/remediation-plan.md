# sheet-music-mcp-core remediation plan

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status:** Phases 1 to 3 (C1 to C13) done; the P3 improvements are open. Index: [docs/remediation/README.md](../../docs/remediation/README.md).

## Scope

Defects found in `sheet-music-mcp-core/` by the 2026-12-20 audit, and shared building blocks that
the server plans need. The core comes first: several server items are fixes in the core that the
servers then adopt. Priorities and working rules are defined in the index.

## Goals

- One implementation of each cross-server rule: output creation, cleanup, measure identity,
  sounding pitch, tempo, blocking work.
- Inline and path input are validated the same way.

## Phase 1: shared building blocks (P0, unblock the servers)

| ID | Problem | Change | First failing test |
|----|---------|--------|--------------------|
| C1 | Fixed: without `SHEET_MUSIC_OUTPUT_ROOT` the output and read root was the working directory (a server started in `/` could read any score on disk), and an unwritable root lost the result with a raw `OSError`. | The default is now a per-user data folder (`paths.default_output_root()`, XDG on Linux); `deliver_score` falls back to inline in `auto` mode and raises `PROCESSING_FAILED` with a hint in `path` mode. | Started in `/`, the read roots exclude `/`; an unwritable root returns the score inline in `auto` and the error envelope in `path`. |
| C2 | Fixed: `confine_output_path` only checked that a target was absent, then render and synth wrote with replace semantics, so two calls with one `output_path` overwrote each other and a symlink planted in between was followed; render default names had one-second resolution. | Added the MCP-free `OutputCommitter` (temporary file in the target folder, then a no-replace hard link, exclusive-copy fallback, temporary file always removed); render and synth (including the starting-pitches clip) write through it, and `new_output_path()` is the single source of default names, unique within a process even in one clock tick. | Two concurrent commits: one wins, the loser gets `INVALID_PARAMETER`; a symlink at the target is not followed; no temporary file is left; two default names in one instant differ. |
| C3 | Expiry and eviction drop the ID only; files in `scores/`, `audio/`, `pdf/` and previews stay forever (`artifacts.py:114-150`). | Give the artifact store an eviction hook that deletes files it owns; add a startup sweep by age for the store folders. | An evicted and an expired entry leave no file; a file the store did not create is never deleted. |
| C4 | Measure handling assumes unique integer numbers. Ranges break when numbers restart (`measures.py:138-149`), and servers each parse numbers on their own. | Add a `MeasureIndex` value object: position, printed label, implicit flag. Bound ranges by minimum and maximum, and reject or disambiguate a number that occurs in more than one run. | Numbers 1 to 6 then 1 to 3 with request `[4,5]` returns measures 4 and 5; an ambiguous request returns `INVALID_PARAMETER` with a hint. |
| C5 | Transposition and tempo are handled differently per server: the core applies `transpose` in `first_pitches`, synth and pitch ignore it; three servers ignore the tempo beat unit. | Add `sounding_pitch` and `tempo_map` helpers (quarter tempo per offset, beat unit respected, default 120 at offset 0). | An octave-down tenor part yields sounding pitches; dotted quarter 60 in 6/8 yields quarter tempo 90. |

## Phase 2: contract and safety (P1)

| ID | Problem | Change | First failing test |
|----|---------|--------|--------------------|
| C6 | Fixed: blocking work ran on the event loop. `load_score` read, unzipped and parsed inline, the retention sweep ran inside `put`, abc never used a thread, and five servers each had their own `asyncio.to_thread` wrapper. | New MCP-free `blocking` module (`run_blocking()`, re-exported by `wiring`; `submit_background()`) on one shared pool of `min(32, CPUs + 4)` threads, the former default executor size. `load_score` and `describe_score` read and parse through it; the sweep is started on it and `put` no longer waits (ledger appends during a sweep are kept). All six servers use it; their wrappers are gone (render keeps its lock). Documented in `docs/conventions.md` (Blocking work). | A ticker keeps running while a slow fake handler body executes. |
| C7 | Fixed: `load_score` returned inline text unchecked, so `SHEET_MUSIC_MAX_SCORE_BYTES` and the defusedxml parser applied to paths only. | New `scores.check_score_text()` applies the byte limit (`FILE_TOO_LARGE`) and `parse_score`; `load_score` runs it on inline text, naming the parameter in errors as for paths. | Inline over the limit is `FILE_TOO_LARGE` (counted in UTF-8 bytes); inline entity declarations, malformed XML and non-MusicXML give the same error as the same file. |
| C8 | Fixed: `scores.py` decoded a score with any declared codec, so `punycode` took about 20 s on 600 KB and `undefined` raised an uncaught `UnicodeError`. | Declared encodings are allow-listed by canonical codec name (UTF-8/16/32, ASCII, ISO-8859-x, windows-125x); decode errors are caught. | `punycode`, `idna`, `utf-7`, `unicode_escape` and `undefined` return `INVALID_INPUT` in under 1 s; allowed encodings keep non-ASCII lyrics. |
| C9 | Fixed: `confine_output_path` let `RuntimeError`, `OSError` and `ValueError` escape for `~nosuchuser`, a very long name or a NUL byte. | Resolving and the existence check are wrapped as `confine_read_path` does: `INVALID_PARAMETER` "output_path is not a usable path". | All three return `INVALID_PARAMETER`. |
| C10 | Fixed: an unknown tool name returned `PROCESSING_FAILED`; a non-string part request raised `AttributeError`. | `make_handlers` returns `INVALID_PARAMETER` (`Unknown tool: <name>`) without calling the server; the part resolvers raise `PartSelectionError` (`INVALID_PARAMETER`, with the part choices). | Both cases return the documented envelope. |

## Phase 3: robustness (P2)

| ID | Problem | Change | First failing test |
|----|---------|--------|--------------------|
| C11 | Fixed: the private output folder was not enforced: an existing `scores/` at 0777 stayed so and intermediate folders got the default mode. (Generated files were already 0600 since C2: every server writes through `OutputCommitter`.) | `new_output_path` creates each missing level 0700 (`paths.make_private_folders`), makes existing levels below the root 0700 and refuses a level owned by another user (`PermissionError`); an existing output root keeps its mode. `OutputCommitter` creates missing folders the same way. | A pre-existing 0777 folder is 0700 after a delivery; a nested subfolder is 0700 at every level. |
| C12 | Fixed: `load_score` returned text with a stale encoding declaration, and `deliver_score` wrote it as UTF-8, so the next read decoded it wrongly. | `read_score_file` and `check_score_text` rewrite a declared encoding other than UTF-8 to `UTF-8` (a UTF-8 declaration in any spelling is left as written). | An ISO-8859-1 file with a non-ASCII part name survives load, deliver and load. |
| C13 | Fixed: namespaced MusicXML passed `parse_score`, but `describe_score` returned no parts and no measures without an error (and music21 refuses such a score). | `parse_score` returns `INVALID_INPUT` for a root element in an XML namespace, with a hint to remove the `xmlns` declaration; MusicXML defines no namespace. | A namespaced score describes its parts, or is rejected. |

## Follow-up (done with Phase 3)

- Error messages no longer carry raw exception text with server paths: the new
  `errors.public_message()` logs the detail and returns it with paths replaced by `<path>`. It is
  used by `make_handlers`, the catch-all handlers of every server and the engine sites that wrap a
  library exception (parse, export, synthesis, detection, alignment, rendering, OMR, previews).
  Error codes are unchanged.

## Improvements (P3)

- Resolve a part ID or name that covers all staves of a multi-staff part (needed by SYN-6 and
  ABC-15).
- Done 2026-12-21 for images: `paths.confine_input_path()` is the root check of
  `confine_read_path` alone (which now calls it), so omr confines its image and PDF inputs and
  keeps its own type and size checks and codes. Done 2026-12-21 for audio: pitch confines
  `audio_path` the same way.
- Done (security follow-up, low): the check-then-open gap for confined non-score inputs is closed by
  `paths.open_confined_input()`: the root check and an `O_NOFOLLOW` open (folder by folder from the
  root where supported), then a regular-file, device/inode and re-resolve check; a swapped symlink
  is `INVALID_PARAMETER`. pitch-mcp reads the recording and omr-mcp its images and PDFs through it.
  Tested in `tests/test_open_confined_input.py`.
- Done (security follow-up, low): score paths get the same single open. `paths.open_confined_read()`
  runs the checks of `confine_read_path` (same order, codes and messages), opens the file through
  `open_confined_input`, takes the size from the open file and enforces the limit while reading;
  `references.load_score` reads, decodes, parses and unpacks `.mxl` from that one file
  (`read_score_file` takes an open file). `confine_read_path` is unchanged for other callers.
  Tested in `tests/test_score_open_once.py`.
- Done (security follow-up): the length of a score with its repeats played out is counted before
  music21 expands it (`repeats.check_played_length`: 5000 bars per part, 500,000 notes), and an
  ending numbered for more than 100 times is refused when a score is read. Tested in
  `tests/test_repeats.py`, against music21 in comparer-mcp's `tests/test_repeat_estimate.py`.
- Windows: no `os.getuid()` at import, no hard-coded `/tmp`, no `os.killpg` without a guard.
- Log once when UI assets are absent, so a source install explains why no page appears.

## Design notes

- Keep each helper small and independent of `mcp`: `OutputCommitter`, `MeasureIndex` and
  `tempo_map` are plain modules that servers receive, not base classes they extend.
- The artifact store depends on a deleter interface, so tests can pass a fake and servers can add
  their own owned files (previews).
- Raise the core version and the lower bound in every server in the same pull request series; see
  Release Q4.

## Done when

- The six servers use the new helpers and their own copies are removed.
- `docs/conventions.md` describes output commit, cleanup, measure identity, sounding pitch, tempo
  and blocking work.
- The privately tracked security hardening items are fixed and disclosed as `SECURITY.md` describes.
