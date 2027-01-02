# Changelog

**Last changed:** 2027-01-02 · **Source:** https://github.com/raulkivi/sheet-music-mcp

Notable changes per release. Publish `sheet-music-mcp-core` first, then the servers.

## Unreleased

Versions: `sheet-music-mcp-core` 0.3.11; `musicxml-abc-mcp` 0.5.3; `omr-mcp` 0.5.3;
`render-mcp` 0.5.4; `comparer-mcp` 0.5.3; `synth-mcp` 0.5.3; `pitch-mcp` 0.6.2. Every server
requires core 0.3.11 or later. Core 0.3.11 is on PyPI (2026-12-21); the server versions are not
published yet.

### Fixed

- render: works with Verovio 6.5.0, which no longer ships the glyph tables the PDF and PNG output
  read (every such render failed with a missing `Leipzig.xml`). The tempo-mark glyphs are now read
  from Verovio's `Leipzig.woff2` with the new dependency `fonttools[woff]`; Verovio is bound to
  `>=6.5.0,<6.6`.
- comparer: the `get_diff_scores` contract fixture no longer holds the music21 version.
- Dependencies: `mcp` 2.4.1, music21 10.5.3, pypdf 7.4.2, onnx 1.24.0, pypdfium2 5.16.0; in the UI
  Verovio 6.5.0 and the MCP client packages 2.6.0. The pages with Verovio inline are about 0.8 MB
  larger; their size limits are raised to match.
- release: the clean-install check of a server wheel (`release-evidence check-wheel --install`,
  job `wheel-install` in `publish.yml`) failed for a relative wheel path, which is what the
  workflow passes, so no server tag could have been published. The path is now made absolute.
- release: `publish.yml` built the wheel twice, once to test it and once, in the job that holds
  the publishing rights, to upload it. It now builds once in a job without those rights, tests
  that file and uploads the same file; the publishing job builds and installs nothing.
- release: the publishing job now checks what it downloaded against checksums the build job
  recorded, and refuses anything but the wheel and the sdist of the tag, so a file swapped or
  added after the build cannot be uploaded.
- release: a server that hangs on start during the clean-install check is reported as a failed
  check, not a traceback.
- synth: `SYNTH_SOUNDFONT_PATH` may start with `~` (the home folder). Client configs are JSON,
  where no shell expands it, so the example config's `~/.local/share/...` path was not found. The
  Studio host's start check reads the path the same way.
- pitch: `.python-version` names Python 3.12, the version the package needs, not a local
  environment.
- Documents: one figure for oemer's time per page and first download; goal 6 (find the place of a
  hummed phrase) is marked as done in part only.
- **Documents checked against the code (2026-12-30).** Root, UI and server documents now say what
  the code does: the Rehearsal Studio is served by no server and its local host carries import,
  editing, comparing, starting pitches, `.mxl` uploads and a library; tool lists and app-only
  tools match `list_tools()` (render `get_score_xml`, comparer `get_diff_changes`, the omr job
  tools); only `compare_scores` opens the Diff Viewer and `analyze_recording` opens no page; test
  counts are removed. The README states which versions and pages are on PyPI today.
- comparer: the `get_diff_scores` contract fixture no longer holds the date it was recorded on, so
  its test passes on any day.

### Added

- **Retention of generated files (C3).** Files a server generates under a default name (render
  PDFs and images, synth audio, omr source previews) are deleted once they are older than
  `SHEET_MUSIC_OUTPUT_RETENTION_DAYS` (default 30; fractions allowed; 0 or a negative number turns
  automatic deletion off). The check runs when a server first stores a file and then at most once
  a day. Files written to an `output_path` the caller chose, files a user placed in the folder,
  and delivered scores in `scores/` are never deleted. The core keeps a small ledger,
  `.sheet-music-artifacts.jsonl`, in the output root to know which files it may delete.

- **Rehearsal Studio host, phase 1 (not released, no port opened).** A new package,
  `ui/packages/studio-host`, starts the six servers as child processes from a checkout or from
  published packages and reports which are reachable, their health and their tools
  (`npm run studio-host` from `ui/`, Node 22.18 or later). It calls only `health_check`. The
  design and its security model are in `ui/docs/rehearsal-studio-host-design.md`.
