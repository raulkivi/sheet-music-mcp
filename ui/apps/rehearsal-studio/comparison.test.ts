import { describe, expect, it } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import { fixtureFor } from "@sheet-music-mcp/ui-kit/studio/fixtures";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  StudioComparison,
  type ComparisonUi,
  type ComparisonView,
  type ComparisonScorePanes,
} from "./comparison.ts";

class MemoryUi implements ComparisonUi {
  view: ComparisonView | undefined;
  renderComparison(view: ComparisonView): void {
    this.view = view;
  }
}

class MemoryPanes implements ComparisonScorePanes {
  loaded: { reference: string; target: string } | undefined;
  ranges: [number, number][] = [];
  async load(reference: string, target: string): Promise<void> {
    this.loaded = { reference, target };
  }
  showRange(start: number, end: number): void {
    this.ranges.push([start, end]);
  }
}

function score(host: FakeStudioHost, label: string): StudioReference {
  return host.seed("score", label, {
    encoding: "text",
    text: '<score-partwise version="4.0"><part-list/></score-partwise>',
  });
}

describe("Studio comparison adapter", () => {
  it("models comparer changes with part, bar range, category and before/after values", async () => {
    const host = new FakeStudioHost();
    const reference = score(host, "Reference");
    const target = score(host, "Target");
    const ui = new MemoryUi();
    const panes = new MemoryPanes();
    const comparison = new StudioComparison(host, ui, panes);

    const outcome = await comparison.compare(reference, target, []);
    expect(outcome.ok).toBe(true);
    expect(ui.view?.differences).toEqual([
      expect.objectContaining({
        part: "Alto",
        bar: [21, 21],
        category: "PITCH_CHANGE",
        before: "F4",
        after: "E4",
      }),
    ]);
    comparison.select(0);
    expect(panes.ranges).toEqual([[21, 21]]);

    expect(host.calls.find((call) => call.target.endsWith("/compare_scores"))).toMatchObject({
      refs: { reference_xml: reference.id, target_xml: target.id },
      args: { detail: "full" },
    });
    expect(host.calls.find((call) => call.target.endsWith("/get_diff_scores"))).toMatchObject({
      args: { diff_id: "diff-1" },
    });
  });

  it("keeps category filters as adapter input without losing the original differences", async () => {
    const host = new FakeStudioHost();
    const ui = new MemoryUi();
    const comparison = new StudioComparison(host, ui, new MemoryPanes());
    await comparison.compare(score(host, "Reference"), score(host, "Target"), ["DELETION"]);

    expect(ui.view?.differences).toHaveLength(0);
    comparison.setFilters([]);
    expect(ui.view?.differences).toHaveLength(1);
  });

  it("reports identical editions as a successful comparison with no differences", async () => {
    const fixture = fixtureFor("comparer-mcp", "compare_scores")!;
    const host = new FakeStudioHost({
      answers: {
        "comparer-mcp/compare_scores": {
          ...fixture,
          data: { ...fixture.data, changes: [], count: 0, similarity_score: 1 },
        },
      },
    });
    const ui = new MemoryUi();
    const comparison = new StudioComparison(host, ui, new MemoryPanes());

    const outcome = await comparison.compare(score(host, "A"), score(host, "B"), []);

    expect(outcome.ok).toBe(true);
    expect(ui.view).toMatchObject({ identical: true, differences: [] });
  });

  it("rejects a stale counterpart before comparer-mcp is called", async () => {
    const host = new FakeStudioHost();
    const parent = score(host, "Edition 1");
    await host.invoke({
      server: "musicxml-abc-mcp",
      tool: "apply_abc_edit",
      args: { part: "P2", measures: [1, 4], abc: "X:1\nK:D\nA4" },
      refs: { musicxml: parent },
      parent,
    });
    const ui = new MemoryUi();
    const comparison = new StudioComparison(host, ui, new MemoryPanes());

    const outcome = await comparison.compare(score(host, "Other"), parent, []);

    expect(outcome).toMatchObject({ ok: false, code: "STALE_REFERENCE" });
    expect(
      host.calls.find((call) => call.target.endsWith("/compare_scores")),
    ).toMatchObject({ outcome: "failed", code: "STALE_REFERENCE" });
  });
});
