// Every text the page sends to the model or announces for a re-run. Anything sent to the model
// is a fixed template filled with counts, a vetted engine token and, after a re-run, the score
// file omr-mcp delivered (control characters and backticks removed, length capped): no MusicXML
// or warning text ever reaches a message. Pure.

import { engineLabel } from "./advice.ts";
import { issueSummary } from "./issues.ts";

/** The one `ui/message` of Accept. */
export const ACCEPT_MESSAGE =
  "I checked the recognized score in the Recognition Review and accept it. Please continue with that score.";

/** What a re-run delivered: its engine and the score file omr-mcp wrote, if it wrote one. */
export interface Rerun {
  engine: string;
  path?: string;
}

const MAX_PATH_CHARS = 512;

/**
 * The `ui/message` of Accept. After a re-run the model still holds the first engine's score
 * (APP-2), so the message names the re-run's file, or asks the model to recognize again.
 */
export function acceptMessage(rerun?: Rerun): string {
  if (!rerun) return ACCEPT_MESSAGE;
  const intro = `I checked the score recognized again with ${engineLabel(rerun.engine)} in the Recognition Review and accept it.`;
  const path = rerun.path?.replace(/[\u0000-\u001f\u007f`]/g, "").slice(0, MAX_PATH_CHARS);
  if (path) return `${intro} It is saved at \`${path}\`; please continue with that file, not the first recognition.`;
  return (
    `${intro} The page could not hand that score over, so please run the recognition again with ` +
    `engine "${safeEngine(rerun.engine)}" and continue with that result, not the first recognition.`
  );
}

export interface AcceptState {
  engine: string;
  parts: number | undefined;
  measures: number | undefined;
  openIssues: number;
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;
const safeEngine = (engine: string): string => (/^[a-z][a-z0-9_-]{0,31}$/.test(engine) ? engine : "unknown");

/** The optional `ui/update-model-context` after Accept. */
export function acceptContext(state: AcceptState): string {
  const facts = [
    state.parts === undefined ? undefined : count(state.parts, "part"),
    state.measures === undefined ? undefined : count(state.measures, "bar"),
    count(state.openIssues, "open issue"),
  ].filter(Boolean);
  return `Recognition Review: the user accepted the score recognized with ${safeEngine(state.engine)} (${facts.join(", ")}).`;
}

export const rerunStatus = {
  running: (engine: string) => `Recognizing again with ${engineLabel(engine)}. This can take a few minutes.`,
  done: (engine: string, parts: number | undefined, issues: number) =>
    `Recognized again with ${engineLabel(engine)}:${parts === undefined ? "" : ` ${count(parts, "part")}.`} ${issueSummary(issues)}`,
  failed: (engine: string, code: string) =>
    `Recognizing again with ${engineLabel(engine)} failed (${code}). The earlier result is still shown.`,
};
