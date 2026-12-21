// Which servers the host knows and which of their tools it will call. Nothing outside these lists
// is started or called, whatever a request names.
//
// health_check runs on every server (discovery and the Setup tab). Every other tool comes from the
// Studio's action map (PHASE2_ACTIONS in the kit), for the workflows the host carries so far:
// phase 3 carries View (save_score: render_page_svg) and the PDF export (get_pdf, read through
// read_pdf_chunk). Later phases add their workflows here.

import { outcomeOf, type ActionStep, type StudioActionId } from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
import { findTool, SERVER_IDS, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";

const KNOWN: ReadonlySet<string> = new Set(SERVER_IDS);

/** One Studio action, and its variant when the action has variants. */
export interface HostWorkflow {
  action: StudioActionId;
  variant?: string;
}

/** The workflows whose tools the host calls (phase 3: View and the PDF export). */
export const HOST_WORKFLOWS: readonly HostWorkflow[] = Object.freeze([
  { action: "save_score" },
  { action: "prepare_export", variant: "pdf" },
]);

function toolSteps(workflow: HostWorkflow): Array<{ server: ServerId; tool: string }> {
  const outcome = outcomeOf(workflow.action, workflow.variant);
  if (outcome === undefined) throw new Error(`The action map has no ${workflow.action} ${workflow.variant ?? ""}.`);
  const steps: readonly ActionStep[] = outcome.kind === "compound" ? outcome.steps : outcome.kind === "tool" ? [outcome] : [];
  return steps.flatMap((step) => (step.kind === "tool" ? step.steps : []));
}

function buildAllowlist(): Readonly<Record<ServerId, ReadonlySet<string>>> {
  const lists = Object.fromEntries(SERVER_IDS.map((server) => [server, new Set(["health_check"])])) as Record<ServerId, Set<string>>;
  for (const workflow of HOST_WORKFLOWS) {
    for (const { server, tool } of toolSteps(workflow)) lists[server].add(tool);
  }
  return Object.freeze(lists);
}

export const HOST_TOOL_ALLOWLIST: Readonly<Record<ServerId, ReadonlySet<string>>> = buildAllowlist();

/** True for the six server names only (not for inherited object keys). */
export function isKnownServer(name: string): name is ServerId {
  return KNOWN.has(name);
}

/** True when the host calls this tool on this server. */
export function isAllowedTool(server: string, tool: string): boolean {
  return isKnownServer(server) && HOST_TOOL_ALLOWLIST[server].has(tool);
}

/**
 * True when the page may name this tool in invoke: an allowed tool that is not a chunk read. The
 * host reads artifacts through their chunk tools itself, and the page reads them through read.
 */
export function isPageCallable(server: string, tool: string): boolean {
  return isAllowedTool(server, tool) && findTool(server as ServerId, tool)?.delivery.kind !== "chunk";
}
