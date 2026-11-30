import { describe, expect, it, vi } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  StudioRecognition,
  type RecognitionSession,
  type RecognitionSessionStore,
  type RecognitionUi,
  type RecognitionView,
} from "./recognition.ts";

class MemorySessionStore implements RecognitionSessionStore {
  value: RecognitionSession | undefined;

  load(): RecognitionSession | undefined {
    return this.value;
  }

  save(value: RecognitionSession): void {
    this.value = structuredClone(value);
  }

  clear(): void {
    this.value = undefined;
  }
}

class MemoryRecognitionUi implements RecognitionUi {
  status: string[] = [];
  sources = 0;
  issues = 0;
  accept = false;
  engine = "";
  photo: string | undefined;
  accepted = 0;
  checked = false;
  rerun = false;

  showRecognitionSources(sources: readonly StudioReference[]): void {
    this.sources = sources.length;
  }
  showRecognitionStatus(status: string): void {
    this.status.push(status);
  }
  showRecognitionResult(result: RecognitionView): void {
    this.issues = result.issues.length;
    this.engine = result.engine;
    this.accept = result.canAccept;
    this.rerun = result.canRerun;
  }
  showRecognitionPhoto(photo: string | undefined): void {
    this.photo = photo;
  }
  showRecognitionAccepted(): void {
    this.accepted += 1;
  }
}

const pane = () => ({
  load: vi.fn(async () => {}),
  showMeasure: vi.fn(),
});

