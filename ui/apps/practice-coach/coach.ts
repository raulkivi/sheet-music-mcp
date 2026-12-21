// Practice Coach behavior. Depends only on the HostBridge and three ports (the DOM, the score
// stage and the poller), so it runs unchanged against FakeBridge in unit tests and in a host.
//
// Flow: the opening tool (start_practice, usually) gives the session; the page fetches the score
// (get_score_for_session, app-only), asks list_sessions whether the microphone is already on,
// polls get_current_position while listening, and on Stop calls stop_monitoring for the report.
// Microphone: server capture polls position; browser capture pushes 16 kHz PCM and consumes
// the position returned with each chunk (T1.6).

import type { HostBridge, HostContext, ToolInput, ToolResult } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { AudioCaptureError, type AudioChunk, type BrowserAudioCapture, type MicrophoneSource } from "./audioCapture.ts";
import { HistoryBuffer, type BarSummary, type Sample } from "./history.ts";
import { PushQueue } from "./pushQueue.ts";
import { reportHistogram } from "./histogram.ts";
import { centsToNeedle, IN_TUNE_CENTS } from "./meter.ts";
import {
  NOTICES,
  practiceAgainArgs,
  readPosition,
  readScoreXml,
  readSession,
  readSessionState,
  readSummary,
  type SessionInfo,
  type SummaryReport,
} from "./messages.ts";
import { readingText, statusView, type StatusView } from "./status.ts";

export type Mode = "empty" | "ready" | "starting" | "listening" | "stopping" | "report";

/** What the meter and the status line show for one polled position. */
export interface Reading {
  status: StatusView;
  /** The server's status word, for styling hooks and tests. */
  statusCode: string;
  /** What a screen reader reads: "+12 cents, sharp". */
  text: string;
  cents: number | null;
  hz: number | null;
  expectedNote: string;
  measure: number;
  beat: number;
  /** Needle position 0 to 100, or null when the frame was not graded. */
  needle: number | null;
}

export interface ReportView {
  report: SummaryReport;
  bars: BarSummary[];
  canPracticeAgain: boolean;
  canAskForTips: boolean;
}

export interface CoachUi {
  applyHostContext(context: HostContext): void;
  showMode(mode: Mode): void;
  /** Text under the toolbar; undefined hides it. */
  showNotice(text: string | undefined): void;
  showSession(session: SessionInfo | undefined): void;
  showReading(reading: Reading): void;
  showHistory(bars: BarSummary[]): void;
  showReport(view: ReportView): void;
  microphoneSource(): MicrophoneSource;
  setMicrophoneSource(source: MicrophoneSource): void;
  setBrowserMicrophoneAvailable(available: boolean): void;
}

export interface CoachScore {
  /** Draws the score; rejects if it cannot be shown. */
  load(xml: string): Promise<void>;
  showCursor(measure: number, beat: number): void;
  hideCursor(): void;
}

export interface Poller {
  start(): void;
  stop(): void;
  onVisibilityChange(): void;
}

export type PollerFactory = (request: () => Promise<void>) => Poller;

/** What the page knows at the moment the take ended: the part, and what each bar looked like. */
export interface TipsContext {
  partName?: string;
  bars: BarSummary[];
}

/**
 * Seam for T1.5 ("Ask Claude for tips"): a handler sends the fixed-template messages.
 * A handler without `ask` means no tips button — the Rehearsal Studio uses Kratt instead.
 */
export interface TipsHandler {
  /** Sends the tips request to the chat. Optional: omit it to hide the tips button (COACH-11). */
  ask?(report: SummaryReport, context: TipsContext): Promise<void>;
  /** Tells the model what the take ended with; no chat message. Optional. */
  stopped?(report: SummaryReport, context: TipsContext): Promise<void>;
}

export interface CoachOptions {
  tips?: TipsHandler;
  capture?: BrowserAudioCapture;
  /** Browser capture is retained but chunks are dropped while the host tab is hidden. */
  isHidden?: () => boolean;
  /**
   * False where the host never opens the server microphone (the local Studio host): the browser
   * microphone is the only source, and when it fails the singer is asked to allow it again.
   */
  serverMicrophone?: boolean;
}

export interface CoachSessionToken {
  readonly sessionId: string;
  readonly generation: number;
}

const LAST_BARS = 3;
/** This many failed polls in a row show the "lost contact" notice. */
const FAILURES_BEFORE_NOTICE = 3;

