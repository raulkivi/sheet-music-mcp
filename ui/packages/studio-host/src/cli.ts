// Checkout script for phase 1: starts the configured servers, prints what discovery found, and
// stops every server again. Run from ui/: npm run studio-host -- [options]
// Phase 2 replaces the one-shot run with the loopback page server.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { CapabilitySnapshot } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { createStudioHost } from "./host.ts";
import { checkoutConfig, ConfigError, parseHostConfig, type HostConfig } from "./launchConfig.ts";
import { stopOnSignals } from "./shutdown.ts";

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export type CliArgs =
  | { kind: "help" }
  | { kind: "checkout"; repoRoot: string; outputRoot?: string; serverLogs: boolean }
  | { kind: "config"; configFile: string; outputRoot?: string; serverLogs: boolean };

export const USAGE = `Usage: npm run studio-host -- [--checkout DIR | --config FILE] [--output-root DIR] [--server-logs]

Starts the six sheet-music servers, prints whether each is reachable and healthy, then stops them.

  --checkout DIR     run every server from its folder in this checkout (default: this repository)
  --config FILE      JSON file naming, per server, {"source": "uvx", "version": "..."} or
                     {"source": "checkout", "directory": "..."}
  --output-root DIR  where the servers write files (default: a new temporary folder, removed after)
  --server-logs      show the servers' own log output
`;

/** Parses the command line; `defaultRepoRoot` is the checkout that holds this script. */
export function parseCliArgs(argv: readonly string[], defaultRepoRoot: string): CliArgs {
  let checkout: string | undefined;
  let configFile: string | undefined;
  let outputRoot: string | undefined;
  let serverLogs = false;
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
      case "--server-logs":
        serverLogs = true;
        break;
      default:
        throw new UsageError(`Unknown option ${option}.`);
    }
  }
  if (checkout !== undefined && configFile !== undefined) {
    throw new UsageError("Use either --checkout or --config, not both.");
  }
  const common = { ...(outputRoot === undefined ? {} : { outputRoot }), serverLogs };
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

export async function main(argv: readonly string[]): Promise<number> {
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  let args: CliArgs;
  let config: HostConfig;
  try {
    args = parseCliArgs(argv, repoRoot);
    if (args.kind === "help") {
      process.stdout.write(USAGE);
      return 0;
    }
    config = loadConfig(args);
  } catch (error) {
    if (error instanceof UsageError || error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    throw error;
  }

  const temporary = args.outputRoot === undefined ? mkdtempSync(resolve(tmpdir(), "sheet-music-studio-")) : undefined;
  const outputRoot = args.outputRoot === undefined ? temporary! : resolve(args.outputRoot);
  const cleanup = () => {
    if (temporary !== undefined) rmSync(temporary, { recursive: true, force: true });
  };
  const host = createStudioHost({
    config,
    outputRoot,
    connectorOptions: args.serverLogs ? { serverLogs: process.stderr } : {},
  });
  let interrupted = false;
  const removeHandlers = stopOnSignals(
    process,
    async () => {
      interrupted = true;
      process.stdout.write("\nStopping the servers...\n");
      await host.stop();
      cleanup();
    },
    (code) => process.exit(code),
  );
  try {
    const configured = Object.keys(config.servers).length;
    process.stdout.write(
      `Starting ${configured} server${configured === 1 ? "" : "s"}. A first start can take minutes while uv installs them. Press Ctrl+C to stop.\n`,
    );
    const snapshot = await host.discover();
    // After Ctrl+C the signal handler stops the servers and exits; the half-done table is noise.
    if (interrupted) return new Promise<number>(() => {});
    process.stdout.write(`\n${formatSnapshot(snapshot)}`);
  } finally {
    await host.stop();
    removeHandlers();
    cleanup();
  }
  process.stdout.write("Stopped all servers.\n");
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
