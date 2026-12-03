import type { ToolResult } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import type {
  InvokeOutcome,
  StudioHost,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  acceptedIds,
  mergedText,
  newReview,
  reviewRows,
  toggleHunk,
  withProposed,
  type Layout,
  type Review,
  type Row,
} from "../abc-workbench/review.ts";
import {
  LiveValidator,
  type ValidationState,
} from "../abc-workbench/validation.ts";
import {
  canReviewHunks,
  editModeAfterLoad,
  type EditMode,
} from "./editMode.ts";

export type StudioEditMode = EditMode;

export interface StudioEditView {
  mode: StudioEditMode;
  canReview: boolean;
  layout: Layout;
  rows: readonly Row[];
  text: string;
  revision: number;
  validation: ValidationState;
  kept: number;
  total: number;
  canAccept: boolean;
  status: "idle" | "loading" | "ready" | "working" | "accepted" | "failed";
  message: string;
}

export interface StudioEditUi {
  renderEdit(view: StudioEditView): void;
}

export type StudioEditOutcome =
  | { ok: true; reference: StudioReference; accepted: number; total: number }
  | { ok: false; code: string; message: string };

interface AssistantEditRequest {
  part: string;
  measures: [number, number];
  abc: string;
}

interface EditorSnapshot {
  review: Review;
  source: EditSource | undefined;
  mode: StudioEditMode;
  layout: Layout;
  validation: ValidationState;
  status: StudioEditView["status"];
  message: string;
  revision: number;
}

interface EditSource {
  parent: StudioReference;
  part: string;
  measures: [number, number];
}

export class StudioEditor {
  private review: Review = newReview("", "");
  private source: EditSource | undefined;
  private mode: StudioEditMode = editModeAfterLoad();
  private layout: Layout = "changes";
  private validation: ValidationState = { status: "idle" };
  private status: StudioEditView["status"] = "idle";
  private message = "Load ABC from the active score to begin.";
  private revision = 0;
  private request = 0;
  private requestAbort: AbortController | undefined;
  private readonly contextListeners = new Set<() => void>();
  private readonly validator: LiveValidator;

  constructor(
    private readonly host: StudioHost,
    private readonly ui: StudioEditUi,
  ) {
    this.validator = new LiveValidator(
      (abc) => this.validate(abc),
      (validation) => {
        this.validation = validation;
        this.paint();
      },
    );
  }

  async load(
    parent: StudioReference,
    part: string,
    measures: [number, number],
  ): Promise<boolean> {
    if (!validRange(measures) || part.trim() === "") {
      this.fail("INVALID_PARAMETER", "Choose a part and a valid inclusive bar range.");
      return false;
    }
    const request = this.beginRequest();
    this.source = undefined;
    this.review = newReview("", "");
    this.mode = editModeAfterLoad();
    this.validation = { status: "idle" };
    this.validator.input("");
    this.revision += 1;
    this.status = "loading";
    this.message = "Exporting the selected bars as ABC…";
    this.paint();
    const outcome = await this.host.invoke({
      server: "musicxml-abc-mcp",
      tool: "musicxml_to_abc",
      args: { part, measures },
      refs: { musicxml: parent },
    }, { signal: this.requestAbort?.signal });
    if (request !== this.request) return false;
    if (!outcome.ok) {
      this.fail(outcome.error.code, outcome.error.error, outcome.error.hint);
      return false;
    }
    const abc = outcome.data.abc;
    if (typeof abc !== "string") {
      this.fail("UNEXPECTED_RESULT", "musicxml_to_abc did not return ABC text.");
      return false;
    }
    this.source = { parent, part, measures };
    this.review = newReview(abc, abc);
    this.mode = editModeAfterLoad();
    this.validation = { status: "idle" };
    this.status = "ready";
    this.message = "ABC loaded. Edit the full text, then review individual hunks.";
    this.revision += 1;
    this.validator.input(abc);
    this.paint();
    return true;
  }

  setMode(mode: StudioEditMode): void {
    if (mode === "review" &&
      !canReviewHunks(this.review.original, this.review.proposed)) {
      mode = "full";
    }
    this.mode = mode;
    if (mode === "full") this.revision += 1;
    this.paint();
  }