export class PracticeCoach {
  private input: Record<string, unknown> = {};
  private session: SessionInfo | undefined;
  private poller: Poller | undefined;
  private readonly history = new HistoryBuffer();
  private failures = 0;
  private lostNoticeShown = false;
  private audioSkippedShown = false;
  private stopping = false;
  private lastReport: SummaryReport | undefined;
  private lastContext: TipsContext | undefined;
  private tipsInFlight = false;
  private work: Promise<void> = Promise.resolve();
  private pushWork: Promise<void> = Promise.resolve();
  /** Browser audio waiting for its push, merged while a round trip is in flight (APP-11). */
  private readonly pushQueue = new PushQueue();
  private pumping = false;
  private microphoneStarting = false;
  private listeningSource: MicrophoneSource = "server";
  private listening = false;
  private sessionGeneration = 0;

  constructor(
    private readonly bridge: HostBridge,
    private readonly ui: CoachUi,
    private readonly score: CoachScore,
    private readonly createPoller: PollerFactory,
    private readonly options: CoachOptions = {},
  ) {}

  async start(): Promise<void> {
    this.bridge.onToolInput((input) => this.onToolInput(input));
    this.bridge.onToolResult((result) => this.enqueue(() => this.onToolResult(result)));
    this.bridge.onHostContext((context) => this.ui.applyHostContext(context));
    // The host closing the page must close the server microphone: stop_monitoring ends the session.
    this.bridge.onTeardown(() => this.discard());
    this.bridge.onToolCancelled(() => this.onCanceled());
    this.ui.applyHostContext(await this.bridge.connect());
  }

  /** Resolves when queued opening and stopping work has finished, including work it queued. */
  async idle(): Promise<void> {
    let settled: Promise<void>;
    do {
      settled = this.work;
      await settled;
      await this.pushWork;
    } while (settled !== this.work);
  }

  onVisibilityChange(): void {
    this.poller?.onVisibilityChange();
  }

  captureSession(sessionId?: string): CoachSessionToken | undefined {
    const session = this.session;
    if (!session || (sessionId !== undefined && session.sessionId !== sessionId)) {
      return undefined;
    }
    return { sessionId: session.sessionId, generation: this.sessionGeneration };
  }

  async open(
    args: Record<string, unknown>,
    result: ToolResult,
  ): Promise<CoachSessionToken | undefined> {
    await this.idle();
    this.input = args;
    return this.adopt(args, result);
  }

  async startListening(): Promise<void> {
    const session = this.session;
    if (!session || this.microphoneStarting) return;
    await this.beginWithSource(this.chosenSource());
  }

  async selectMicrophone(source: MicrophoneSource): Promise<void> {
    if (this.microphoneStarting) return;
    if (source === "server" && !this.serverMicrophone()) return;
    this.ui.setMicrophoneSource(source);
    if (this.uiIsListening()) await this.beginWithSource(source);
  }

  private serverMicrophone(): boolean {
    return this.options.serverMicrophone !== false;
  }

  /** The source the singer chose; the browser where the host has no server microphone. */
  private chosenSource(): MicrophoneSource {
    return this.serverMicrophone() ? this.ui.microphoneSource() : "browser";
  }

  async stop(waitForPushes = true): Promise<void> {
    const session = this.session;
    if (!session || this.stopping) return;
    const captured = this.captureSession();
    if (!captured) return;
    const context: TipsContext = {
      partName: session.partName,
      bars: this.history.byMeasure(),
    };
    this.stopping = true;
    this.listening = false;
    this.poller?.stop();
    await this.options.capture?.stop();
    // Audio still waiting is not sent: Stop waits only for the push in flight.
    this.pushQueue.clear();
    if (waitForPushes) await this.pushWork;
    if (this.sessionIsCurrent(captured)) {
      this.ui.showMode("stopping");
      this.score.hideCursor();
    }
    try {
      const summary = readSummary(await this.call("stop_monitoring", { session_id: session.sessionId }));
      if (!this.sessionIsCurrent(captured)) return;
      if (summary.kind === "summary") {
        const report = { ...summary.report, histogram: reportHistogram(summary.report, IN_TUNE_CENTS) };
        this.session = undefined;
        this.sessionGeneration += 1;
        this.ui.showReport({
          report,
          bars: context.bars,
          canPracticeAgain: practiceAgainArgs(this.input) !== undefined,
          canAskForTips: this.options.tips?.ask !== undefined,
        });
        this.lastReport = report;
        this.lastContext = context;
        this.ui.showMode("report");
        try {
          await this.options.tips?.stopped?.(report, context);
        } catch {
          // The report is what the singer came for; a silent handler failure never takes it away.
        }
      } else {
        this.ui.showNotice(NOTICES.stopFailed(summary.kind === "error" ? summary.code : "UNREADABLE"));
        this.ui.showMode("empty");
      }
    } finally {
      this.stopping = false;
    }
  }

