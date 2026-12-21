// How the host starts each server. A config names, per server, only WHERE it comes from: a
// published package run with uvx, or a folder of a local checkout run with uv. The command and its
// arguments are fixed here; nothing in a config or a request can add a command, an argument or a
// shell. Each server runs from its own environment, which uv manages, so no venv is shared.

import { join, resolve } from "node:path";
import { SERVER_IDS, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { isKnownServer } from "./allowlist.ts";

export type LaunchSource = { kind: "uvx"; version?: string } | { kind: "checkout"; directory: string };

export interface HostConfig {
  servers: Partial<Record<ServerId, LaunchSource>>;
}

/** One process to start: no shell, the arguments as given. */
export interface LaunchSpec {
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string>;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

// A PEP 440 version string: digits, letters, dots and the few separators it allows.
const VERSION = /^[0-9][0-9A-Za-z.+!_-]{0,63}$/;

/**
 * Variables a server child inherits. uv needs a home, a path and, behind a proxy, the proxy and
 * certificate settings to fetch packages; nothing else is passed, so no unrelated secret leaks.
 * The proxy settings (PROXY_ENV) reach only servers started from published packages.
 */
export const INHERITED_ENV: readonly string[] = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SYSTEMROOT",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "UV_CACHE_DIR",
  "UV_PYTHON_INSTALL_DIR",
  "UV_TOOL_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

/**
 * Proxy settings. A server installed with uvx may need them to download itself; a checkout server
 * runs from its synced environment and gets none, so it has no route out through the proxy.
 */
export const PROXY_ENV: ReadonlySet<string> = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
]);

/**
 * Settings one server reads from its environment and the host passes to that server only: the
 * soundfont synth-mcp renders with (a file path the user sets when starting the host; never a
 * request). Without it synth-mcp cannot render practice audio.
 */
export const SERVER_ENV: Readonly<Partial<Record<ServerId, readonly string[]>>> = {
  "synth-mcp": ["SYNTH_SOUNDFONT_PATH"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new ConfigError(`${where}: unknown field "${key}".`);
  }
}

function parseSource(server: ServerId, raw: unknown, baseDir: string): LaunchSource {
  const where = `servers.${server}`;
  if (!isRecord(raw)) throw new ConfigError(`${where} must be an object.`);
  if (raw.source === "uvx") {
    onlyKeys(raw, ["source", "version"], where);
    if (raw.version === undefined) return { kind: "uvx" };
    if (typeof raw.version !== "string" || !VERSION.test(raw.version)) {
      throw new ConfigError(`${where}.version must be a plain version such as 0.4.0.`);
    }
    return { kind: "uvx", version: raw.version };
  }
  if (raw.source === "checkout") {
    onlyKeys(raw, ["source", "directory"], where);
    if (typeof raw.directory !== "string" || raw.directory === "" || raw.directory.includes("\0")) {
      throw new ConfigError(`${where}.directory must name the server's folder.`);
    }
    return { kind: "checkout", directory: resolve(baseDir, raw.directory) };
  }
  throw new ConfigError(`${where}.source must be "uvx" or "checkout".`);
}

/** Validates a parsed config document; checkout folders resolve against `baseDir`. */
export function parseHostConfig(raw: unknown, baseDir: string): HostConfig {
  if (!isRecord(raw)) throw new ConfigError("The config must be a JSON object.");
  onlyKeys(raw, ["servers"], "config");
  if (!isRecord(raw.servers)) throw new ConfigError('The config needs a "servers" object.');
  const servers: HostConfig["servers"] = {};
  for (const [name, source] of Object.entries(raw.servers)) {
    if (!isKnownServer(name)) {
      throw new ConfigError(`Unknown server "${name}". Known servers: ${SERVER_IDS.join(", ")}.`);
    }
    servers[name] = parseSource(name, source, baseDir);
  }
  return { servers };
}

/** All six servers from their folders in one checkout of this repository. */
export function checkoutConfig(repoRoot: string): HostConfig {
  return {
    servers: Object.fromEntries(
      SERVER_IDS.map((server) => [server, { kind: "checkout", directory: join(repoRoot, server) }]),
    ) as HostConfig["servers"],
  };
}

export interface LaunchOptions {
  /** The run's output folder; each server writes under its own subfolder. */
  outputRoot: string;
  /** The host's environment; only INHERITED_ENV is passed on. */
  env: Readonly<Record<string, string | undefined>>;
}

/** The fixed command for one server. The console script of every server is named like the server. */
export function launchSpec(server: ServerId, source: LaunchSource, options: LaunchOptions): LaunchSpec {
  const env: Record<string, string> = {};
  for (const name of [...INHERITED_ENV, ...(SERVER_ENV[server] ?? [])]) {
    if (source.kind === "checkout" && PROXY_ENV.has(name)) continue;
    const value = options.env[name];
    if (value !== undefined) env[name] = value;
  }
  env.SHEET_MUSIC_OUTPUT_ROOT = join(options.outputRoot, server);
  if (source.kind === "uvx") {
    return { command: "uvx", args: [source.version === undefined ? server : `${server}==${source.version}`], env };
  }
  return {
    command: "uv",
    args: ["run", "--frozen", "--directory", source.directory, server],
    cwd: source.directory,
    env,
  };
}
