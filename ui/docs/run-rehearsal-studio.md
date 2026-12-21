# Run the Rehearsal Studio on this computer

**Last changed:** 2026-12-21 · **Source:** https://github.com/raulkivi/sheet-music-mcp

**Status: not released yet.** This guide runs the Studio from a checkout of this repository. The
release waits on one complete run in a real browser that the repository owner records as release
evidence ([design, phase 7](rehearsal-studio-host-design.md)). The first release runs from a checkout
only: there is no npm package and none is planned for it.

The Rehearsal Studio is one page for a score: view it, export it as a PDF, play a part to practice
with, and sing along while the Coach grades your pitch. A small program on your computer, the
Studio host, starts the six sheet-music servers and serves the page to your browser.

## What you need

- **Node 22.18 or later** (Node 24 LTS works) with npm. The start command checks the version and
  says so when it is too old.
- **uv** on your `PATH` ([install uv](https://docs.astral.sh/uv/getting-started/installation/)). The
  servers run with it. The start command stops with this link when uv is missing.
- **A browser on the same computer.** The Coach needs its microphone.
- **For Practice: an SF2 soundfont**, for example `TimGM6mb.sf2`. Without one, everything else works
  and the start command tells you that Practice is unavailable.

## Get it ready (once per checkout)

```bash
cd ui
npm ci
npm run build
npm run copy-assets
cd ..
for s in omr-mcp render-mcp synth-mcp musicxml-abc-mcp pitch-mcp comparer-mcp; do (cd "$s" && uv sync --frozen); done
```

`npm run copy-assets` lets Compare show both scores with the differences marked; without it,
Compare lists the differences only. The last line is optional: a server without its environment installs it on its first start, which
can take minutes. The start command names each server that has none.

## Start and stop

From `ui/`:

```bash
SYNTH_SOUNDFONT_PATH=/path/to/TimGM6mb.sf2 npm run studio-host
```

It prints an address such as `http://127.0.0.1:41873/`. Open it in a browser on this computer.
Servers start when the page first asks for them. Press Ctrl+C in the terminal to stop the Studio and
every server it started.

Other options (`npm run studio-host -- --help` lists them all):

| Option | What it does |
|--------|--------------|
| `--port 4180` | Use this port instead of a free one. The address is always `127.0.0.1`. |
| `--check` | Start the servers, print each one's health, then stop. |
| `--config studio-host.json` | Run some servers from a published package (`uvx`) instead of this checkout ([format](rehearsal-studio-host-design.md#7-run-it)). |
| `--server-logs` | Also show the servers' own log output. |

## What works

- **Setup** lists the six servers and their health. The assistant shows as not configured.
- **Add scores** takes a MusicXML file: uncompressed (`.musicxml` or `.xml`) or compressed (`.mxl`).
  A file is at most 16 MiB, and the score inside an `.mxl` at most 16 MiB once unpacked. The
  Studio keeps only the score from an `.mxl`, not the archive. It reads ordinary `.mxl` files;
  an archive that is encrypted, split over several files, uses ZIP64 or an unusual compression,
  or holds more than 64 files is refused with a message that says so. Export such a score as
  uncompressed MusicXML instead.
- **View** draws the score.
- **Export** downloads the score as a PDF.
- **Practice** renders a part with the soundfont and plays it in the browser. **Starting pitches**
  shows each part's first note and plays a short clip of them; without a soundfont it shows the
  notes only.
- **Coach** listens through the browser's microphone (allow it when the browser asks), follows the
  part you sing and grades your pitch. It uses the browser's microphone only, never one through
  the server; if the browser refuses the microphone, the Coach says how to allow it.
- **Import** takes a photo or scan of a page (PNG or JPEG) or a PDF, at most 16 MiB each, and
  recognizes it with omr-mcp. Recognition can take minutes a page; the page shows its progress
  and you can cancel it. Review the result, re-run it with the other engine if you like, then
  accept it as a score for View, Practice and the Coach. PDFs need omr-mcp's `pdf` extra (the page says
  when it is missing); the Audiveris engine downloads itself (about 80 MB) the first time you use
  it.
- **Edit** changes bars of a part as ABC text and saves them as a new version of the score.
- **Compare** shows the differences between two versions of a score.

## What does not work yet

- Keeping your scores between runs: scores and exports are removed when the Studio stops. Download
  what you want to keep.
- Keeping a recognition running across a page reload: reloading the page cancels it. At most two
  recognitions run at once on one Studio.
- The assistant (Kratt).

## Security notes

- The Studio listens on `127.0.0.1` only. Other computers on your network cannot reach it.
- Web pages from other sites cannot use it: every request needs a secret that only the page the
  Studio served holds, and requests from other sites are refused.
- **Other accounts on this computer can reach the port** while the Studio runs, and through it the
  page and your scores. Do not run it on a computer you share with people you do not trust.
- Microphone audio passes through memory only; it is not saved anywhere.
- Page images and PDFs you import are checked by their content (other files, such as SVG or HTML,
  are refused) and kept in the run folder like scores. Recognition receives their content, never a
  file location.
- Each run keeps its files in a new temporary folder (`sheet-music-studio-*`) that is removed when
  you stop it. Nothing is sent over the internet except what uv downloads to install the servers.

## When something goes wrong

| You see | What to do |
|---------|-----------|
| `Node <version> is too old for the Rehearsal Studio host` | Install Node 22.18 or later, then run `npm ci` and `npm run build` again. |
| `The Studio host's packages are not installed` | Run `npm ci` in `ui/`. |
| `The Studio page is not built yet` | Run `npm run build` in `ui/`. |
| `uv was not found on PATH` | Install uv and open a new terminal. |
| `Practice is unavailable: SYNTH_SOUNDFONT_PATH is not set` (or names no file) | Set `SYNTH_SOUNDFONT_PATH` to an SF2 file and start again. |
| `<server> has no environment yet` | Wait for the first start, or run `uv sync --frozen` in that server's folder first. |
| The Coach says the browser microphone was not allowed or could not open | Allow the microphone for this page: click the microphone or site-settings icon in the browser's address bar, choose Allow, then press Start again. Check that no other program holds the microphone and that the operating system lets the browser use it. |
| A server shows as unreachable in Setup | Stop the Studio and run `npm run studio-host -- --check --server-logs` to see why. |
| "The Studio session has ended" in the page | The Studio was stopped or restarted. Start it and open the new address. |