  async practiceAgain(): Promise<void> {
    const args = practiceAgainArgs(this.input);
    if (!args) return;
    this.ui.showNotice(undefined);
    await this.adopt(args, await this.call("start_practice", args));
  }

  /** Closes a session superseded by a new Studio score or part without publishing a report. */
  async discard(expected?: CoachSessionToken): Promise<void> {
    if (expected !== undefined && !this.sessionIsCurrent(expected)) return;
    const session = this.session;
    this.poller?.stop();
    this.listening = false;
    this.session = undefined;
    this.sessionGeneration += 1;
    this.history.clear();
    this.lastReport = undefined;
    this.lastContext = undefined;
    this.ui.showSession(undefined);
    this.ui.showHistory([]);
    this.ui.showNotice(undefined);
    this.ui.showMode("empty");
    this.score.hideCursor();
    await this.options.capture?.stop();
    await this.pushWork;
    if (session) await this.call("stop_monitoring", { session_id: session.sessionId });
  }

  async askForTips(): Promise<void> {
    const tips = this.options.tips;
    // ask is optional (COACH-11): a stopped-only handler never shows a tips button.
    if (!tips?.ask || !this.lastReport || this.tipsInFlight) return;
    this.tipsInFlight = true;
    try {
      await tips.ask(this.lastReport, this.lastContext ?? { bars: [] });
      this.ui.showNotice(NOTICES.tipsSent);
    } catch {
      this.ui.showNotice(NOTICES.tipsFailed);
    } finally {
      this.tipsInFlight = false;
    }
  }

  /** No result will come; a page that is still waiting for one stops waiting. A session in progress is not affected. */
  private onCanceled(): void {
    if (this.session) return;
    this.ui.showMode("empty");
    this.ui.showNotice(NOTICES.canceled);
  }

  private onToolInput(input: ToolInput): void {
    this.input = input.arguments;
  }

  private async onToolResult(result: ToolResult): Promise<void> {
    await this.adopt(this.input, result);
  }

  /** Takes the result of the tool that opens a session and brings the page to match it. */
  private async adopt(
    args: Record<string, unknown>,
    result: ToolResult,
  ): Promise<CoachSessionToken | undefined> {
    const read = readSession(args, result);
    if (read.kind !== "session") {
      this.ui.showMode("empty");
      this.ui.showNotice(read.kind === "error" ? read.message : NOTICES.noSession);
      return undefined;
    }
    const generation = ++this.sessionGeneration;
    this.session = undefined;
    this.poller?.stop();
    this.listening = false;
    await this.options.capture?.stop();
    await this.pushWork;
    if (generation !== this.sessionGeneration) {
      await this.call("stop_monitoring", { session_id: read.session.sessionId });
      return undefined;
    }
    this.history.clear();
    this.failures = 0;
    this.lostNoticeShown = false;
    this.audioSkippedShown = false;
    this.pushQueue.clear();
    this.lastReport = undefined;
    this.lastContext = undefined;
    this.session = read.session;
    const captured = { sessionId: read.session.sessionId, generation };
    this.ui.showNotice(undefined);
    this.ui.showSession(read.session);
    this.ui.showHistory([]);
    const drawn = this.drawScore(read.session.sessionId);
    const listing = await this.call("list_sessions", {});
    if (!this.sessionIsCurrent(captured)) return;
    if (readSessionState(listing, read.session.sessionId) === "monitoring") {
      if (this.chosenSource() === "browser") await this.beginWithSource("browser");
      else this.beginListening("server");
    }
    else this.ui.showMode("ready");
    await drawn;
    return this.sessionIsCurrent(captured) ? captured : undefined;
  }

  private async drawScore(sessionId: string): Promise<void> {
    const xml = readScoreXml(await this.call("get_score_for_session", { session_id: sessionId }));
    if (xml === undefined) return void this.ui.showNotice(NOTICES.scoreFailed);
    try {
      await this.score.load(xml);
    } catch {
      this.ui.showNotice(NOTICES.scoreEngine);
    }
  }