- **`tools/check-fast`.** One command for the fast CI checks before pushing; see `AGENTS.md`.
- **Rehearsal Studio host, phase 2 (not released).** `npm run studio-host` (from `ui/`) now
  serves the Studio page on this computer only and keeps running until Ctrl+C; the page's Setup
  tab lists the six servers and their health. The listener binds to the loopback address only
  and has no option to change that, refuses requests addressed to another host name or sent by
  another web page, and requires a per-run session token on every API and live-socket request.
  Request size, concurrent tool calls and call time are bounded. A server is stopped together
  with the processes it started. `--check` prints the phase 1 status table and exits. On a
  computer shared with other user accounts, another local account that can reach the port can
  load the page; see the security model in `ui/docs/rehearsal-studio-host-design.md`.

- **Rehearsal Studio host, phase 3 (not released).** The Studio's View tab and PDF export now
  work against the real render-mcp server. A score is uploaded from the browser (MusicXML only,
  16 MiB at most; compressed `.mxl` files are not accepted yet) and kept in the host's private
  run folder under a name the host chooses. The page only ever holds opaque references, never
  file paths; the host refuses tool calls that carry a path, tools outside its short allow-list,
  and references it did not issue. A refused session answers with the error code
  `UNAUTHORIZED`. Known limits: imported scores are gone when the host stops, a single-part PDF
  of a score larger than 64 KiB fails, and Practice and Coach are not connected yet.

- **Rehearsal Studio host, phase 4 (not released).** Practice and the Coach now work in the
  Studio through the local host against the real synth-mcp and pitch-mcp servers. Practice needs
  `SYNTH_SOUNDFONT_PATH` set when the host is started. The Coach listens through the browser's
  microphone only; this computer's microphone cannot be switched on from the page. A take holds
  at most 30 minutes of audio, and a session is stopped when its page closes. The "starting
  pitches" button is not available on the local host yet. Uploads and exports of one run are
  capped at 1 GiB together, and an uploaded score may only name the MusicXML public document
  types.

- **Rehearsal Studio host, release preparation (not released).** `npm run studio-host` now
  checks its prerequisites before anything starts: it needs Node 22.18 or later and `uv`, and
  says what to install when one is missing; a missing soundfont only switches Practice off. A
  guide, `ui/docs/run-rehearsal-studio.md`, explains how to run the Studio on this computer and
  what works. A Studio host release now needs a recorded run of the new `studio-host` evidence
  checklist (`tools/release-evidence`); server releases are not affected. The Coach holds at
  most 4 live sessions across all pages, and a session whose stop was not confirmed is kept
  until it is, so a new one may be refused for a moment.

- **Rehearsal Studio host, phase 5 (not released).** The local Studio now imports from scans,
  edits and compares. Import: upload a PNG, JPEG or PDF page (told by its first bytes; anything
  else is refused), run recognition as a job with progress, cancel and re-run, and accept the
  result as a score for View, Practice and Coach. Edit: a part as ABC, saved back as the next
  version of the score. Compare: two scores, with the change list and, once
  `npm run copy-assets` has run, both annotated scores. No local path reaches a server or the
  page: page images go to omr-mcp as data, scores come back inline, and the servers' own ids are
  replaced by the host's references. At most one recognition runs per page and two across the
  host, each for at most 60 minutes; closing or reloading the page cancels its recognition.
  The `studio-host` release evidence checklist does not cover these workflows yet.

- **Rehearsal Studio host: starting pitches, compressed scores and a library (not released).**
  The Practice player's starting-pitches button now works on the local Studio (the clip is read
  through the host, needs synth-mcp 0.5.0). Compressed MusicXML (`.mxl`) can be uploaded: the
  host unpacks it itself with strict limits (at most 64 entries, no encryption, the score at
  most 16 MiB once unpacked, size and checksum verified) and keeps only the score inside. Scores
  are now kept between runs in a library in the per-user data folder
  (`sheet-music-studio/library`, private to the user, at most 2 GiB, scores only): uploaded,
  recognized and edited scores come back after a restart, and the page lists them with open
  and delete. `--library DIR` moves the library and `--no-library` keeps nothing; a library
  folder that is a link or that other users can change is refused. One Studio at a time
  keeps a library folder: the first takes a lock (`library.lock`), and a second Studio over the
  same folder starts normally, keeps nothing and says so on the console and on the page; a
  lock left by a crash is taken over. Owner decisions recorded: the Coach uses the browser microphone only, and
  the first release is run from a checkout (no npm package).

