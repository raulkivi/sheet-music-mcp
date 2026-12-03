import type { HostContext } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { DomUi } from "../practice-coach/dom.ts";
import { takeCoverage } from "./takeCoverage.ts";
import { findingActions, type StudioFinding } from "./findings.ts";
import type { HandoffPayload } from "./handoffs.ts";
import { krattPrompt } from "./krattPrompt.ts";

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
  // What the take covers: the bar count the session reported, and the first practiced bar.
  private sessionBars: number | undefined;
  private firstBar = 1;
  private readonly coverage: HTMLElement;
  private findingAction: (payload: HandoffPayload) => void = () => {};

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
    const coverage = doc.getElementById("coach-report-coverage");
    if (!findings || !findingsEmpty || !assistantReply || !partHint || !coverage) {
      throw new Error("Studio index is missing coach findings controls.");
    }
    this.findings = findings;
    this.findingsEmpty = findingsEmpty;
    this.assistantReply = assistantReply;
    this.partHint = partHint;
    this.coverage = coverage;
    this.studioDocument = doc;
  }

  private askKratt: ((question: string) => void) | undefined;

  /** What "Ask Kratt" on a finding row does with the suggested question. */
  onAskKratt(handler: (question: string) => void): void {
    this.askKratt = handler;
  }

  setPartName(name: string | undefined): void {
    this.partName = name;
  }

  /** First printed bar of the take: the selected range's start, else bar 1. */
  setFirstBar(first: number): void {
    this.firstBar = first;
  }

  override showSession(session: Parameters<DomUi["showSession"]>[0]): void {
    this.sessionBars = session?.measureCount;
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

  override showReport(view: Parameters<DomUi["showReport"]>[0]): void {
    super.showReport(view);
    this.coverage.textContent =
      takeCoverage({ first: this.firstBar, count: this.sessionBars, bars: view.bars }).text;
    this.coverage.hidden = false;
  }

  showPartHint(text: string | undefined): void {
    this.partHint.textContent = text ?? "";
    this.partHint.hidden = text === undefined;
  }

  applyHostContext(context: HostContext): void {
    super.applyHostContext(context);
  }

  onFindingAction(handler: (payload: HandoffPayload) => void): void {
    this.findingAction = handler;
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
      const actions = this.actionButtons(finding, title.textContent ?? "");
      item.append(title, detail, actions);
      return item;
    }));
  }

  /** Adds Loop / Slow / Ask Kratt to each "Where to work" row that has a bar range. */
  showHighlightActions(findings: readonly (StudioFinding | undefined)[]): void {
    findings.forEach((finding, index) => {
      const item = this.studioDocument.getElementById("coach-highlights")?.children[index];
      if (finding === undefined || item === undefined) return;
      const label = `${finding.partName}, ` + (finding.barEnd === finding.barStart
        ? `bar ${finding.barStart}`
        : `bars ${finding.barStart}–${finding.barEnd}`);
      item.append(this.actionButtons(finding, label));
    });
  }

  private actionButtons(finding: StudioFinding, title: string): HTMLElement {
    const actions = document.createElement("span");
    actions.className = "finding-actions";
    for (const action of findingActions(finding)) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "handoff";
      button.dataset.findingAction = action.id;
      button.textContent = action.label;
      button.setAttribute("aria-label", action.name);
      button.addEventListener("click", () => this.findingAction(action.payload));
      actions.append(button);
    }
    // After the practice actions: Ask Kratt is the open-ended one.
    const ask = document.createElement("button");
    ask.type = "button";
    ask.className = "handoff finding-ask";
    ask.textContent = "Ask Kratt";
    ask.setAttribute("aria-label", `Ask Kratt about ${title}`);
    ask.addEventListener("click", () => this.askKratt?.(krattPrompt(finding)));
    actions.append(ask);
    return actions;
  }

  showAssistantReply(text: string): void {
    this.assistantReply.textContent = text;
    this.assistantReply.hidden = text.trim() === "";
  }
}
