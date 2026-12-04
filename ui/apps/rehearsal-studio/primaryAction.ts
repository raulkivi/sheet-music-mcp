// The one filled button for each Coach state (COACH-09). Pure: the Studio Coach renders it.

import type { Mode } from "../practice-coach/coach.ts";
import { findingActions, type StudioFinding } from "./findings.ts";
import type { HandoffPayload } from "./handoffs.ts";

/** The three states the rule tells apart. */
export type PrimaryMode = "idle" | "listening" | "report";

export type PrimaryAction =
  | { kind: "start" | "stop" | "again"; label: string; name: string }
  | { kind: "loop"; label: string; name: string; finding: StudioFinding; payload: HandoffPayload };

/** The Coach's modes folded into the three states. */
export function primaryMode(mode: Mode): PrimaryMode {
  if (mode === "report") return "report";
  return mode === "listening" || mode === "stopping" ? "listening" : "idle";
}

/**
 * The main next step. After a take it is the top actionable finding's loop (a tentative finding is
 * never the next step); with none, trying again. `findings` come ranked, best first.
 */
export function primaryAction(mode: PrimaryMode, findings: readonly StudioFinding[]): PrimaryAction {
  if (mode === "idle") return plain("start", "Start listening");
  if (mode === "listening") return plain("stop", "Stop and see summary");
  const top = findings.find((finding) => !finding.tentative);
  const loop = top === undefined ? undefined : findingActions(top).find((action) => action.id === "loop");
  if (top === undefined || loop === undefined) return plain("again", "Try again");
  return { kind: "loop", label: loop.label, name: loop.name, finding: top, payload: loop.payload };
}

const plain = (kind: "start" | "stop" | "again", label: string): PrimaryAction => ({ kind, label, name: label });
