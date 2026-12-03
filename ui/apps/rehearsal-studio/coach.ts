import type { HostContext } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { listParts } from "@sheet-music-mcp/ui-kit/score/parts";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { createAssistantSessionId } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { BarRange } from "./contextBar.ts";
import { sameBars } from "./contextBar.ts";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { AudioWorkletCapture, type BrowserAudioCapture } from "../practice-coach/audioCapture.ts";
import { readSession } from "../practice-coach/messages.ts";
import {
  PracticeCoach,
  type ReportView,
  type TipsHandler,
} from "../practice-coach/coach.ts";
import { PollScheduler } from "../practice-coach/polling.ts";
import { ScoreStage } from "../practice-coach/scoreStage.ts";
import type { ScoreDom } from "../practice-coach/scoreDom.ts";
import type { RendererFactory } from "@sheet-music-mcp/ui-kit/score/ScoreRenderer";
import type { StudioCoachUi } from "./coachUi.ts";
import { highlightFindings, studioFindings, takeAverageCents, type StudioFinding } from "./findings.ts";
import { StudioHostBridge } from "./hostBridge.ts";
import type { StudioPracticeAdapter } from "./practice.ts";
import type { StudioAssistantEvidence } from "./studio.ts";

interface CoachPart {
  id: string;
  name: string;
}

export class StudioCoachAdapter {
  private readonly bridge: StudioHostBridge;
  private readonly coach: PracticeCoach;
  private readonly capture: BrowserAudioCapture;
  private score: StudioReference | undefined;
  private part: CoachPart | undefined;
  private measures: BarRange | undefined;
  private findings: StudioFinding[] = [];
  private contextRequest = 0;
  private prepared = false;
  private starting = false;
  private readonly contextListeners = new Set<() => void>();
  private readonly takeListeners = new Set<(cents: number) => void>();
  private readonly assistantSession = createAssistantSessionId("coach");

  constructor(
    private readonly host: StudioHost,
    private readonly ui: StudioCoachUi,
    scoreDom: ScoreDom,
    renderers: readonly RendererFactory[],
    private readonly practice: StudioPracticeAdapter,
    capture: BrowserAudioCapture = new AudioWorkletCapture(),
  ) {
    this.capture = capture;
    this.bridge = new StudioHostBridge(host, "pitch-mcp");
    const stage = new ScoreStage(renderers, scoreDom);
    scoreDom.onResize((width) => void stage.resize(width));
    const tips: TipsHandler = {
      stopped: async (report, context) => {
        const view: ReportView = {
          report,
          bars: context.bars,
          canPracticeAgain: false,
          canAskForTips: true,
        };
        this.findings = studioFindings(this.part, view);
        this.ui.showFindings(this.findings);
        this.ui.showHighlightActions(highlightFindings(this.part, report.highlightRuns ?? []));
        const average = takeAverageCents(context.bars);
        if (average !== null) for (const listener of this.takeListeners) listener(average);
        this.prepared = false;
        this.contextChanged();
      },
      ask: async (_report, context) => {
        const playback = this.practice.modelContext() ||
          "No local practice track settings were recorded.";
        const evidence = this.findings.map((finding) =>
          `${finding.partName} bar ${finding.barStart}: ${finding.status} ` +
          `${finding.deviationCents} cents (${Math.round(finding.confidence * 100)}% confidence)`
        ).join("; ");
        const outcome = await this.host.ask({
          kind: "explain",
          text:
            `Explain this take using the current playback and loop state. ` +
            `${playback} Findings: ${evidence || "none"}. ` +
            `Samples by bar: ${context.bars.map((bar) => `${bar.measure}:${bar.samples}`).join(", ")}.`,
          sessionId: this.assistantSession,
          contextVersion: this.score === undefined
            ? "no-score"
            : `${this.score.id}:${this.score.version}:${this.part?.id ?? "all-parts"}`,
          history: [],
          context: this.score === undefined ? {} : { score: this.score },
        });
        if (!outcome.ok) throw new Error(outcome.error.error);
        this.ui.showAssistantReply(outcome.reply);
      },
    };
    this.coach = new PracticeCoach(
      this.bridge,
      ui,
      stage,
      (request) => new PollScheduler(request, {
        isHidden: () => document.hidden,
        now: () => performance.now(),
        setTimeout: (next, ms) => {
          const timer = window.setTimeout(next, ms);
          return () => window.clearTimeout(timer);
        },
      }),
      { capture, tips, isHidden: () => document.hidden },
    );
  }

  async start(): Promise<void> {
    this.ui.bind({
      startListening: () => this.startListening(),
      stop: () => this.coach.stop(),
      practiceAgain: () => this.startListening(),
      askForTips: () => this.coach.askForTips(),
      onVisibilityChange: () => this.coach.onVisibilityChange(),
      selectMicrophone: (source) => this.coach.selectMicrophone(source),
    });
    this.ui.setBrowserMicrophoneAvailable(this.capture.supported());
    await this.coach.start();
  }

  applyHostContext(context: HostContext): void {
    this.bridge.applyHostContext(context);
  }