  private async beginWithSource(source: MicrophoneSource): Promise<void> {
    const session = this.session;
    const capture = this.options.capture;
    if (!session) return;
    const captured = this.captureSession();
    if (!captured) return;
    this.microphoneStarting = true;
    this.ui.showMode("starting");
    try {
      if (source === "browser") {
        if (!capture?.supported()) {
          await this.fallbackToServer("unsupported");
          return;
        }
        const started = await this.call("start_monitoring", { session_id: session.sessionId, source: "pushed" });
        if (!this.sessionIsCurrent(captured)) {
          if (!started.isError) await this.call("stop_monitoring", { session_id: session.sessionId });
          return;
        }
        if (started.isError) {
          await this.fallbackToServer(errorCode(started));
          return;
        }
        try {
          await capture.start(
            (chunk) => this.queueChunk(session.sessionId, chunk),
            () => this.enqueue(async () => {
              if (this.session?.sessionId === session.sessionId &&
                  this.listeningSource === "browser") {
                await this.fallbackToServer("capture");
              }
            }),
          );
        } catch (error) {
          await capture.stop();
          if (!this.sessionIsCurrent(captured)) return;
          const reason = error instanceof AudioCaptureError ? error.code : "capture";
          await this.fallbackToServer(reason);
          return;
        }
        if (!this.sessionIsCurrent(captured)) {
          await capture.stop();
          await this.call("stop_monitoring", { session_id: session.sessionId });
          return;
        }
        this.ui.showNotice(undefined);
        this.beginListening("browser");
        return;
      }
      await capture?.stop();
      await this.pushWork;
      if (!this.sessionIsCurrent(captured)) return;
      const started = await this.call("start_monitoring", { session_id: session.sessionId });
      if (!this.sessionIsCurrent(captured)) {
        if (!started.isError) await this.call("stop_monitoring", { session_id: session.sessionId });
        return;
      }
      if (started.isError) {
        this.ui.showNotice(NOTICES.startFailed(errorCode(started)));
        this.ui.showMode("ready");
        return;
      }
      this.ui.showNotice(undefined);
      this.beginListening("server");
    } finally {
      this.microphoneStarting = false;
    }
  }

  private beginListening(source: MicrophoneSource): void {
    this.listeningSource = source;
    this.listening = true;
    this.ui.showMode("listening");
    this.poller?.stop();
    if (source === "server") {
      this.poller ??= this.createPoller(() => this.poll());
      this.poller.start();
    }
  }

  private async fallbackToServer(reason: string): Promise<void> {
    await this.options.capture?.stop();
    await this.pushWork;
    if (!this.serverMicrophone()) {
      // No server microphone to fall back to: the take waits until the browser one is allowed.
      this.listening = false;
      this.poller?.stop();
      if (!this.session) return;
      this.ui.showMode("ready");
      this.ui.showNotice(NOTICES.browserOnly(reason));
      return;
    }
    this.ui.setMicrophoneSource("server");
    const session = this.session;
    if (!session) return;
    const captured = this.captureSession();
    if (!captured) return;
    const started = await this.call("start_monitoring", { session_id: session.sessionId });
    if (!this.sessionIsCurrent(captured)) {
      if (!started.isError) await this.call("stop_monitoring", { session_id: session.sessionId });
      return;
    }
    if (started.isError) {
      this.ui.showNotice(NOTICES.browserFallbackFailed(errorCode(started)));
      this.ui.showMode("ready");
      return;
    }
    this.beginListening("server");
    this.ui.showNotice(NOTICES.browserFallback(reason));
  }

  /**
   * One push at a time: chunks that arrive during a round trip wait in `pushQueue` and go in
   * the next push, merged, so a slow server never builds a backlog of calls (APP-11).
   */
  private queueChunk(sessionId: string, chunk: AudioChunk): void {
    if (this.options.isHidden?.() === true) return;
    const captured = this.captureSession(sessionId);
    if (!captured) return;
    if (this.pushQueue.add(JSON.stringify(captured), chunk) && !this.audioSkippedShown) {
      this.audioSkippedShown = true;
      this.ui.showNotice(NOTICES.audioSkipped);
    }
    if (this.pumping) return;
    this.pumping = true;
    this.pushWork = this.pushWork.then(() => this.pump()).catch(() => this.pollFailed()).finally(() => {
      this.pumping = false;
    });
  }