function controller(host: FakeStudioHost) {
  const ui = new MemoryRecognitionUi();
  const store = new MemorySessionStore();
  const recognition = new StudioRecognition(host, ui, pane, { store, pollDelay: 0 });
  return { recognition, ui, store };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

describe("Studio recognition workflow", () => {
  it("keeps the original page references for an engine re-run", async () => {
    const host = new FakeStudioHost();
    const first = host.seed("source-image", "page 1.png", {
      encoding: "base64",
      base64: "cGFnZS1pbWFnZTE=",
    }, "image/png");
    const second = host.seed("source-image", "page 2.jpg", {
      encoding: "base64",
      base64: "cGFnZS1pbWFnZTI=",
    });
    const { recognition, ui } = controller(host);

    await recognition.start([first, second], "oemer");
    await recognition.rerun();
    await recognition.idle();

    const starts = host.calls.filter(
      (call) => call.method === "invoke" && call.target === "omr-mcp/start_recognition",
    );
    expect(starts).toHaveLength(2);
    expect(starts.map((call) => call.args?.engine)).toEqual(["oemer", "audiveris"]);
    expect(starts.map((call) => call.args?.images)).toEqual([
      [
        "data:image/png;base64,cGFnZS1pbWFnZTE=",
        "data:image/jpeg;base64,cGFnZS1pbWFnZTI=",
      ],
      [
        "data:image/png;base64,cGFnZS1pbWFnZTE=",
        "data:image/jpeg;base64,cGFnZS1pbWFnZTI=",
      ],
    ]);
    expect(ui.sources).toBe(2);
  });

  it("requires warning review and a readable score before acceptance", async () => {
    const host = new FakeStudioHost();
    const source = host.seed("source-image", "page.png", {
      encoding: "base64",
      base64: "cGFnZS1pbWFnZQ==",
    }, "image/png");
    const { recognition, ui } = controller(host);

    await recognition.start([source], "oemer");
    expect(ui.issues).toBe(2);
    expect(ui.accept).toBe(false);
    expect(await recognition.accept()).toBeUndefined();

    recognition.confirmWarnings(true);
    const score = await recognition.accept();

    expect(score?.kind).toBe("score");
    expect(ui.accepted).toBe(1);
    expect(
      host.calls.filter((call) => call.method === "invoke")
        .map((call) => call.target),
    ).toContain("omr-mcp/get_recognized_score");
  });

  it("sends short image bytes as an explicit inline form", async () => {
    const host = new FakeStudioHost();
    const source = host.seed("source-image", "tiny.png", {
      encoding: "base64",
      base64: "/w==",
    }, "image/png");
    const { recognition } = controller(host);

    await recognition.start([source], "oemer");

    const start = host.calls.find(
      (call) => call.target === "omr-mcp/start_recognition",
    );
    expect(start?.args?.images).toEqual(["data:image/png;base64,/w=="]);
  });

  it("does not accept a result whose score has no recognized parts", async () => {
    const host = new FakeStudioHost({
      answers: {
        "omr-mcp/get_recognized_score": {
          id: "empty-score",
          server: "omr-mcp",
          tool: "get_recognized_score",
          data: { job_id: "job-1", musicxml: "<score-partwise><part-list/></score-partwise>" },
          produces: [{
            kind: "score",
            content: { encoding: "text", text: "<score-partwise><part-list/></score-partwise>" },
          }],
        },
      },
    });
    const source = host.seed("source-image", "page.png", {
      encoding: "base64",
      base64: "cGFnZS1pbWFnZQ==",
    }, "image/png");
    const { recognition, ui } = controller(host);

    await recognition.start([source], "oemer");
    recognition.confirmWarnings(true);

    expect(await recognition.accept()).toBeUndefined();
    expect(ui.accept).toBe(false);
    expect(ui.status.at(-1)).toContain("no recognized parts");
  });

  it("cancels the server job and discards stale polling results", async () => {
    const host = new FakeStudioHost();
    const source = host.seed("source-image", "page.png", {
      encoding: "base64",
      base64: "cGFnZS1pbWFnZQ==",
    }, "image/png");
    const { recognition, store, ui } = controller(host);

    await recognition.start([source], "oemer");
    await recognition.cancel();

    expect(
      host.calls.filter((call) => call.method === "invoke").map((call) => call.target),
    ).toContain("omr-mcp/cancel_recognition");
    expect(store.value).toBeUndefined();
    expect(ui.status.at(-1)).toContain("canceled");
    expect(await recognition.accept()).toBeUndefined();
  });

  it("restores a durable job id after a page reload", async () => {
    const host = new FakeStudioHost();
    const source = host.seed("source-image", "page.png", {
      encoding: "base64",
      base64: "cGFnZS1pbWFnZQ==",
    }, "image/png");
    const store = new MemorySessionStore();
    const first = new StudioRecognition(
      host,
      new MemoryRecognitionUi(),
      pane,
      { store, pollDelay: 0 },
    );
    await first.start([source], "oemer");
    expect(store.value?.jobId).toBeTruthy();

    const restoredUi = new MemoryRecognitionUi();
    const restored = new StudioRecognition(host, restoredUi, pane, {
      store,
      pollDelay: 0,
    });
    await restored.restore();
    await restored.idle();

    expect(restoredUi.sources).toBe(1);
    expect(restoredUi.issues).toBe(2);
    expect(
      host.calls.filter(
        (call) => call.target === "omr-mcp/get_recognition_job",
      ).length,
    ).toBeGreaterThan(1);
  });

  it("rejects acceptance that becomes stale while the host re-reads it", async () => {
    const host = new FakeStudioHost();
    const source = host.seed("source-image", "page.png", {
      encoding: "base64",
      base64: "cGFnZS1pbWFnZQ==",
    }, "image/png");
    const { recognition, ui } = controller(host);
    await recognition.start([source], "oemer");
    recognition.confirmWarnings(true);
    const expected = host.references().filter((reference) => reference.kind === "score").at(-1)!;
    const acceptedRead = await host.read(expected);
    const read = deferred<typeof acceptedRead>();
    const originalRead = host.read.bind(host);
    host.read = vi.fn((reference, options) =>
      reference.id === expected.id ? read.promise : originalRead(reference, options)
    );

    const accepting = recognition.accept();
    await vi.waitFor(() => expect(host.read).toHaveBeenCalledWith(expected));
    expect(ui.accept).toBe(false);
    expect(ui.rerun).toBe(false);

    const rerunning = recognition.rerun();
    read.resolve(acceptedRead);

    expect(await accepting).toBeUndefined();
    await rerunning;
    await recognition.idle();
    expect(ui.accepted).toBe(0);
  });

  it("rejects a host read for a different score reference", async () => {
    const host = new FakeStudioHost();
    const source = host.seed("source-image", "page.png", {
      encoding: "base64",
      base64: "cGFnZS1pbWFnZQ==",
    }, "image/png");
    const { recognition, ui } = controller(host);
    await recognition.start([source], "oemer");
    recognition.confirmWarnings(true);
    const expected = host.references().filter((reference) => reference.kind === "score").at(-1)!;
    const replacement = host.seed("score", "Different score", {
      encoding: "text",
      text: '<score-partwise><part id="P1"/></score-partwise>',
    });
    const replacementRead = await host.read(replacement);
    const originalRead = host.read.bind(host);
    host.read = vi.fn((reference, options) =>
      reference.id === expected.id ? Promise.resolve(replacementRead) : originalRead(reference, options)
    );

    expect(await recognition.accept()).toBeUndefined();
    expect(ui.accepted).toBe(0);
    expect(ui.accept).toBe(false);
  });
});
