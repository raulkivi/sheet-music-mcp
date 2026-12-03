import type { HostContext } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { DomUi } from "../practice-coach/dom.ts";
import type { StudioFinding } from "./findings.ts";

export class StudioCoachUi extends DomUi {
  private readonly findings: HTMLElement;
  private readonly findingsEmpty: HTMLElement;
  private readonly assistantReply: HTMLElement;
  private readonly partHint: HTMLElement;
  // The chosen part's name wins over the session's, so header and findings agree.
  private partName: string | undefined;
  // The base class keeps its Document private, and Studio reaches for an element
  // the base knows nothing about.
  private readonly studioDocument: Document;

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
    const partHint = doc.getElementById("coach-part-hint");
    if (!findings || !findingsEmpty || !assistantReply || !partHint) {
      throw new Error("Studio index is missing coach findings controls.");
    }
    this.findings = findings;
    this.findingsEmpty = findingsEmpty;
    this.assistantReply = assistantReply;
    this.partHint = partHint;
    this.studioDocument = doc;
  }

  setPartName(name: string | undefined): void {
    this.partName = name;
  }

  override showSession(session: Parameters<DomUi["showSession"]>[0]): void {
    super.showSession(
      session === undefined || this.partName === undefined
        ? session
        : { ...session, partName: this.partName },
    );
  }

  override showMode(mode: Parameters<DomUi["showMode"]>[0]): void {
    super.showMode(mode);
    // After Stop the take summary is shown; Studio lets the singer start the next take from it.
    if (mode === "report") {
      const start = this.studioDocument.getElementById("coach-start");
      if (start instanceof HTMLButtonElement) start.disabled = false;
    }
  }

  showPartHint(text: string | undefined): void {
    this.partHint.textContent = text ?? "";
    this.partHint.hidden = text === undefined;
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
