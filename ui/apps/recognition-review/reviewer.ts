// Recognition Review behavior. Depends only on the HostBridge, a ReviewUi and a ScorePane, so it
// runs unchanged against FakeBridge in unit tests and against the real host.

import type { HostBridge, HostContext, ToolResult } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { errorEnvelope } from "@sheet-music-mcp/ui-kit/host/toolErrors";
import { otherEngine, staffAdvice } from "./advice.ts";
import { selectionSummary, toIssues, type Issue } from "./issues.ts";
import { acceptContext, acceptMessage, rerunStatus, type Rerun } from "./messages.ts";
import { loadPreview, PreviewError } from "./preview.ts";
import { headline, readDeliveredPath, readReview, type Review } from "./review.ts";

export interface ReviewUi {
  showHeadline(text: string | undefined): void;
  /** Every standing notice, in order; an empty list clears them. */
  showNotices(texts: string[]): void;
  showAdvice(text: string | undefined): void;
  showIssues(issues: Issue[]): void;
  /** `index` is the position in the shown list, undefined when nothing is selected. */
  showSelection(index: number | undefined, spoken: string): void;
  /** A data URL, or undefined when there is no photo. */
  showPhoto(url: string | undefined): void;
  /** The source pages to choose from (none or one hides the choice) and the one shown. */
  showPages(pages: number[], current: number | undefined): void;
  /** The polite live region for a re-run. */
  showStatus(text: string): void;
  showBusy(busy: boolean): void;
  /** The engine shown, and the one the re-run button would switch to. */
  showEngine(engine: string, other: string): void;
  allow(actions: { rerun: boolean; accept: boolean }): void;
  showAccepted(): void;
  applyHostContext(context: HostContext): void;
}

/** The recognized score's pane; the DOM implementation uses Verovio. */
export interface ScorePane {
  /** Rejects when the notation engine cannot start or the score cannot be read. */
  load(musicxml: string): Promise<void>;
  /** Marks the printed bar and scrolls it into view. */
  showMeasure(measure: number): void;
}

export const NOTICES = {
  failed: (code: string) => `The recognition failed (${code}).`,
  notARecognition: "This tool result is not a recognition result.",
  noReview:
    "This result has no review data, so the photo and the score are not shown. The issue list is still complete.",
  scoreFailed: (code: string) => `The recognized score could not be loaded (${code}).`,
  photoFailed: (code: string) => `The photo of the page could not be loaded (${code}).`,
  engineBlocked:
    "The viewer could not start the notation engine in this host (WebAssembly may be blocked). " +
    "The issue list and the photo still work.",
  noRequest: "The host did not pass the original request, so the page cannot recognize again.",
  noPhoto: (page: number) => `No photo of page ${page}.`,
  acceptFailed: "Accepting did not reach the host. Try again.",
};

type Input = Record<string, unknown>;

export class RecognitionReview {
  private input: Input | undefined;
  private review: Review | undefined;
  private issues: Issue[] = [];
  /** Set when the shown result came from a re-run: the model never saw it (APP-2). */
  private rerunResult: Rerun | undefined;
  private accepted = false;
  private generation = 0;
  /** The source page whose photo is shown. */
  private page: number | undefined;
  private running: Promise<void> | undefined;
  private work: Promise<void> = Promise.resolve();

  constructor(
    private readonly bridge: HostBridge,
    private readonly ui: ReviewUi,
    private readonly pane: ScorePane,
  ) {}

  async start(): Promise<void> {
    this.bridge.onToolInput((input) => (this.input = input.arguments));
    this.bridge.onToolResult((result) => this.enqueue(() => this.onToolResult(result)));
    this.bridge.onHostContext((context) => this.ui.applyHostContext(context));
    this.ui.applyHostContext(await this.bridge.connect());
  }

  /** Resolves when queued loading has finished. */
  async idle(): Promise<void> {
    let settled: Promise<void>;
    do {
      settled = this.work;
      await settled;
    } while (settled !== this.work);
  }

  /** Selects the issue at `index` of the list and shows its bar. */
  select(index: number): void {
    const issue = this.issues[index];
    if (!issue) return;
    this.ui.showSelection(index, selectionSummary(issue, index, this.issues.length));
    if (issue.measure !== undefined) this.pane.showMeasure(issue.measure);
  }

  /** Shows the photo of source page `index` (APP-12); the score pane already holds every page. */
  async showPage(index: number): Promise<void> {
    const review = this.review;
    const page = review?.pages.find((p) => p.index === index);
    if (!review || !page) return;
    this.page = index;
    this.ui.showPages(review.pages.map((p) => p.index), index);
    if (!review.jobId || !page.hasPreview) {
      this.ui.showPhoto(undefined);
      this.ui.showStatus(NOTICES.noPhoto(index));
      return;
    }
    const failed = await this.loadPhoto(review.jobId, this.generation, index);
    if (failed && this.page === index) this.ui.showStatus(failed);
  }

  /** Recognizes the same request again with the other engine. One run at a time. */
  rerun(): Promise<void> {
    this.running ??= this.runAgain().finally(() => (this.running = undefined));
    return this.running;
  }