- **synth-mcp 0.5.0: starting pitches by id.** `starting_pitches` now also offers its piano clip
  by id: with a clip, the result has `audio_id` and `byte_length`, and the app-only
  `read_audio_chunk` reads it in chunks of up to 1 MiB, as for practice tracks. The tool also
  returns structured content (text, parts, duration and the clip id, never the file path). The
  text result, the inline audio, the file link and `audio_path` are unchanged. Check when
  upgrading: `starting_pitches` errors are now marked as error results, with the same message
  and code as before.

- **Release gates and test quality (Q3 to Q10).** Publishing a server tag now fails while the
  `sheet-music-mcp-core` minimum it requires is not on PyPI, so publish the core first. Every
  server release needs manual evidence recorded on the tagged commit: new suites cover omr (real
  engines), synth (listening), comparer and musicxml-abc (a real MCP Apps host); see
  `tools/release-evidence/README.md`. CI builds every server wheel and checks its contents, and
  checks every `uv.lock`. Render, synth and omr gained unmocked golden-path tests in the default
  run. The README states that Windows is not supported.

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

### omr-mcp 0.4.0 (OMR-1 to OMR-14)

All fixes were tested against fake engines and hand-built pages; no real oemer or Audiveris run
was made. Details per item are in `omr-mcp/docs/remediation-plan.md`.

- **Multi-page merge (`recognize_sheets`).** Parts are matched across pages by name, else by
  order. A part that is missing, late or short on a page is filled with whole-bar rests and
  reported as `MEASURE_COUNT_MISMATCH`; before, music could land in the wrong bars or a part could
  vanish. Measures are numbered by position (from 0 when the score opens with a pickup); labels
  such as `X1` no longer crash the merge. A page with no parts fails the call, or shows as
  `PAGE_RECOGNITION_FAILED` in a job.
- **Jobs.** A job expires one hour after it finishes, not one hour after it starts. When all 16
  slots hold queued or running jobs, `start_recognition` answers `PROCESSING_FAILED` with a hint
  where it used to evict a running job. A finished job keeps its score for as long as the job exists.
- **`partial` state.** A job is `partial` only when at least one page failed; warnings alone no
  longer make it partial. The message is "Recognition completed; some pages could not be
  recognized."
- **Errors.** `recognize_sheets` reports the failing page's own code (`FILE_NOT_FOUND`,
  `UNSUPPORTED_FORMAT`, ...) and a reason per page without paths. An unknown engine is
  `INVALID_PARAMETER` with `choices`. A failed page no longer adds a `LOW_RESOLUTION` warning.
- **Input checks before any engine runs.** A folder named like an image is `FILE_NOT_FOUND`; a
  file over 50 MB is `FILE_TOO_LARGE`; a GIF (renamed or base64) is `UNSUPPORTED_FORMAT`; an image
  that cannot be read is `INVALID_INPUT`. Text counts as base64 only when it decodes to image or
  PDF bytes; otherwise it is treated as a path.
- **`.mxl` output.** An `output_path` ending in `.mxl` receives a real compressed archive; it used
  to receive plain XML.
- **Cleanup and timeouts.** Engine work folders are removed after each recognition. On an
  Audiveris timeout the whole process group is stopped, and the error no longer contains the
  command line or log.
- **Reporting.** `list_capabilities` reports whether oemer can really be imported.
  `PARTS_FEWER_THAN_STAVES` no longer fires for a one-part grand-staff score. Job warnings keep
  `part` and the `Page N:` prefix.
- **Known limits.** Pages with the same number of unnamed parts in a different order are matched
  by order without a warning. A single-page result is returned as the engine wrote it.

### render-mcp 0.4.0 (REN-1 to REN-13)

Checked on real rendered output (PDF text and page boxes, PNG pixels, SVG). Details per item are
in `render-mcp/docs/remediation-plan.md`.

- **Tempo mark.** The note symbol of a tempo mark is drawn in PDF and PNG; it used to be an
  empty box.
- **Paper.** PDFs are A4 by default or Letter with `page_size`; before, pages were about
  476 x 630 mm with varying height. The page carries title, lyricist, composer and arranger when
  the score has no credits of its own. A system taller than the paper is scaled down to fit.
