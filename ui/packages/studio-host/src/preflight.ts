// Checks before the Studio host starts, so a missing prerequisite reads as one clear line on the
// console instead of six unreachable servers in the page. Problems stop the start; notes are
// printed and the host starts anyway. The messages go to the console of the person who started
// the host, never to the page. Node's own version is checked earlier, by the plain JavaScript
// launcher (bin/studio-host.mjs), because an older Node cannot load this TypeScript file at all.

import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import type { HostConfig } from "./launchConfig.ts";

export interface PreflightDeps {
  env: Readonly<Record<string, string | undefined>>;
  fileExists: (path: string) => boolean;
  isExecutable: (path: string) => boolean;
  isFile: (path: string) => boolean;
  platform: NodeJS.Platform;
}

export interface Preflight {
  /** Each stops the start. */
  problems: string[];
  /** Each is printed; the host starts anyway. */
  notes: string[];
}

export function defaultPreflightDeps(): PreflightDeps {
  return {
    env: process.env,
    fileExists: existsSync,
    isExecutable: (path) => {
      try {
        accessSync(path, constants.X_OK);
        return statSync(path).isFile();
      } catch {
        return false;
      }
    },
    isFile: (path) => {
      try {
        return statSync(path).isFile();
      } catch {
        return false;
      }
    },
    platform: process.platform,
  };
}

const INSTALL_UV = "Install uv (https://docs.astral.sh/uv/getting-started/installation/), open a new terminal and start again.";

/** The first executable named `name` in the PATH folders, or undefined. */
export function findOnPath(name: string, deps: Pick<PreflightDeps, "env" | "isExecutable" | "platform">): string | undefined {
  const windows = deps.platform === "win32";
  const path = deps.env.PATH ?? (windows ? deps.env.Path : undefined) ?? "";
  const names = windows ? [`${name}.exe`, `${name}.cmd`] : [name];
  for (const folder of path.split(windows ? ";" : delimiter)) {
    if (folder === "") continue;
    for (const candidate of names) {
      const full = join(folder, candidate);
      if (deps.isExecutable(full)) return full;
    }
  }
  return undefined;
}

/** What the host's start needs that this computer lacks, for the servers `config` names. */
export function preflight(config: HostConfig, deps: PreflightDeps): Preflight {
  const problems: string[] = [];
  const notes: string[] = [];
  const commands = new Set<"uv" | "uvx">();
  const startable = new Set<ServerId>();

  for (const [server, source] of Object.entries(config.servers) as Array<[ServerId, NonNullable<HostConfig["servers"][ServerId]>]>) {
    if (source.kind === "uvx") {
      commands.add("uvx");
      startable.add(server);
      continue;
    }
    if (!deps.fileExists(join(source.directory, "pyproject.toml"))) {
      notes.push(`${server}: no server in ${source.directory}; the Studio shows it as not configured.`);
      continue;
    }
    commands.add("uv");
    startable.add(server);
    if (!deps.fileExists(join(source.directory, ".venv"))) {
      notes.push(
        `${server} has no environment yet: its first start installs it, which can take minutes. To prepare it: uv sync --frozen in ${source.directory}`,
      );
    }
  }

  for (const command of commands) {
    if (findOnPath(command, deps) === undefined) problems.push(`${command} was not found on PATH, and the servers start with it. ${INSTALL_UV}`);
  }

  if (startable.has("synth-mcp")) {
    const soundfont = deps.env.SYNTH_SOUNDFONT_PATH;
    const why =
      soundfont === undefined || soundfont === "" ? "SYNTH_SOUNDFONT_PATH is not set" : deps.isFile(expandHome(soundfont, deps)) ? undefined : "SYNTH_SOUNDFONT_PATH names no file";
    if (why !== undefined) {
      notes.push(
        `Practice is unavailable: ${why}. Set it to an SF2 soundfont file (for example TimGM6mb.sf2) and start the Studio again; everything else works without it.`,
      );
    }
  }
  return { problems, notes };
}

/** A leading ``~`` replaced by the home folder, as synth-mcp reads SYNTH_SOUNDFONT_PATH. */
function expandHome(path: string, deps: PreflightDeps): string {
  // Python's expanduser reads USERPROFILE on Windows and HOME elsewhere.
  const home = deps.platform === "win32" ? deps.env.USERPROFILE : deps.env.HOME;
  if (home === undefined || home === "" || !(path === "~" || path.startsWith("~/") || path.startsWith("~\\"))) return path;
  return home + path.slice(1);
}
