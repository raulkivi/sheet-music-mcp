// Start command of the local Studio host: `npm run studio-host` from ui/ runs this file.
//
// Plain JavaScript on purpose: the host itself is TypeScript that Node runs directly, which needs
// Node 22.18 or later. An older Node cannot even load it, so this file checks the version first
// and says what to do, then loads the host's command line (src/cli.ts).

import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

/** The first Node release line that runs TypeScript files without a flag (22.18; 23.6 on the 23 line). */
export const MIN_NODE = "22.18.0";

/** Why `version` (such as process.versions.node) cannot run the host, or undefined when it can. */
export function nodeVersionProblem(version) {
  const [major = 0, minor = 0] = String(version).split(".").map((part) => Number.parseInt(part, 10) || 0);
  const ok = major >= 24 || (major === 23 && minor >= 6) || (major === 22 && minor >= 18);
  if (ok) return undefined;
  return `Node ${version} is too old for the Rehearsal Studio host. Install Node ${MIN_NODE} or later (Node 24 LTS works), then run npm ci and npm run build in ui/ again.`;
}

/** A clear message for a failure to load the host, or undefined for any other failure. */
export function importProblem(error) {
  if (error !== null && typeof error === "object" && error.code === "ERR_MODULE_NOT_FOUND") {
    return "The Studio host's packages are not installed. Run npm ci in ui/, then npm run build, and start again.";
  }
  return undefined;
}

async function start() {
  const tooOld = nodeVersionProblem(process.versions.node);
  if (tooOld !== undefined) {
    process.stderr.write(`${tooOld}\n`);
    return 2;
  }
  let cli;
  try {
    cli = await import("../src/cli.ts");
  } catch (error) {
    const explained = importProblem(error);
    if (explained === undefined) throw error;
    process.stderr.write(`${explained}\n`);
    return 2;
  }
  return cli.main(process.argv.slice(2));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  start().then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    },
  );
}
