# omr-mcp — Agent Instructions

**Last changed:** 2026-12-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

## What This Server Does

Converts sheet music images (PNG/JPEG) to MusicXML. Two selectable OMR backends:

- `oemer` — default, in-process.
- `audiveris` — opt-in via `engine="audiveris"`, subprocess. Handles multi-staff SATB scores where oemer flattens or crashes.

Entry point of the choir pipeline: all other servers consume the MusicXML produced here.

**Status:** Phases 1–4 code complete, including the Audiveris backend option (shipped 2026-08-16). UX Wave 2 (score references) and the Rehearsal Studio recognition job workflow are done. The Rehearsal Studio page is not served here (STU-1); the local Studio host serves it and calls this server's recognition job tools. The default run passes with integration, manual and non-root-only checks skipped; the default suite mocks real oemer/Audiveris invocation (its golden path runs the real page merge on a fixture).

- Remediation OMR-1 to OMR-14 is done (2026-12-21; outcomes in `docs/remediation-plan.md`): the
  multi-page merge keeps parts aligned (`page_merge.py`), jobs live until one hour after they
  finish, a full job table answers busy, errors carry their documented codes. Verified against fake
  engines only; real oemer and Audiveris multi-page runs are still to be recorded.
- MCP Apps Recognition Review server side done: `structuredContent`, app-only `get_recognized_score` and `get_source_preview`, `staff_systems_estimate` (staves per system, checked on 60 real sample pages). The page is built (`ui/apps/recognition-review/`).
- Rehearsal Studio Task 4 is implemented: `start_recognition`, `get_recognition_job` and
  `cancel_recognition` own durable `queued` / `running` / `succeeded` / `partial` / `failed` / `canceled`
  jobs. Raw and data-URL base64 inputs are tracked and cleaned. One bounded queue serializes
  oemer, Audiveris runs at most 2 at once, and late or evicted work cannot publish.
- Integration tests ran against real oemer for the first time on 2026-08-15. Fixing a 100%-blocking API bug and pinning `onnxruntime` and `opencv-python-headless` let the integration suite run against real oemer.
- **oemer's default output is not usable for SATB scores.** It reads multi-staff systems sequentially instead of simultaneously, so a 4-voice score comes out as one part with the clef alternating instead of 4 parts sounding together. Root-caused 2026-08-16 as an architectural limitation (`build_system.py` hard-asserts at most 2 simultaneous staff tracks).
- **Fixed via `engine="audiveris"`**, validated against real Audiveris on both oemer failure modes (crash case and silent-flattening case): separate SATB parts are recovered. Not yet the default engine; see `docs/HANDOVER.md` "Audiveris engine option".
- 2/4 CPDL images also hit further oemer-internal crashes on this input, root-caused 2026-08-16 (one is the SATB bug itself as a hard crash). Full writeup in `docs/HANDOVER.md`.

---

## Before You Write Any Code

Read in order:
1. `docs/requirements.md` — functional and non-functional requirements, error codes
2. `docs/architecture.md` — component diagram, data flow, module responsibilities
3. `docs/HANDOVER.md` and `docs/PLAN.md`, when present — local status and rationale; both are gitignored

Repo-wide rules: [../AGENTS.md](../AGENTS.md).

---

## Project Structure

```
omr-mcp/
├── pyproject.toml
├── .python-version              # "llm311"
├── src/omr_mcp/
│   ├── server.py                # MCP tool definitions and async handlers
│   ├── omr_engine.py            # oemer + Audiveris wrappers, _ENGINE_RUNNERS dispatch (NO mcp imports)
│   ├── page_merge.py            # PageMerger: multi-page merge, rest padding, MEASURE_COUNT_MISMATCH
│   ├── presenter.py             # structuredContent + output schemas (Recognition Review)
│   ├── previews.py              # source-preview JPEG and job table (score + previews)
│   ├── recognition_jobs.py      # bounded thread-safe Studio recognition lifecycle
│   ├── recognition_metadata.py  # allowlisted metadata published for results and jobs
│   ├── recognition_warnings.py  # structured warnings[] (LOW_RESOLUTION, PARTS_FEWER_THAN_STAVES at severity info)
│   ├── score_output.py          # publishing recognized scores to files
│   ├── stale_temp.py            # sweep of temporary folders left by a stopped server
│   ├── staff_estimate.py        # staves per system from the image; evidence in docs/staff-estimate-evidence.md
│   ├── onnx_compat.py           # fixes negative ConvTranspose pads in the cached unet_big model
│   ├── health.py                # health_check report
│   └── utils.py                 # image validation, base64 helpers, resolution check, PDF rasterizer (rasterize_pdf)
├── tests/
│   ├── test_omr.py, test_recognition_review.py, test_source_preview.py,
│   │   test_staff_estimate.py, test_recognition_warnings.py, ...   # unit tests per module
│   ├── test_integration.py, test_satb_samples.py, test_staff_estimate_samples.py   # integration
│   ├── golden/                  # omr_content.json
│   └── fixtures/
├── test_samples/                # local, gitignored: not in a fresh checkout
│   └── pdmx_satb_samples/       # 10 SATB PNG + MXL ground-truth fixtures — use these in tests
│       ├── png/
│       └── mxl/
├── examples/                    # client configs
└── docs/                        # requirements.md, architecture.md, remediation-plan.md, staff-estimate-evidence.md (HANDOVER.md, PLAN.md: local, gitignored)
```

