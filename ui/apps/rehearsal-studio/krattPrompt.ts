import { barsPhrase } from "./contextBar.ts";
import { evidenceCount, type StudioFinding } from "./findings.ts";

/** The question a Coach finding row pre-fills in Kratt's composer. */
export function krattPrompt(
  finding: Pick<StudioFinding, "partName" | "barStart" | "barEnd" | "deviationCents" | "status" | "result" | "evidence">,
): string {
  const size = Math.abs(finding.deviationCents);
  return (
    `How do I fix ${barsPhrase([finding.barStart, finding.barEnd])} in the ${finding.partName} part? ` +
    `We were ${finding.status} by ${size} ${size === 1 ? "cent" : "cents"} on average over ` +
    `${evidenceCount(finding.evidence)}${finding.result === "wrong_note" ? ", possibly a wrong note" : ""}.`
  );
}
