// The one registry of MCP Apps pages. Adding a page = create apps/<name>/ and add ONE entry here;
// the vite config, build, check-html, copy-assets and the mock host all read this file.
//
//   <name>: {
//     targets: [{ server, pkg }, ...]   every server that serves the page; one page may have many
//     unshipped: "reason"               only with targets: [] (built and tested here, in no wheel)
//   }
//
// The built page is dist/<name>.html and is copied to <server>/src/<pkg>/ui/assets/<name>.html
// (generated and gitignored, decision D1; each server's pyproject packages it via hatch `artifacts`).

/** @type {Record<string, { targets: { server: string, pkg: string }[], unshipped?: string }>} */
export const APPS = {
  "score-viewer": {
    targets: [{ server: "render-mcp", pkg: "render_mcp" }],
  },
  "practice-player": {
    targets: [{ server: "synth-mcp", pkg: "synth_mcp" }],
  },
  // Built and tested here, shipped in no wheel (STU-1): the Studio needs tools of several servers
  // at once, which one MCP App cannot call. The local Studio host will serve it
  // (ui/docs/rehearsal-studio-host-design.md).
  "rehearsal-studio": {
    targets: [],
    unshipped: "Needs tools of several servers; served by the local Studio host, not by a server.",
  },
  "diff-viewer": {
    targets: [{ server: "comparer-mcp", pkg: "comparer_mcp" }],
  },
  // One page, six copies: each server serves it from its own package and shows only its own
  // health_check report (decision DA5), so nothing here knows another server exists.
  "setup-doctor": {
    targets: [
      { server: "render-mcp", pkg: "render_mcp" },
      { server: "synth-mcp", pkg: "synth_mcp" },
      { server: "omr-mcp", pkg: "omr_mcp" },
      { server: "musicxml-abc-mcp", pkg: "musicxml_abc_mcp" },
      { server: "pitch-mcp", pkg: "pitch_mcp" },
      { server: "comparer-mcp", pkg: "comparer_mcp" },
    ],
  },
  "abc-workbench": {
    targets: [{ server: "musicxml-abc-mcp", pkg: "musicxml_abc_mcp" }],
  },
  "practice-coach": {
    targets: [{ server: "pitch-mcp", pkg: "pitch_mcp" }],
  },
  "recognition-review": {
    targets: [{ server: "omr-mcp", pkg: "omr_mcp" }],
  },
};