---

## Implemented Tools

| Tool | Input | Output |
|------|-------|--------|
| `recognize_sheet` | Image path (inside the read roots) or base64; optional `engine` ("oemer"\|"audiveris"), `return` ("auto"\|"path"\|"inline") | MusicXML string + metadata; large results (`auto`) as `musicxml_path` + `score_summary` |
| `recognize_sheet_to_file` | Image path; optional `output_path`, `engine` | MusicXML file path + metadata + `score_summary`; default file `<output root>/scores/<input stem>-<timestamp>.musicxml` |
| `recognize_sheets` | List of image paths/base64 (or PDF paths with the `pdf` extra; result adds `page_sources`); optional `engine`, `return` | Single merged MusicXML (multi-page); large results as `musicxml_path` + `score_summary` |
| `start_recognition` | Ordered image paths/base64; optional `engine` | Durable opaque `job_id`, initially queued |
| `get_recognition_job` | `job_id` | Progress and terminal metadata/pages/warnings |
| `cancel_recognition` | `job_id` | Idempotent terminal state; blocks result publication |
| `get_recognized_score` | `job_id` (app-only) | The MusicXML of an earlier recognition |
| `get_source_preview` | `job_id`, optional `page`, `offset`, `length` (app-only) | Chunk of a downscaled JPEG of an input page, by opaque id |
| `list_capabilities` | — | Server capabilities incl. per-engine availability |
| `list_supported_formats` | — | Deprecated alias for `list_capabilities` |
| `health_check` | — | Runtime dependency status incl. oemer/model cache/Audiveris |

---

## Running Tests

```bash
# From this directory
VIRTUAL_ENV= .venv/bin/pytest tests/ -v                 # unit tests (fast; subprocess/network mocked)
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration  # real oemer (about 90 to 100 s a page as measured, minutes on a slow machine; first run downloads ~100 MB)
```

Install dependencies: `uv sync --frozen --extra dev` (the `dev` extra carries pytest and also pypdfium2, so the PDF tests run; the no-extra path is tested by blocking the import). A non-dev install that reads PDFs needs `--extra pdf`.

---

## Known Gotchas

