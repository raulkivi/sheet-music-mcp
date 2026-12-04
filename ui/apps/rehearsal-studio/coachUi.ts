import type { HostContext } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { DomUi } from "../practice-coach/dom.ts";
import { COACH_POLICY, type CoachPolicy } from "./coachPolicy.ts";
import {
  coachHeaderView,
  coachReportView,
  type CoachReportView,
  type CoachScore,
  type FindingView,
} from "./coachView.ts";
import type { BarRange } from "./contextBar.ts";
import type { FindingAction, StudioFinding } from "./findings.ts";
import type { HandoffPayload } from "./handoffs.ts";
import { krattPrompt } from "./krattPrompt.ts";

/**
 * The Studio's Coach rendering. Every string and tone comes from the view model in coachView.ts;
 * this class only puts it in the DOM, so the desktop and phone layouts show the same words.
 */
export class StudioCoachUi extends DomUi {
  private readonly findings: HTMLElement;
  private readonly findingsEmpty: HTMLElement;
  private readonly assistantReply: HTMLElement;
  private readonly partHint: HTMLElement;
  private readonly coverage: HTMLElement;
  private readonly title: HTMLElement;
  private readonly subtitle: HTMLElement;
  // The base class keeps its Document and elements private, and Studio renders elements the base
  // knows nothing about (and replaces the text of a few it does).
  private readonly studioDocument: Document;
  private score: CoachScore | undefined;
  // The chosen part wins over the session's, so heading and findings agree.
  private part: { id: string; name: string } | undefined;
  private range: BarRange | undefined;
  private session: Parameters<DomUi["showSession"]>[0];
  private findingAction: (payload: HandoffPayload) => void = () => {};
  private askKratt: ((question: string) => void) | undefined;
  private readonly reportListeners = new Set<(view: CoachReportView) => void>();

  constructor(doc: Document, private readonly policy: CoachPolicy = COACH_POLICY) {
    super(
      doc,
      () => matchMedia("(prefers-reduced-motion: reduce)").matches,
      () => performance.now(),
      "coach-",
    );
    const found = (id: string): HTMLElement => {
      const element = doc.getElementById(id);
      if (!element) throw new Error("Studio index is missing coach findings controls.");
      return element;
    };
    this.findings = found("coach-findings");
    this.findingsEmpty = found("coach-findings-empty");
    this.assistantReply = found("coach-assistant-reply");
    this.partHint = found("coach-part-hint");
    this.coverage = found("coach-report-coverage");
    this.title = found("coach-score-title");
    this.subtitle = found("coach-score-subtitle");
    this.studioDocument = doc;
  }

  /** What "Ask Kratt" on a finding row does with the suggested question. */
  onAskKratt(handler: (question: string) => void): void {
    this.askKratt = handler;
  }

  /** Told the view model of every take report shown. */
  onReport(listener: (view: CoachReportView) => void): () => void {
    this.reportListeners.add(listener);
    return () => this.reportListeners.delete(listener);
  }

  /** The score the Coach is on: its titles and tempo marks; undefined while none is read. */
  setScore(score: CoachScore | undefined): void {
    this.score = score;
    this.renderHeading();
  }

  setPart(part: { id: string; name: string } | undefined): void {
    this.part = part;
    this.renderHeading();
  }

  /** The practiced bars; undefined for the whole score. */
  setRange(range: BarRange | undefined): void {
    this.range = range;
    this.renderHeading();
  }

