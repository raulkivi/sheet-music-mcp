import { listParts } from "@sheet-music-mcp/ui-kit/score/parts";
import type {
  InvokeOutcome,
  StudioHost,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import {
  isStudioReference,
  type StudioReference,
} from "@sheet-music-mcp/ui-kit/studio/references";
import {
  otherEngine,
  staffAdvice,
} from "../recognition-review/advice.ts";
import {
  selectionSummary,
  toIssues,
  type Issue,
} from "../recognition-review/issues.ts";
import {
  PDF_MISSING_HINT,
  type ImportedSource,
  pageLabel,
  readPageSources,
  resolvePageSources,
} from "./pageSources.ts";
import { toDataUrl } from "../recognition-review/preview.ts";
import {
  headline,
  pageNote,
  readReview,
  type Review,
} from "../recognition-review/review.ts";
import type { ScorePane } from "../recognition-review/reviewer.ts";

export interface RecognitionSession {
  jobId: string;
  sources: readonly StudioReference[];
  engine: string;
}

export interface RecognitionSessionStore {
  load(): RecognitionSession | undefined;
  save(value: RecognitionSession): void;
  clear(): void;
}

export interface RecognitionView {
  review: Review;
  headline: string;
  advice?: string;
  issues: Issue[];
  selected: number | undefined;
  canAccept: boolean;
  canRerun: boolean;
  scoreReady: boolean;
  warningsReviewed: boolean;
  state: "succeeded" | "partial";
  engine: string;
  otherEngine: string;
  note?: string;
}

export interface RecognitionUi {
  showRecognitionSources(sources: readonly StudioReference[]): void;
  /** `active` is true while a job is being prepared, queued or running, so it can be canceled. */
  showRecognitionStatus(status: string, active?: boolean): void;
  showRecognitionResult(result: RecognitionView): void;
  showRecognitionPhoto(photo: string | undefined): void;
  showRecognitionAccepted(): void;
}

interface Options {
  store: RecognitionSessionStore;
  /** Whether omr-mcp reports its optional `pdf` feature; PDF handouts are refused without it. */
  pdfSupported?: () => boolean;
  pollDelay?: number;
  onState?: (jobId: string, state: JobState) => void;
}

type JobState =
  | "queued"
  | "running"
  | "succeeded"
  | "partial"
  | "failed"
  | "canceled";

const SOURCE_KINDS: ReadonlySet<StudioReference["kind"]> = new Set(["source-image", "pdf"]);

const ACTIVE: ReadonlySet<JobState> = new Set(["queued", "running"]);

export class StudioRecognition {
  private sources: StudioReference[] = [];
  private engine = "oemer";
  private jobId: string | undefined;
  private jobState: JobState | undefined;
  private review: Review | undefined;
  private issues: Issue[] = [];
  private selected: number | undefined;
  private reviewedWarnings = false;
  private pendingScore: StudioReference | undefined;
  private pendingXml: string | undefined;
  private validationFailure: string | undefined;
  private accepted = false;
  private accepting = false;
  private generation = 0;
  private work: Promise<void> = Promise.resolve();

  constructor(
    private readonly host: StudioHost,
    private readonly ui: RecognitionUi,
    private readonly pane: () => ScorePane,
    private readonly options: Options,
  ) {}

  async choose(): Promise<void> {
    let outcome;
    try {
      outcome = await this.host.importFiles({
        accept: this.pdfSupported() ? ["source-image", "pdf"] : ["source-image"],
        multiple: true,
      });
    } catch (error) {
      this.status(error instanceof Error ? error.message : "The image picker could not be opened.");
      return;
    }
    if (!outcome.ok) {
      this.status(`${outcome.error.error} (${outcome.error.code}).`);
      return;
    }
    const offered = [...outcome.references].filter((reference) => SOURCE_KINDS.has(reference.kind));
    const refused = !this.pdfSupported() && offered.some((reference) => reference.kind === "pdf");
    this.sources = refused ? [] : offered;
    this.ui.showRecognitionSources(this.sources);
    this.ui.showRecognitionPhoto(undefined);
    this.status(
      refused
        ? PDF_MISSING_HINT
        : this.sources.length === 0
          ? "No supported page image or PDF was selected."
          : this.sources.some((source) => source.kind === "pdf")
            ? `${this.sources.length} file${this.sources.length === 1 ? "" : "s"} ready to recognize.`
            : `${this.sources.length} page${this.sources.length === 1 ? "" : "s"} ready to recognize.`,
    );
  }

  start(
    sources: readonly StudioReference[] = this.sources,
    engine = this.engine,
  ): Promise<void> {
    if (sources.length === 0) {
      this.status("Choose one or more page images before recognizing.");
      return Promise.resolve();
    }
    if (!this.pdfSupported() && sources.some((source) => source.kind === "pdf")) {
      this.status(PDF_MISSING_HINT);
      return Promise.resolve();
    }
    this.sources = [...sources];
    this.engine = engine;
    this.ui.showRecognitionSources(this.sources);
    const generation = ++this.generation;
    const previousJob = this.jobId;
    const previousState = this.jobState;
    this.clearReview();
    this.status(preparing(sources), true);
    const operation = this.run(generation, sources, engine, previousJob, previousState);
    this.work = operation.catch(() => {});
    return this.work;
  }

  async restore(): Promise<void> {
    const saved = this.options.store.load();
    if (saved === undefined) return;
    const sources = [...saved.sources];
    if (
      typeof saved.jobId !== "string" ||
      saved.jobId.length === 0 ||
      typeof saved.engine !== "string" ||
      sources.length === 0 ||
      !sources.every((source) => isStudioReference(source) && SOURCE_KINDS.has(source.kind))
    ) {
      this.options.store.clear();
      return;
    }
    this.jobId = saved.jobId;
    this.jobState = "queued";
    this.notify(saved.jobId, "queued");
    this.sources = sources;
    this.engine = saved.engine;
    this.ui.showRecognitionSources(sources);
    const generation = ++this.generation;
    this.work = this.poll(generation).catch(() => {});
    await this.work;
  }

  async idle(): Promise<void> {
    let settled: Promise<void>;
    do {
      settled = this.work;
      await settled;
    } while (settled !== this.work);
  }

  async rerun(): Promise<void> {
    if (this.jobId !== undefined && this.jobState !== undefined && ACTIVE.has(this.jobState)) {
      await this.cancel(false);
      if (
        this.jobId !== undefined &&
        this.jobState !== undefined &&
        ACTIVE.has(this.jobState)
      ) return;
    }
    await this.start(this.sources, otherEngine(this.engine));
  }

  async cancel(clearStatus = true): Promise<void> {
    const jobId = this.jobId;
    const previousState = this.jobState;
    ++this.generation;
    const cancelGeneration = this.generation;
    this.clearReview();
    let outcome: InvokeOutcome | undefined;
    if (jobId !== undefined) {
      try {
        outcome = await this.host.invoke({
          server: "omr-mcp",
          tool: "cancel_recognition",
          args: { job_id: jobId },
        });
      } catch (error) {
        this.status(error instanceof Error ? error.message : "Cancellation failed.");
      }
      if (outcome === undefined || (!outcome.ok && outcome.error.code !== "CANCELED")) {
        this.jobId = jobId;
        this.jobState = previousState;
        this.work = this.poll(cancelGeneration).catch(() => {});
        if (outcome !== undefined) {
          this.status(`${outcome.error.error} (${outcome.error.code}).`);
        }
        return;
      }
    }
    this.jobId = undefined;
    this.jobState = "canceled";
    if (jobId !== undefined) this.notify(jobId, "canceled");
    this.work = Promise.resolve();
    this.options.store.clear();
    if (clearStatus) this.status("Recognition canceled. No late score can be accepted.");
  }

  select(index: number): void {
    const issue = this.issues[index];
    if (issue === undefined) return;
    this.selected = index;
    if (issue.measure !== undefined) this.pane().showMeasure(issue.measure);
    this.renderResult();
    this.status(selectionSummary(issue, index, this.issues.length));
  }

  confirmWarnings(confirmed: boolean): void {
    this.reviewedWarnings = confirmed === true;
    this.renderResult();
  }

  async accept(): Promise<StudioReference | undefined> {
    if (
      this.accepted ||
      this.pendingScore === undefined ||
      this.pendingXml === undefined ||
      !this.canAccept()
    ) {
      this.status(
        this.validationFailure ??
          "Review the unresolved warnings before accepting the recognized score.",
      );
      return undefined;
    }
    const generation = this.generation;
    const expectedReference = this.pendingScore;
    const expectedXml = this.pendingXml;
    this.accepting = true;
    this.renderResult();
    let read;
    try {
      read = await this.host.read(expectedReference);
    } catch {
      read = undefined;
    }
    if (
      generation !== this.generation ||
      this.pendingScore === undefined ||
      !sameReference(this.pendingScore, expectedReference)
    ) {
      return undefined;
    }
    this.accepting = false;
    if (
      read === undefined ||
      !read.ok ||
      !sameReference(read.reference, expectedReference) ||
      read.content.encoding !== "text" ||
      read.content.text !== expectedXml ||
      listParts(read.content.text).length === 0
    ) {
      this.pendingScore = undefined;
      this.pendingXml = undefined;
      this.renderResult();
      this.status("The recognized score has no recognized parts or could not be validated.");
      return undefined;
    }
    const accepted = read.reference;
    this.accepted = true;
    this.pendingScore = undefined;
    this.pendingXml = undefined;
    this.options.store.clear();
    this.ui.showRecognitionAccepted();
    this.status(`Recognition accepted as an opaque score reference (${accepted.version}).`);
    return accepted;
  }

  private async run(
    generation: number,
    sources: readonly StudioReference[],
    engine: string,
    previousJob: string | undefined,
    previousState: JobState | undefined,
  ): Promise<void> {
    if (
      previousJob !== undefined &&
      previousState !== undefined &&
      ACTIVE.has(previousState)
    ) {
      const canceled = await this.host.invoke({
        server: "omr-mcp",
        tool: "cancel_recognition",
        args: { job_id: previousJob },
      });
      if (!canceled.ok) {
        this.status(`${canceled.error.error} (${canceled.error.code}).`);
        return;
      }
      this.notify(previousJob, "canceled");
    }
    if (generation !== this.generation) return;
    this.status(preparing(sources), true);
    // The pages go by reference: the host sends their bytes to omr-mcp, so the page never reads
    // them back or names a file.
    const outcome = await this.host.invoke(
      { server: "omr-mcp", tool: "start_recognition", args: { engine }, refs: { images: [...sources] } },
      {
        onProgress: (event) => {
          if (generation === this.generation) {
            this.status(event.message ?? `Recognition ${event.state}.`, true);
          }
        },
      },
    );
    if (generation !== this.generation || !this.started(outcome)) return;
    const jobId = outcome.data.job_id;
    const state = outcome.data.state;
    if (typeof jobId !== "string" || (state !== "queued" && state !== "running")) {
      this.status("OMR did not return a usable recognition job identity.");
      return;
    }
    this.jobId = jobId;
    this.jobState = state;
    this.notify(jobId, state);
    this.options.store.save({ jobId, sources: [...sources], engine });
    this.status(state === "queued" ? "Recognition queued." : "Recognition running.", true);
    await this.poll(generation);
  }

  private async poll(generation: number): Promise<void> {
    const jobId = this.jobId;
    if (jobId === undefined) return;
    while (generation === this.generation) {
      const outcome = await this.host.invoke({
        server: "omr-mcp",
        tool: "get_recognition_job",
        args: { job_id: jobId },
      });
      if (generation !== this.generation) return;
      if (!outcome.ok) {
        // A host that no longer knows the job (the local host ends a page's jobs when the page
        // reloads) will never know it again: forget it.
        if (outcome.error.code === "RESOURCE_NOT_FOUND") this.options.store.clear();
        this.status(`${outcome.error.error} (${outcome.error.code}).`);
        return;
      }
      const state = this.jobStateOf(outcome.data.state);
      if (state === undefined) {
        this.status("OMR returned an unknown recognition job state.");
        return;
      }
      this.jobState = state;
      this.notify(jobId, state);
      if (state === "queued" || state === "running") {
        const progress = typeof outcome.data.progress === "number" ? outcome.data.progress : 0;
        const total = typeof outcome.data.total === "number" ? outcome.data.total : 0;
        const pages = readPageSources(outcome.data);
        const current = pages === undefined
          ? undefined
          : pageLabel(resolvePageSources(pages, importedSources(this.sources)), progress);
        this.status(
          typeof outcome.data.message === "string"
            ? `${outcome.data.message} ${progress}/${total}${current === undefined ? "" : ` (${current})`}`.trim()
            : `Recognition ${state}.`,
          true,
        );
        await this.wait();
        continue;
      }
      if (state === "failed") {
        const error = typeof outcome.data.error === "string"
          ? outcome.data.error
          : "Recognition failed.";
        this.status(error);
        this.options.store.clear();
        return;
      }
      if (state === "canceled") {
        this.options.store.clear();
        this.status("Recognition canceled. No late score can be accepted.");
        return;
      }
      await this.complete(generation, state, outcome.data);
      return;
    }
  }

  private async complete(
    generation: number,
    state: "succeeded" | "partial",
    data: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const review = readReview(data);
    if (review === undefined || this.jobId === undefined) {
      this.status("OMR completed without a valid Recognition Review summary.");
      return;
    }
    this.review = review;
    this.issues = toIssues(review.warnings);
    this.reviewedWarnings = false;
    this.renderResult();
    const [score, photo] = await Promise.all([
      this.loadScore(this.jobId),
      this.loadPhoto(this.jobId, review.pages.find((page) => page.index === 1)?.hasPreview === true),
    ]);
    if (generation !== this.generation) return;
    if (!score.ok) {
      this.pendingScore = undefined;
      this.pendingXml = undefined;
      this.validationFailure = score.message;
      this.renderResult();
      this.status(score.message);
      return;
    }
    this.pendingScore = score.reference;
    this.pendingXml = score.xml;
    this.validationFailure = undefined;
    this.ui.showRecognitionPhoto(photo);
    try {
      await this.pane().load(score.xml);
    } catch {
      this.pendingScore = undefined;
      this.pendingXml = undefined;
      this.validationFailure = "The recognized score could not be rendered for review.";
      this.renderResult();
      this.status("The recognized score could not be rendered for review.");
      return;
    }
    if (generation !== this.generation) return;
    this.jobState = state;
    this.renderResult();
    this.status(
      state === "partial"
        ? "Recognition completed with warnings. Review them before acceptance."
        : "Recognition completed. Accept it to make the score available to Practice.",
    );
  }

  private async loadScore(jobId: string): Promise<
    { ok: true; reference: StudioReference; xml: string } |
    { ok: false; message: string }
  > {
    const outcome = await this.host.invoke({
      server: "omr-mcp",
      tool: "get_recognized_score",
      args: { job_id: jobId },
    });
    if (!outcome.ok) {
      return { ok: false, message: `${outcome.error.error} (${outcome.error.code}).` };
    }
    const reference = outcome.references.find((item) => item.kind === "score");
    if (reference === undefined) {
      return { ok: false, message: "The host did not return an opaque recognized score reference." };
    }
    const read = await this.host.read(reference);
    if (!read.ok || read.content.encoding !== "text") {
      return { ok: false, message: "The host could not read the recognized score." };
    }
    if (listParts(read.content.text).length === 0) {
      return { ok: false, message: "The recognized score has no recognized parts." };
    }
    return { ok: true, reference, xml: read.content.text };
  }

  private async loadPhoto(jobId: string, available: boolean): Promise<string | undefined> {
    if (!available) return undefined;
    const parts: Uint8Array[] = [];
    let offset = 0;
    while (offset < 4 * 1024 * 1024) {
      const outcome = await this.host.invoke({
        server: "omr-mcp",
        tool: "get_source_preview",
        args: { job_id: jobId, page: 1, offset, length: 524_288 },
      });
      if (!outcome.ok) return undefined;
      // The local host reads the preview whole and answers an image reference instead of chunks.
      const image = outcome.references.find((reference) => reference.kind === "source-image");
      if (image !== undefined) return this.readPhoto(image);
      const encoded = outcome.data.data_b64;
      const length = outcome.data.length;
      const eof = outcome.data.eof;
      if (
        typeof encoded !== "string" ||
        typeof length !== "number" ||
        typeof eof !== "boolean"
      ) return undefined;
      const binary = atob(encoded);
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      if (bytes.length !== length) return undefined;
      parts.push(bytes);
      offset += length;
      if (eof) break;
      if (length === 0) return undefined;
    }
    const joined = new Uint8Array(offset);
    let at = 0;
    for (const part of parts) {
      joined.set(part, at);
      at += part.length;
    }
    return toDataUrl(joined);
  }

  private async readPhoto(reference: StudioReference): Promise<string | undefined> {
    const read = await this.host.read(reference);
    if (!read.ok || read.content.encoding !== "base64" || !read.mediaType.startsWith("image/")) return undefined;
    return `data:${read.mediaType};base64,${read.content.base64}`;
  }

  private pdfSupported(): boolean {
    return this.options.pdfSupported?.() ?? false;
  }

  private started(outcome: InvokeOutcome): outcome is Extract<InvokeOutcome, { ok: true }> {
    if (outcome.ok) return true;
    this.status(`${outcome.error.error} (${outcome.error.code}).`);
    return false;
  }

  private jobStateOf(value: unknown): JobState | undefined {
    return value === "queued" ||
      value === "running" ||
      value === "succeeded" ||
      value === "partial" ||
      value === "failed" ||
      value === "canceled"
      ? value
      : undefined;
  }

  private clearReview(): void {
    this.jobId = undefined;
    this.jobState = undefined;
    this.review = undefined;
    this.issues = [];
    this.selected = undefined;
    this.reviewedWarnings = false;
    this.pendingScore = undefined;
    this.pendingXml = undefined;
    this.validationFailure = undefined;
    this.accepted = false;
    this.accepting = false;
    this.ui.showRecognitionPhoto(undefined);
  }

  private canAccept(): boolean {
    const validated =
      !this.accepting &&
      this.pendingScore !== undefined &&
      this.pendingXml !== undefined &&
      this.review !== undefined;
    return validated && (this.issues.length === 0 || this.reviewedWarnings);
  }

  private renderResult(): void {
    if (this.review === undefined || this.jobState === undefined) return;
    if (this.jobState !== "succeeded" && this.jobState !== "partial") return;
    const result: RecognitionView = {
      review: this.review,
      headline: headline(this.review, this.issues.length),
      advice: staffAdvice({
        estimate: this.review.estimate,
        detected: this.review.parts,
        engine: this.review.engine,
      }),
      issues: this.issues,
      selected: this.selected,
      canAccept: this.canAccept(),
      canRerun: !this.accepting,
      scoreReady: this.pendingScore !== undefined,
      warningsReviewed: this.reviewedWarnings,
      state: this.jobState,
      engine: this.review.engine,
      otherEngine: otherEngine(this.review.engine),
      note: pageNote(this.review.pages.length),
    };
    this.ui.showRecognitionResult(result);
  }

  private status(message: string, active = false): void {
    this.ui.showRecognitionStatus(message, active);
  }

  private notify(jobId: string, state: JobState): void {
    this.options.onState?.(jobId, state);
  }

  private async wait(): Promise<void> {
    const delay = this.options.pollDelay ?? 250;
    if (delay <= 0) {
      await Promise.resolve();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

function preparing(sources: readonly StudioReference[]): string {
  const unit = sources.some((source) => source.kind === "pdf") ? "file" : "page";
  return `Preparing ${sources.length} ${unit}${sources.length === 1 ? "" : "s"} for recognition.`;
}

/** The request's files in order; the saved references carry their labels, so this survives a reload. */
function importedSources(sources: readonly StudioReference[]): ImportedSource[] {
  return sources.map((source) => ({
    name: source.label ?? "",
    kind: source.kind === "pdf" ? "pdf" : "image",
  }));
}

function sameReference(left: StudioReference, right: StudioReference): boolean {
  return (
    left.id === right.id &&
    left.kind === right.kind &&
    left.lineage === right.lineage &&
    left.version === right.version
  );
}

export class SessionRecognitionJobStore implements RecognitionSessionStore {
  constructor(
    private readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
    private readonly key = "kannel-rehearsal-studio.recognition-job",
  ) {}

  load(): RecognitionSession | undefined {
    try {
      const stored = this.storage.getItem(this.key);
      if (stored === null) return undefined;
      const parsed = JSON.parse(stored) as Partial<RecognitionSession>;
      if (
        typeof parsed.jobId !== "string" ||
        typeof parsed.engine !== "string" ||
        !Array.isArray(parsed.sources) ||
        !parsed.sources.every(isStudioReference)
      ) {
        this.storage.removeItem(this.key);
        return undefined;
      }
      return {
        jobId: parsed.jobId,
        engine: parsed.engine,
        sources: parsed.sources,
      };
    } catch {
      return undefined;
    }
  }

  save(value: RecognitionSession): void {
    try {
      this.storage.setItem(this.key, JSON.stringify(value));
    } catch {
      // The in-memory shell continues; reload recovery is unavailable in this host.
    }
  }

  clear(): void {
    try {
      this.storage.removeItem(this.key);
    } catch {
      // The in-memory shell is already cleared by the controller.
    }
  }
}
