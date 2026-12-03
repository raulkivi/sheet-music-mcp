import { describe, expect, it, vi } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import { fixtureFor } from "@sheet-music-mcp/ui-kit/studio/fixtures";
import type { InvokeOutcome } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  staleCounterpartOffer,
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
  selectionClears = 0;
  async load(reference: string, target: string): Promise<void> {
    this.loaded = { reference, target };
  }
  showRange(start: number, end: number): void {
    this.ranges.push([start, end]);
  }
  marks: (readonly [number, number])[] | undefined;
  markChanges(ranges: readonly (readonly [number, number])[]): void {
    this.marks = [...ranges];
  }
  clearSelection(): void {
    this.selectionClears += 1;
  }
}

function score(host: FakeStudioHost, label: string): StudioReference {
  return host.seed("score", label, {
    encoding: "text",
    text: '<score-partwise version="4.0"><part-list/></score-partwise>',
  });
}

describe("Studio comparison adapter", () => {
  it("compares a superseded edition against its newer version when asked to read history", async () => {
    const host = new FakeStudioHost();
    const older = score(host, "Edition 1");
    const edit = await host.invoke({
      server: "musicxml-abc-mcp",
      tool: "apply_abc_edit",
      args: { part: "P2", measures: [1, 4], abc: "X:1\nK:D\nA4" },
      refs: { musicxml: older },
      parent: older,
    });
    if (!edit.ok) throw new Error("edit failed");
    const newer = edit.references[0]!;
    const comparison = new StudioComparison(host, new MemoryUi(), new MemoryPanes());

    expect(await comparison.compare(newer, older, [])).toMatchObject({ ok: false });
    const outcome = await comparison.compare(newer, older, [], [], { history: true });

    expect(outcome.ok).toBe(true);
  });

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

  it("reconciles unavailable persisted categories without hiding the result", async () => {
    const host = new FakeStudioHost();
    const ui = new MemoryUi();
    const comparison = new StudioComparison(host, ui, new MemoryPanes());
    const outcome = await comparison.compare(
      score(host, "Reference"),
      score(host, "Target"),
      ["DELETION"],
    );

    expect(ui.view?.differences).toHaveLength(1);
    expect(ui.view?.filters).toEqual([]);
    expect(outcome).toMatchObject({ ok: true, filters: [] });
  });

  it("retains only persisted categories that occur in the new result", async () => {
    const host = new FakeStudioHost();
    const ui = new MemoryUi();
    const comparison = new StudioComparison(host, ui, new MemoryPanes());

    const outcome = await comparison.compare(
      score(host, "Reference"),
      score(host, "Target"),
      ["DELETION", "PITCH_CHANGE"],
    );

    expect(ui.view).toMatchObject({
      filters: ["PITCH_CHANGE"],
      differences: [expect.objectContaining({ category: "PITCH_CHANGE" })],
    });
    expect(outcome).toMatchObject({
      ok: true,
      filters: ["PITCH_CHANGE"],
    });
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

  it("preserves a selected change by identity when filters reindex it", async () => {
    const fixture = fixtureFor("comparer-mcp", "compare_scores")!;
    const first = (
      fixture.data.changes as Record<string, unknown>[]
    )[0]!;
    const second = {
      ...first,
      operation: "DURATION_CHANGE",
      measure_number: 42,
      beat: 2,
    };
    const host = new FakeStudioHost({
      answers: {
        "comparer-mcp/compare_scores": {
          ...fixture,
          data: { ...fixture.data, changes: [first, second], count: 2 },
        },
      },
    });
    const ui = new MemoryUi();
    const panes = new MemoryPanes();
    const comparison = new StudioComparison(host, ui, panes);
    await comparison.compare(score(host, "Reference"), score(host, "Target"), []);
    comparison.select(1);

    comparison.setFilters(["DURATION_CHANGE"]);

    expect(ui.view?.selected).toBe(0);
    expect(panes.ranges.at(-1)).toEqual([42, 42]);

    comparison.setFilters(["PITCH_CHANGE"]);
    expect(ui.view?.selected).toBeUndefined();
    expect(panes.selectionClears).toBe(1);
  });

  it("does not commit a comparison that is cleared while loading scores", async () => {
    let resolveScores!: (value: NonNullable<ReturnType<typeof fixtureFor>>) => void;
    const pendingScores = new Promise<NonNullable<ReturnType<typeof fixtureFor>>>(
      (resolve) => {
        resolveScores = resolve;
      },
    );
    const host = new FakeStudioHost({
      answers: {
        "comparer-mcp/get_diff_scores": () => pendingScores,
      },
    });
    const ui = new MemoryUi();
    const panes = new MemoryPanes();
    const comparison = new StudioComparison(host, ui, panes);
    const comparing = comparison.compare(score(host, "Reference"), score(host, "Target"), []);
    await vi.waitFor(() => {
      expect(
        host.calls.some((call) => call.target.endsWith("/get_diff_scores")),
      ).toBe(true);
    });

    comparison.clear();
    resolveScores(fixtureFor("comparer-mcp", "get_diff_scores")!);
    await comparing;

    expect(ui.view).toMatchObject({
      status: "idle",
      selected: undefined,
      differences: [],
    });
    expect(panes.loaded).toBeUndefined();
    expect(
      host.calls.find((call) => call.target.endsWith("/get_diff_scores")),
    ).toMatchObject({ outcome: "canceled" });
  });

  it("aborts an older comparison and commits only the newest request", async () => {
    let resolveFirst!: (value: NonNullable<ReturnType<typeof fixtureFor>>) => void;
    const first = new Promise<NonNullable<ReturnType<typeof fixtureFor>>>(
      (resolve) => {
        resolveFirst = resolve;
      },
    );
    const compareFixture = fixtureFor("comparer-mcp", "compare_scores")!;
    let calls = 0;
    const host = new FakeStudioHost({
      answers: {
        "comparer-mcp/compare_scores": () =>
          ++calls === 1 ? first : compareFixture,
      },
    });
    const ui = new MemoryUi();
    const comparison = new StudioComparison(host, ui, new MemoryPanes());
    const reference = score(host, "Reference");
    const firstTarget = score(host, "First");
    const secondTarget = score(host, "Second");

    const older = comparison.compare(reference, firstTarget, []);
    await vi.waitFor(() => expect(calls).toBe(1));
    const newer = comparison.compare(reference, secondTarget, []);
    resolveFirst(compareFixture);
    await Promise.all([older, newer]);

    const compareCalls = host.calls.filter((call) =>
      call.target.endsWith("/compare_scores"),
    );
    expect(compareCalls[0]).toMatchObject({ outcome: "canceled" });
    expect(compareCalls[1]).toMatchObject({ outcome: "succeeded" });
    expect(ui.view).toMatchObject({ status: "ready", differences: [expect.any(Object)] });
  });

  it("marks every visible change's bar range as soon as the result arrives", async () => {
    const host = new FakeStudioHost();
    const panes = new MemoryPanes();
    const comparison = new StudioComparison(host, new MemoryUi(), panes);
    await comparison.compare(score(host, "Reference"), score(host, "Target"), []);
    expect(panes.marks).toEqual([[21, 21]]);
    expect(panes.ranges).toEqual([]);
    comparison.setFilters(["NO_SUCH_KIND"]);
    expect(panes.marks).toEqual([[21, 21]]);
  });

  it("offers the newer version when the counterpart was superseded", async () => {
    const host = new FakeStudioHost();
    const reference = score(host, "Reference");
    const older = score(host, "Target");
    const newer: StudioReference = { ...older, id: "newer", version: older.version + 1 };
    const stale = {
      ok: false,
      state: "failed",
      error: {
        code: "STALE_REFERENCE",
        error: `Version ${older.version} of Target has been superseded.`,
        recoverable: true,
      },
    } as unknown as InvokeOutcome;
    const invoke = vi.spyOn(host, "invoke").mockResolvedValue(stale);
    const ui = new MemoryUi();
    const comparison = new StudioComparison(host, ui, new MemoryPanes());
    const outcome = await comparison.compare(reference, older, [], [reference, older, newer]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ ok: false, code: "STALE_REFERENCE", offer: newer });
    expect(ui.view?.status).toBe("failed");
    expect(ui.view?.message).toBe(
      `Version ${older.version} was replaced by version ${newer.version}. Compare with version ${newer.version}?`,
    );
    expect(ui.view?.offer).toEqual({ version: newer.version, label: `Compare with version ${newer.version}` });
  });
});

describe("staleCounterpartOffer", () => {
  const ref = (id: string, lineage: string, version: number): StudioReference => ({
    id,
    kind: "score",
    lineage,
    version,
    mediaType: "application/vnd.recordare.musicxml+xml",
    provenance: { origin: "host" },
  });
  const old = ref("a1", "a", 1);

  it("picks the highest newer version of the same lineage", () => {
    const offer = staleCounterpartOffer("STALE_REFERENCE", old, [
      old, ref("a2", "a", 2), ref("a3", "a", 3), ref("b9", "b", 9),
    ]);
    expect(offer?.newer.id).toBe("a3");
    expect(offer?.message).toBe("Version 1 was replaced by version 3. Compare with version 3?");
  });

  it("offers nothing for other errors or when no newer version is known", () => {
    expect(staleCounterpartOffer("SERVER_UNAVAILABLE", old, [old, ref("a2", "a", 2)])).toBeUndefined();
    expect(staleCounterpartOffer("STALE_REFERENCE", old, [old])).toBeUndefined();
    expect(staleCounterpartOffer("STALE_REFERENCE", old, [old, ref("b2", "b", 2)])).toBeUndefined();
  });
});
