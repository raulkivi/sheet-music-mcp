// Checkout script for the local Studio host. Run from ui/: npm run studio-host -- [options]
// By default it serves the Studio page on the loopback interface until Ctrl+C; with --check it
// starts the servers, prints what discovery found and stops them (phase 1's one-shot run).

import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { CapabilitySnapshot } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { createStudioHost } from "./host.ts";
import type { LibraryUnavailableReason } from "@sheet-music-mcp/ui-kit/studio/StudioLibrary";
import { ScoreLibrary } from "./library.ts";
import { defaultLibraryFolder } from "./libraryLocation.ts";
import { startStudioServer } from "./http/server.ts";
import { checkoutConfig, ConfigError, parseHostConfig, type HostConfig } from "./launchConfig.ts";
import { ReferenceStore } from "./referenceStore.ts";
import { defaultPreflightDeps, preflight, type PreflightDeps } from "./preflight.ts";
import { createRunFolder, removeStaleRunFolders } from "./runFolders.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "./uploads.ts";
import { stopOnSignals, type SignalSource } from "./shutdown.ts";

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

interface RunOptions {
  outputRoot?: string;
  serverLogs: boolean;
  mode: "serve" | "check";
  /** 0 picks a free port. The address is always loopback and cannot be changed. */
  port: number;
  /** Where scores are kept between runs: the per-user folder, another folder, or nowhere. */
  library: LibraryChoice;
}

export type LibraryChoice = { kind: "default" } | { kind: "folder"; folder: string } | { kind: "off" };

export type CliArgs =
  | { kind: "help" }
  | ({ kind: "checkout"; repoRoot: string } & RunOptions)
  | ({ kind: "config"; configFile: string } & RunOptions);

export const USAGE = `Usage: npm run studio-host -- [--checkout DIR | --config FILE] [--port N] [--check] [--output-root DIR]
                            [--library DIR | --no-library] [--server-logs]

Serves the Rehearsal Studio on this computer (http://127.0.0.1 only) and starts the six
sheet-music servers it needs. Press Ctrl+C to stop the page and every server.

  --checkout DIR     run every server from its folder in this checkout (default: this repository)
  --config FILE      JSON file naming, per server, {"source": "uvx", "version": "..."} or
                     {"source": "checkout", "directory": "..."}
  --port N           the port on 127.0.0.1 (default: a free port)
  --check            print whether each server is reachable and healthy, then stop
  --output-root DIR  where the servers write files (default: this run's temporary folder, removed after)
  --library DIR      keep scores between runs in DIR (default: sheet-music-studio/library in this
                     user's application data folder)
  --no-library       keep no scores after the run stops
  --server-logs      show the servers' own log output
`;

function parsePort(text: string): number {
  if (!/^[0-9]{1,5}$/.test(text) || Number(text) > 65_535) throw new UsageError("--port needs a number from 0 to 65535.");
  return Number(text);
}

/** Parses the command line; `defaultRepoRoot` is the checkout that holds this script. */
export function parseCliArgs(argv: readonly string[], defaultRepoRoot: string): CliArgs {
  let checkout: string | undefined;
  let configFile: string | undefined;
  let outputRoot: string | undefined;
  let serverLogs = false;
  let mode: RunOptions["mode"] = "serve";
  let port = 0;
  let libraryFolder: string | undefined;
  let noLibrary = false;
  const value = (index: number, option: string): string => {
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) throw new UsageError(`${option} needs a value.`);
    return next;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    switch (option) {
      case "--help":
      case "-h":
        return { kind: "help" };
      case "--checkout":
        checkout = value(index, option);
        index += 1;
        break;
      case "--config":
        configFile = value(index, option);
        index += 1;
        break;
      case "--output-root":
        outputRoot = value(index, option);
        index += 1;
        break;
      case "--port":
        port = parsePort(value(index, option));
        index += 1;
        break;
      case "--library":
        libraryFolder = value(index, option);
        index += 1;
        break;
      case "--no-library":
        noLibrary = true;
        break;
      case "--check":
        mode = "check";
        break;
      case "--server-logs":
        serverLogs = true;
        break;
      default:
        // There is deliberately no option for the listening address (loopback only).
        throw new UsageError(`Unknown option ${option}.`);
    }
  }
  if (checkout !== undefined && configFile !== undefined) {
    throw new UsageError("Use either --checkout or --config, not both.");
  }
  if (libraryFolder !== undefined && noLibrary) throw new UsageError("Use either --library or --no-library, not both.");
  const library: LibraryChoice = noLibrary ? { kind: "off" } : libraryFolder === undefined ? { kind: "default" } : { kind: "folder", folder: libraryFolder };
  const common: RunOptions = { ...(outputRoot === undefined ? {} : { outputRoot }), serverLogs, mode, port, library };
  if (configFile !== undefined) return { kind: "config", configFile, ...common };
  return { kind: "checkout", repoRoot: checkout ?? defaultRepoRoot, ...common };
}

