import type {
  InvokeOutcome,
  StudioHost,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  describeChange,
  kindsPresent,
  readDiff,
  visibleChanges,
  type Change,
  type KindOption,
} from "../diff-viewer/model.ts";
import type { StudioAssistantEvidence } from "./studio.ts";

export interface StudioDifference {
  index: number;
  part: string;
  bar: readonly [number, number];
  category: string;
  before: string;
  after: string;
  description: string;
  change: Change;
}

export interface ComparisonView {
  status: "idle" | "working" | "ready" | "failed";
  message: string;
  similarity: number | undefined;
  differences: readonly StudioDifference[];
  kinds: readonly KindOption[];
  filters: readonly string[];
  selected: number | undefined;
  identical: boolean;
  /** Set when the counterpart was superseded and a newer version can be compared instead. */
  offer: { version: number; label: string } | undefined;
}

export interface ComparisonUi {
  renderComparison(view: ComparisonView): void;
}

export interface ComparisonScorePanes {
  load(
    reference: string,
    target: string,
    legend: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<void>;
  showRange(start: number, end: number): void;
  /** Marks every change's bar range in both panes, apart from the selection. */
  markChanges?(ranges: readonly (readonly [number, number])[]): void;
  clearSelection(): void;
  clear?(): void;
}

export type ComparisonOutcome =
  | {
      ok: true;
      count: number;
      identical: boolean;
      filters: readonly string[];
    }
  | { ok: false; code: string; message: string; offer?: StudioReference };

export interface CounterpartOffer {
  message: string;
  newer: StudioReference;
}

/** The newer version of a superseded counterpart, with the status text that offers it. */
export function staleCounterpartOffer(
  code: string,
  counterpart: StudioReference,
  known: readonly StudioReference[],
): CounterpartOffer | undefined {
  if (code !== "STALE_REFERENCE") return undefined;
  const newer = known
    .filter((candidate) =>
      candidate.lineage === counterpart.lineage && candidate.version > counterpart.version
    )
    .sort((a, b) => b.version - a.version)[0];
  if (newer === undefined) return undefined;
  return {
    newer,
    message: `Version ${counterpart.version} was replaced by version ${newer.version}. ` +
      `Compare with version ${newer.version}?`,
  };
}

export class StudioComparison {
  private changes: Change[] = [];
  private filters: readonly string[] = [];
  private selected: Change | undefined;
  private similarity: number | undefined;
  private status: ComparisonView["status"] = "idle";
  private message = "Choose a counterpart, then compare the editions.";
  private request = 0;
  private requestAbort: AbortController | undefined;
  private references: readonly StudioReference[] = [];
  private offer: StudioReference | undefined;
  private readonly contextListeners = new Set<() => void>();

  constructor(
    private readonly host: StudioHost,
    private readonly ui: ComparisonUi,
    private readonly panes: ComparisonScorePanes,
  ) {}

  async compare(
    reference: StudioReference,
    target: StudioReference,
    filters: readonly string[],
    known: readonly StudioReference[] = [],
    options: { history?: boolean } = {},
  ): Promise<ComparisonOutcome> {
    const request = this.beginRequest();
    const signal = this.requestAbort!.signal;
    this.filters = [...filters];
    this.changes = [];
    this.similarity = undefined;
    this.selected = undefined;
    this.offer = undefined;
    this.status = "working";
    this.message = "Comparing the selected score editions…";
    this.panes.clear?.();
    this.paint();
    this.references = [reference, target];
    const outcome = await this.host.invoke({
      server: "comparer-mcp",
      tool: "compare_scores",
      args: { detail: "full" },
      refs: { reference_xml: reference, target_xml: target },
      // Reading history compares an older edition with the current one, so the current one is the
      // parent the host checks for staleness.
      parent: options.history === true ? reference : target,
    }, { signal });
    if (!this.isCurrent(request, signal)) return canceled();
    if (!outcome.ok) {
      const offer = staleCounterpartOffer(outcome.error.code, target, known);
      if (offer === undefined) return this.failed(outcome);
      this.offer = offer.newer;
      const failure = this.failure(outcome.error.code, offer.message);
      return { ...failure, offer: offer.newer } as ComparisonOutcome;
    }
    const parsed = readDiff(outcome.data);
    if (!parsed.ok || parsed.diff.changes === undefined) {
      return this.failure(
        "UNEXPECTED_RESULT",
        "compare_scores did not return a full change list.",
      );
    }
    const changes = [...parsed.diff.changes];
    const scores = parsed.diff.diffId
      ? await this.loadScores(parsed.diff.diffId, request, signal)
      : ({ ok: true } as const);
    if (!this.isCurrent(request, signal)) return canceled();
    if (!scores.ok) return this.failure(scores.code, scores.message);
    this.changes = changes;
    this.filters = reconcileFilters(this.changes, this.filters);
    this.similarity = parsed.diff.similarity;
    this.status = "ready";
    this.message = this.changes.length === 0
      ? "The selected editions are identical."
      : `${this.changes.length} differences found.`;
    this.paint();
    this.markChanges();
    return {
      ok: true,
      count: this.changes.length,
      identical: this.changes.length === 0,
      filters: [...this.filters],
    };
  }

  setFilters(filters: readonly string[]): void {
    this.filters = this.status === "ready"
      ? reconcileFilters(this.changes, filters)
      : [...new Set(filters)];
    const selected = this.selected;
    if (selected === undefined) {
      this.paint();
      this.markChanges();
      return;
    }
    const visible = this.visible();
    if (!visible.includes(selected)) {
      this.selected = undefined;
      this.panes.clearSelection();
    } else {
      this.panes.showRange(selected.measure_number, selected.measure_number);
    }
    this.paint();
    this.markChanges();
  }

