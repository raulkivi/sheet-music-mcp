import type { HostContext } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { DomUi } from "../practice-coach/dom.ts";
import type { StudioFinding } from "./findings.ts";

export class StudioCoachUi extends DomUi {
  private readonly findings: HTMLElement;
  private readonly findingsEmpty: HTMLElement;
  private readonly assistantReply: HTMLElement;

  constructor(doc: Document) {
    super(
      doc,
      () => matchMedia("(prefers-reduced-motion: reduce)").matches,
      () => performance.now(),
      "coach-",
    );
    const findings = doc.getElementById("coach-findings");
    const findingsEmpty = doc.getElementById("coach-findings-empty");
    const assistantReply = doc.getElementById("coach-assistant-reply");
    if (!findings || !findingsEmpty || !assistantReply) {
      throw new Error("Studio index is missing coach findings controls.");
    }
    this.findings = findings;
    this.findingsEmpty = findingsEmpty;
    this.assistantReply = assistantReply;
  }

  applyHostContext(context: HostContext): void {
    super.applyHostContext(context);
  }

  showFindings(findings: readonly StudioFinding[]): void {
    this.findingsEmpty.hidden = findings.length > 0;
    this.findings.replaceChildren(...findings.map((finding) => {
      const item = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent =
        `${finding.partName}, bar ${finding.barStart}` +
        (finding.barEnd === finding.barStart ? "" : `–${finding.barEnd}`);
      const detail = document.createElement("span");
      const signed = finding.deviationCents > 0
        ? `+${finding.deviationCents}`
        : String(finding.deviationCents);
      detail.textContent =
        `${finding.status} ${signed} cents · ${Math.round(finding.confidence * 100)}% confidence`;
      item.append(title, detail);
      return item;
    }));
  }

  showAssistantReply(text: string): void {
    this.assistantReply.textContent = text;
    this.assistantReply.hidden = text.trim() === "";
  }
}