- **PDF input is an optional extra (`pdf` = pypdfium2, bundled pdfium, no poppler).** Pages are rasterized at 300 DPI: an A4 page is about 2480 x 3508 px and takes about 2 s, so a 10-page handout adds ~20 s and ~35 MB of PNG files before recognition starts. The files live in an `omr-pdf-*` temp folder owned by the request or job. Limits in `utils.py` (`MAX_PDF_PAGES` 50, 50 MB, `MAX_PAGE_LONG_SIDE_PX` 6000) guard against hostile PDFs; a module lock serializes pdfium. `page_sources` appears only when an input was a PDF. Tests build PDFs with the `make_pdf` fixture (`tests/conftest.py`); `test_samples/` is gitignored, so do not keep PDF fixtures there.
- **oemer downloads ~100 MB on first run** and takes 5 to 10 minutes, depending on the connection. Later runs use the cache.
- **oemer output varies slightly between runs** — never assert byte-identical XML; parse and compare structure.
- **oemer MusicXML may not pass strict schema validation** — check for parseable content with parts and measures.
- **Never load or iterate `test_samples/pdmx_full/`** (14 GB PDMX dataset) in tests — use `pdmx_satb_samples/` only.
- **`.python-version` (`llm311`) is a pyenv-virtualenv name `uv` doesn't understand** — `uv sync` silently falls back to whatever `python3` is on `PATH`. Check `.venv/bin/python --version` after `uv venv`/`uv sync`; use `uv venv --python 3.11` if wrong.
- **`omr_engine.py` forces `CUDA_VISIBLE_DEVICES=""` at import time.** On this dev host onnxruntime's CUDA provider hard-aborts the process instead of raising. Real GPU inference needs a matched onnxruntime-gpu/CUDA driver pair.
- **`opencv-python-headless` is pinned** in `pyproject.toml`, and `onnxruntime-gpu` is excluded via `[tool.uv] override-dependencies`. oemer leaves both unpinned; opencv 5.x changed `cv2.HoughLinesP`'s return shape. `onnxruntime` is current (>=1.30): its stricter ConvTranspose validation is handled by `onnx_compat.fix_negative_convtranspose_pads()`, which `_run_oemer()` applies to the cached `unet_big` model before every recognition. Details in `docs/HANDOVER.md`.
- **`engine="audiveris"` downloads ~80 MB on first use** (self-contained, bundles its own JRE) into `~/.cache/omr-mcp/audiveris/`, extracted via `dpkg-deb -x` — no root, no system `apt`/`dpkg -i`. Requires `dpkg-deb` (on virtually all Debian/Ubuntu systems).
- **Audiveris needs genuinely 300+ DPI input**; oemer normalizes every input to a fixed pixel budget and is DPI-insensitive. Audiveris rejects lower-resolution sheets instead of degrading. `utils.check_resolution()` pre-checks pixel size (not DPI metadata) for `engine="audiveris"` only: < 1500 px long side fails with `INVALID_INPUT` before Audiveris starts; 1500–2499 px runs with a top-level `warnings` entry. Test images are generated with Pillow in `tests/test_resolution_check.py`.
- **Audiveris can exit 0 while producing no output** (e.g. it rejected every sheet for low resolution). `_run_audiveris()` detects failure by the expected `.mxl` file's existence, not the exit code.
- **Large recognition results come back as a file (UX Wave 2).** `recognize_sheet` and `recognize_sheets` default to `return="auto"`: above `SHEET_MUSIC_INLINE_MAX_BYTES` (8192 bytes) the score is written to `<SHEET_MUSIC_OUTPUT_ROOT>/scores/recognized-<timestamp>.musicxml` and the JSON holds `musicxml_path` + `score_summary` instead of `musicxml`. Tests that need the text pass `return="inline"` or keep the mocked score small; set `SHEET_MUSIC_OUTPUT_ROOT` to `tmp_path` so nothing lands in the working directory. Both tools are therefore `WRITES_FILE_DOWNLOADS`. Delivery uses `sheet_music_mcp_core.references.deliver_score`; `confine_output_path` in `utils.py` re-exports the core one.
- **`recognize_sheet_to_file` never writes next to the input (OMR-6).** `score_output.output_target()` picks and checks the target before recognition (default `<output root>/scores/<input stem>-<timestamp>.musicxml`); the engine publishes through the core `OutputCommitter`, as `write_source_preview()` does. `tests/conftest.py` points `SHEET_MUSIC_OUTPUT_ROOT` at `tmp_path` for every test.
- **MCP Apps Recognition Review.** `recognize_sheet` / `recognize_sheets` link `ui://omr/recognition-review` only when `omr_mcp/ui/assets/recognition-review.html` is packaged (gitignored, shipped via hatch `artifacts`); tests use the `packaged_ui` and in-memory artifact store fixtures in `conftest.py`.
  - `content` is pinned by `tests/golden/omr_content.json` (`OMR_GOLDEN_UPDATE=1` re-records it).
  - `structuredContent` never holds the MusicXML; the app calls `get_recognized_score`.
  - The job, the preview files and `staff_systems_estimate` are made only for clients that advertise MCP Apps. A call with `ctx=None` counts as one that does not; tests that want the app pass a ctx (see `_ctx` in `tests/test_recognition_review.py`).
  - `get_*` app tools never take a path; every input image is re-encoded into the output root first.
  - Preview JPEGs under `<output root>/previews/` are deleted by the core artifact store's retention sweep once older than `SHEET_MUSIC_OUTPUT_RETENTION_DAYS` (default 30; 0 or less disables; an invalid value falls back to 30). Expiry of a job or artifact id does not delete them.
  - The page (`ui/apps/recognition-review/`) reads `warnings[]` and `metadata.staff_systems_estimate`, calls `recognize_sheet` again with `engine` from the tool input it received, and offers every source page of a multi-page result in a Page select (APP-12).