- **PNG.** The background is white by default; `background: "transparent"` keeps the old look.
  Pixel size follows the paper (A4 at 150 dpi is 1240 x 1754 px), so dimensions differ from
  before. 600 dpi on a very tall page now succeeds.
- **Scores that used to render blank.** Timewise scores are converted and render. A namespaced
  root, an empty part list, an undeclared part or a part without measures is `INVALID_INPUT` with
  a hint; a page with no measure drawn is `PROCESSING_FAILED`.
- **New parameters.** `parts` and `page_size` on `render_to_pdf` and `render_to_image`;
  `background` on `render_to_image`.
- **MuseScore removed.** Verovio is the only backend; a MuseScore binary on `PATH` is no longer
  used, and `musescore_available` is gone from `list_capabilities`.
- **`list_capabilities`.** Lists every tool, the app-only tools, the render parameters and the
  paper sizes.
- **Responsiveness.** Renders run off the event loop, one at a time.
- **Files.** Repeated `get_pdf` for one score returns the same `pdf_id` and file. Default-named
  outputs join the retention sweep (default 30 days).
- **More tempo units.** Breve and 16th to 128th notes in tempo marks.
- **Known limits.** A score with its own partial credits (a title only) gets no added composer.
  A shrunk system is not reported. `get_pdf` is always A4 and takes no `parts` or `measures`.

### comparer-mcp 0.4.0 (CMP-1 to CMP-14)

Checked with real comparisons of fixture scores against known edits. Details per item are in
`comparer-mcp/docs/remediation-plan.md`.

- **`similarity_score` counts missing material (CMP-2). This changes the meaning of the score.**
  Notes and rests in missing or extra parts and measures now count against it, where they used
  to be ignored. Against one SATB fixture: a missing bass part scores 0.750 (was 0.925), soprano
  only 0.250 (was 0.775), one deleted measure 0.949 (was 0.975); identical scores stay 1.000.
  When nothing is in the requested `measures` range the score is 0.0 with a "Nothing was
  compared" warning (was 1.000 with no warning). Stored thresholds on the old score need review.

- **Measure alignment.** Measures are aligned by content, not by number: one inserted or deleted
  bar is reported as one added or missing measure, where every later bar used to be "different".
  Results carry both the position and the printed label (`measure_label`,
  `target_measure_number`, `target_measure_label`, `reference_position`, `target_position`,
  `measures_missing_labels`, `measures_extra_labels`). A `measures` range that spans two numbering
  runs is `INVALID_PARAMETER`.
- **More differences reported.** New operations `LYRIC_CHANGE`, `TIE_CHANGE`,
  `ARTICULATION_CHANGE`, `SPELLING` and `REST_CHANGE`, with summary counters. Key and time
  signature changes that exist only in the target are reported.
- **Fewer false differences.** A key no longer differs because one side has no mode. Chord
  symbols are not compared as notes. `<forward>` gaps compare the same as rests.
- **Percussion.** Unpitched notes used to crash every comparison; they now compare.
- **`interval_error`.** Signed (target minus reference, in semitones) and computed across the
  whole chord. The report says "transposed" only when at least three pitch changes share one
  interval.
- **Part matching.** By name, then voice role, then ID, then pitch range, then position; a match
  made by pitch range or position comes with a warning. `parts` uses the shared resolver. Results
  have a `warnings` list.
- **Bounded output.** `compare_scores` returns at most 500 changes, with `total_changes`,
  `truncated` and a warning when cut. The deprecated aliases are not bounded.
- **Timewise input.** Score-timewise MusicXML is rejected with `UNSUPPORTED_FORMAT` and a hint; it
  used to give wrong results.
- **`voice`** is always a whole number. `quick_similarity` and `list_changes` honor `options`.
- **Speed.** Comparisons run off the event loop; a 300-bar SATB pair went from about 13 s to
  about 2 s.
- **Known limits.** Unrelated scores with the same rhythm score about 0.65. With a `measures` filter the reference
  bar decides whether a pair is in range. The UI labels do not yet know the new operations.

### synth-mcp 0.4.0 (SYN-1 to SYN-13)

Checked on rendered audio (FluidSynth 2.3.4) and on the scheduled MIDI; not checked by ear.
Details per item are in `synth-mcp/docs/remediation-plan.md`.