const AVAILABILITY_LABEL: Readonly<Record<string, string>> = {
  reachable: "reachable",
  unreachable: "unreachable",
  not_configured: "not configured",
};

/** One row per server, then the assistant line. */
export function formatSnapshot(snapshot: CapabilitySnapshot): string {
  const rows = [["Server", "Availability", "Health", "Tools"]];
  for (const server of SERVER_IDS) {
    const status = snapshot.servers[server];
    rows.push([
      server,
      AVAILABILITY_LABEL[status.availability] ?? status.availability,
      status.readiness?.replace("_", " ") ?? "-",
      String(status.tools.length),
    ]);
  }
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  const lines = rows.map((row) => row.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]! + 2))).join(""));
  const assistant = snapshot.assistant === "not_configured" ? "not configured (no assistant in this release)" : snapshot.assistant;
  return `${lines.join("\n")}\nAssistant: ${assistant}\n`;
}

function loadConfig(args: Exclude<CliArgs, { kind: "help" }>): HostConfig {
  if (args.kind === "checkout") return checkoutConfig(resolve(args.repoRoot));
  const file = resolve(args.configFile);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new ConfigError(`Cannot read the config file: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseHostConfig(raw, dirname(file));
}

export interface MainDeps {
  signals: SignalSource;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  /** The built Studio page. */
  pageFile: string;
  /** Where run folders are created and leftovers looked for. */
  tempDir: string;
  /** What the prerequisite checks look at; this computer when omitted. */
  preflight?: PreflightDeps;
  /** The library folder when the launch names none; without it the default keeps nothing. */
  libraryFolder?: string;
}

const UI_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export function defaultDeps(): MainDeps {
  return {
    signals: process,
    stdout: process.stdout,
    stderr: process.stderr,
    pageFile: resolve(UI_ROOT, "dist", "rehearsal-studio.html"),
    tempDir: tmpdir(),
    libraryFolder: defaultLibraryFolder(process.platform, process.env, homedir()),
  };
}

/** The console line of a run whose library another Studio holds: not an error, the run goes on. */
export const LIBRARY_IN_USE_LINE = "Library: in use by another Studio on this computer; scores are not kept after this run.";
const LIBRARY_OFF_LINE = "Library: off (scores are not kept after this run)";

/** The run's library, or why the launch's library is not used (the page is told the reason). */
interface RunLibrary {
  library?: ScoreLibrary;
  unavailable?: LibraryUnavailableReason;
}

/**
 * Opens the run's library: no library when the launch keeps nothing or another Studio holds the
 * folder (both runs go on), `false` when a folder the launch named cannot be used (the start
 * stops). The folder is printed on the console only.
 */
function openLibrary(choice: LibraryChoice, deps: MainDeps): RunLibrary | false {
  const folder = choice.kind === "folder" ? resolve(choice.folder) : choice.kind === "default" ? deps.libraryFolder : undefined;
  if (folder === undefined) {
    deps.stdout.write(`${LIBRARY_OFF_LINE}\n`);
    return {};
  }
  const opened = ScoreLibrary.open(folder, { maxItemBytes: DEFAULT_MAX_UPLOAD_BYTES });
  for (const note of opened.notes) deps.stderr.write(`${note}\n`);
  if (opened.unavailable === "in_use") {
    deps.stdout.write(`${LIBRARY_IN_USE_LINE}\n`);
    return { unavailable: "in_use" };
  }
  if (opened.library === undefined) {
    // A lock path that is not a plain file is not the folder's fault: the run goes on (note above).
    if (choice.kind === "folder" && opened.unavailable === undefined) {
      deps.stderr.write(`The library folder ${folder} cannot be used. Name another folder with --library, or use --no-library.\n`);
      return false;
    }
    deps.stdout.write(`${LIBRARY_OFF_LINE}\n`);
    return {};
  }
  deps.stdout.write(`Library: ${folder}\n`);
  return { library: opened.library };
}

/** Runs the script; resolves with the exit status (130 or 143 after Ctrl+C or SIGTERM). */
export async function main(argv: readonly string[], deps: MainDeps = defaultDeps()): Promise<number> {
  const repoRoot = resolve(UI_ROOT, "..");
  let args: CliArgs;
  let config: HostConfig;
  try {
    args = parseCliArgs(argv, repoRoot);
    if (args.kind === "help") {
      deps.stdout.write(USAGE);
      return 0;
    }
    config = loadConfig(args);
  } catch (error) {
    if (error instanceof UsageError || error instanceof ConfigError) {
      deps.stderr.write(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    throw error;
  }
  let page: string | undefined;
  if (args.mode === "serve") {
    if (!existsSync(deps.pageFile)) {
      deps.stderr.write("The Studio page is not built yet. Run this from ui/ first: npm run build -- rehearsal-studio\n");
      return 2;
    }
    page = readFileSync(deps.pageFile, "utf8");
  }
  // Prerequisites: a problem stops the start before anything listens or starts; a note is printed.
  const checked = preflight(config, deps.preflight ?? defaultPreflightDeps());
  for (const line of [...checked.problems, ...checked.notes]) deps.stderr.write(`${line}\n`);
  if (checked.problems.length > 0) return 2;

  // The library keeps scores between runs; its lock is released when the host stops. The --check
  // run keeps nothing and takes no lock.
  const kept = args.mode === "serve" ? openLibrary(args.library, deps) : {};
  if (kept === false) return 2;

  // Runs killed hard leave their run folders behind; remove those of earlier runs.
  removeStaleRunFolders({ parent: deps.tempDir });
  // This run's own folder: the reference store (uploads, copied artifacts) and, unless
  // --output-root names another folder, the servers' output. Removed when the run stops.
  const runFolder = createRunFolder(deps.tempDir);
  const outputRoot = args.outputRoot === undefined ? runFolder : resolve(args.outputRoot);
  const cleanup = () => rmSync(runFolder, { recursive: true, force: true });
  const host = createStudioHost({
    config,
    outputRoot,
    store: ReferenceStore.create(runFolder),
    ...(kept.library === undefined ? {} : { library: kept.library }),
    ...(kept.unavailable === undefined ? {} : { libraryUnavailable: kept.unavailable }),
    connectorOptions: args.serverLogs ? { serverLogs: deps.stderr } : {},
  });

  if (page !== undefined) {
    let server: Awaited<ReturnType<typeof startStudioServer>>;
    try {
      server = await startStudioServer({ host, page, port: args.port, log: (line) => deps.stderr.write(`${line}\n`) });
    } catch (error) {
      await host.stop();
      cleanup();
      deps.stderr.write(`The Studio host could not listen: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
    deps.stdout.write(
      `Rehearsal Studio: ${server.url}\nOpen this address in a browser on this computer. Servers start when the page first asks for them; a first start can take minutes while uv installs them.\nPress Ctrl+C to stop the Studio and every server.\n`,
    );
    return new Promise<number>((done) => {
      const remove = stopOnSignals(
        deps.signals,
        async () => {
          deps.stdout.write("\nStopping the Studio and the servers...\n");
          await server.close();
          await host.stop();
          cleanup();
          remove();
          deps.stdout.write("Stopped all servers.\n");
        },
        done,
      );
    });
  }

  let interrupted = false;
  const removeHandlers = stopOnSignals(
    deps.signals,
    async () => {
      interrupted = true;
      deps.stdout.write("\nStopping the servers...\n");
      await host.stop();
      cleanup();
    },
    (code) => process.exit(code),
  );
  try {
    const configured = Object.keys(config.servers).length;
    deps.stdout.write(
      `Starting ${configured} server${configured === 1 ? "" : "s"}. A first start can take minutes while uv installs them. Press Ctrl+C to stop.\n`,
    );
    const snapshot = await host.discover();
    // After Ctrl+C the signal handler stops the servers and exits; the half-done table is noise.
    if (interrupted) return new Promise<number>(() => {});
    deps.stdout.write(`\n${formatSnapshot(snapshot)}`);
  } finally {
    await host.stop();
    removeHandlers();
    cleanup();
  }
  deps.stdout.write("Stopped all servers.\n");
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    },
  );
}