- **The staff estimate counts staves per system, not per page.** Test pages must join a system's staves with a vertical system line (`_page_image(staves=4)` in `tests/test_recognition_review.py` does); unjoined staves count as one-staff systems. `tests/test_staff_estimate_samples.py` (integration) checks it on real pages; from a worktree set `OMR_TEST_SAMPLES` to the main checkout's `omr-mcp/test_samples`.
- **Studio jobs are request-independent but process-local.** `RecognitionJobs` keeps at most 16 jobs in its own `_JobTable`: a queued or running job never expires, a finished one expires one hour after it finished, and a 17th start while all 16 are active answers `PROCESSING_FAILED` with a hint (OMR-3, OMR-4). The job's score is registered in `ReviewJobs` with `keep=True` and goes with the job (OMR-5). The opaque job id survives browser reload while the MCP server remains running; a restart invalidates it. Poll `get_recognition_job`; do not treat a job id as a score reference until `get_recognized_score` succeeds and the host validates the MusicXML. Tests pass a fake `clock=` instead of sleeping.
- **Image and PDF paths are confined to the read roots (W2-3, owner decision 2026-12-21).** Output root, client MCP roots and `SHEET_MUSIC_INPUT_ROOTS`, through the core `paths.confine_input_path` in `server._confine_image`, before anything is decoded, rasterized or started; outside is `INVALID_PARAMETER` ("`<param>` must be inside one of the allowed folders", param `image`, `input_path` or `images[<index>]`). `tests/conftest.py` sets the output root to `tmp_path` and clears `SHEET_MUSIC_INPUT_ROOTS`, so images written to `tmp_path` work; a module whose output root is `tmp_path / "out"` sets `SHEET_MUSIC_INPUT_ROOTS` to `tmp_path`. Integration runs on `test_samples/` through a tool need `SHEET_MUSIC_INPUT_ROOTS` pointing there. Engine functions (`recognize_image*`) do not confine: call them only with a confined path. The server reads each caller path once through the core `paths.open_confined_input` (`server._private_copy`) and gives the engines a private copy (`utils.copy_to_private_file`, `omr-src-*` in the temp folder, removed with `owned_paths`), never the caller's path; a fake runner in a test therefore sees the copy (same file name and bytes), not the original. A page refused before recognition is a `utils.RefusedInput`, reported by the engine as that page's error (`tests/test_image_open_once.py`).
- **Input checks open every image (OMR-11).** `utils.check_image_file` runs before any engine, so a test whose engine is a fake must still give it a readable PNG: use `TINY_PNG` from `tests/conftest.py` (or `AUDIVERIS_PNG`, long enough for the Audiveris pre-check). Raw text counts as base64 only when it decodes to image or PDF bytes.
- **Multi-page merge (OMR-1, OMR-2).** Build test pages by hand (`_page()` in `tests/test_page_merge.py`) or cut a fixture from `../tests/fixtures/scores/` into pages (`_cut_into_pages`). Merged measures are renumbered by position; never assert on engine labels.
- **Abandoned private folders are swept at startup.** `main()` calls `stale_temp.sweep_stale_temp_folders()` before the event loop: it removes `omr-src-*`, `omr-pdf-*`, `omr-pdf-src-*` and `omr-engine-*` folders directly in the temp folder that are real directories (by `lstat`), owned by the user, mode 0700-style (no group/other bits), older than `STALE_AFTER_SECONDS` (24 h) and not tagged with a live process id. New folders are named `<prefix><pid>-<random>` through `stale_temp.private_temp_prefix`; a new temp folder the server creates must use it and its prefix must be added to `TEMP_PREFIXES`. Jobs have no overall time limit, so the pid tag, not the age, is what protects a long queue of another running server. POSIX only; never raises. Tests pass `temp_dir=` and `pid_alive=` (`tests/test_stale_temp.py`).
- **Engines run in a throwaway workspace (OMR-12).** `_engine_output_dir()` puts oemer and Audiveris output under a per-recognition `omr-engine-*` folder removed after the read; a new engine runner should use it too.
- **Studio image bytes use explicit data URLs.** The server also auto-detects short and unpadded
  raw standard base64, including payloads containing `/`; do not restore the old length heuristic.
  Only server-created decoded files are owned and removed.

---

## Claude Desktop Config

```json
{
  "mcpServers": {
    "omr": {
      "command": "uv",
      "args": ["--directory", "/path/to/omr-mcp", "run", "omr-mcp"]
    }
  }
}
```

---

## When You Finish Work

Update, so the next session starts accurate:
1. `docs/HANDOVER.md`, when present — check off done items, add new gotchas, update status
2. `docs/PLAN.md`, when present — check off phase items, note changed decisions
3. `docs/requirements.md` — update if behavior or interfaces changed
4. `docs/architecture.md` — update if implementation structure changed
5. `AGENTS.md` (this file) — update status