- **Transposing parts.** Parts play at sounding pitch; a tenor written in treble clef an octave
  up used to play an octave too high.
- **Measure ranges.** A `measures` cut plays each bar once, in written order. A cut that split a
  repeat used to fail or play a bar twice; a cut holding a whole repeat used to play it twice.
  Use `repeat` to hear a cut again. Whole-score playback still plays repeats.
- **Tempo.** Bars before the first tempo mark follow `tempo_factor`. A tempo change written in a
  lower part is played; it used to be lost, also in the full score.
- **Repeats written in one part only.** The other parts are aligned to them; parts used to drift
  out of step. Parts that still disagree, and repeats that cannot be expanded, are
  `INVALID_INPUT`.
- **Piano parts.** A piano's ID or name (`P2`, `Piano`) selects both staves in `parts`,
  `part_gains` and `focus_part`.
- **Count-in before a pickup** is shortened so the clicks and the pickup fill one bar. The result
  has a new `count_in_seconds` field, which the Practice Player uses.
- **Chord symbols** are silent; they used to sound as chords.
- **Limits and errors.** `parts: []` is `INVALID_PARAMETER`. A request longer than
  `SYNTH_MAX_AUDIO_SECONDS` (default 1200) is `INVALID_PARAMETER`. `output_path` must end in
  `.wav`; a `.mid` path used to receive WAV data.
- **Responsiveness.** Rendering runs off the event loop. `list_capabilities` reads the FluidSynth
  version from the library and starts no process. `starting_pitches` accepts `part_ids`.
- **Known limits.** There is no limiter: mixes of more than four parts at high gain may clip. In
  an uncut score with repeats the Practice Player's playhead can disagree with the audio.
  `describe_mix` lists a piano's staves separately.

### pitch-mcp 0.5.0 (PIT-1 to PIT-15)

Checked on synthesized audio (harmonic tones through the real detectors) and on the synth-mcp
round trip; not checked with a human voice or a real microphone. Details per item are in
`pitch-mcp/docs/remediation-plan.md`.

- **Offline grading follows the singer's timing.** A lead-in, a breath, a take 20 percent slow or
  fast, or an early stop used to turn sung notes into `no_signal` or grade them against the wrong
  note; notes are now graded on their own frames.
- **Live tracking.** Repeated and tied notes are each graded; a late start or a scoop no longer
  makes the tracker jump ahead; a wrong note that equals a later note is graded wrong, and the
  skipped notes show as `no_signal`. A second `start_monitoring` starts an empty take.
- **Score reading.** Repeats are expanded, one voice is kept, grace notes are skipped, and
  transposing parts are graded at sounding pitch. 6/8 and other compound meters run at the right
  speed (they ran 1.5 times too slow); `tempo_bpm` is quarter notes per minute, limited to 20 to
  400.
- **`octave_shift`** (new input on `analyze_recording`, `load_score` and `start_practice`):
  `auto` (default), -1, 0 or 1. With `auto`, a take sung an octave off is graded on pitch and the
  shift used is reported in the result.
- **Detector.** Noisy frames read `uncertain`; they used to report a confident wrong pitch. Audio
  below about -50 dBFS reads as no pitch.
- **Sessions.** Singing counts as activity, so a session that is singing but not polled is not
  closed. A crash in the audio path shows the session as `failed` and `get_current_position`
  returns `PROCESSING_FAILED`; it used to be silent. A device that refuses 22050 Hz is opened at
  its own rate and resampled.
- **Audio files.** The WAV header decides, not the extension: 8-, 24- and 32-bit WAV, a renamed
  MP3 or an empty file are `UNSUPPORTED_FORMAT`.
- **Stop summary.** The histogram counts notes (it counted frames); unsung notes are listed as
  `no_signal`; `measures_covered` counts only measures that were heard.
- **Responsiveness.** Blocking work runs off the event loop. The unused `dtaidistance`
  dependency is removed.
- **Known limits.** A loud mains hum is still graded as singing. The live `auto` shift is fixed
  by the first frames of a take. Offline, a take with under 20 percent matching frames falls
  back to the written timing. The live tracker starts from the first note of the selection.

### sheet-music-mcp-core 0.3.7 (C6, C9 to C13) and server patch releases

