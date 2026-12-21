// Which servers the host knows and which of their tools it will call. Nothing outside these lists
// is started or called, whatever a request names.
//
// health_check runs on every server (discovery and the Setup tab). Every other tool comes from the
// Studio's action map (PHASE2_ACTIONS in the kit), for the workflows the host carries so far:
// View (save_score: render_page_svg) and the PDF export (get_pdf, read through read_pdf_chunk) from
// phase 3; Practice (synthesize, read through read_audio_chunk) and the Coach with the browser
// microphone (start_monitoring, push_audio_chunk, stop_monitoring) from phase 4. ADAPTER_TOOLS adds
// the few tools the Studio's Practice and Coach adapters call that the action map does not name.
// Phase 5 adds Edit, Compare and Import through recognition (see HOST_WORKFLOWS).
// Practice's "Starting pitches" button calls starting_pitches: since synth-mcp 0.5.0 its clip comes
// back as an audio_id that the host copies through read_audio_chunk, like a synthesize track, and
// its output_path input is refused like every path input (callPlan.ts).
// Left out on purpose: start_practice (it opens the server microphone), get_current_position (it
// only polls the server microphone), recognize_sheet_to_file and export_diff_scores (they write a
// file and return its path), and the recognize_sheet tools that take paths and answer large scores
// as files.

import { outcomeOf, type ActionStep, type StudioActionId } from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
import { findTool, SERVER_IDS, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";

const KNOWN: ReadonlySet<string> = new Set(SERVER_IDS);

/** One Studio action, and its variant when the action has variants. */
export interface HostWorkflow {
  action: StudioActionId;
  variant?: string;
}

/** The workflows whose tools the host calls: View and the PDF export, Practice and the Coach. */
export const HOST_WORKFLOWS: readonly HostWorkflow[] = Object.freeze([
  { action: "save_score" },
  { action: "prepare_export", variant: "pdf" },
  { action: "set_playing", variant: "unprepared" },
  { action: "toggle_coaching", variant: "start_monitoring" },
  { action: "toggle_coaching", variant: "push_audio_chunk" },
  { action: "toggle_coaching", variant: "stop_monitoring" },
  // Phase 5: Edit (musicxml_to_abc, validate_abc, apply_abc_edit) and Compare (compare_scores, and
  // get_diff_scores for the annotated scores).
  { action: "apply_edit" },
  { action: "open_report" },
  { action: "prepare_export", variant: "annotated" },
  // Phase 5: Import of page images and PDFs through omr-mcp's recognition jobs, and its re-run.
  { action: "run_import", variant: "photo" },
  { action: "run_import", variant: "pdf" },
  { action: "rerun_recognition", variant: "oemer" },
  { action: "rerun_recognition", variant: "audiveris" },
]);

/** A tool a Studio adapter calls that the action map does not name, and the page source that calls it. */
export interface AdapterTool {
  server: ServerId;
  tool: string;
  /** Relative to ui/apps. */
  calledFrom: string;
}

export const ADAPTER_TOOLS: readonly AdapterTool[] = Object.freeze([
  // The Practice player draws the score its track was made from (audio_id is a host reference).
  { server: "synth-mcp", tool: "get_score_xml", calledFrom: "practice-player/player.ts" },
  // The "Starting pitches" button: the note names, and the clip as an audio_id the host copies.
  { server: "synth-mcp", tool: "starting_pitches", calledFrom: "practice-player/player.ts" },
  // The Studio Coach opens its session with load_score, then the source is chosen separately.
  { server: "pitch-mcp", tool: "load_score", calledFrom: "rehearsal-studio/coach.ts" },
  { server: "pitch-mcp", tool: "list_sessions", calledFrom: "practice-coach/coach.ts" },
  { server: "pitch-mcp", tool: "get_score_for_session", calledFrom: "practice-coach/coach.ts" },
  // The Studio cancels a recognition, and the one a new start or a re-run replaces.
  { server: "omr-mcp", tool: "cancel_recognition", calledFrom: "rehearsal-studio/recognition.ts" },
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
  for (const { server, tool } of ADAPTER_TOOLS) lists[server].add(tool);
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
 * Chunk tools the page may name although the host reads them: for get_source_preview the host
 * reads the whole preview itself and answers an image reference, never a chunk.
 */
const WHOLE_READS: ReadonlySet<string> = new Set(["omr-mcp/get_source_preview"]);

/**
 * True when the page may name this tool in invoke: an allowed tool that is not a chunk read. The
 * host reads artifacts through their chunk tools itself, and the page reads them through read.
 */
export function isPageCallable(server: string, tool: string): boolean {
  if (!isAllowedTool(server, tool)) return false;
  return findTool(server as ServerId, tool)?.delivery.kind !== "chunk" || WHOLE_READS.has(`${server}/${tool}`);
}
