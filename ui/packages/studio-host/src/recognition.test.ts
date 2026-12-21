// Phase 5: Import through recognition. Page images and PDFs are uploaded to the host, sent to
// omr-mcp as data URLs (never as paths), and recognized in a long job that belongs to the live
// socket that started it. The page holds the host's job id only; a job the page cancels, one that
// runs out of time and every job of a closed socket are canceled on omr-mcp, and their late
// results never reach the page.

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { ToolCall } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { ServerConnection, ToolCallResult } from "./connection.ts";
import { LocalStudioHost } from "./host.ts";
import { ServerPool } from "./pool.ts";
import { MAX_LIVE_RECOGNITIONS, RecognitionCap, RecognitionScope } from "./recognitionJobs.ts";
import { ReferenceStore } from "./referenceStore.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 2)]);
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "latin1");
const RECOGNIZED = '<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list><part id="P1"/></score-partwise>';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

type Answer = (args: Record<string, unknown>) => ToolCallResult | Promise<ToolCallResult>;

function structured(body: Record<string, unknown>): ToolCallResult {
  return { structuredContent: body, content: [{ type: "text", text: JSON.stringify(body) }] };
}

/** omr-mcp's job tools over one job, "server-job-N" for the Nth start. */
function omrTools(overrides: Record<string, Answer> = {}): Record<string, Answer> {
  let started = 0;
  return {
    health_check: () => structured({ status: "ready", checks: [{ name: "oemer", status: "ok" }, { name: "Audiveris (optional)", status: "ok" }, { name: "PDF pages (optional)", status: "ok" }] }),
    start_recognition: () => {
      started += 1;
      return structured({ job_id: `server-job-${started}`, state: "queued" });
    },
    get_recognition_job: (args) =>
      structured({ job_id: args.job_id, state: "succeeded", progress: 1, total: 1, message: "Recognition completed.", metadata: { engine: "oemer" }, pages: [{ index: 1, has_preview: true }], warnings: [] }),
    cancel_recognition: (args) => structured({ job_id: args.job_id, state: "canceled", progress: 0, total: 1, message: "Recognition canceled; its result cannot be published." }),
    get_recognized_score: (args) => structured({ job_id: args.job_id, musicxml: RECOGNIZED }),
    get_source_preview: (args) => {
      const offset = Number(args.offset ?? 0);
      const slice = JPEG.subarray(offset, offset + 1000);
      return structured({ artifact_id: "server-preview-1", job_id: args.job_id, page: args.page, offset, length: slice.length, byte_length: JPEG.length, eof: offset + slice.length >= JPEG.length, data_b64: slice.toString("base64") });
    },
    ...overrides,
  };
}

function omrHost(answers: Record<string, Answer> = omrTools(), options: { maxJobMs?: number } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "studio-host-recognition-"));
  folders.push(folder);
  const store = ReferenceStore.create(folder);
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const connection: ServerConnection = {
    pid: undefined,
    closed: new Promise(() => {}),
    listTools: async () => Object.keys(answers),
    callTool: async (name, args) => {
      calls.push({ name, args });
      const answer = answers[name];
      if (answer === undefined) throw new Error(`no answer for ${name}`);
      return answer(args);
    },
    close: async () => {},
  };
  const pool = new ServerPool({ resolve: (id) => (id === "omr-mcp" ? { command: "fake", args: [], env: {} } : undefined), connect: async () => connection });
  const host = new LocalStudioHost({ pool, store, ...(options.maxJobMs === undefined ? {} : { recognition: { maxJobMs: options.maxJobMs } }) });
  return { host, store, calls };
}

async function page(host: LocalStudioHost, kind: "source-image" | "pdf", name: string, bytes: Buffer): Promise<StudioReference> {
  const outcome = await host.importUpload({ kind, name, bytes });
  if (!outcome.ok) throw new Error(outcome.error.error);
  return outcome.references[0]!;
}

function start(images: StudioReference[], engine = "oemer"): ToolCall {
  return { server: "omr-mcp", tool: "start_recognition", args: { engine }, refs: { images } } as unknown as ToolCall;
}

function job(tool: string, jobId: unknown, args: Record<string, unknown> = {}): ToolCall {
  return { server: "omr-mcp", tool, args: { job_id: jobId, ...args } };
}