  private async pump(): Promise<void> {
    for (let next = this.pushQueue.take(); next; next = this.pushQueue.take()) {
      const captured = JSON.parse(next.key) as CoachSessionToken;
      if (
        !this.sessionIsCurrent(captured) ||
        this.listeningSource !== "browser" ||
        !this.listening ||
        this.options.isHidden?.() === true
      ) continue;
      const read = readPosition(await this.call("push_audio_chunk", {
        session_id: captured.sessionId,
        pcm_b64: next.chunk.pcmB64,
        sample_rate: next.chunk.sampleRate,
      }));
      if (!this.sessionIsCurrent(captured) || !this.listening) continue;
      if (read.kind === "position") {
        this.pollSucceeded();
        this.show(read.position);
      } else if (read.kind === "error" && read.code === "SESSION_NOT_FOUND") {
        await this.handleClosedSession();
      } else if (!(read.kind === "error" && await this.analysisBroke(captured.sessionId, read.code))) {
        this.pollFailed();
      }
    }
  }

  /** One poll: a failure is counted, never thrown, so the scheduler keeps its rhythm. */
  private async poll(): Promise<void> {
    const session = this.session;
    if (!session) return;
    const captured = this.captureSession();
    if (!captured) return;
    const read = readPosition(await this.call("get_current_position", { session_id: session.sessionId }));
    if (!this.sessionIsCurrent(captured) || !this.listening) return;
    if (read.kind === "error" && read.code === "SESSION_NOT_FOUND") {
      await this.handleClosedSession();
      return;
    }
    if (read.kind === "error" && await this.analysisBroke(session.sessionId, read.code)) return;
    if (read.kind !== "position") return this.pollFailed();
    this.pollSucceeded();
    this.show(read.position);
  }

  /**
   * True, after stopping with the summary so far, when the server's live analysis broke: the
   * session reports state "failed" and every position read fails until it is restarted. Other
   * failures stay "lost contact", which retries.
   */
  private async analysisBroke(sessionId: string, code: string): Promise<boolean> {
    if (code !== "PROCESSING_FAILED") return false;
    if (readSessionState(await this.call("list_sessions", {}), sessionId) !== "failed") return false;
    if (this.session?.sessionId !== sessionId || !this.listening) return true;
    this.poller?.stop();
    await this.options.capture?.stop();
    this.pushQueue.clear();
    this.listening = false;
    await this.stop(false);
    this.ui.showNotice(NOTICES.analysisFailed);
    return true;
  }

  private async handleClosedSession(): Promise<void> {
    this.poller?.stop();
    await this.options.capture?.stop();
    this.listening = false;
    await this.stop(false);
    this.ui.showNotice(NOTICES.sessionClosed);
  }

  private pollFailed(): void {
    if (++this.failures >= FAILURES_BEFORE_NOTICE && !this.lostNoticeShown) {
      this.lostNoticeShown = true;
      this.ui.showNotice(NOTICES.serverLost);
    }
  }

  private pollSucceeded(): void {
    this.failures = 0;
    if (this.lostNoticeShown) {
      this.lostNoticeShown = false;
      this.ui.showNotice(undefined);
    }
  }

  private show(position: Sample & { sung_pitch_hz: number | null }): void {
    this.history.push(position);
    const status = statusView(position.status, position.accuracy_cents);
    this.ui.showReading({
      status,
      statusCode: position.status,
      text: readingText(position.status, position.accuracy_cents),
      cents: position.accuracy_cents,
      hz: position.sung_pitch_hz,
      expectedNote: position.expected_note,
      measure: position.measure,
      beat: position.beat,
      needle: status.graded ? centsToNeedle(position.accuracy_cents) : null,
    });
    this.ui.showHistory(this.history.lastMeasures(LAST_BARS));
    this.score.showCursor(position.measure, position.beat);
  }

  /** A tool call that never throws: a host failure is a FAILED result. */
  private async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    try {
      return await this.bridge.callTool(name, args);
    } catch {
      return FAILED;
    }
  }

  private enqueue(task: () => Promise<void>): void {
    this.work = this.work.then(task).catch(() => {});
  }

  private uiIsListening(): boolean {
    return this.listening;
  }

  private sessionIsCurrent(captured: CoachSessionToken): boolean {
    return this.session?.sessionId === captured.sessionId
      && this.sessionGeneration === captured.generation;
  }
}

/** Stands for a call the host could not carry out; reads as the error envelope with this code. */
const FAILED: ToolResult = {
  isError: true,
  content: [{ type: "text", text: JSON.stringify({ error: "The host could not run the tool.", error_code: "HOST_UNAVAILABLE" }) }],
};

function errorCode(result: ToolResult): string {
  try {
    const text = (result.content?.[0] as { text?: string } | undefined)?.text;
    const code = (JSON.parse(text ?? "{}") as { error_code?: unknown }).error_code;
    return typeof code === "string" ? code : "UNKNOWN_ERROR";
  } catch {
    return "UNKNOWN_ERROR";
  }
}