  async setContext(
    score: StudioReference,
    selectedPart: string | null,
    measures?: BarRange,
  ): Promise<void> {
    const request = ++this.contextRequest;
    if (
      score.id !== this.score?.id ||
      selectedPart !== this.part?.id ||
      !sameBars(measures, this.measures)
    ) {
      await this.coach.discard();
      this.prepared = false;
      this.findings = [];
      this.ui.showFindings([]);
    }
    if (request !== this.contextRequest) return;
    this.score = score;
    this.part = undefined;
    this.measures = measures;
    this.ui.setFirstBar(measures?.[0] ?? 1);
    this.bridge.setScore(score);
    const read = await this.host.read(score);
    if (!read.ok || read.content.encoding !== "text" || request !== this.contextRequest) return;
    const part = selectedPart === null
      ? undefined
      : listParts(read.content.text).find((candidate) => candidate.id === selectedPart);
    this.part = part === undefined
      ? undefined
      : { id: part.id, name: part.name };
    if (this.part === undefined) {
      this.ui.setPartName(undefined);
      this.ui.showMode("empty");
      this.ui.showNotice(undefined);
      this.ui.showPartHint("Choose your part to start listening.");
      this.contextChanged();
      return;
    }
    this.ui.setPartName(this.part.name);
    this.ui.showPartHint(undefined);
    this.ui.showSession({
      sessionId: "",
      partName: this.part.name,
      measureCount: undefined,
      tempoBpm: undefined,
    });
    this.ui.showMode("ready");
    this.ui.showNotice(undefined);
    this.contextChanged();
  }

  async clearContext(): Promise<void> {
    this.contextRequest += 1;
    await this.coach.discard();
    this.score = undefined;
    this.part = undefined;
    this.prepared = false;
    this.findings = [];
    this.ui.showFindings([]);
    this.contextChanged();
  }

  async suspendUnavailable(message: string): Promise<void> {
    this.contextRequest += 1;
    await this.coach.discard();
    this.prepared = false;
    this.ui.showNotice(message);
    this.contextChanged();
  }

  currentFindings(): readonly StudioFinding[] {
    return this.findings;
  }

  onContextChange(listener: () => void): () => void {
    this.contextListeners.add(listener);
    return () => this.contextListeners.delete(listener);
  }

  onTake(listener: (cents: number) => void): () => void {
    this.takeListeners.add(listener);
    return () => this.takeListeners.delete(listener);
  }

  assistantEvidence(): StudioAssistantEvidence {
    if (this.score === undefined) return { summary: "", references: [] };
    const summary = this.findings.length === 0
      ? `${this.part?.name ?? "Selected part"} has no graded coach finding yet.`
      : this.findings.map((finding) =>
          `${finding.partName}, bar ${finding.barStart}` +
          `${finding.barEnd === finding.barStart ? "" : `–${finding.barEnd}`}: ` +
          `${finding.status} ${finding.deviationCents} cents, ` +
          `${Math.round(finding.confidence * 100)}% confidence`
        ).join("; ");
    return { summary, references: [this.score] };
  }

  assistantContext(): unknown {
    return {
      score: this.score === undefined
        ? null
        : {
            id: this.score.id,
            lineage: this.score.lineage,
            version: this.score.version,
          },
      part: this.part?.id ?? null,
      prepared: this.prepared,
      findings: this.findings,
    };
  }

  private async startListening(): Promise<void> {
    if (this.starting) return;
    const request = this.contextRequest;
    const score = this.score;
    const part = this.part;
    const measures = this.measures;
    if (score === undefined || part === undefined) {
      this.ui.showPartHint("Choose your part to start listening.");
      return;
    }
    this.starting = true;
    try {
      if (!this.prepared) {
        const args = {
          part: part.id,
          ...(measures === undefined ? {} : { measures: [...measures] }),
        };
        const result = await this.bridge.callTool("load_score", args);
        if (!this.contextIsCurrent(request, score, part, measures)) {
          await this.rejectLateSession(args, result);
          return;
        }
        const session = await this.coach.open(args, result);
        if (!this.contextIsCurrent(request, score, part, measures)) {
          if (session) await this.coach.discard(session);
          return;
        }
        this.prepared = !result.isError && readSession(args, result).kind === "session";
        if (!this.prepared) return;
      }
      if (!this.contextIsCurrent(request, score, part, measures)) return;
      const session = this.coach.captureSession();
      await this.coach.startListening();
      if (!this.contextIsCurrent(request, score, part, measures) && session) {
        await this.coach.discard(session);
      }
    } finally {
      this.starting = false;
    }
  }

  private contextIsCurrent(
    request: number,
    score: StudioReference,
    part: CoachPart,
    measures: BarRange | undefined,
  ): boolean {
    return request === this.contextRequest
      && this.score?.id === score.id
      && this.score.lineage === score.lineage
      && this.score.version === score.version
      && this.part?.id === part.id
      && sameBars(this.measures, measures);
  }

  private async rejectLateSession(
    args: Record<string, unknown>,
    result: Awaited<ReturnType<StudioHostBridge["callTool"]>>,
  ): Promise<void> {
    const read = readSession(args, result);
    if (read.kind !== "session") return;
    await this.bridge.callTool("stop_monitoring", {
      session_id: read.session.sessionId,
    });
  }

  private contextChanged(): void {
    for (const listener of this.contextListeners) listener();
  }
}
