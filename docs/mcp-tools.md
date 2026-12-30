# MCP servers, tools and app pages

**Last changed:** 2026-12-30

A reference of every tool the six MCP servers expose, and the MCP Apps page each one opens.
The source of truth is each server's `list_tools()` in `<server>/src/<pkg>/server.py`;
the page registry is [ui/apps.config.mjs](../ui/apps.config.mjs).

Legend:

- **App**: the MCP Apps page the tool opens in hosts that support MCP Apps.
  Other clients get the text and file results only.
- *(app-only)*: called by its app page only, never by the model.
- *Deprecated*: still served, replaced by the tool named in its row.

## Servers and app pages

| Server | Purpose | App pages |
|---|---|---|
| `render-mcp` | MusicXML to PDF, PNG or SVG | Score Viewer: score pages, part filter and highlighting, SVG and PDF download |
| `synth-mcp` | MusicXML to practice audio | Practice Player: practice tracks, with a mixer, tempo control and playhead |
| `omr-mcp` | Sheet-music image to MusicXML | Recognition Review: recognized score next to the source image, with warnings |
| `musicxml-abc-mcp` | MusicXML to and from ABC | ABC Workbench: ABC text of a score, with validation |
| `pitch-mcp` | Audio and score to position and pitch accuracy | Practice Coach: live position and pitch feedback, "Ask Claude for tips" |
| `comparer-mcp` | Two MusicXML scores to structured differences | Diff Viewer: the `compare_scores` result |

All six servers also serve:

- **Setup Doctor**: that server's own `health_check` report.

No server serves the **Rehearsal Studio** (STU-1): one page for the library, score, practice,
coaching, recognition, editing, comparison, export and setup workflows. It needs tools of several
servers at once, so the local Studio host serves it
([ui/docs/run-rehearsal-studio.md](../ui/docs/run-rehearsal-studio.md)); it is not released yet.

Page sources are in `ui/apps/<name>/`. The built pages, except the Rehearsal Studio, are copied into each server's package
under `src/<pkg>/ui/assets/`.

## Tools by server

### render-mcp

| Tool | Description | App |
|---|---|---|
| `render_to_pdf` | Renders a MusicXML score to a PDF file | Score Viewer |
| `render_to_image` | Renders one page of a score to PNG or SVG | Score Viewer |
| `describe_score` | Quick score summary: title, key, time, tempo, parts, measures, duration | - |
| `list_capabilities` | Supported formats and the backend | - |
| `health_check` | Checks that all dependencies are ready | Setup Doctor |
| `render_page_svg` *(app-only)* | One page as SVG, sized to the viewer's width and zoom | Score Viewer |
| `get_pdf` *(app-only)* | Renders a PDF for download and returns a `pdf_id` | Score Viewer |
| `read_pdf_chunk` *(app-only)* | One base64 slice of that PDF, looked up by `pdf_id` | Score Viewer |
| `get_score_xml` *(app-only)* | The MusicXML a render drew, looked up by `score_id` | Score Viewer |

### synth-mcp

| Tool | Description | App |
|---|---|---|
| `get_parts` | Lists the voice parts in a score | - |
| `synthesize` | Makes audio from a score, with optional part selection and tempo | Practice Player |
| `starting_pitches` | Each part's first note, as text and as a short piano clip | - |
| `describe_score` | Quick score summary | - |
| `list_capabilities` | Supported formats and tools | - |
| `health_check` | Checks that dependencies, such as the soundfont, are ready | Setup Doctor |
| `read_audio_chunk` *(app-only)* | One base64 slice of a synthesized WAV or starting-pitches clip, looked up by `audio_id` | Practice Player |
| `get_score_xml` *(app-only)* | The MusicXML a track was made from | Practice Player |

### omr-mcp

