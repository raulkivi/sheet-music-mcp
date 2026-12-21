import { describe, expect, it } from "vitest";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { ConfigError, checkoutConfig, launchSpec, parseHostConfig } from "./launchConfig.ts";

describe("parseHostConfig", () => {
  it("reads uvx and checkout sources and resolves checkout folders against the config folder", () => {
    const config = parseHostConfig(
      {
        servers: {
          "render-mcp": { source: "checkout", directory: "../render-mcp" },
          "synth-mcp": { source: "uvx", version: "0.4.0" },
          "pitch-mcp": { source: "uvx" },
        },
      },
      "/repo/ui",
    );
    expect(config.servers).toEqual({
      "render-mcp": { kind: "checkout", directory: "/repo/render-mcp" },
      "synth-mcp": { kind: "uvx", version: "0.4.0" },
      "pitch-mcp": { kind: "uvx" },
    });
  });

  it("refuses a server that is not one of the six", () => {
    expect(() => parseHostConfig({ servers: { "evil-mcp": { source: "uvx" } } }, "/repo")).toThrow(ConfigError);
  });

  it("refuses unknown fields, so no command or argument can be configured", () => {
    expect(() =>
      parseHostConfig({ servers: { "render-mcp": { source: "uvx", command: "sh" } } }, "/repo"),
    ).toThrow(ConfigError);
    expect(() =>
      parseHostConfig({ servers: { "render-mcp": { source: "uvx", args: ["--with", "x"] } } }, "/repo"),
    ).toThrow(ConfigError);
    expect(() => parseHostConfig({ servers: {}, shell: true }, "/repo")).toThrow(ConfigError);
  });

  it("has no field for the listening address or port (security 1)", () => {
    for (const field of ["listen", "address", "host", "bind", "port"]) {
      expect(() => parseHostConfig({ servers: {}, [field]: "0.0.0.0" }, "/repo"), field).toThrow(ConfigError);
    }
  });

  it("refuses an unknown source and a version that is not a plain version string", () => {
    expect(() => parseHostConfig({ servers: { "render-mcp": { source: "pip" } } }, "/repo")).toThrow(ConfigError);
    for (const version of ["0.4.0; rm -rf /", "--from=x", "", "1.0 2", "a".repeat(65)]) {
      expect(() =>
        parseHostConfig({ servers: { "render-mcp": { source: "uvx", version } } }, "/repo"),
      ).toThrow(ConfigError);
    }
  });

  it("refuses a checkout folder that is empty or holds a NUL byte", () => {
    expect(() =>
      parseHostConfig({ servers: { "render-mcp": { source: "checkout", directory: "" } } }, "/repo"),
    ).toThrow(ConfigError);
    expect(() =>
      parseHostConfig({ servers: { "render-mcp": { source: "checkout", directory: "a\0b" } } }, "/repo"),
    ).toThrow(ConfigError);
  });

  it("refuses a document that is not an object with a servers object", () => {
    expect(() => parseHostConfig(null, "/repo")).toThrow(ConfigError);
    expect(() => parseHostConfig({ servers: [] }, "/repo")).toThrow(ConfigError);
  });
});

describe("checkoutConfig", () => {
  it("starts all six servers from their folders in one checkout", () => {
    const config = checkoutConfig("/repo");
    expect(Object.keys(config.servers).sort()).toEqual([...SERVER_IDS].sort());
    expect(config.servers["omr-mcp"]).toEqual({ kind: "checkout", directory: "/repo/omr-mcp" });
  });
});

describe("launchSpec", () => {
  const env = {
    PATH: "/usr/bin",
    HOME: "/home/singer",
    VIRTUAL_ENV: "/somewhere/.venv",
    HTTPS_PROXY: "http://proxy:3128",
    SECRET_TOKEN: "do-not-pass",
  };

  it("runs a local checkout with uv run, fixed arguments and no shell", () => {
    const spec = launchSpec("render-mcp", { kind: "checkout", directory: "/repo/render-mcp" }, { outputRoot: "/out", env });
    expect(spec.command).toBe("uv");
    expect(spec.args).toEqual(["run", "--frozen", "--directory", "/repo/render-mcp", "render-mcp"]);
    expect(spec.cwd).toBe("/repo/render-mcp");
  });

  it("runs a published package with uvx, pinned when a version is given", () => {
    expect(launchSpec("synth-mcp", { kind: "uvx", version: "0.4.0" }, { outputRoot: "/out", env })).toMatchObject({
      command: "uvx",
      args: ["synth-mcp==0.4.0"],
    });
    expect(launchSpec("synth-mcp", { kind: "uvx" }, { outputRoot: "/out", env }).args).toEqual(["synth-mcp"]);
  });

  it("gives each server its own output root and passes only a fixed set of variables", () => {
    const spec = launchSpec("pitch-mcp", { kind: "uvx" }, { outputRoot: "/out", env });
    expect(spec.env).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/singer",
      HTTPS_PROXY: "http://proxy:3128",
      SHEET_MUSIC_OUTPUT_ROOT: "/out/pitch-mcp",
    });
  });

  it("passes proxy settings to published packages only, never to checkout servers", () => {
    const proxies = {
      PATH: "/usr/bin",
      HTTP_PROXY: "http://proxy:3128",
      HTTPS_PROXY: "http://proxy:3128",
      NO_PROXY: "localhost",
      http_proxy: "http://proxy:3128",
      https_proxy: "http://proxy:3128",
      no_proxy: "localhost",
    };
    const published = launchSpec("synth-mcp", { kind: "uvx" }, { outputRoot: "/out", env: proxies });
    expect(published.env).toEqual({ ...proxies, SHEET_MUSIC_OUTPUT_ROOT: "/out/synth-mcp" });
    const checkout = launchSpec("synth-mcp", { kind: "checkout", directory: "/repo/synth-mcp" }, { outputRoot: "/out", env: proxies });
    expect(checkout.env).toEqual({ PATH: "/usr/bin", SHEET_MUSIC_OUTPUT_ROOT: "/out/synth-mcp" });
  });

  it("passes synth-mcp its soundfont setting, and no other server (phase 4: Practice)", () => {
    const withSoundfont = { PATH: "/usr/bin", SYNTH_SOUNDFONT_PATH: "/usr/share/sounds/sf2/TimGM6mb.sf2" };
    const synth = launchSpec("synth-mcp", { kind: "checkout", directory: "/repo/synth-mcp" }, { outputRoot: "/out", env: withSoundfont });
    expect(synth.env).toEqual({ ...withSoundfont, SHEET_MUSIC_OUTPUT_ROOT: "/out/synth-mcp" });
    for (const server of ["render-mcp", "pitch-mcp"] as const) {
      expect(launchSpec(server, { kind: "uvx" }, { outputRoot: "/out", env: withSoundfont }).env, server).not.toHaveProperty("SYNTH_SOUNDFONT_PATH");
    }
  });
});
