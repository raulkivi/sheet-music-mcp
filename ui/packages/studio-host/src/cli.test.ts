import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import type { CapabilitySnapshot } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { STUDIO_WIRE } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import { formatSnapshot, main, parseCliArgs, UsageError } from "./cli.ts";
import { LIBRARY_LOCK } from "./libraryLock.ts";
import { OWNER_FILE, RUN_FOLDER_PREFIX } from "./runFolders.ts";

describe("parseCliArgs", () => {
  it("defaults to serving the page for the checkout that holds this package", () => {
    expect(parseCliArgs([], "/repo")).toEqual({
      kind: "checkout",
      repoRoot: "/repo",
      serverLogs: false,
      mode: "serve",
      port: 0,
      library: { kind: "default" },
    });
  });

  it("reads a config file, an output root, a port, the check mode and the server log switch", () => {
    expect(parseCliArgs(["--config", "host.json", "--output-root", "/tmp/out", "--server-logs", "--port", "4180"], "/repo")).toEqual({
      kind: "config",
      configFile: "host.json",
      outputRoot: "/tmp/out",
      serverLogs: true,
      mode: "serve",
      port: 4180,
      library: { kind: "default" },
    });
    expect(parseCliArgs(["--checkout", "/other", "--check"], "/repo")).toMatchObject({ kind: "checkout", repoRoot: "/other", mode: "check" });
  });

  it("has no option that changes the listening address (security 1)", () => {
    for (const option of ["--listen", "--host", "--address", "--bind", "--listen=0.0.0.0", "--public"]) {
      expect(() => parseCliArgs([option, "0.0.0.0"], "/repo"), option).toThrow(UsageError);
    }
  });

  it("refuses unknown options, missing values, bad ports and both sources at once", () => {
    expect(() => parseCliArgs(["--config"], "/repo")).toThrow(UsageError);
    expect(() => parseCliArgs(["--config", "a.json", "--checkout", "/r"], "/repo")).toThrow(UsageError);
    for (const port of ["-1", "65536", "80a", "1.5", ""]) {
      expect(() => parseCliArgs(["--port", port], "/repo"), port).toThrow(UsageError);
    }
  });

  it("moves the library with --library and turns it off with --no-library, not both", () => {
    expect(parseCliArgs(["--library", "/scores"], "/repo")).toMatchObject({ library: { kind: "folder", folder: "/scores" } });
    expect(parseCliArgs(["--no-library"], "/repo")).toMatchObject({ library: { kind: "off" } });
    expect(() => parseCliArgs(["--library"], "/repo")).toThrow(UsageError);
    expect(() => parseCliArgs(["--library", "/scores", "--no-library"], "/repo")).toThrow(/not both/);
    expect(() => parseCliArgs(["--no-library", "--library", "/scores"], "/repo")).toThrow(/not both/);
  });

  it("recognizes help", () => {
    expect(parseCliArgs(["--help"], "/repo")).toEqual({ kind: "help" });
  });
});

describe("formatSnapshot", () => {
  it("prints one row per server with availability, health and tool count", () => {
    const servers = Object.fromEntries(
      SERVER_IDS.map((server) => [server, { server, availability: "not_configured", tools: [] }]),
    ) as unknown as CapabilitySnapshot["servers"];
    const snapshot: CapabilitySnapshot = {
      servers: {
        ...servers,
        "render-mcp": { server: "render-mcp", availability: "reachable", readiness: "ready", tools: ["a", "b"] },
        "pitch-mcp": { server: "pitch-mcp", availability: "unreachable", tools: [] },
      },
      assistant: "not_configured",
      observedAt: "2026-12-21T10:00:00.000Z",
    };
    const text = formatSnapshot(snapshot);
    const lines = text.trimEnd().split("\n");
    expect(lines[0]).toMatch(/^Server\s+Availability\s+Health\s+Tools$/);
    expect(lines).toHaveLength(1 + SERVER_IDS.length + 1);
    expect(text).toMatch(/render-mcp\s+reachable\s+ready\s+2/);
    expect(text).toMatch(/pitch-mcp\s+unreachable\s+-\s+0/);
    expect(text).toMatch(/omr-mcp\s+not configured\s+-\s+0/);
    expect(lines.at(-1)).toBe("Assistant: not configured (no assistant in this release)");
  });
});