| Tool | Description | App |
|---|---|---|
| `recognize_sheet` | Recognizes one image; returns the MusicXML inline, or a file path if the score is large | Recognition Review |
| `recognize_sheet_to_file` | Recognizes an image and saves the MusicXML to a file | - |
| `recognize_sheets` | Recognizes several pages and merges them into one score | Recognition Review |
| `start_recognition` | Starts a lasting, cancellable recognition job and returns a `job_id` | - |
| `get_recognition_job` | Progress and final summary of a job | - |
| `cancel_recognition` | Cancels a queued or running job | - |
| `list_capabilities` | Supported formats and tools | - |
| `list_supported_formats` | *Deprecated*: use `list_capabilities` | - |
| `health_check` | Checks dependencies, such as Audiveris | Setup Doctor |
| `get_recognized_score` *(app-only)* | The MusicXML from an earlier recognition | Recognition Review |
| `get_source_preview` *(app-only)* | Downscaled JPEG of a source page | Recognition Review |

### musicxml-abc-mcp

| Tool | Description | App |
|---|---|---|
| `musicxml_to_abc` | Converts MusicXML to ABC, optionally for one part or a range of bars | ABC Workbench |
| `abc_to_musicxml` | Converts ABC back to MusicXML | ABC Workbench |
| `apply_abc_edit` | Replaces some bars of one part with edited ABC and leaves the rest of the score unchanged | - |
| `validate_abc` | Checks that ABC text parses and lists errors and warnings | - |
| `describe_score` | Quick score summary | - |
| `list_capabilities` | Supported formats and tools | - |
| `health_check` | Runs a MusicXML to ABC to MusicXML round-trip test | Setup Doctor |
| `get_abc` *(app-only)* | The ABC from an earlier export, shown as the original | ABC Workbench |

### pitch-mcp

| Tool | Description | App |
|---|---|---|
| `analyze_recording` | Compares a WAV file with a score: pitch accuracy per note, a histogram, and the worst stretches | - |
| `load_score` | Loads a score into a practice session and returns a `session_id` | Practice Coach |
| `start_practice` | `load_score` plus `start_monitoring` in one call | Practice Coach |
| `start_monitoring` | Opens the microphone and starts pitch detection | - |
| `get_current_position` | Polls the current measure, beat and accuracy | - |
| `stop_monitoring` | Stops the microphone and returns a session summary | - |
| `list_sessions` | Lists open practice sessions and how long each has been idle | - |
| `describe_score` | Quick score summary | - |
| `list_capabilities` | Supported formats, tools and backends | - |
| `health_check` | Checks librosa/pYIN (offline) and portaudio (real-time) | Setup Doctor |
| `push_audio_chunk` *(app-only)* | Sends about 100 ms of browser microphone audio | Practice Coach |
| `get_score_for_session` *(app-only)* | The MusicXML a session is practicing | Practice Coach |

### comparer-mcp

| Tool | Description | App |
|---|---|---|
| `compare_scores` | Compares two scores; `detail` sets how much comes back (summary, changes, report or full diff), and it can be narrowed to some parts or measures | Diff Viewer |
| `export_annotated_musicxml` | Exports both scores with the differences colored | - |
| `compare_musicxml` | *Deprecated*: full diff of two scores (inline or by path); use `compare_scores` | - |
| `compare_musicxml_files` | *Deprecated*: full diff of two score files; use `compare_scores` | - |
| `quick_similarity` | *Deprecated*: similarity score only; use `compare_scores` | - |
| `list_changes` | *Deprecated*: note-level changes only; use `compare_scores` | - |
| `generate_comparison_report` | *Deprecated*: human-readable report; use `compare_scores` | - |
| `describe_score` | Quick score summary | - |
| `list_capabilities` | Supported formats and tools | - |
| `health_check` | Runs a test that compares a score with itself | Setup Doctor |
| `get_diff_scores` *(app-only)* | Both scores of a comparison with differences colored, looked up by `diff_id` | Diff Viewer |
| `get_diff_changes` *(app-only)* | The change list of a comparison, looked up by `diff_id` | Diff Viewer |
| `export_diff_scores` *(app-only)* | Saves those colored scores to files | Diff Viewer |

## Notes

- `describe_score` is shared: it is defined once in
  `sheet-music-mcp-core/src/sheet_music_mcp_core/references.py` and served by every server
  except `omr-mcp`.
- When a tool is added, renamed or removed, update this file together with the server's
  `AGENTS.md`.
