# release-evidence

Records the manual release checks that CI cannot run, and lets the release workflow refuse a
release without them (P7 in [`docs/research/ui-and-sound-testing-plan.md`](../../docs/research/ui-and-sound-testing-plan.md)).
The design follows agent-cost-analyzer's G2 release evidence. This is a standalone uv project
that uses only the standard library. It is not published to PyPI.

| Package released | Suite it needs | What the owner runs |
|---|---|---|
| `pitch-mcp/v*` | `pitch-mic` | pitch-mcp's real-microphone tests (`-m manual`), required ids PM1, PM2 |
| `render-mcp/v*` | `claude-desktop-host` | the Claude Desktop host checklist, rows M0 to M7 ([data file](src/release_evidence/checklists/claude_desktop_host.json)) |
| `omr-mcp/v*` | `omr-real-engines` | oemer and Audiveris on a multi-page score, rows O1 to O5 ([data file](src/release_evidence/checklists/omr_real_engines.json)) |
| `synth-mcp/v*` | `synth-by-ear` | FluidSynth and a soundfont, listened to, rows S1 to S5 ([data file](src/release_evidence/checklists/synth_by_ear.json)) |
| `comparer-mcp/v*` | `apps-host-comparer` | the Diff Viewer and Setup Doctor in a real MCP Apps host, rows H1 to H3 |
| `musicxml-abc-mcp/v*` | `apps-host-abc` | the ABC Workbench and Setup Doctor in a real MCP Apps host, rows H1 to H3 |
| `sheet-music-mcp-core/v*` | none | not gated |
| Rehearsal Studio host (no tag yet; see below) | `studio-host` | one complete workflow in the real Studio host with the six real servers, rows SH1 to SH8 ([data file](src/release_evidence/checklists/studio_host.json)) |

A package may need several suites (`release-evidence suite-for PACKAGE` lists them, one per line); `publish.yml`
checks each. Walk any checklist suite with `release-evidence checklist SUITE` (it asks the engine or host versions,
then each row, and writes the note); `host-checklist` is the same for `claude-desktop-host`. Not yet covered: a real-host
pass of pitch-mcp's Practice Coach, synth-mcp's Practice Player and omr-mcp's Recognition Review (the omr and synth
suites carry no page rows for them yet).

Separately, `release-evidence core-bound PACKAGE` (job `core-bound` in `publish.yml`) fails a server tag while the
server's `sheet-music-mcp-core>=X` minimum is not on PyPI, so the core is always tagged first.

`release-evidence check-wheel WHEEL SERVER --page NAME ... [--install]` checks a built server wheel: the package,
entry point and one built page per name `ui/scripts/server-pages.mjs SERVER` lists, no Rehearsal Studio page and no
tests. `--install` also installs it into a clean environment (core from PyPI), imports `<package>.server`, starts it
over stdio and lists its tools and `ui://` resources. `wheels.yml` runs the contents check on every pull request;
`publish.yml` builds the distributions once, in a job (`build`) that cannot publish; `wheel-install` runs the install check on those files, also without publishing rights; the `publish` job builds and installs nothing and uploads the same files. `build` records the files' checksums as a job output, which later jobs cannot change; `wheel-install` and `publish` run [`check-dist.sh`](check-dist.sh) on what they download, which passes only for exactly the wheel and the sdist of the tag with those checksums. `tests/test_publish_workflow.py` holds the workflow to that shape.

## How it works

- A run writes a **schema-1 JSON record** with these fields: `schema`, `suite`, `commit` (full SHA of HEAD when the run started), `dirty`, `versions`, `environment` (`platform` and an input-device *type*), `tests` (`title`, `state`, `skipReason`), `ranAt` and `notes`.
- The record never holds user names, host names, paths or audio. The home directory and host name are scrubbed from free text.
- The record is stored as a **git note** under `refs/notes/release-evidence` on the commit the run started on. Each suite gets one line, so one commit can carry both suites. A later run of the same suite replaces the earlier one, pass or fail ("latest run wins").
- Recording prints the verdict and the push command. **Nothing here pushes.**
- `publish.yml` fetches the notes ref and runs `check` on the tagged commit before anything is built.
- The check **blocks** a release for any of these problems, each listed by code: `missing-note`, `malformed`, `unknown-schema`, `wrong-commit`, `dirty-tree`, `test-missing`, `test-failed` (a required test, or any other test), and `test-skipped` (a required test skipped, with or without a reason).

