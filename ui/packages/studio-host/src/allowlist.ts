// Which servers the host knows and which of their tools it will call. Nothing outside these lists
// is started or called, whatever a request names.
//
// Phase 1 calls health_check only (discovery and the Setup tab). Phase 3 widens each list from
// the Studio's action map (PHASE2_ACTIONS in the kit), one server at a time.

import { SERVER_IDS, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";

const KNOWN: ReadonlySet<string> = new Set(SERVER_IDS);

const PHASE_1_TOOLS: readonly string[] = ["health_check"];

export const HOST_TOOL_ALLOWLIST: Readonly<Record<ServerId, ReadonlySet<string>>> = Object.freeze({
  "omr-mcp": new Set(PHASE_1_TOOLS),
  "render-mcp": new Set(PHASE_1_TOOLS),
  "synth-mcp": new Set(PHASE_1_TOOLS),
  "musicxml-abc-mcp": new Set(PHASE_1_TOOLS),
  "pitch-mcp": new Set(PHASE_1_TOOLS),
  "comparer-mcp": new Set(PHASE_1_TOOLS),
});

/** True for the six server names only (not for inherited object keys). */
export function isKnownServer(name: string): name is ServerId {
  return KNOWN.has(name);
}

/** True when the host calls this tool on this server. */
export function isAllowedTool(server: string, tool: string): boolean {
  return isKnownServer(server) && HOST_TOOL_ALLOWLIST[server].has(tool);
}