- **Blocking work (C6).** One shared, bounded thread pool (`run_blocking`) replaces each server's
  own wrapper; its size is the one `asyncio.to_thread` used. musicxml-abc conversions, validation
  and edits now run off the event loop, and the retention sweep no longer delays the call that
  triggers it.
- **Error codes (C9, C10).** An `output_path` that cannot be used as a path, a tool name the
  server does not list, and a part request that is not text are `INVALID_PARAMETER`; they were a
  processing error or an unhandled exception.
- **Private output folders (C11).** Missing output folders are created with access for the user
  only, at every level; existing levels below the output root are tightened. A folder owned by
  another user is refused. An existing output root keeps its mode.
- **Encoding declaration (C12).** A score read from another text encoding now declares UTF-8,
  matching its content; this also applies to inline text.
- **Namespaced MusicXML (C13).** A score whose root element is in an XML namespace is refused as
  `INVALID_INPUT` with a hint to remove the `xmlns` declaration; it failed later with an unclear
  error.
- **Error messages.** Library error text returned to the caller has absolute, home and Windows
  paths and `file:` addresses replaced by `<path>`, including paths with spaces in folder or
  file names; the full detail goes to the server log. Error
  codes are unchanged. Install hints, `health_check` details and messages that name the output
  root or echo the caller's own path are left as they were.

### MCP Apps pages (APP-1 to APP-14); render 0.5.0, comparer 0.5.0, musicxml-abc 0.5.0, pitch 0.5.2

- **Score Viewer.** A render called with a file path now shows the score in the page, with the
  `page` and `measures` the call asked for; it showed a notice and no score. Render results carry
  a `score_id` in their structured content, and the app-only `get_score_xml` returns that score.
  Arrow keys no longer turn the page while a select has focus.
- **Diff Viewer.** A `compare_scores` result of any detail level now loads its change list
  through the app-only `get_diff_changes`. A failed later comparison clears the earlier one,
  warnings are shown, a cut list reads "N of M changes shown", and the newer change kinds have
  labels. Only `compare_scores` opens the page; the other comparer tools no longer do.
- **ABC Workbench.** The page uses the export the model names: `musicxml_to_abc` text now shows
  an `abc_id`, and `abc_to_musicxml` and `apply_abc_edit` accept it. Accepting an edit of one
  part and a measure range puts the edited bars back into the whole score. The `apply_abc_edit`
  schema now requires only `abc`; the handler checks the rest.
- **Practice Player.** The playhead follows written repeats; play or pause during a mix
  re-render is kept; after a failed render the mixer shows the mix that was rendered.
- **Practice Coach.** Without WebAssembly the page says so. Browser-microphone audio is sent in
  pushes of up to about 1 s, and past 4 s of backlog the oldest audio is dropped with a notice. A
  failed server analysis stops the Coach with the summary so far; it used to read "Lost contact"
  forever. The report says when a take was graded an octave away. `analyze_recording` no longer
  opens the page.
- **Recognition Review.** After a re-run, Accept names the re-run's file. A multi-page job has a
  Page select for every page.

### UI platform (UIP-1 to UIP-9); core 0.3.8 and server patch releases

- **Missing pages are reported.** A server whose UI pages are not built now says so:
  `health_check` reports `degraded` with the build command, and a line is logged at startup.
  Published wheels contain the pages; a source checkout without `cd ui && npm run build`
  now reports `degraded` where it used to report `ok`.
- **Pages react to the host closing or canceling them.** The kit bridge passes both events on;
  the Practice Coach stops its microphone and playback. Other pages do not use them yet.
- **One sanitizing path for score SVG.** Every page puts notation into the document through one
  kit function.
- **Score SVG is filtered by allow-list.** Only the SVG elements, attributes and style
  properties that engraved scores use are kept; everything else is dropped. Style rules inside
  a score are kept only when scoped to that score's own id, so a crafted score cannot restyle
  the page. A score cannot run script or load anything from outside. Known limits are listed
  under UIP-6 in `ui/docs/ui-platform-remediation-plan.md`.
- **Recorded tool results as page fixtures.** Page tests read results recorded from the real
  servers, and a Python test in render, comparer, musicxml-abc and pitch fails when a tool's
  result drifts from its recording.
