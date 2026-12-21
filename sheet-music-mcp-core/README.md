# sheet-music-mcp-core

**Last changed:** 2026-11-30 · **Source:** https://github.com/raulkivi/sheet-music-mcp

Shared helpers for the [sheet-music MCP servers](https://github.com/raulkivi/sheet-music-mcp): error responses, voice-part selection, deprecated parameter names, tool annotations, result content (file links, inline PNG images and short WAV clips), MCP handler wiring, score references (scores passed as confined file paths, safe MusicXML and `.mxl` reading, and the shared `describe_score` tool), measure ranges (`measures: [start, end]` in printed bar numbers, cutting a score down to those bars with the key, time, clef and tempo in force), each part's first note, MCP Apps UI resources (`ui://` HTML apps that tools link to, served from the server package, with the microphone or clipboard permissions and CSP they ask the host for), the shared Rehearsal Studio resource (`ui://<server>/rehearsal-studio`), opaque artifact ids that let an app read a large output file, such as a practice WAV, in 1 MiB chunks without ever passing a path, an expiring table for other handles an app holds, and the standard `health_check` report that the Setup Doctor app shows as a checklist with one fix per problem (`ui://<server>/setup-doctor`, each server serving its own `setup-doctor.html`).

This is a library, not an MCP server. Install one of the servers instead (for example `uvx render-mcp`); they depend on this package.

The Rehearsal Studio resource was added in core 0.3.2. Servers that import
`rehearsal_studio_resource` must require `sheet-music-mcp-core>=0.3.2,<0.4.0`
so an independently installed server cannot resolve an older published core.
Since STU-1 no server registers it; it stays so that released servers that import it keep
working.

See [docs/conventions.md](https://github.com/raulkivi/sheet-music-mcp/blob/main/docs/conventions.md#shared-core-library) for the rules each module implements.
