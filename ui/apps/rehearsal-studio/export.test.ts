import { describe, expect, it } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import { fixtureFor } from "@sheet-music-mcp/ui-kit/studio/fixtures";
import {
  EXPORT_MATRIX,
  StudioExportCoordinator,
} from "./export.ts";

const MUSICXML =
  '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Alto</part-name></score-part></part-list><part id="P1"><measure number="1"/></part></score-partwise>';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

describe("Studio export coordinator", () => {
  it("publishes the exact prerequisite matrix including Task 5 audio", () => {
    expect(EXPORT_MATRIX.pdf.tools).toEqual([
      "render-mcp/get_pdf",
      "render-mcp/read_pdf_chunk",
    ]);
    expect(EXPORT_MATRIX.musicxml.host).toEqual(["deliver"]);
    expect(EXPORT_MATRIX.annotated.tools).toEqual([
      "comparer-mcp/compare_scores",
      "comparer-mcp/get_diff_scores",
    ]);
    expect(EXPORT_MATRIX.audio).toMatchObject({
      dependency: "Task 5 synthesis adapter",
      state: "ready",
    });
  });

  it("prepares a PDF through StudioHost and delivers its opaque reference", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum", {
      encoding: "text",
      text: MUSICXML,
    });
    const capabilities = await host.discover();
    const coordinator = new StudioExportCoordinator(host);

    const prepared = await coordinator.prepare({
      format: "pdf",
      score,
      capabilities,
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const delivered = await coordinator.deliver(prepared);

    expect(delivered.ok).toBe(true);
    expect(host.calls.filter((call) => call.method === "invoke").map((call) => call.target)).toEqual([
      "render-mcp/get_pdf",
    ]);
    expect(host.calls.filter((call) => call.method === "deliver").map((call) => call.target)).toEqual([
      prepared.references[0]!.id,
    ]);
  });

  it("delivers MusicXML without invoking a server or exposing a path", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum");
    const coordinator = new StudioExportCoordinator(host);

    const prepared = await coordinator.prepare({
      format: "musicxml",
      score,
      capabilities: await host.discover(),
    });
    expect(prepared).toMatchObject({ ok: true, format: "musicxml", references: [score] });
    const delivered = await coordinator.deliver(prepared as Extract<typeof prepared, { ok: true }>);

    expect(delivered.ok).toBe(true);
    expect(host.calls.filter((call) => call.method === "invoke")).toEqual([]);
    expect(JSON.stringify(host.calls)).not.toContain("/home/");
  });

  it("prepares and delivers both annotated score references", async () => {
    const host = new FakeStudioHost();
    const reference = host.seed("score", "Reference", { encoding: "text", text: MUSICXML });
    const target = host.seed("score", "Target", { encoding: "text", text: MUSICXML });
    const coordinator = new StudioExportCoordinator(host);

    const prepared = await coordinator.prepare({
      format: "annotated",
      score: target,
      counterpart: reference,
      capabilities: await host.discover(),
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.references.map((item) => item.kind)).toEqual(["score", "score"]);

    const delivered = await coordinator.deliver(prepared);
    expect(delivered.ok).toBe(true);
    expect(host.calls.filter((call) => call.method === "deliver")).toHaveLength(2);
  });

  it("rejects an annotated self-comparison before invoking a server", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum", {
      encoding: "text",
      text: MUSICXML,
    });

    const prepared = await new StudioExportCoordinator(host).prepare({
      format: "annotated",
      score,
      counterpart: score,
      capabilities: await host.discover(),
    });

    expect(prepared).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_PARAMETER",
        error: expect.stringContaining("different"),
      },
    });
    expect(host.calls.filter((call) => call.method === "invoke")).toEqual([]);
  });

  it("prepares and delivers audio through synthesis", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum");
    const coordinator = new StudioExportCoordinator(host);
    const prepared = await coordinator.prepare({
      format: "audio",
      score,
      capabilities: await host.discover(),
      audio: {
        tempo: 0.75,
        partGains: { P2: 1.5, P1: 0.5 },
        countInBars: 1,
        timbre: "choir",
        loop: true,
        measures: [3, 4],
      },
    });

    expect(prepared).toMatchObject({
      ok: true,
      format: "audio",
    });
    if (!prepared.ok) return;
    const delivered = await coordinator.deliver(prepared);
    expect(delivered.ok).toBe(true);
    expect(host.calls.filter((call) => call.method === "invoke")).toMatchObject([
      {
        target: "synth-mcp/synthesize",
        refs: { musicxml: score.id },
        args: {
          tempo_factor: 0.75,
          part_gains: { P2: 1.5, P1: 0.5 },
          count_in_bars: 1,
          timbre: "choir",
          measures: [3, 4],
          repeat: 1,
        },
      },
    ]);
    expect(host.calls.filter((call) => call.method === "deliver")).toMatchObject([
      { target: prepared.references[0]!.id },
    ]);
  });

  it("rejects an export derived from a stale score version", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum", {
      encoding: "text",
      text: MUSICXML,
    });
    const updated = await host.invoke({
      server: "musicxml-abc-mcp",
      tool: "apply_abc_edit",
      parent: score,
      refs: { musicxml: score },
      args: { part: "P1", measures: "1", abc: "X:1\nK:C\nC4|" },
    });
    expect(updated.ok).toBe(true);

    const result = await new StudioExportCoordinator(host).prepare({
      format: "pdf",
      score,
      capabilities: await host.discover(),
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "STALE_REFERENCE" },
    });
  });

  it("never returns a downloadable result from a superseded preparation", async () => {
    const pending = deferred<NonNullable<ReturnType<typeof fixtureFor>>>();
    const host = new FakeStudioHost({
      answers: { "render-mcp/get_pdf": () => pending.promise },
    });
    const score = host.seed("score", "Ave verum", {
      encoding: "text",
      text: MUSICXML,
    });
    const coordinator = new StudioExportCoordinator(host);
    const capabilities = await host.discover();

    const first = coordinator.prepare({ format: "pdf", score, capabilities });
    const current = await coordinator.prepare({ format: "musicxml", score, capabilities });
    pending.resolve(fixtureFor("render-mcp", "get_pdf")!);

    expect(current).toMatchObject({ ok: true, format: "musicxml" });
    await expect(first).resolves.toMatchObject({
      ok: false,
      error: { code: "CANCELED" },
    });
  });

  it("reports unsupported formats and unavailable downloads without success receipts", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score");
    const coordinator = new StudioExportCoordinator(host);
    const capabilities = await host.discover();

    const unsupported = await coordinator.prepare({
      format: "midi",
      score,
      capabilities,
    });
    expect(unsupported).toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED_FORMAT" },
    });

    host.deliver = async () => ({
      ok: false,
      error: {
        code: "SERVER_UNAVAILABLE",
        error: "Downloads are unavailable in this host.",
        recoverable: true,
      },
    });
    const prepared = await coordinator.prepare({ format: "musicxml", score, capabilities });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const delivered = await coordinator.deliver(prepared);
    expect(delivered).toMatchObject({
      ok: false,
      state: "failed",
      receipts: [],
      error: { code: "SERVER_UNAVAILABLE" },
    });
  });
});
