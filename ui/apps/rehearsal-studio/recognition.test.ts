import { describe, expect, it, vi } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import { fixtureFor, type StudioFixture } from "@sheet-music-mcp/ui-kit/studio/fixtures";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { PDF_MISSING_HINT } from "./pageSources.ts";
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
  active: boolean[] = [];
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
  showRecognitionStatus(status: string, active = false): void {
    this.status.push(status);
    this.active.push(active);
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

function controller(host: FakeStudioHost, pdfSupported = true) {
  const ui = new MemoryRecognitionUi();
  const store = new MemorySessionStore();
  const recognition = new StudioRecognition(host, ui, pane, { store, pollDelay: 0, pdfSupported: () => pdfSupported });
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
    // The pages go by reference; the host supplies their bytes, so the page never re-sends them.
    expect(starts.map((call) => call.refs?.images)).toEqual([
      [first.id, second.id],
      [first.id, second.id],
    ]);
    expect(starts.every((call) => call.args?.images === undefined)).toBe(true);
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

  it("names the pages by reference, never by their bytes, and never reads them back", async () => {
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
    expect(start?.refs).toEqual({ images: [source.id] });
    expect(start?.args).toEqual({ engine: "oemer" });
    expect(host.calls.some((call) => call.method === "read" && call.target === source.id)).toBe(false);
  });

  it("shows the page preview the host answers as an image reference", async () => {
    const host = new FakeStudioHost({
      answers: {
        "omr-mcp/get_source_preview": {
          id: "preview-reference",
          server: "omr-mcp",
          tool: "get_source_preview",
          data: { job_id: "job-1", page: 1 },
          produces: [{ kind: "source-image", mediaType: "image/jpeg", content: { encoding: "base64", base64: "/9j/4AAQ" } }],
        },
      },
    });
    const source = host.seed("source-image", "page.png", { encoding: "base64", base64: "/w==" }, "image/png");
    const { recognition, ui } = controller(host);

    await recognition.start([source], "oemer");

    expect(ui.photo).toMatch(/^data:image\/jpeg;base64,/);
    expect(host.calls.filter((call) => call.target === "omr-mcp/get_source_preview")).toHaveLength(1);
  });

  it("forgets a saved job the host no longer knows, after a reload", async () => {
    const host = new FakeStudioHost({
      answers: {
        "omr-mcp/get_recognition_job": {
          failure: { code: "RESOURCE_NOT_FOUND", error: "This recognition is not known on this page's connection." },
        },
      },
    });
    const source = host.seed("source-image", "page.png", { encoding: "base64", base64: "/w==" }, "image/png");
    const { recognition, store, ui } = controller(host);
    store.save({ jobId: "job-old", sources: [source], engine: "oemer" });

    await recognition.restore();

    expect(store.value).toBeUndefined();
    expect(ui.status.at(-1)).toContain("not known");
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

  describe("PDF handouts", () => {
    const PDF = { encoding: "base64" as const, base64: "JVBERi0xLjQK" };
    const pdfHost = (script: ConstructorParameters<typeof FakeStudioHost>[0] = {}) => new FakeStudioHost(script);
    const handout = (host: FakeStudioHost) => host.seed("pdf", "handout.pdf", PDF);

    it("asks the picker for page images and PDFs when the pdf feature is present", async () => {
      const host = pdfHost({ imports: [{ kind: "pdf", label: "handout.pdf", content: PDF }] });
      const { recognition, ui } = controller(host);

      await recognition.choose();

      expect(host.calls.find((call) => call.method === "importFiles")?.target).toBe("source-image,pdf");
      expect(ui.sources).toBe(1);
      expect(ui.status.at(-1)).toBe("1 file ready to recognize.");
    });

    it("keeps asking for page images only, and refuses a PDF, without the pdf feature", async () => {
      const host = pdfHost({ imports: [{ kind: "pdf", label: "handout.pdf", content: PDF }] });
      const { recognition, ui } = controller(host, false);

      await recognition.choose();

      expect(host.calls.find((call) => call.method === "importFiles")?.target).toBe("source-image");
      expect(ui.sources).toBe(0);
      await recognition.start([handout(host)], "oemer");
      expect(ui.status.at(-1)).toBe(PDF_MISSING_HINT);
      expect(host.calls.some((call) => call.target === "omr-mcp/start_recognition")).toBe(false);
    });

    it("sends a PDF by reference like a page image", async () => {
      const host = pdfHost();
      const { recognition } = controller(host);
      const pdf = handout(host);

      await recognition.start([pdf], "oemer");

      const start = host.calls.find((call) => call.target === "omr-mcp/start_recognition");
      expect(start?.refs).toEqual({ images: [pdf.id] });
    });

    it("reads the page being recognized from page_sources while the job runs", async () => {
      const sources = [{ file: "inline PDF", page: 1 }, { file: "inline PDF", page: 2 }, { file: "inline PDF", page: 3 }];
      const done = fixtureFor("omr-mcp", "get_recognition_job");
      if (done === undefined) throw new Error("fixture missing");
      const running = (progress: number): StudioFixture => ({
        ...done,
        data: { job_id: "job-1", state: "running", progress, total: 3, message: "Recognizing page images.", page_sources: sources },
      });
      const steps = [running(0), running(2), { ...done, data: { ...done.data, page_sources: sources } }];
      let calls = 0;
      const scripted = new FakeStudioHost({
        answers: { "omr-mcp/get_recognition_job": () => steps[Math.min(calls++, steps.length - 1)] as StudioFixture },
      });
      const { recognition, ui } = controller(scripted);

      await recognition.start([handout(scripted)], "oemer");

      expect(ui.status).toContain("Recognizing page images. 0/3 (Page 1 of handout.pdf)");
      expect(ui.status).toContain("Recognizing page images. 2/3 (Page 3 of handout.pdf)");
    });

    it("marks a queued or running job active whatever omr-mcp's message says, so it can be canceled", async () => {
      const done = fixtureFor("omr-mcp", "get_recognition_job");
      if (done === undefined) throw new Error("fixture missing");
      // omr-mcp's own messages while a job runs.
      const running = (message: string): StudioFixture => ({
        ...done,
        data: { job_id: "job-1", state: "running", progress: 1, total: 2, message },
      });
      const steps = [running("Recognition started."), running("Processed 1 of 2 pages."), done];
      let calls = 0;
      const scripted = new FakeStudioHost({
        answers: { "omr-mcp/get_recognition_job": () => steps[Math.min(calls++, steps.length - 1)] as StudioFixture },
      });
      const { recognition, ui } = controller(scripted);

      await recognition.start([handout(scripted)], "oemer");

      const shown = (text: string) => ui.active[ui.status.findIndex((status) => status.startsWith(text))];
      expect(shown("Recognition started.")).toBe(true);
      expect(shown("Processed 1 of 2 pages.")).toBe(true);
      expect(ui.active.at(-1)).toBe(false);
    });

    it("matches several inline PDFs to the imported names by order", async () => {
      const sources = [{ file: "inline PDF 1", page: 1 }, { file: "inline PDF 2", page: 1 }];
      const done = fixtureFor("omr-mcp", "get_recognition_job");
      if (done === undefined) throw new Error("fixture missing");
      const running = (progress: number): StudioFixture => ({
        ...done,
        data: { job_id: "job-1", state: "running", progress, total: 2, message: "Recognizing page images.", page_sources: sources },
      });
      const steps = [running(0), running(1), done];
      let calls = 0;
      const scripted = new FakeStudioHost({
        answers: { "omr-mcp/get_recognition_job": () => steps[Math.min(calls++, steps.length - 1)] as StudioFixture },
      });
      const { recognition, ui } = controller(scripted);

      await recognition.start([scripted.seed("pdf", "a.pdf", PDF), scripted.seed("pdf", "b.pdf", PDF)], "oemer");

      expect(ui.status).toContain("Recognizing page images. 0/2 (Page 1 of a.pdf)");
      expect(ui.status).toContain("Recognizing page images. 1/2 (Page 1 of b.pdf)");
    });

    it("keeps the names after a reload, because they come from the saved references", async () => {
      const sources = [{ file: "inline PDF", page: 1 }, { file: "inline PDF", page: 2 }];
      const done = fixtureFor("omr-mcp", "get_recognition_job");
      if (done === undefined) throw new Error("fixture missing");
      const running: StudioFixture = {
        ...done,
        data: { job_id: "job-1", state: "running", progress: 1, total: 2, message: "Recognizing page images.", page_sources: sources },
      };
      const steps = [running, done];
      let calls = 0;
      const scripted = new FakeStudioHost({
        answers: { "omr-mcp/get_recognition_job": () => steps[Math.min(calls++, steps.length - 1)] as StudioFixture },
      });
      const { recognition, ui, store } = controller(scripted);
      store.value = { jobId: "job-1", sources: [handout(scripted)], engine: "oemer" };

      await recognition.restore();

      expect(ui.status).toContain("Recognizing page images. 1/2 (Page 2 of handout.pdf)");
    });

    it("falls back to the PDF when the reference has no label", async () => {
      const sources = [{ file: "inline PDF", page: 1 }];
      const done = fixtureFor("omr-mcp", "get_recognition_job");
      if (done === undefined) throw new Error("fixture missing");
      const running: StudioFixture = {
        ...done,
        data: { job_id: "job-1", state: "running", progress: 0, total: 1, message: "Recognizing page images.", page_sources: sources },
      };
      let calls = 0;
      const scripted = new FakeStudioHost({
        answers: { "omr-mcp/get_recognition_job": () => (calls++ === 0 ? running : done) },
      });
      const { recognition, ui } = controller(scripted);

      await recognition.start([scripted.seed("pdf", undefined, PDF)], "oemer");

      expect(ui.status).toContain("Recognizing page images. 0/1 (Page 1 of the PDF)");
    });

    it("keeps today's status text for page images without page_sources", async () => {
      const host = pdfHost();
      const image = host.seed("source-image", "page.png", { encoding: "base64", base64: "cGFnZS1pbWFnZQ==" }, "image/png");
      const { recognition, ui } = controller(host);

      await recognition.start([image], "oemer");

      expect(ui.status.some((line) => /Page \d+ of /.test(line))).toBe(false);
      expect(ui.status).toContain("Preparing 1 page for recognition.");
    });

    it("restores a saved PDF source after a reload", async () => {
      const host = pdfHost();
      const pdf = handout(host);
      const { recognition, store } = controller(host);
      store.value = { jobId: "job-1", sources: [pdf], engine: "oemer" };

      await recognition.restore();

      expect(store.value?.sources).toEqual([pdf]);
    });
  });
});
