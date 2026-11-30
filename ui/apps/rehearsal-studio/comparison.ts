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
}

export interface ComparisonUi {
  renderComparison(view: ComparisonView): void;
}

export interface ComparisonScorePanes {
  load(
    reference: string,
    target: string,
    legend: Record<string, string>,
  ): Promise<void>;
  showRange(start: number, end: number): void;
  clear?(): void;
}

export type ComparisonOutcome =
  | { ok: true; count: number; identical: boolean }
  | { ok: false; code: string; message: string };

export class StudioComparison {
  private changes: Change[] = [];
  private filters: readonly string[] = [];
  private selected: number | undefined;
  private similarity: number | undefined;
  private status: ComparisonView["status"] = "idle";
  private message = "Choose a counterpart, then compare the editions.";

  constructor(
    private readonly host: StudioHost,
    private readonly ui: ComparisonUi,
    private readonly panes: ComparisonScorePanes,
  ) {}

  async compare(
    reference: StudioReference,
    target: StudioReference,
    filters: readonly string[],
  ): Promise<ComparisonOutcome> {
    this.filters = [...filters];
    this.status = "working";
    this.message = "Comparing the selected score editions…";
    this.paint();
    const outcome = await this.host.invoke({
      server: "comparer-mcp",
      tool: "compare_scores",
      args: { detail: "full" },
      refs: { reference_xml: reference, target_xml: target },
      parent: target,
    });
    if (!outcome.ok) return this.failed(outcome);
    const parsed = readDiff(outcome.data);
    if (!parsed.ok || parsed.diff.changes === undefined) {
      return this.failure(
        "UNEXPECTED_RESULT",
        "compare_scores did not return a full change list.",
      );
    }
    this.changes = [...parsed.diff.changes];
    this.similarity = parsed.diff.similarity;
    this.selected = undefined;
    const scores = parsed.diff.diffId
      ? await this.loadScores(parsed.diff.diffId)
      : true;
    if (!scores) {
      return { ok: false, code: "SCORES_UNAVAILABLE", message: "The compared scores could not be rendered." };
    }
    this.status = "ready";
    this.message = this.changes.length === 0
      ? "The selected editions are identical."
      : `${this.changes.length} differences found.`;
    this.paint();
    return {
      ok: true,
      count: this.changes.length,
      identical: this.changes.length === 0,
    };
  }

  setFilters(filters: readonly string[]): void {
    this.filters = [...new Set(filters)];
    if (
      this.selected !== undefined &&
      this.visible()[this.selected] === undefined
    ) {
      this.selected = undefined;
    }
    this.paint();
  }

  select(index: number): void {
    const difference = this.differences()[index];
    if (difference === undefined) return;
    this.selected = index;
    this.panes.showRange(difference.bar[0], difference.bar[1]);
    this.paint();
  }

  clear(): void {
    this.changes = [];
    this.similarity = undefined;
    this.selected = undefined;
    this.status = "idle";
    this.message = "Choose a counterpart, then compare the editions.";
    this.panes.clear?.();
    this.paint();
  }

  private async loadScores(diffId: string): Promise<boolean> {
    const outcome = await this.host.invoke({
      server: "comparer-mcp",
      tool: "get_diff_scores",
      args: { diff_id: diffId },
    });
    if (!outcome.ok) {
      this.failed(outcome);
      return false;
    }
    const reference = outcome.data.reference_musicxml;
    const target = outcome.data.target_musicxml;
    if (typeof reference !== "string" || typeof target !== "string") {
      this.failure(
        "UNEXPECTED_RESULT",
        "get_diff_scores did not return both score panes.",
      );
      return false;
    }
    const legend = readLegend(outcome.data.legend);
    try {
      await this.panes.load(reference, target, legend);
      return true;
    } catch {
      this.failure(
        "RENDER_FAILED",
        "The comparison scores could not be rendered.",
      );
      return false;
    }
  }

  private failed(outcome: Extract<InvokeOutcome, { ok: false }>): ComparisonOutcome {
    return this.failure(outcome.error.code, outcome.error.error);
  }

  private failure(code: string, message: string): ComparisonOutcome {
    this.status = "failed";
    this.message = message;
    this.selected = undefined;
    this.paint();
    return { ok: false, code, message };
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
    this.ui.renderComparison({
      status: this.status,
      message: this.message,
      similarity: this.similarity,
      differences,
      kinds: kindsPresent(this.changes),
      filters: [...this.filters],
      selected: this.selected,
      identical: this.status === "ready" && this.changes.length === 0,
    });
  }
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
