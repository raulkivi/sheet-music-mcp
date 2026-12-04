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
import { primaryAction, primaryMode, type PrimaryAction } from "./primaryAction.ts";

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
  // Where the Coach is and what the last report asked for, so the one filled button follows both.
  private mode: Parameters<DomUi["showMode"]>[0] = "empty";
  private reportPrimary: PrimaryAction | undefined;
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
    this.mode = mode;
    this.renderPrimary();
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
    // The work rows below replace the shared list, so the base class gets no highlight words.
    super.showReport({ ...view, report: { ...view.report, histogram: model.histogram, highlights: [] } });
    this.byId("coach-report-avg").textContent = model.summary;
    this.coverage.textContent = model.coverage;
    this.coverage.hidden = false;
    this.renderHeat(model);
    this.showWork(model);
    this.showFindings(model.findings);
    this.reportPrimary = model.primary;
    this.renderPrimary();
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

  /** The Details: every finding with its evidence and raw values, and no buttons. */
  showFindings(findings: readonly FindingView[]): void {
    this.findingsEmpty.hidden = findings.length > 0;
    this.findings.replaceChildren(...findings.map((view) => this.row(view, false)));
  }

  /** "Where to work": the ranked findings, each with its actions. */
  private showWork(model: CoachReportView): void {
    const list = this.byId("coach-highlights");
    const empty = model.workItems.length === 0 && model.unattributed.length === 0;
    list.replaceChildren(
      ...model.workItems.map((view) => this.row(view, true)),
      ...(empty ? ["Nothing stood out to work on."] : model.unattributed).map((text) => {
        const item = this.studioDocument.createElement("li");
        item.textContent = text;
        return item;
      }),
    );
  }

  private row(view: FindingView, withActions: boolean): HTMLLIElement {
    const item = this.studioDocument.createElement("li");
    item.dataset.findingId = view.finding.id;
    item.dataset.tone = view.tone;
    item.dataset.tentative = String(view.tentative);
    const title = this.studioDocument.createElement("strong");
    title.textContent = view.title;
    const detail = this.studioDocument.createElement("span");
    detail.textContent = view.detail;
    item.append(title, detail);
    if (withActions) item.append(this.actionButtons(view.finding, view.actions, view.title));
    return item;
  }

  showAssistantReply(text: string): void {
    this.assistantReply.textContent = text;
    this.assistantReply.hidden = text.trim() === "";
  }

  /** Exactly one filled button: the one primaryAction() names for the state. */
  private renderPrimary(): void {
    const mode = primaryMode(this.mode);
    const action = mode === "report" ? this.reportPrimary : primaryAction(mode, []);
    if (action === undefined) return;
    // After a take with no Practice again (the usual Studio case), the toolbar's start button is
    // the way to take again, and says so.
    const again = this.studioDocument.getElementById("coach-again");
    const retryFromStart = mode === "report" && (again === null || again.hidden);
    this.byId("coach-start").textContent = retryFromStart ? "Try again" : "Start listening";
    const buttons = [...this.studioDocument.querySelectorAll<HTMLButtonElement>("#panel-coach button.primary")];
    for (const button of buttons) button.classList.remove("primary");
    this.primaryButton(action)?.classList.add("primary");
  }

  private primaryButton(action: PrimaryAction): HTMLButtonElement | null {
    const byId = (id: string): HTMLButtonElement | null =>
      this.studioDocument.getElementById(id) as HTMLButtonElement | null;
    if (action.kind === "loop") {
      const row = [...this.byId("coach-highlights").children].find(
        (child) => (child as HTMLElement).dataset.findingId === action.finding.id,
      );
      return row?.querySelector<HTMLButtonElement>('[data-finding-action="loop"]') ?? null;
    }
    if (action.kind === "start") return byId("coach-start");
    if (action.kind === "stop") return byId("coach-stop");
    // Without a way to practice again (the session was not opened by start_practice), the next
    // step is a fresh take from the toolbar.
    const again = byId("coach-again");
    return again !== null && !again.hidden ? again : byId("coach-start");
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