async function started(host: LocalStudioHost, images: StudioReference[]) {
  const scope = host.openLiveScope();
  const outcome = await scope.invoke(start(images));
  if (!outcome.ok) throw new Error(outcome.error.error);
  return { scope, jobId: outcome.data.job_id as string, outcome };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("Import upload of pages (phase 5)", () => {
  it("keeps page images and PDFs under names it chooses, typed by their content, and refuses anything else", async () => {
    const { host, store } = omrHost();
    expect(await page(host, "source-image", "page 1.png", PNG)).toMatchObject({ kind: "source-image", mediaType: "image/png", label: "page 1.png" });
    expect(await page(host, "source-image", "page 2.jpg", JPEG)).toMatchObject({ kind: "source-image", mediaType: "image/jpeg" });
    expect(await page(host, "pdf", "/home/singer/handout.pdf", PDF)).toMatchObject({ kind: "pdf", mediaType: "application/pdf", label: "handout.pdf" });
    for (const [kind, bytes] of [["source-image", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")], ["pdf", Buffer.from("<html></html>")], ["source-image", PDF]] as const) {
      expect(await host.importUpload({ kind, name: "x.png", bytes }), kind).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FORMAT" } });
    }
    expect(readdirSync(store.folder)).toHaveLength(3);
    for (const name of readdirSync(store.folder)) expect(name).toMatch(/^ref-[0-9a-f]{32}$/);
  });
});

describe("Recognition (phase 5)", () => {
  it("sends the pages to omr-mcp as data URLs and hands the page its own job id, never the server's", async () => {
    const { host, calls } = omrHost();
    const pages = [await page(host, "source-image", "p1.png", PNG), await page(host, "pdf", "handout.pdf", PDF)];
    const { jobId, outcome } = await started(host, pages);
    expect(calls[0]).toEqual({
      name: "start_recognition",
      args: { engine: "oemer", images: [`data:image/png;base64,${PNG.toString("base64")}`, `data:application/pdf;base64,${PDF.toString("base64")}`] },
    });
    expect(jobId).toMatch(/^job-[0-9a-f]{32}$/);
    expect(outcome).toMatchObject({ ok: true, data: { job_id: jobId, state: "queued" }, references: [] });
    expect(JSON.stringify(outcome)).not.toContain("server-job");
  });

  it("runs on a live socket only, and refuses images given as values, paths or other references", async () => {
    const { host, calls } = omrHost();
    const image = await page(host, "source-image", "p1.png", PNG);
    expect(await host.invoke(start([image]))).toMatchObject({ ok: false, error: { code: "FEATURE_UNAVAILABLE" } });
    const scope = host.openLiveScope();
    for (const images of [["/home/singer/p1.png"], [`data:image/png;base64,${PNG.toString("base64")}`], "p1.png"]) {
      expect(await scope.invoke({ server: "omr-mcp", tool: "start_recognition", args: { images } }), JSON.stringify(images).slice(0, 30)).toMatchObject({ ok: false, error: { code: "PATH_REJECTED" } });
    }
    const score = await host.importUpload({ kind: "score", name: "a.musicxml", bytes: Buffer.from('<score-partwise version="4.0"/>') });
    if (!score.ok) throw new Error("upload");
    expect(await scope.invoke(start([score.references[0]!]))).toMatchObject({ ok: false, error: { code: "INVALID_PARAMETER" } });
    expect(await scope.invoke(start([{ ...image, id: "ref-forged" }]))).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    expect(await scope.invoke(start([]))).toMatchObject({ ok: false, error: { code: "INVALID_PARAMETER" } });
    expect(await scope.invoke(job("get_recognition_job", "server-job-1"))).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    expect(calls).toEqual([]);
  });

  it("polls with the server's id, and shows the page only the known status keys, with no path", async () => {
    const { host, calls } = omrHost(omrTools({
      get_recognition_job: (args) =>
        structured({ job_id: args.job_id, state: "running", progress: 1, total: 2, message: "Reading /home/singer/.cache/oemer/model.onnx", internal: "x", metadata: { note: "C:\\scores\\a.png" } }),
    }));
    const { scope, jobId } = await started(host, [await page(host, "source-image", "p1.png", PNG)]);
    const status = await scope.invoke(job("get_recognition_job", jobId));
    expect(calls[1]).toEqual({ name: "get_recognition_job", args: { job_id: "server-job-1" } });
    expect(status).toMatchObject({ ok: true, data: { job_id: jobId, state: "running", progress: 1, total: 2, message: "Recognition is running." } });
    if (!status.ok) return;
    expect(status.data).not.toHaveProperty("internal");
    expect(status.data).not.toHaveProperty("metadata");
    expect(JSON.stringify(status)).not.toMatch(/singer|scores|server-job/);
  });

  it("keeps another socket from naming the job", async () => {
    const { host, calls } = omrHost();
    const { jobId } = await started(host, [await page(host, "source-image", "p1.png", PNG)]);
    const other = host.openLiveScope();
    for (const tool of ["get_recognition_job", "cancel_recognition", "get_recognized_score", "get_source_preview"]) {
      expect(await other.invoke(job(tool, jobId)), tool).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    }
    expect(calls).toHaveLength(1);
  });

  it("calls cancel_recognition when the page cancels, and discards a late status and the score", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const answers = omrTools();
    const { host, calls } = omrHost({
      ...answers,
      get_recognition_job: async (args) => {
        await gate;
        return answers.get_recognition_job!(args);
      },
    });
    const { scope, jobId } = await started(host, [await page(host, "source-image", "p1.png", PNG)]);
    const late = scope.invoke(job("get_recognition_job", jobId));
    await tick();
    const canceled = await scope.invoke(job("cancel_recognition", jobId));
    expect(canceled).toMatchObject({ ok: true, data: { job_id: jobId, state: "canceled" } });
    expect(calls.filter((call) => call.name === "cancel_recognition")).toEqual([{ name: "cancel_recognition", args: { job_id: "server-job-1" } }]);
    release();
    // The server said "succeeded" after the cancel; the page hears "canceled".
    expect(await late).toMatchObject({ ok: true, data: { job_id: jobId, state: "canceled" } });
    const before = calls.length;
    expect(await scope.invoke(job("get_recognized_score", jobId))).toMatchObject({ ok: false, error: { code: "CANCELED" } });
    expect(await scope.invoke(job("get_recognition_job", jobId))).toMatchObject({ ok: true, data: { state: "canceled" } });
    expect(calls).toHaveLength(before);
  });

  it("cancels a job whose start the page aborted, and discards its id", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const answers = omrTools();
    const { host, calls } = omrHost({
      ...answers,
      start_recognition: async (args) => {
        await gate;
        return answers.start_recognition!(args);
      },
    });
    const scope = host.openLiveScope();
    const controller = new AbortController();
    const pending = scope.invoke(start([await page(host, "source-image", "p1.png", PNG)]), { signal: controller.signal });
    await tick();
    controller.abort();
    release();
    expect(await pending).toMatchObject({ ok: false, state: "canceled" });
    await tick();
    expect(calls.map((call) => call.name)).toEqual(["start_recognition", "cancel_recognition"]);
    expect(calls[1]?.args).toEqual({ job_id: "server-job-1" });
  });

  it("cancels every running job when its socket closes, also one whose start was still running", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const answers = omrTools();
    const { host, calls } = omrHost({
      ...answers,
      start_recognition: async (args) => {
        if (calls.filter((call) => call.name === "start_recognition").length > 1) await gate;
        return answers.start_recognition!(args);
      },
    });
    const image = await page(host, "source-image", "p1.png", PNG);
    const { scope } = await started(host, [image]);
    await scope.close();
    expect(calls.filter((call) => call.name === "cancel_recognition").map((call) => call.args.job_id)).toEqual(["server-job-1"]);

    const second = host.openLiveScope();
    const pending = second.invoke(start([image]));
    await tick();
    await second.close();
    release();
    expect(await pending).toMatchObject({ ok: false, state: "canceled" });
    await tick();
    expect(calls.filter((call) => call.name === "cancel_recognition").map((call) => call.args.job_id)).toEqual(["server-job-1", "server-job-2"]);
  });

  it("cancels a job that runs longer than the bound and tells the page it was stopped", async () => {
    const { host, calls } = omrHost(omrTools({ get_recognition_job: (args) => structured({ job_id: args.job_id, state: "running", progress: 0, total: 1, message: "Recognition started." }) }), { maxJobMs: 20 });
    const { scope, jobId } = await started(host, [await page(host, "source-image", "p1.png", PNG)]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls.filter((call) => call.name === "cancel_recognition")).toHaveLength(1);
    expect(await scope.invoke(job("get_recognition_job", jobId))).toMatchObject({ ok: true, data: { state: "failed", error: expect.stringMatching(/longer than/) } });
  });

  it(`runs one job per socket and at most ${MAX_LIVE_RECOGNITIONS} across sockets; a finished job frees its place`, async () => {
    const { host } = omrHost();
    const image = await page(host, "source-image", "p1.png", PNG);
    const scopes = [];
    for (let index = 0; index < MAX_LIVE_RECOGNITIONS; index += 1) scopes.push((await started(host, [image])).scope);
    expect(await scopes[0]!.invoke(start([image]))).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE", error: expect.stringMatching(/already running/) } });
    const extra = host.openLiveScope();
    expect(await extra.invoke(start([image]))).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE", error: expect.stringMatching(/at most/) } });
    await scopes[0]!.close();
    expect(await extra.invoke(start([image]))).toMatchObject({ ok: true });
  });

  it("turns the recognized score into a score reference once, labeled after the first page, and copies the page preview", async () => {
    const { host, calls, store } = omrHost();
    const { scope, jobId } = await started(host, [await page(host, "source-image", "Kyrie p1.png", PNG)]);
    expect(await scope.invoke(job("get_recognition_job", jobId))).toMatchObject({ ok: true, data: { state: "succeeded" } });
    const score = await scope.invoke(job("get_recognized_score", jobId));
    expect(score).toMatchObject({ ok: true, data: { job_id: jobId }, references: [{ kind: "score", version: 1, label: "Kyrie p1.png", provenance: { origin: "omr-mcp", tool: "get_recognized_score" } }] });
    if (!score.ok) return;
    expect(score.data).not.toHaveProperty("musicxml");
    expect(await host.read(score.references[0]!)).toMatchObject({ ok: true, content: { text: RECOGNIZED } });
    const again = await scope.invoke(job("get_recognized_score", jobId));
    expect(again.ok && again.references[0]!.id).toBe(score.references[0]!.id);

    const preview = await scope.invoke(job("get_source_preview", jobId, { page: 1, offset: 0, length: 524_288 }));
    expect(preview).toMatchObject({ ok: true, data: { job_id: jobId, page: 1 }, references: [{ kind: "source-image", mediaType: "image/jpeg" }] });
    if (!preview.ok) return;
    expect(preview.data).not.toHaveProperty("data_b64");
    expect(preview.data).not.toHaveProperty("artifact_id");
    const read = await host.read(preview.references[0]!);
    expect(read.ok && read.content.encoding === "base64" && Buffer.from(read.content.base64, "base64").equals(JPEG)).toBe(true);
    expect(calls.filter((call) => call.name === "get_source_preview").every((call) => call.args.job_id === "server-job-1" && call.args.page === 1)).toBe(true);
    expect(readdirSync(store.folder)).toHaveLength(3);
  });

  it("refuses a recognized score that is not MusicXML, and a preview that is not an image", async () => {
    const { host } = omrHost(omrTools({
      get_recognized_score: (args) => structured({ job_id: args.job_id, musicxml: "<html><script>x</script></html>" }),
      get_source_preview: (args) => structured({ job_id: args.job_id, page: 1, offset: 0, length: 6, byte_length: 6, eof: true, data_b64: Buffer.from("<svg/>").toString("base64") }),
    }));
    const { scope, jobId } = await started(host, [await page(host, "source-image", "p1.png", PNG)]);
    await scope.invoke(job("get_recognition_job", jobId));
    expect(await scope.invoke(job("get_recognized_score", jobId))).toMatchObject({ ok: false, error: { code: "PROCESSING_FAILED" } });
    expect(await scope.invoke(job("get_source_preview", jobId, { page: 1 }))).toMatchObject({ ok: false, error: { code: "PROCESSING_FAILED" } });
  });

  it("reports omr-mcp's PDF and Audiveris features from its health rows", async () => {
    const { host } = omrHost();
    expect((await host.discover()).servers["omr-mcp"]).toMatchObject({ readiness: "ready", features: ["engine:audiveris", "pdf"] });
    const { host: plain } = omrHost(omrTools({ health_check: () => structured({ status: "degraded", checks: [{ name: "oemer", status: "ok" }, { name: "Audiveris (optional)", status: "warn" }, { name: "PDF pages (optional)", status: "warn" }] }) }));
    expect((await plain.discover()).servers["omr-mcp"]).toMatchObject({ readiness: "degraded", features: [] });
  });
});

describe("RecognitionScope", () => {
  it("gives the host-wide place back when a job finishes, when its cancel is confirmed and when the socket closes", () => {
    const cap = new RecognitionCap(2);
    const scope = new RecognitionScope({ cap });
    const first = scope.reserve();
    expect(first.ok).toBe(true);
    const a = scope.started("s-1", []);
    expect(cap.inUse).toBe(1);
    scope.finished(a!.id);
    expect(cap.inUse).toBe(0);
    scope.reserve();
    const b = scope.started("s-2", []);
    scope.cancel(b!.id);
    expect(scope.owes(b!.id)).toBe(true);
    expect(cap.inUse).toBe(1);
    scope.confirmed(b!.id);
    expect(cap.inUse).toBe(0);
    scope.reserve();
    const c = scope.started("s-3", []);
    expect(scope.close().map((job) => job.serverId)).toEqual([c!.serverId]);
    expect(cap.inUse).toBe(0);
    expect(scope.reserve()).toMatchObject({ ok: false, error: { code: "CANCELED" } });
  });
});
