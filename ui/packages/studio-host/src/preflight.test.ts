import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkoutConfig, type HostConfig } from "./launchConfig.ts";
import { findOnPath, preflight, type PreflightDeps } from "./preflight.ts";

const REPO = "/repo";
const SERVERS = ["omr-mcp", "render-mcp", "synth-mcp", "musicxml-abc-mcp", "pitch-mcp", "comparer-mcp"];
const SOUNDFONT = "/sf/TimGM6mb.sf2";

/** A computer with uv on PATH, every checkout server synced and a soundfont set. */
function ready(overrides: Partial<PreflightDeps> & { files?: string[] } = {}): PreflightDeps {
  const files = new Set(
    overrides.files ?? [
      "/usr/bin/uv",
      "/usr/bin/uvx",
      SOUNDFONT,
      ...SERVERS.flatMap((server) => [join(REPO, server, "pyproject.toml"), join(REPO, server, ".venv")]),
    ],
  );
  return {
    env: { PATH: "/usr/local/bin:/usr/bin", SYNTH_SOUNDFONT_PATH: SOUNDFONT },
    fileExists: (path) => files.has(path),
    isExecutable: (path) => files.has(path) && path.startsWith("/usr/bin/"),
    isFile: (path) => files.has(path),
    platform: "linux",
    ...overrides,
  };
}

describe("findOnPath", () => {
  it("finds an executable in the PATH folders, in order", () => {
    const deps = ready();
    expect(findOnPath("uv", deps)).toBe("/usr/bin/uv");
    expect(findOnPath("missing", deps)).toBeUndefined();
    expect(findOnPath("uv", { ...deps, env: {} })).toBeUndefined();
  });

  it("looks for .exe and .cmd on Windows", () => {
    const deps = ready({
      env: { Path: "C:\\uv\\bin" },
      platform: "win32",
      isExecutable: (path) => path === join("C:\\uv\\bin", "uv.exe"),
    });
    expect(findOnPath("uv", deps)).toBe(join("C:\\uv\\bin", "uv.exe"));
  });
});

describe("preflight (before the Studio host starts)", () => {
  it("finds nothing to say on a ready computer", () => {
    expect(preflight(checkoutConfig(REPO), ready())).toEqual({ problems: [], notes: [] });
  });

  it("stops the start when uv is missing and a server needs it, and says how to install it", () => {
    const deps = ready({ isExecutable: () => false });
    const { problems } = preflight(checkoutConfig(REPO), deps);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/uv was not found/);
    expect(problems[0]).toMatch(/docs\.astral\.sh\/uv/);
  });

  it("asks for uvx only when a server comes from a published package", () => {
    const deps = ready({ isExecutable: (path) => path === "/usr/bin/uv" });
    expect(preflight(checkoutConfig(REPO), deps).problems).toEqual([]);
    const published: HostConfig = { servers: { "render-mcp": { kind: "uvx", version: "0.4.0" } } };
    expect(preflight(published, deps).problems[0]).toMatch(/uvx was not found/);
  });

  it("needs no uv when no configured server can start, and says which folders hold no server", () => {
    const deps = ready({ files: [], isExecutable: () => false });
    const { problems, notes } = preflight({ servers: { "render-mcp": { kind: "checkout", directory: "/elsewhere/render-mcp" } } }, deps);
    expect(problems).toEqual([]);
    expect(notes).toEqual([expect.stringMatching(/^render-mcp: no server in .*elsewhere.*; the Studio shows it as not configured\.$/)]);
  });

  it("says Practice is unavailable when synth-mcp has no soundfont", () => {
    for (const env of [{ PATH: "/usr/bin" }, { PATH: "/usr/bin", SYNTH_SOUNDFONT_PATH: "" }]) {
      const { problems, notes } = preflight(checkoutConfig(REPO), ready({ env }));
      expect(problems).toEqual([]);
      expect(notes).toEqual([expect.stringMatching(/Practice is unavailable: SYNTH_SOUNDFONT_PATH is not set\. Set it to an SF2 soundfont file/)]);
    }
    const missing = preflight(checkoutConfig(REPO), ready({ env: { PATH: "/usr/bin", SYNTH_SOUNDFONT_PATH: "/sf/gone.sf2" } }));
    expect(missing.notes).toEqual([expect.stringMatching(/Practice is unavailable: SYNTH_SOUNDFONT_PATH names no file/)]);
  });

  it("finds a soundfont given with a leading ~, as synth-mcp does", () => {
    const env = { PATH: "/usr/bin", HOME: "/sf", SYNTH_SOUNDFONT_PATH: "~/TimGM6mb.sf2" };
    expect(preflight(checkoutConfig(REPO), ready({ env }))).toEqual({ problems: [], notes: [] });
    const gone = preflight(checkoutConfig(REPO), ready({ env: { ...env, SYNTH_SOUNDFONT_PATH: "~/gone.sf2" } }));
    expect(gone.notes).toEqual([expect.stringMatching(/SYNTH_SOUNDFONT_PATH names no file/)]);
  });

  it("takes the home folder from USERPROFILE on Windows and from HOME elsewhere, as Python does", () => {
    const env = { PATH: "/usr/bin", HOME: "/elsewhere", USERPROFILE: "/sf", SYNTH_SOUNDFONT_PATH: "~/TimGM6mb.sf2" };
    expect(preflight(checkoutConfig(REPO), ready({ env, platform: "win32" })).notes).toEqual([]);
    expect(preflight(checkoutConfig(REPO), ready({ env, platform: "linux" })).notes).toEqual([expect.stringMatching(/names no file/)]);
  });

  it("does not mention the soundfont when synth-mcp is not configured", () => {
    const config: HostConfig = { servers: { "render-mcp": { kind: "checkout", directory: join(REPO, "render-mcp") } } };
    expect(preflight(config, ready({ env: { PATH: "/usr/bin" } }))).toEqual({ problems: [], notes: [] });
  });

  it("warns that a checkout server with no environment installs itself on its first start", () => {
    const files = ["/usr/bin/uv", SOUNDFONT, ...SERVERS.map((server) => join(REPO, server, "pyproject.toml"))];
    const config: HostConfig = { servers: { "pitch-mcp": { kind: "checkout", directory: join(REPO, "pitch-mcp") } } };
    const { notes } = preflight(config, ready({ files }));
    expect(notes).toEqual([expect.stringMatching(/^pitch-mcp has no environment yet: its first start installs it, which can take minutes\. To prepare it: uv sync --frozen in .*pitch-mcp$/)]);
  });
});