  onContextChange(listener: () => void): () => void {
    this.contextListeners.add(listener);
    return () => this.contextListeners.delete(listener);
  }

  assistantContext(): unknown {
    const snapshot = this.snapshot();
    return {
      source: snapshot.source === undefined
        ? null
        : {
            reference: snapshot.source.parent,
            part: snapshot.source.part,
            measures: snapshot.source.measures,
          },
      mode: snapshot.mode,
      layout: snapshot.layout,
      status: snapshot.status,
      revision: snapshot.revision,
      original: snapshot.review.original,
      proposed: snapshot.review.proposed,
      kept: [...acceptedIds(snapshot.review)],
      validation: snapshot.validation,
    };
  }

  setLayout(layout: Layout): void {
    this.layout = layout;
    this.paint();
  }

  edit(text: string): void {
    if (this.source === undefined) return;
    this.invalidateAcceptance();
    this.review = withProposed(this.review, text);
    if (this.mode === "review" && !canReviewHunks(this.review.original, text)) {
      this.mode = "full";
      this.revision += 1;
    }
    this.status = "ready";
    this.message = "Review the selected hunks before creating a score version.";
    this.validateReview();
    this.paint();
  }

  toggleHunk(id: number): void {
    this.invalidateAcceptance();
    this.review = toggleHunk(this.review, id);
    this.status = "ready";
    this.message = "Review the selected hunks before creating a score version.";
    this.validateReview();
    this.paint();
  }

  reset(message?: string): void {
    this.beginRequest();
    this.source = undefined;
    this.review = newReview("", "");
    this.validation = { status: "idle" };
    this.validator.input("");
    this.status = message === undefined ? "idle" : "accepted";
    this.message = message ?? "Load ABC from the active score to begin.";
    this.revision += 1;
    this.paint();
  }

  async acceptSelected(active?: StudioReference): Promise<StudioEditOutcome> {
    const source = this.source;
    if (source !== undefined && !sameReference(source.parent, active)) {
      const message = "The active score changed. Reload ABC from the current score before accepting.";
      this.fail("STALE_REFERENCE", message);
      return { ok: false, code: "STALE_REFERENCE", message };
    }
    if (!source || !this.canAccept()) {
      const message = this.validation.status === "invalid"
        ? "Fix the invalid ABC before creating a score version."
        : "Load and validate at least one changed hunk before accepting.";
      this.fail("INVALID_PARAMETER", message);
      return { ok: false, code: "INVALID_PARAMETER", message };
    }
    const abc = mergedText(this.review);
    const accepted = acceptedIds(this.review).size;
    const total = this.review.hunks.length;
    const request = this.beginRequest();
    this.status = "working";
    this.message = "Applying the selected ABC hunks…";
    this.paint();
    let outcome: InvokeOutcome;
    try {
      outcome = await this.host.invoke({
        server: "musicxml-abc-mcp",
        tool: "apply_abc_edit",
        args: {
          part: source.part,
          measures: source.measures,
          abc,
          return: "inline",
        },
        refs: { musicxml: source.parent },
        parent: source.parent,
      }, { signal: this.requestAbort?.signal });
    } catch (error) {
      if (request !== this.request) {
        return {
          ok: false,
          code: "CANCELED",
          message: "The active score changed while the edit was being applied.",
        };
      }
      const message = error instanceof Error ? error.message : "The edit could not be applied.";
      this.fail("UNKNOWN_ERROR", message);
      return { ok: false, code: "UNKNOWN_ERROR", message };
    }
    if (request !== this.request) {
      return {
        ok: false,
        code: "CANCELED",
        message: "The active score changed while the edit was being applied.",
      };
    }
    if (!outcome.ok) {
      this.fail(outcome.error.code, outcome.error.error, outcome.error.hint);
      return {
        ok: false,
        code: outcome.error.code,
        message: outcome.error.error,
      };
    }
    const reference = outcome.references.find(
      (candidate) => candidate.kind === "score",
    );
    if (reference === undefined) {
      this.fail("UNEXPECTED_RESULT", "The accepted edit did not create a score version.");
      return {
        ok: false,
        code: "UNEXPECTED_RESULT",
        message: "The accepted edit did not create a score version.",
      };
    }
    this.status = "accepted";
    this.message = `Accepted ${accepted} of ${total} hunks and created version ${reference.version}.`;
    this.paint();
    return { ok: true, reference, accepted, total };
  }

