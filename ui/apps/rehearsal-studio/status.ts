// Header connection line phrasing, kept DOM-free so the wording is testable.

export type LastOperation =
  | { kind: "recognition"; warnings: number }
  | { kind: "export"; ok: true; format: string }
  | { kind: "export"; ok: false; reason: string }
  | { kind: "comparison"; ok: true }
  | { kind: "comparison"; ok: false; reason: string };

const EXPORT_LABELS: Readonly<Record<string, string>> = {
  pdf: "PDF",
  musicxml: "MusicXML",
  audio: "Audio",
  annotated: "Annotated score",
};

// Reasons come from the host and may carry whitespace or their own period;
// the sentence template adds the single closing period.
function reasonText(reason: string): string {
  const trimmed = reason.trim();
  return trimmed.endsWith(".") ? trimmed.slice(0, -1) : trimmed;
}

function operationSentence(last: LastOperation): string {
  switch (last.kind) {
    case "recognition":
      if (last.warnings === 0) return "Recognition finished.";
      if (last.warnings === 1) return "Recognition finished with 1 warning.";
      return `Recognition finished with ${last.warnings} warnings.`;
    case "export":
      if (!last.ok) return `Export failed: ${reasonText(last.reason)}.`;
      // Own-property lookup only: a host-supplied format must not reach Object members.
      return Object.hasOwn(EXPORT_LABELS, last.format)
        ? `Export ready: ${EXPORT_LABELS[last.format]}.`
        : `Export ready: ${last.format}.`;
    case "comparison":
      return last.ok
        ? "Comparison finished."
        : `Comparison failed: ${reasonText(last.reason)}.`;
  }
}

export function connectionStatusText(
  serverCount: number,
  last: LastOperation | null,
): string {
  return `${serverCount} servers ready. ${
    last === null ? "No workflow operation has run." : operationSentence(last)
  }`;
}