  async accept(): Promise<void> {
    if (!this.review || this.accepted) return;
    this.accepted = true;
    try {
      await this.bridge.sendMessage(acceptMessage(this.rerunResult));
    } catch {
      this.accepted = false;
      this.ui.showStatus(NOTICES.acceptFailed);
      return;
    }
    this.ui.showAccepted();
    try {
      await this.bridge.updateModelContext(
        acceptContext({
          engine: this.review.engine,
          parts: this.review.parts,
          measures: this.review.measures,
          openIssues: this.issues.length,
        }),
      );
    } catch {
      // Optional: the message already carries the user's decision.
    }
  }

  private async runAgain(): Promise<void> {
    const current = this.review;
    if (!current) return;
    if (!this.input || !hasRequest(this.input)) {
      this.ui.showStatus(NOTICES.noRequest);
      return;
    }
    const engine = otherEngine(current.engine);
    const tool = Array.isArray(this.input.images) ? "recognize_sheets" : "recognize_sheet";
    this.ui.showBusy(true);
    this.ui.showStatus(rerunStatus.running(engine));
    try {
      // return "path": the model can then be handed the re-run's file on Accept (APP-2).
      const result = await this.bridge.callTool(tool, { ...this.input, engine, return: "path" });
      const read = result.isError ? undefined : readReview(result.structuredContent);
      if (!read) {
        const code = errorEnvelope(result)?.code ?? "UNEXPECTED_RESULT";
        this.ui.showStatus(rerunStatus.failed(engine, code));
        return;
      }
      await this.display(read);
      this.rerunResult = { engine: read.engine, path: readDeliveredPath(result) };
      this.ui.showStatus(rerunStatus.done(engine, read.parts, this.issues.length));
    } catch {
      this.ui.showStatus(rerunStatus.failed(engine, "UNKNOWN_ERROR"));
    } finally {
      this.ui.showBusy(false);
    }
  }

  private async onToolResult(result: ToolResult): Promise<void> {
    if (result.isError) {
      this.ui.showNotices([NOTICES.failed(errorEnvelope(result)?.code ?? "UNKNOWN_ERROR")]);
      this.ui.allow({ rerun: false, accept: false });
      return;
    }
    const read = readReview(result.structuredContent);
    if (!read) {
      this.ui.showNotices([NOTICES.notARecognition]);
      return;
    }
    this.rerunResult = undefined;
    await this.display(read);
  }

  /** Replaces everything on the page with this result. */
  private async display(review: Review): Promise<void> {
    const generation = ++this.generation;
    this.review = review;
    this.accepted = false;
    this.issues = toIssues(review.warnings);
    this.ui.showHeadline(headline(review, this.issues.length));
    this.ui.showAdvice(staffAdvice({ estimate: review.estimate, detected: review.parts, engine: review.engine }));
    this.ui.showIssues(this.issues);
    this.ui.showSelection(undefined, "");
    this.ui.showEngine(review.engine, otherEngine(review.engine));
    this.ui.allow({ rerun: this.input !== undefined && hasRequest(this.input), accept: true });
    const notices: string[] = [];
    const first = review.pages[0];
    this.page = first?.index;
    this.ui.showPages(review.jobId ? review.pages.map((p) => p.index) : [], first?.index);
    if (!review.jobId) {
      this.ui.showNotices([...notices, NOTICES.noReview]);
      this.ui.showPhoto(undefined);
      return;
    }
    this.ui.showNotices(notices);
    const jobId = review.jobId;
    const outcomes = await Promise.all([
      this.loadScore(jobId),
      first?.hasPreview ? this.loadPhoto(jobId, generation, first.index) : undefined,
    ]);
    if (generation !== this.generation) return;
    this.ui.showNotices([...notices, ...outcomes.filter((o): o is string => typeof o === "string")]);
  }

  /** A notice when the score cannot be shown, else undefined. */
  private async loadScore(jobId: string): Promise<string | undefined> {
    let musicxml: unknown;
    try {
      const result = await this.bridge.callTool("get_recognized_score", { job_id: jobId });
      const failure = errorEnvelope(result);
      if (failure) return NOTICES.scoreFailed(failure.code);
      musicxml = result.structuredContent?.musicxml;
    } catch {
      return NOTICES.scoreFailed("UNKNOWN_ERROR");
    }
    if (typeof musicxml !== "string" || musicxml === "") return NOTICES.scoreFailed("UNEXPECTED_RESULT");
    try {
      await this.pane.load(musicxml);
    } catch {
      return NOTICES.engineBlocked;
    }
    return undefined;
  }

  private async loadPhoto(jobId: string, generation: number, page: number): Promise<string | undefined> {
    this.ui.showPhoto(undefined);
    try {
      const url = await loadPreview(this.bridge, jobId, page);
      // A newer result or another page may have been chosen while this one loaded.
      if (generation === this.generation && page === this.page) this.ui.showPhoto(url);
      return undefined;
    } catch (error) {
      return NOTICES.photoFailed(error instanceof PreviewError ? error.code : "UNKNOWN_ERROR");
    }
  }

  private enqueue(task: () => Promise<void>): void {
    this.work = this.work.then(task).catch(() => {});
  }
}

const hasRequest = (input: Input): boolean => typeof input.image === "string" || Array.isArray(input.images);