  /**
   * Applies one already-confirmed assistant edit. On every pre-apply failure the editor restores
   * its previous text and hunk choices, so a rejected or malformed proposal is non-destructive.
   */
  async applyAssistantProposal(
    active: StudioReference,
    proposed: AssistantEditRequest,
  ): Promise<StudioEditOutcome> {
    const snapshot = this.snapshot();
    if (!await this.load(active, proposed.part, proposed.measures)) {
      this.restore(snapshot);
      return { ok: false, code: "PROCESSING_FAILED", message: "The proposed ABC range could not be loaded." };
    }
    this.edit(proposed.abc);
    const validation = await this.validate(proposed.abc);
    const valid = validation.isError !== true &&
      validation.structuredContent?.valid === true;
    if (!valid) {
      this.restore(snapshot);
      const message = "The assistant's proposed ABC is not valid for the selected bars.";
      return { ok: false, code: "INVALID_PARAMETER", message };
    }
    this.validation = { status: "valid", errors: [], warnings: [], problems: [] };
    this.paint();
    const outcome = await this.acceptSelected(active);
    if (!outcome.ok) this.restore(snapshot);
    return outcome;
  }

  private async validate(abc: string): Promise<ToolResult> {
    const outcome = await this.host.invoke({
      server: "musicxml-abc-mcp",
      tool: "validate_abc",
      args: { abc },
    });
    if (!outcome.ok) {
      return {
        content: [{ type: "text", text: outcome.error.error }],
        isError: true,
      };
    }
    return {
      content: [{ type: "text", text: JSON.stringify(outcome.data) }],
      structuredContent: { ...outcome.data },
    };
  }

  private validateReview(): void {
    this.validator.input(mergedText(this.review));
  }

  private beginRequest(): number {
    this.requestAbort?.abort();
    this.requestAbort = new AbortController();
    return ++this.request;
  }

  private invalidateAcceptance(): void {
    if (this.status !== "working") return;
    this.requestAbort?.abort();
    this.requestAbort = undefined;
    this.request += 1;
  }

  private canAccept(): boolean {
    return this.source !== undefined &&
      this.review.hunks.length > 0 &&
      acceptedIds(this.review).size > 0 &&
      this.validation.status === "valid" &&
      this.status !== "working";
  }

  private fail(code: string, message: string, hint?: string): void {
    this.status = "failed";
    this.message = [message, hint].filter(Boolean).join(" ");
    if (this.validation.status === "invalid") this.validation = { ...this.validation };
    this.paint();
  }

  private paint(): void {
    const kept = acceptedIds(this.review).size;
    const total = this.review.hunks.length;
    this.ui.renderEdit({
      mode: this.mode,
      canReview: canReviewHunks(this.review.original, this.review.proposed),
      layout: this.layout,
      rows: reviewRows(this.review, this.layout),
      text: this.review.proposed,
      revision: this.revision,
      validation: this.validation,
      kept,
      total,
      canAccept: this.canAccept(),
      status: this.status,
      message: this.message,
    });
    for (const listener of this.contextListeners) listener();
  }

  private snapshot(): EditorSnapshot {
    return {
      review: this.review,
      source: this.source,
      mode: this.mode,
      layout: this.layout,
      validation: this.validation,
      status: this.status,
      message: this.message,
      revision: this.revision,
    };
  }

  private restore(snapshot: EditorSnapshot): void {
    this.beginRequest();
    this.review = snapshot.review;
    this.source = snapshot.source;
    this.mode = snapshot.mode;
    this.layout = snapshot.layout;
    this.validation = snapshot.validation;
    this.status = snapshot.status;
    this.message = snapshot.message;
    this.revision = snapshot.revision;
    this.validator.input(snapshot.review.proposed);
    this.paint();
  }
}

function validRange(range: [number, number]): boolean {
  return range.every((value) => Number.isSafeInteger(value) && value >= 0) &&
    range[0] <= range[1];
}

function sameReference(left: StudioReference, right: StudioReference | undefined): boolean {
  return right !== undefined &&
    left.id === right.id &&
    left.lineage === right.lineage &&
    left.version === right.version;
}