- **Test host matches the specification.** The mock host shows a page only its own server's
  tools, and its strict content policy is exactly the specification default.
- **Build checks.** Each page has a size budget in the build, the music-font glyph map comes
  from one source, and the browser test run stops early with a clear message when no browser
  is installed.
- render-mcp: the app-only score fetch prepares the score on the shared blocking pool.

### Changed

- **Limits on work and memory (core 0.3.11; patch releases of all six servers).** Small or broken
  inputs could keep a server busy for hours or exhaust its memory. Now:
  - Repeats are counted before they are played out. A score that would play more than 5000 bars in
    a part or 500,000 notes in all is refused by synth-mcp and by comparer-mcp's `expand_repeats`
    (`INVALID_INPUT`); pitch-mcp uses it as written. OMR results that miss repeat starts can reach
    this, because each repeat end then goes back to the beginning. Every server refuses a score
    with an ending numbered for more than 100 times.
  - comparer-mcp stops a comparison after `COMPARER_MAX_SECONDS` (default 300) with
    `PROCESSING_FAILED`, and refuses bars or scores too large to align (`INVALID_INPUT`).
  - musicxml-abc-mcp: `abc_to_musicxml` and `validate_abc` refuse ABC over 65536 characters, the
    limit `apply_abc_edit` already had.
  - omr-mcp reads the score Audiveris exports with the `SHEET_MUSIC_MAX_SCORE_BYTES` limit.
  - pitch-mcp keeps at most 32 sessions open; a further one is refused until one is stopped.

  Check when upgrading: raise `COMPARER_MAX_SECONDS` if you compare very large scores.
  `render-mcp` 0.5.4 changes only in requiring this core.

- **omr-mcp 0.5.0: image and PDF paths only from the allowed folders (core 0.3.9).** omr-mcp now
  reads sheet-music images and PDFs by path only from its output folder, the folders the MCP
  client shares as roots, and the folders listed in `SHEET_MUSIC_INPUT_ROOTS`; this is the rule
  score paths already follow. A path elsewhere, including a symlink or `..` path that leads
  outside, is refused with `INVALID_PARAMETER` before anything is read or recognized, and the
  hint names `SHEET_MUSIC_INPUT_ROOTS`. Images sent as base64 or `data:` URLs are not affected.
  Check when upgrading: if you pass scan paths from your own folders, add those folders to
  `SHEET_MUSIC_INPUT_ROOTS` in the server's `env` config. The core adds
  `paths.confine_input_path`, the folder check alone, for inputs that are not scores.

- **pitch-mcp 0.6.1: recording limits and plainer errors.** `analyze_recording` refuses a
  recording larger than `PITCH_MAX_AUDIO_BYTES` (default 200 MiB) or longer than
  `PITCH_MAX_AUDIO_SECONDS` (default 1800 seconds) with `FILE_TOO_LARGE`; an invalid value
  falls back to the default with a logged warning. Errors about the recording no longer repeat
  its path: "audio_path: file not found" (`FILE_NOT_FOUND`) and "audio_path: the file could not
  be read" (`UNSUPPORTED_FORMAT`); the details are in the server log. Check when upgrading:
  raise the limits if you analyze longer takes.

- **Images, PDFs and recordings are opened once (core 0.3.10, omr-mcp 0.5.1, pitch-mcp 0.6.1).**
  A file read by path is opened a single time without following a symlink, so a file or folder
  swapped for a link after the folder check is refused like a path outside the allowed folders
  (new core helper `paths.open_confined_input`). omr-mcp's engines now read a private temporary
  copy of each input, removed afterwards. Check when upgrading omr-mcp: a missing `.pdf` path is
  now `FILE_NOT_FOUND` (it was `UNSUPPORTED_FORMAT`), and the wording of the unsupported-format
  and file-too-large messages changed; the codes are the same. On Windows a short window
  remains, described in `docs/conventions.md`.

- **Score files are opened once (core 0.3.10; all six servers 0.x patch releases).** Score files
  read by path (`musicxml_path`, `reference_path`, `target_path`) are opened a single time
  without following a symlink swapped in after the folder check, and the size limit is enforced
  while reading. A swap is refused like a path outside the allowed folders; all other error
  codes and messages are unchanged. Core: new `paths.open_confined_read()`;
  `scores.read_score_file()` also accepts an open binary file. `render-mcp` 0.5.3, `synth-mcp`
  0.5.2, `comparer-mcp` 0.5.2 and `musicxml-abc-mcp` 0.5.2 change only in requiring this core.