## Recording evidence (owner, once per release commit)

Commit everything first. A dirty tree is recorded and then refused.

### pitch-mcp: real microphone

```bash
cd pitch-mcp
uv sync --extra dev
# Input-device type only: built-in, usb, bluetooth, headset, audio-interface or other.
PITCH_MANUAL_EVIDENCE=1 PITCH_MANUAL_INPUT_DEVICE=usb PITCH_MANUAL_NOTES="sang the reference phrase" \
  VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m manual
```

Sing along with `tests/fixtures/reference.musicxml` while the tests run. The run ends with a `release evidence (pitch-mic)` section that shows the verdict.

### render-mcp: Claude Desktop host checklist

```bash
cd ui && npm ci && npm run build && npm run copy-assets && cd ..
# Point Claude Desktop at <checkout>/render-mcp and restart it, then:
uv run --project tools/release-evidence release-evidence host-checklist
```

For each row, answer `p`, `f` or `s` and add an optional note, such as the render time for M6.

### Rehearsal Studio host: one complete workflow

The Studio host (`ui/packages/studio-host`) has no release tag and no publishing workflow: its
first release is checkout only, with no npm package (decision 7 in
[`ui/docs/rehearsal-studio-host-design.md`](../../ui/docs/rehearsal-studio-host-design.md)). Its gate
is the `studio-host` suite: `release-evidence check --suite studio-host <commit>` stays blocked
(`missing-note`) until the owner records a run on that commit. Should a workflow that publishes the
host ever be added, it must ask `release-evidence suite-for studio-host` and check each suite, as
`publish.yml` does for the servers. No server release needs this suite.

```bash
cd ui && npm ci && npm run build && cd ..
for s in omr-mcp render-mcp synth-mcp musicxml-abc-mcp pitch-mcp comparer-mcp; do (cd "$s" && uv sync --frozen); done
# In one terminal, from ui/ (the setup line of the checklist says the same):
SYNTH_SOUNDFONT_PATH=/path/to/TimGM6mb.sf2 npm run studio-host
# In another, from the repository root, while walking the page in the browser:
uv run --project tools/release-evidence release-evidence checklist studio-host
```

It asks the browser, Node and soundfont names, then rows SH1 to SH8; SH8 is the stop, so answer it
after Ctrl+C in the first terminal.

## Checking and pushing

```bash
# The verdict the release workflow will give (exit 0 pass, 1 blocked):
uv run --project tools/release-evidence release-evidence check --suite pitch-mic HEAD
uv run --project tools/release-evidence release-evidence check --suite claude-desktop-host HEAD
uv run --project tools/release-evidence release-evidence check --suite studio-host HEAD

# Publish the notes, then push the tag on the same commit:
git push origin refs/notes/release-evidence
git tag pitch-mcp/v0.4.1 && git push origin pitch-mcp/v0.4.1
```

On a fresh clone, fetch the notes before checking:

```bash
git fetch origin refs/notes/release-evidence:refs/notes/release-evidence
```

## Development

```bash
cd tools/release-evidence
uv sync
VIRTUAL_ENV= .venv/bin/pytest -q
```

The modules are kept separate:

- `record.py`: the schema
- `note.py`: one line per suite
- `judge.py`: the verdict
- `gitnotes.py`: the git commands
- `checklist.py` and `checklists/*.json`: the host checklist
- `suites.py`: the required ids, and which package needs which suite
- `collect.py`: building a record and scrubbing it
- `cli.py`: the command line

The tests use temporary git repositories only.

A note is a self-check for the owner. It is not a defence against someone with push access.