describe("main, serving the page", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  function folder(prefix: string): string {
    const made = mkdtempSync(join(tmpdir(), prefix));
    folders.push(made);
    return made;
  }

  function get(url: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      httpRequest(url, (response) => {
        let body = "";
        response.on("data", (chunk: Buffer) => (body += chunk.toString()));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      })
        .on("error", reject)
        .end();
    });
  }

  it("removes leftover run folders, serves the page until Ctrl+C and never prints the token", async () => {
    const temp = folder("studio-host-cli-tmp-");
    const stale = join(temp, `${RUN_FOLDER_PREFIX}old`);
    mkdirSync(stale);
    writeFileSync(join(stale, OWNER_FILE), "999999999");
    const old = new Date(Date.now() - 3 * 3_600_000);
    utimesSync(stale, old, old);
    const pageFile = join(folder("studio-host-cli-page-"), "rehearsal-studio.html");
    writeFileSync(pageFile, "<!doctype html><html><head><script>1</script></head><body></body></html>");
    const emptyCheckout = folder("studio-host-cli-checkout-");

    const signals = new EventEmitter();
    const stdout = new PassThrough();
    let printed = "";
    stdout.on("data", (chunk: Buffer) => (printed += chunk.toString()));
    const exit = main(["--checkout", emptyCheckout], { signals, stdout, stderr: new PassThrough(), pageFile, tempDir: temp });

    while (!/http:\/\/127\.0\.0\.1:\d+\//.test(printed)) await new Promise((resolve) => setTimeout(resolve, 10));
    const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(printed)![0];
    expect(existsSync(stale)).toBe(false);
    const runs = readdirSync(temp).filter((name) => name.startsWith(RUN_FOLDER_PREFIX));
    expect(runs).toHaveLength(1);
    // The host's reference store (uploads, copied artifacts) lives inside the run folder.
    expect(readdirSync(join(temp, runs[0]!))).toContain("references");

    const page = await get(url);
    expect(page.status).toBe(200);
    const token = new RegExp(`name="${STUDIO_WIRE.sessionMeta}" content="([^"]+)"`).exec(page.body)![1]!;
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(printed).not.toContain(token);

    signals.emit("SIGINT");
    expect(await exit).toBe(130);
    expect(readdirSync(temp).filter((name) => name.startsWith(RUN_FOLDER_PREFIX))).toEqual([]);
    await expect(get(url)).rejects.toThrow();
    expect(printed).not.toContain(token);
  });

  it("keeps references in its own run folder, removed at the stop, even when --output-root names the servers' folder", async () => {
    const temp = folder("studio-host-cli-tmp-");
    const outputRoot = folder("studio-host-cli-out-");
    const pageFile = join(folder("studio-host-cli-page-"), "rehearsal-studio.html");
    writeFileSync(pageFile, "<!doctype html><html><head></head><body></body></html>");
    const signals = new EventEmitter();
    const stdout = new PassThrough();
    let printed = "";
    stdout.on("data", (chunk: Buffer) => (printed += chunk.toString()));
    const exit = main(["--checkout", folder("studio-host-cli-checkout-"), "--output-root", outputRoot], { signals, stdout, stderr: new PassThrough(), pageFile, tempDir: temp });
    while (!/http:\/\/127\.0\.0\.1:\d+\//.test(printed)) await new Promise((resolve) => setTimeout(resolve, 10));
    const runs = readdirSync(temp).filter((name) => name.startsWith(RUN_FOLDER_PREFIX));
    expect(runs).toHaveLength(1);
    expect(readdirSync(join(temp, runs[0]!))).toContain("references");
    expect(readdirSync(outputRoot)).not.toContain("references");
    signals.emit("SIGINT");
    expect(await exit).toBe(130);
    expect(readdirSync(temp).filter((name) => name.startsWith(RUN_FOLDER_PREFIX))).toEqual([]);
    expect(existsSync(outputRoot)).toBe(true);
  });

  it("keeps its library in the folder --library names, prints it to the console only and never removes it", async () => {
    const temp = folder("studio-host-cli-tmp-");
    const library = join(folder("studio-host-cli-library-"), "kept");
    const pageFile = join(folder("studio-host-cli-page-"), "rehearsal-studio.html");
    writeFileSync(pageFile, "<!doctype html><html><head></head><body></body></html>");
    const signals = new EventEmitter();
    const stdout = new PassThrough();
    let printed = "";
    stdout.on("data", (chunk: Buffer) => (printed += chunk.toString()));
    const defaultFolder = join(folder("studio-host-cli-default-"), "unused");
    const exit = main(["--checkout", folder("studio-host-cli-checkout-"), "--library", library], {
      signals,
      stdout,
      stderr: new PassThrough(),
      pageFile,
      tempDir: temp,
      libraryFolder: defaultFolder,
    });
    while (!/http:\/\/127\.0\.0\.1:\d+\//.test(printed)) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(printed).toContain(`Library: ${library}`);
    expect(statSync(library).isDirectory()).toBe(true);
    if (process.platform !== "win32") expect(statSync(library).mode & 0o777).toBe(0o700);
    expect(existsSync(defaultFolder)).toBe(false);
    const page = await get(/http:\/\/127\.0\.0\.1:\d+\//.exec(printed)![0]);
    expect(page.body).not.toContain(library);
    signals.emit("SIGINT");
    expect(await exit).toBe(130);
    expect(statSync(library).isDirectory()).toBe(true);
  });

  it("uses the per-user folder by default, keeps nothing with --no-library, and refuses an unsafe --library", async () => {
    const pageFile = join(folder("studio-host-cli-page-"), "rehearsal-studio.html");
    writeFileSync(pageFile, "<!doctype html><html><head></head><body></body></html>");
    const run = async (argv: string[], libraryFolder: string) => {
      const signals = new EventEmitter();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      let printed = "";
      let noted = "";
      stdout.on("data", (chunk: Buffer) => (printed += chunk.toString()));
      stderr.on("data", (chunk: Buffer) => (noted += chunk.toString()));
      const exit = main(["--checkout", folder("studio-host-cli-checkout-"), ...argv], {
        signals,
        stdout,
        stderr,
        pageFile,
        tempDir: folder("studio-host-cli-tmp-"),
        libraryFolder,
      });
      const settled = await Promise.race([exit, (async () => {
        while (!/http:\/\/127\.0\.0\.1:\d+\//.test(printed)) await new Promise((resolve) => setTimeout(resolve, 10));
        return undefined;
      })()]);
      if (settled === undefined) {
        signals.emit("SIGINT");
        await exit;
      }
      return { code: settled, printed, noted };
    };
    const perUser = join(folder("studio-host-cli-default-"), "sheet-music-studio", "library");
    const byDefault = await run([], perUser);
    expect(byDefault.printed).toContain(`Library: ${perUser}`);
    expect(existsSync(perUser)).toBe(true);

    const off = join(folder("studio-host-cli-default-"), "library");
    const none = await run(["--no-library"], off);
    expect(none.printed).toContain("Library: off");
    expect(existsSync(off)).toBe(false);

    if (process.platform !== "win32") {
      const target = folder("studio-host-cli-target-");
      const link = join(folder("studio-host-cli-link-"), "library");
      symlinkSync(target, link);
      const refused = await run(["--library", link], off);
      expect(refused.code).toBe(2);
      expect(refused.noted).toMatch(/library/i);
      expect(refused.printed).not.toMatch(/http:\/\//);

      // A lock path that is a link is not the folder's fault: the run goes on without a library.
      const linked = join(folder("studio-host-cli-locklink-"), "library");
      mkdirSync(linked, { mode: 0o700 });
      symlinkSync(join(target, "elsewhere"), join(linked, LIBRARY_LOCK));
      const unlocked = await run(["--library", linked], off);
      expect(unlocked.code).toBeUndefined();
      expect(unlocked.printed).toContain("Library: off");
      expect(unlocked.noted).toMatch(/lock file is a link/);
      expect(existsSync(join(target, "elsewhere"))).toBe(false);
    }
  });

  it("runs a second Studio over a library another Studio holds without the library, and says so plainly", async () => {
    const pageFile = join(folder("studio-host-cli-page-"), "rehearsal-studio.html");
    writeFileSync(pageFile, "<!doctype html><html><head></head><body></body></html>");
    const start = (argv: string[], libraryFolder: string) => {
      const signals = new EventEmitter();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const out = { printed: "", noted: "" };
      stdout.on("data", (chunk: Buffer) => (out.printed += chunk.toString()));
      stderr.on("data", (chunk: Buffer) => (out.noted += chunk.toString()));
      const exit = main(["--checkout", folder("studio-host-cli-checkout-"), ...argv], {
        signals,
        stdout,
        stderr,
        pageFile,
        tempDir: folder("studio-host-cli-tmp-"),
        libraryFolder,
      });
      const listening = (async () => {
        while (!/http:\/\/127\.0\.0\.1:\d+\//.test(out.printed)) await new Promise((resolve) => setTimeout(resolve, 10));
      })();
      return { out, exit, listening, stop: async () => (signals.emit("SIGINT"), exit) };
    };
    const IN_USE = "Library: in use by another Studio on this computer; scores are not kept after this run.";
    const library = join(folder("studio-host-cli-library-"), "kept");
    const unused = join(folder("studio-host-cli-default-"), "unused");

    // The default folder and a folder --library names are locked the same way.
    for (const [first, second] of [
      [["--library", library], ["--library", library]],
      [[], []],
    ] as const) {
      const one = start([...first], library);
      await one.listening;
      expect(one.out.printed).toContain(`Library: ${library}`);
      const lock = readFileSync(join(library, LIBRARY_LOCK), "utf8");
      const two = start([...second], second.length === 0 ? library : unused);
      await Promise.race([two.listening, two.exit]);
      expect(two.out.printed).toContain(IN_USE);
      expect(two.out.printed).toMatch(/http:\/\/127\.0\.0\.1:\d+\//);
      expect(two.out.printed).not.toContain(library);
      // Not an error: nothing about the library on the error stream.
      expect(two.out.noted).not.toMatch(/librar/i);
      expect(await two.stop()).toBe(130);
      // The second Studio's stop left the first one's lock alone.
      expect(readFileSync(join(library, LIBRARY_LOCK), "utf8")).toBe(lock);
      expect(await one.stop()).toBe(130);
      expect(existsSync(join(library, LIBRARY_LOCK))).toBe(false);
    }
    expect(existsSync(unused)).toBe(false);
  });

  it("takes no library lock in a --check run", async () => {
    const library = join(folder("studio-host-cli-library-"), "kept");
    const code = await main(["--checkout", folder("studio-host-cli-checkout-"), "--check", "--library", library], {
      signals: new EventEmitter(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      pageFile: join(folder("studio-host-cli-none-"), "missing.html"),
      tempDir: folder("studio-host-cli-tmp-"),
      libraryFolder: join(folder("studio-host-cli-default-"), "library"),
    });
    expect(code).toBe(0);
    expect(existsSync(library)).toBe(false);
  });

  it("stops before listening when uv is missing, and says how to fix it", async () => {
    const checkout = folder("studio-host-cli-checkout-");
    mkdirSync(join(checkout, "render-mcp"));
    writeFileSync(join(checkout, "render-mcp", "pyproject.toml"), "");
    const pageFile = join(folder("studio-host-cli-page-"), "rehearsal-studio.html");
    writeFileSync(pageFile, "<!doctype html><html><head></head><body></body></html>");
    const temp = folder("studio-host-cli-tmp-");
    const stderr = new PassThrough();
    let text = "";
    stderr.on("data", (chunk: Buffer) => (text += chunk.toString()));
    const stdout = new PassThrough();
    let printed = "";
    stdout.on("data", (chunk: Buffer) => (printed += chunk.toString()));
    const code = await main(["--checkout", checkout], {
      signals: new EventEmitter(),
      stdout,
      stderr,
      pageFile,
      tempDir: temp,
      preflight: { env: { PATH: "/nowhere" }, fileExists: existsSync, isExecutable: () => false, isFile: () => false, platform: "linux" },
    });
    expect(code).toBe(2);
    expect(text).toMatch(/uv was not found on PATH/);
    expect(text).toMatch(/render-mcp has no environment yet/);
    expect(printed).not.toMatch(/http:\/\//);
    expect(readdirSync(temp)).toEqual([]);
  });

  it("explains how to build the page when it is missing", async () => {
    const stderr = new PassThrough();
    let text = "";
    stderr.on("data", (chunk: Buffer) => (text += chunk.toString()));
    const code = await main(["--checkout", folder("studio-host-cli-checkout-")], {
      signals: new EventEmitter(),
      stdout: new PassThrough(),
      stderr,
      pageFile: join(folder("studio-host-cli-none-"), "missing.html"),
      tempDir: folder("studio-host-cli-tmp-"),
    });
    expect(code).toBe(2);
    expect(text).toContain("npm run build");
  });
});