- **pitch-mcp 0.6.0: recordings only from the allowed folders.** `analyze_recording` now reads
  `audio_path` only from the output folder, the folders the MCP client shares as roots, and the
  folders listed in `SHEET_MUSIC_INPUT_ROOTS`, the rule score paths and omr-mcp's images already
  follow. A file elsewhere, including a symlink or `..` path that leads outside, is refused with
  `INVALID_PARAMETER` before it is opened; the hint names `SHEET_MUSIC_INPUT_ROOTS`. A relative
  `audio_path` is read from the output folder. Live practice (microphone or pushed audio) is not
  affected. Check when upgrading: if you analyze takes from your own recordings folder, add it
  to `SHEET_MUSIC_INPUT_ROOTS` in the server's `env` config.

- **Rehearsal Studio (STU-1, STU-2).** The six server wheels no longer contain the Rehearsal
  Studio page and the servers no longer list `ui://<server>/rehearsal-studio`; the page shipped
  disabled before, because one page cannot call several servers. It will be served by a local
  Studio host instead (see `ui/docs/rehearsal-studio-host-design.md`). The core keeps
  `rehearsal_studio_resource` for servers already published.

### Fixed

- **omr-mcp 0.5.2: copies left by a stopped server are cleaned up.** A server stopped or killed
  in the middle of a job left its private temporary folders (copies of input images and PDFs,
  rasterized pages, engine workspaces) in the system temporary folder. At startup omr-mcp now
  removes its own leftovers: real, private folders owned by the user, older than 24 hours, and
  not belonging to a server that is still running (new folders carry the process id in their
  name). Not covered: Windows, and temporary files made for images sent inline.
- **Rehearsal Studio: a library lock written on another computer is never taken over (not
  released).** The lock now records the computer's host name. A library folder on a network
  share or shared with a container is no longer taken from a Studio running elsewhere; if no
  Studio is running anywhere, delete `library.lock` in the library folder by hand. The console
  line and the page notice now say "another Studio" without "on this computer".

- **Pages that draw a score no longer break on hostile score ids (UI kit, not released).** A
  quote in a part id or a tied note's id made the in-page notation engine refuse the whole
  score (the Diff Viewer then wrongly reported that the engine could not start), and other id
  text was copied into the drawing's ids and class names. Every score now gets safe ids before
  the in-page engine reads it (`withSafeIds` in the kit, the same rule as render-mcp's
  `score_ids.py`), at the single place the kit loads a score, so the Score Viewer, Recognition
  Review, Diff Viewer, Practice Coach, Practice Player and Rehearsal Studio are all covered.

- **render-mcp 0.5.2: a score could stop the server (security fix).** A quote character in a
  part id or a tie id made the rendering library abort the whole render-mcp process, for PDF,
  PNG and SVG alike. Ids from the score are now rewritten to a safe form (`mx-` plus letters,
  digits, `_` and `-`, bounded and unique) before rendering; part and instrument ids that are
  already safe are kept, so `parts=["P1"]` works as before. Text from a score's ids no longer
  reaches `id` or `class` in the rendered SVG, where it could add classes the pages count on.
  The drawing is unchanged.
- synth-mcp 0.5.1: `starting_pitches` falls back to offering its clip by path only on store or
  file-system errors; any other error is reported as `PROCESSING_FAILED` instead of being hidden.
- Rehearsal Studio host (not released): a Coach session whose stop failed after its page closed
  is retried (five times over about half a minute) and keeps its place in the session limit
  until then. The library removes its own leftover temporary and unindexed files when it opens,
  and a failed cleanup no longer hides the original error.

- core 0.3.6: a measure cut carries the score-wide tempo, so a tempo change written in a lower
  part is kept (SYN-4). The part resolver matches a multi-staff instrument by its ID or name
  (`PartInfo.score_part`, `resolve_one_part`); `resolve_part` reports such an ID as ambiguous
  where it used to say "not found" (SYN-6).
- core 0.3.5: an inline score with a leading byte order mark or blank lines is accepted, the same
  as a file (REN-11). `scores.check_score_text` now returns the normalized text.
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