  select(index: number): void {
    const difference = this.differences()[index];
    if (difference === undefined) return;
    this.selected = difference.change;
    this.panes.showRange(difference.bar[0], difference.bar[1]);
    this.paint();
  }

  clear(): void {
    this.cancelRequest();
    this.changes = [];
    this.similarity = undefined;
    this.selected = undefined;
    this.status = "idle";
    this.message = "Choose a counterpart, then compare the editions.";
    this.references = [];
    this.offer = undefined;
    this.panes.clear?.();
    this.paint();
  }

  onContextChange(listener: () => void): () => void {
    this.contextListeners.add(listener);
    return () => this.contextListeners.delete(listener);
  }

  assistantContext(): unknown {
    return {
      status: this.status,
      message: this.message,
      similarity: this.similarity ?? null,
      filters: [...this.filters],
      references: this.references.map((reference) => ({
        id: reference.id,
        lineage: reference.lineage,
        version: reference.version,
      })),
      selected: this.selected === undefined ? null : {
        part: this.selected.part_name,
        measure: this.selected.measure_number,
        operation: this.selected.operation,
        reference: this.selected.reference,
        target: this.selected.target,
      },
      changes: this.changes,
    };
  }

  assistantEvidence(): StudioAssistantEvidence {
    const differences = this.differences();
    return {
      references: this.references,
      summary: differences.length === 0
        ? this.status === "ready"
          ? "The compared editions are identical."
          : ""
        : differences.map((difference) =>
            `${difference.part}, bar ${difference.bar[0]}` +
            `${difference.bar[1] === difference.bar[0] ? "" : `–${difference.bar[1]}`}: ` +
            `${difference.description}`
          ).join("; "),
    };
  }

  private async loadScores(
    diffId: string,
    request: number,
    signal: AbortSignal,
  ): Promise<
    | { ok: true }
    | { ok: false; code: string; message: string }
  > {
    const outcome = await this.host.invoke({
      server: "comparer-mcp",
      tool: "get_diff_scores",
      args: { diff_id: diffId },
    }, { signal });
    if (!this.isCurrent(request, signal)) return canceled();
    if (!outcome.ok) {
      return {
        ok: false,
        code: outcome.error.code,
        message: outcome.error.error,
      };
    }
    const reference = outcome.data.reference_musicxml;
    const target = outcome.data.target_musicxml;
    if (typeof reference !== "string" || typeof target !== "string") {
      return {
        ok: false,
        code: "UNEXPECTED_RESULT",
        message: "get_diff_scores did not return both score panes.",
      };
    }
    const legend = readLegend(outcome.data.legend);
    try {
      await this.panes.load(reference, target, legend, signal);
      if (!this.isCurrent(request, signal)) return canceled();
      return { ok: true };
    } catch {
      return {
        ok: false,
        code: "RENDER_FAILED",
        message: "The comparison scores could not be rendered.",
      };
    }
  }

  private failed(outcome: Extract<InvokeOutcome, { ok: false }>): ComparisonOutcome {
    return this.failure(outcome.error.code, outcome.error.error);
  }

  private failure(code: string, message: string): ComparisonOutcome {
    this.status = "failed";
    this.message = message;
    this.selected = undefined;
    this.panes.clearSelection();
    this.paint();
    return { ok: false, code, message };
  }

  private beginRequest(): number {
    this.requestAbort?.abort();
    this.requestAbort = new AbortController();
    return ++this.request;
  }

  private cancelRequest(): void {
    this.requestAbort?.abort();
    this.requestAbort = undefined;
    this.request += 1;
  }

  private isCurrent(request: number, signal: AbortSignal): boolean {
    return request === this.request &&
      this.requestAbort?.signal === signal &&
      !signal.aborted;
  }

  private markChanges(): void {
    this.panes.markChanges?.(this.differences().map((difference) => difference.bar));
  }

  private visible(): Change[] {
    return visibleChanges(this.changes, new Set(this.filters));
  }

  private differences(): StudioDifference[] {
    return this.visible().map((change, index) => ({
      index,
      part: change.part_name,
      bar: [change.measure_number, change.measure_number],
      category: change.operation,
      before: noteValue(change.reference),
      after: noteValue(change.target),
      description: describeChange(change),
      change,
    }));
  }

  private paint(): void {
    const differences = this.differences();
    const selected = this.selected === undefined
      ? undefined
      : differences.findIndex((difference) => difference.change === this.selected);
    this.ui.renderComparison({
      status: this.status,
      message: this.message,
      similarity: this.similarity,
      differences,
      kinds: kindsPresent(this.changes),
      filters: [...this.filters],
      selected: selected === undefined || selected < 0 ? undefined : selected,
      identical: this.status === "ready" && this.changes.length === 0,
      offer: this.offer === undefined
        ? undefined
        : {
            version: this.offer.version,
            label: `Compare with version ${this.offer.version}`,
          },
    });
    for (const listener of this.contextListeners) listener();
  }
}

function canceled(): ComparisonOutcome {
  return {
    ok: false,
    code: "CANCELED",
    message: "The comparison was superseded by a newer Studio selection.",
  };
}

function noteValue(note: Change["reference"]): string {
  if (note === null) return "absent";
  return note.is_rest ? "rest" : note.pitch;
}

function readLegend(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function reconcileFilters(
  changes: readonly Change[],
  filters: readonly string[],
): string[] {
  const categories = new Set(kindsPresent(changes).map((kind) => kind.kind));
  return [...new Set(filters)].filter((category) => categories.has(category));
}
