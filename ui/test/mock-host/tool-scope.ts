// A page can call only the tools of the server that serves it. The mock host enforces that, so a
// page calling a tool its own server lacks fails here as it would in a real host. The tool lists
// come from the kit's server inventory, which test/studio-contracts.test.ts ties to the Python
// sources.

import { SERVER_INVENTORY, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
// @ts-expect-error -- plain .mjs without type declarations
import { APPS } from "../../apps.config.mjs";
import { NoSuchTool, type ToolBackend } from "./tool-backends.ts";

/**
 * The tools every server that serves `app` lists: a page shipped on several servers must work on
 * each. Undefined for a page no server serves (the Studio calls several servers through its own host).
 */
export function toolsOfApp(app: string): ReadonlySet<string> | undefined {
  const entry = (APPS as Record<string, { targets: { server: string }[] } | undefined>)[app];
  if (!entry || entry.targets.length === 0) return undefined;
  const lists = entry.targets.map((target) => {
    const server = SERVER_INVENTORY[target.server as ServerId];
    if (!server) throw new Error(`apps.config.mjs lists unknown server ${target.server} for ${app}`);
    return new Set(server.tools.map((tool) => tool.name));
  });
  const [first, ...rest] = lists as [Set<string>, ...Set<string>[]];
  return new Set([...first].filter((name) => rest.every((other) => other.has(name))));
}

/** Answers only the tools of the page's own server; any other name is "no such tool". */
export function scopeToApp(backend: ToolBackend, app: string): ToolBackend {
  const allowed = toolsOfApp(app);
  if (!allowed) return backend;
  return {
    async callTool(call) {
      if (!allowed.has(call.name)) throw new NoSuchTool(call.name);
      return backend.callTool(call);
    },
  };
}
