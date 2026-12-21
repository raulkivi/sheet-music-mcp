# pitch-mcp — Troubleshooting

## Common problems

| Symptom | Cause | Fix |
|---------|-------|-----|
| `uvx: command not found` | `uv` not installed | Re-run `install.sh` |
| Server not appearing in LLM client | Config JSON has a syntax error | Validate the JSON file (e.g. paste into [jsonlint.com](https://jsonlint.com)) |
| LLM client says "server disconnected" | Server crashed at startup | Open a terminal, run `uvx pitch-mcp` manually and read the error |

## pitch-mcp-specific problems

| Symptom | Cause | Fix |
|---------|-------|-----|
| Real-time microphone fails to start | `libportaudio2` missing | Run `sudo apt install libportaudio2` |
| Pitch detection is inaccurate | Background noise or poor microphone | Use a quiet room and a close-mic setup |
| `SESSION_NOT_FOUND` with "timed out after N minutes idle" | The session was idle longer than `PITCH_SESSION_IDLE_MINUTES` (default 10) and was closed | Call `stop_monitoring` for its summary, then `load_score` again. Raise `PITCH_SESSION_IDLE_MINUTES` (or set `0`) for longer pauses |
| `sounddevice` error at startup | PortAudio not found at runtime | Install `libportaudio2` even if the Python package installed cleanly: `sudo apt install libportaudio2` |
| `INVALID_PARAMETER`: "musicxml_path must be inside one of the allowed folders" | Score paths are read only inside the output root (`SHEET_MUSIC_OUTPUT_ROOT`, default a per-user data folder such as `~/.local/share/sheet-music-mcp`, never the working directory), the client's MCP roots and `SHEET_MUSIC_INPUT_ROOTS` | Add the score's folder to `SHEET_MUSIC_INPUT_ROOTS`, or pass the score inline as `musicxml` |
| `FILE_TOO_LARGE`: "audio_path is larger than the limit of N bytes" or "longer than the limit of N seconds" | The recording is over `PITCH_MAX_AUDIO_BYTES` (default 200 MiB) or `PITCH_MAX_AUDIO_SECONDS` (default 30 minutes) | Trim the recording or analyze it in parts with `measures`, or raise the variable named in the `hint` in the server configuration |
| `INVALID_PARAMETER`: "audio_path must be inside one of the allowed folders" | Since 0.6.0 recordings are read only inside the same folders as scores: the output root, the client's MCP roots and `SHEET_MUSIC_INPUT_ROOTS`. A relative path is read from the output root | Add the recording's folder to `SHEET_MUSIC_INPUT_ROOTS` in the server configuration, or move the WAV file into the output root |
