# omr-mcp — Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `uvx: command not found` | `uv` not installed | Re-run `install.sh` |
| Server not appearing in LLM client | Config JSON has a syntax error | Validate the JSON file (e.g. paste into [jsonlint.com](https://jsonlint.com)) |
| LLM client says "server disconnected" | Server crashed at startup | Open a terminal, run `uvx omr-mcp` manually and read the error |
| Server appears to hang on first use | Downloading ~100 MB of AI models on first run | Wait 5 to 10 minutes, depending on the connection; subsequent runs are fast |
| Output MusicXML looks wrong or empty | Low-quality or low-contrast input image | Use a high-contrast scan at ≥300 DPI |
| `engine="audiveris"` returns `INVALID_INPUT` "Image is too small for Audiveris", or a `warnings` entry "low resolution; recognition may fail" | Image is under 1500 px (refused) or under 2500 px (allowed, risky) on its long side; Audiveris needs about 300 DPI | Rescan at 300 DPI or photograph closer so the long side is at least 2500 px. DPI metadata doesn't matter, only pixel size |
| `oemer` not found at startup | Package not installed in venv | Re-run `install.sh` |
| `INVALID_PARAMETER`: "image must be inside one of the allowed folders" (also `input_path` or `images[N]`) | Since 0.5.0 image and PDF paths are read only inside the output folder, the client's MCP roots and `SHEET_MUSIC_INPUT_ROOTS`; a symlink that points outside them counts as outside | Add the scan's folder to `SHEET_MUSIC_INPUT_ROOTS` in the server's `env` config ([SETUP.md](SETUP.md#let-omr-mcp-read-your-scans)), move the file into an allowed folder, or send the image as base64 |