  override showSession(session: Parameters<DomUi["showSession"]>[0]): void {
    this.session = session;
    if (session === undefined) super.showSession(undefined);
    this.renderHeading();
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
    const model = coachReportView({
      ...(this.score === undefined ? {} : { score: this.score }),
      ...(this.part === undefined ? {} : { part: this.part }),
      report: view.report,
      bars: view.bars,
      first: this.range?.[0] ?? 1,
      ...(this.session?.measureCount === undefined ? {} : { count: this.session.measureCount }),
      policy: this.policy,
    });
    super.showReport({
      ...view,
      report: { ...view.report, histogram: model.histogram, highlights: model.highlights.map((item) => item.text) },
    });
    this.byId("coach-report-avg").textContent = model.summary;
    this.coverage.textContent = model.coverage;
    this.coverage.hidden = false;
    this.renderHeat(model);
    this.showFindings(model.findings);
    model.highlights.forEach((highlight, index) => {
      const item = this.byId("coach-highlights").children[index];
      if (highlight.finding === undefined || highlight.title === null || item === undefined) return;
      item.append(this.actionButtons(highlight.finding, highlight.actions, highlight.title));
    });
    for (const listener of this.reportListeners) listener(model);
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

  showFindings(findings: readonly FindingView[]): void {
    this.findingsEmpty.hidden = findings.length > 0;
    this.findings.replaceChildren(...findings.map((view) => {
      const item = this.studioDocument.createElement("li");
      item.dataset.tone = view.tone;
      item.dataset.tentative = String(view.tentative);
      const title = this.studioDocument.createElement("strong");
      title.textContent = view.title;
      const detail = this.studioDocument.createElement("span");
      detail.textContent = view.detail;
      item.append(title, detail, this.actionButtons(view.finding, view.actions, view.title));
      return item;
    }));
  }

  showAssistantReply(text: string): void {
    this.assistantReply.textContent = text;
    this.assistantReply.hidden = text.trim() === "";
  }

  private renderHeading(): void {
    const partName = this.part?.name ?? this.session?.partName;
    const view = coachHeaderView({
      ...(this.score === undefined ? {} : { score: this.score }),
      ...(partName === undefined ? {} : { partName }),
      ...(this.session?.measureCount === undefined ? {} : { measureCount: this.session.measureCount }),
      ...(this.range === undefined ? {} : { range: this.range }),
    });
    this.title.textContent = view.title;
    this.title.hidden = view.title === "";
    this.subtitle.textContent = view.subtitle ?? "";
    this.subtitle.hidden = view.subtitle === null;
    if (this.session !== undefined) this.byId("coach-session-label").textContent = view.sessionLabel;
  }

  private renderHeat(model: CoachReportView): void {
    this.byId("coach-heat").replaceChildren(...model.bars.map((bar) => {
      const cell = this.studioDocument.createElement("li");
      cell.className = `tone-${bar.tone}`;
      cell.dataset.tentative = String(bar.tentative);
      const name = this.studioDocument.createElement("span");
      name.textContent = `Bar ${bar.measure}`;
      const word = this.studioDocument.createElement("span");
      word.textContent = bar.label;
      cell.append(name, this.separator(), word);
      if (bar.detail !== null) {
        const detail = this.studioDocument.createElement("span");
        detail.className = "coach-heat-detail";
        detail.textContent = bar.detail;
        cell.append(this.separator(), detail);
      }
      return cell;
    }));
  }

  /** Hidden ", " so a screen reader says "Bar 1, On pitch" and not "Bar 1On pitch". */
  private separator(): HTMLElement {
    const separator = this.studioDocument.createElement("span");
    separator.className = "sr-only";
    separator.textContent = ", ";
    return separator;
  }

  private byId(id: string): HTMLElement {
    const element = this.studioDocument.getElementById(id);
    if (!element) throw new Error(`Studio index is missing #${id}.`);
    return element;
  }

  private actionButtons(finding: StudioFinding, actions: readonly FindingAction[], title: string): HTMLElement {
    const group = this.studioDocument.createElement("span");
    group.className = "finding-actions";
    for (const action of actions) {
      const button = this.studioDocument.createElement("button");
      button.type = "button";
      button.className = "handoff";
      button.dataset.findingAction = action.id;
      button.textContent = action.label;
      button.setAttribute("aria-label", action.name);
      button.addEventListener("click", () => this.findingAction(action.payload));
      group.append(button);
    }
    // After the practice actions: Ask Kratt is the open-ended one.
    const ask = this.studioDocument.createElement("button");
    ask.type = "button";
    ask.className = "handoff finding-ask";
    ask.textContent = "Ask Kratt";
    ask.setAttribute("aria-label", `Ask Kratt about ${title}`);
    ask.addEventListener("click", () => this.askKratt?.(krattPrompt(finding)));
    group.append(ask);
    return group;
  }
}
