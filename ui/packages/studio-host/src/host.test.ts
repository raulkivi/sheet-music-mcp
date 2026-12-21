import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_IDS, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { isStudioReference, type StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { ToolCall } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { stdioConnector, type Connector, type ServerConnection, type ToolCallResult } from "./connection.ts";
import { CallLimiter } from "./callLimiter.ts";
import { MAX_LIVE_COACH_SESSIONS } from "./coachSessions.ts";
import { COACH_STOP_RETRY } from "./coachStopRetry.ts";
import { createStudioHost, LocalStudioHost } from "./host.ts";
import type { LaunchSpec } from "./launchConfig.ts";
import { ServerPool } from "./pool.ts";
import { ReferenceStore } from "./referenceStore.ts";
import { fakeSpec, isRunning, manualTimers, zip } from "./testing.ts";

const CLOCK = () => new Date("2026-12-21T10:00:00.000Z");

function stubConnection(result: ToolCallResult | Error, tools = ["health_check", "render_page_svg"]): ServerConnection {
  return {
    pid: undefined,
    closed: new Promise(() => {}),
    listTools: async () => tools,
    callTool: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
    close: async () => {},
  };
}

const folders: string[] = [];

/** A reference store in a new temporary run folder, removed after the test. */
function newStore(): ReferenceStore {
  const folder = mkdtempSync(join(tmpdir(), "studio-host-test-"));
  folders.push(folder);
  return ReferenceStore.create(folder);
}

function hostWith(connection: ServerConnection, server: ServerId = "render-mcp", store: ReferenceStore = newStore()): LocalStudioHost {
  const pool = new ServerPool({
    resolve: (id) => (id === server ? { command: "fake", args: [], env: {} } : undefined),
    connect: async () => connection,
  });
  return new LocalStudioHost({ pool, clock: CLOCK, store });
}

const pools: ServerPool[] = [];
afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.stop()));
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("LocalStudioHost.discover with real child processes", () => {
  it("reports a running fake server reachable with its tools, a missing command not configured and a crash unreachable", async () => {
    const specs: Partial<Record<ServerId, LaunchSpec>> = {
      "render-mcp": fakeSpec("ok"),
      "synth-mcp": { command: "/nonexistent/studio-host-test/uv", args: [], env: {} },
      "pitch-mcp": fakeSpec("crash"),
    };
    const pool = new ServerPool({ resolve: (server) => specs[server], connect: stdioConnector({ startTimeoutMs: 5_000 }) });
    pools.push(pool);
    const snapshot = await new LocalStudioHost({ pool, clock: CLOCK, store: newStore() }).discover();

    expect(Object.keys(snapshot.servers).sort()).toEqual([...SERVER_IDS].sort());
    expect(snapshot.servers["render-mcp"]).toEqual({
      server: "render-mcp",
      availability: "reachable",
      readiness: "ready",
      tools: ["render_page_svg", "get_pdf", "read_pdf_chunk", "health_check"],
    });
    expect(snapshot.servers["synth-mcp"]).toEqual({ server: "synth-mcp", availability: "not_configured", tools: [] });
    expect(snapshot.servers["pitch-mcp"]).toEqual({ server: "pitch-mcp", availability: "unreachable", tools: [] });
    expect(snapshot.servers["omr-mcp"].availability).toBe("not_configured");
    expect(snapshot.assistant).toBe("not_configured");
    expect(snapshot.observedAt).toBe("2026-12-21T10:00:00.000Z");
  });

  it("stops every child it started when the host stops", async () => {
    const pids: number[] = [];
    const pool = new ServerPool({
      resolve: () => fakeSpec("ok"),
      connect: stdioConnector({ startTimeoutMs: 5_000, onSpawn: (pid) => pids.push(pid) }),
    });
    const host = new LocalStudioHost({ pool, clock: CLOCK, store: newStore() });
    await host.discover();
    expect(pids).toHaveLength(SERVER_IDS.length);
    await host.stop();
    for (const pid of pids) expect(isRunning(pid)).toBe(false);
  });

  it("copies a PDF from the fake server through its chunk tool, as the browser View and Export specs need", async () => {
    const pool = new ServerPool({
      resolve: (server) => (server === "render-mcp" ? fakeSpec("ok") : undefined),
      connect: stdioConnector({ startTimeoutMs: 5_000 }),
    });
    pools.push(pool);
    const host = new LocalStudioHost({ pool, clock: CLOCK, store: newStore() });
    const score = await uploadedScore(host);
    const svg = await host.invoke({
      server: "render-mcp",
      tool: "render_page_svg",
      refs: { musicxml: score },
      args: { page: 1, width_px: 800, zoom: 1 },
    });
    expect(svg).toMatchObject({ ok: true, data: { page: 1, page_count: 1, svg: expect.stringContaining("<svg") } });
    const pdf = await host.invoke({ server: "render-mcp", tool: "get_pdf", parent: score, refs: { musicxml: score } });
    expect(pdf).toMatchObject({ ok: true, references: [{ kind: "pdf", mediaType: "application/pdf" }] });
    if (!pdf.ok) return;
    const read = await host.read(pdf.references[0]!);
    expect(read).toMatchObject({ ok: true, content: { encoding: "base64" } });
    if (!read.ok || read.content.encoding !== "base64") return;
    expect(Buffer.from(read.content.base64, "base64").subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });
});

describe("LocalStudioHost.discover", () => {
  it("marks a server whose health check fails as unavailable, keeping its tools", async () => {
    const host = hostWith(stubConnection({ isError: true, structuredContent: { error: "boom", error_code: "PROCESSING_FAILED" } }));
    const snapshot = await host.discover();
    expect(snapshot.servers["render-mcp"]).toMatchObject({ availability: "reachable", readiness: "unavailable" });
  });

  it("does not call health_check on a server that does not list it", async () => {
    const connection = stubConnection({ structuredContent: { status: "ready", checks: [] } }, ["render_page_svg"]);
    const callTool = vi.spyOn(connection, "callTool");
    const snapshot = await hostWith(connection).discover();
    expect(callTool).not.toHaveBeenCalled();
    expect(snapshot.servers["render-mcp"]).toEqual({ server: "render-mcp", availability: "reachable", tools: ["render_page_svg"] });
  });

  it("reports a server whose tool list fails as unreachable", async () => {
    const connection = stubConnection({});
    connection.listTools = async () => {
      throw new Error("connection closed");
    };
    expect((await hostWith(connection).discover()).servers["render-mcp"].availability).toBe("unreachable");
  });
});

describe("LocalStudioHost.invoke", () => {
  it("calls health_check and returns its report as data", async () => {
    const report = { status: "degraded", checks: [{ name: "fluidsynth", status: "warn" }] };
    const outcome = await hostWith(stubConnection({ structuredContent: report })).invoke({ server: "render-mcp", tool: "health_check" });
    expect(outcome).toEqual({ ok: true, state: "succeeded", data: report, references: [] });
  });

  it("reads a report sent as JSON text when there is no structured content", async () => {
    const report = { status: "ready", checks: [] };
    const outcome = await hostWith(stubConnection({ content: [{ type: "text", text: JSON.stringify(report) }] })).invoke({
      server: "render-mcp",
      tool: "health_check",
    });
    expect(outcome).toMatchObject({ ok: true, data: report });
  });

  it("refuses an unknown server without starting anything", async () => {
    const connect = vi.fn<Connector>();
    const host = new LocalStudioHost({ pool: new ServerPool({ resolve: () => fakeSpec("ok"), connect }), clock: CLOCK, store: newStore() });
    const outcome = await host.invoke({ server: "evil-mcp" as ServerId, tool: "health_check" });
    expect(outcome).toMatchObject({ ok: false, state: "failed", error: { code: "TOOL_UNAVAILABLE", recoverable: false } });
    expect(connect).not.toHaveBeenCalled();
  });

  it("refuses a tool outside the allow-list without calling the server", async () => {
    const connection = stubConnection({ structuredContent: {} });
    const callTool = vi.spyOn(connection, "callTool");
    for (const tool of ["render_to_pdf", "shutdown", "__proto__", "read_pdf_chunk"]) {
      const outcome = await hostWith(connection).invoke({ server: "render-mcp", tool });
      expect(outcome).toMatchObject({ ok: false, state: "failed", error: { code: "TOOL_UNAVAILABLE" } });
    }
    expect(callTool).not.toHaveBeenCalled();
  });

  it("refuses arguments larger than the request bound", async () => {
    const host = hostWith(stubConnection({ structuredContent: {} }));
    const outcome = await host.invoke({ server: "render-mcp", tool: "health_check", args: { pad: "x".repeat(70_000) } });
    expect(outcome).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE" } });
    expect((outcome as { error: { error: string } }).error.error).toMatch(/64 KiB/);
  });

  it("reports a server that is not running as unavailable", async () => {
    const host = hostWith(stubConnection({}), "synth-mcp");
    expect(await host.invoke({ server: "render-mcp", tool: "health_check" })).toMatchObject({
      ok: false,
      error: { code: "SERVER_UNAVAILABLE", recoverable: true },
    });
  });

  it("maps a server error to its code and strips absolute paths", async () => {
    const outcome = await hostWith(
      stubConnection({
        isError: true,
        structuredContent: { error: "Cannot read /home/singer/a.musicxml", error_code: "FILE_NOT_FOUND" },
      }),
    ).invoke({ server: "render-mcp", tool: "health_check" });
    expect(outcome).toEqual({
      ok: false,
      state: "failed",
      error: { error: "Cannot read <path>", code: "FILE_NOT_FOUND", recoverable: false },
    });
  });

  it("strips absolute paths from a transport failure", async () => {
    const outcome = await hostWith(stubConnection(new Error("spawn /home/singer/.venv/bin/python EPIPE"))).invoke({
      server: "render-mcp",
      tool: "health_check",
    });
    expect(outcome).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    expect(JSON.stringify(outcome)).not.toContain("/home/");
  });

  it("settles as canceled when the request is aborted", async () => {
    const connection = stubConnection({ structuredContent: {} });
    connection.callTool = () => new Promise(() => {});
    const controller = new AbortController();
    const pending = hostWith(connection).invoke({ server: "render-mcp", tool: "health_check" }, { signal: controller.signal });
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, state: "canceled", error: { code: "CANCELED" } });
  });
});

describe("LocalStudioHost call limits", () => {
  function poolFor(connection: ServerConnection): ServerPool {
    return new ServerPool({ resolve: () => ({ command: "fake", args: [], env: {} }), connect: async () => connection });
  }

  it("gives every tool call a timeout and aborts the call when it runs out", async () => {
    let seen: AbortSignal | undefined;
    const connection: ServerConnection = {
      ...stubConnection({}),
      callTool: (_name, _args, signal) => {
        seen = signal;
        return new Promise(() => {});
      },
    };
    const limiter = new CallLimiter({ maxConcurrent: 4, maxQueued: 4, timeoutMs: 40 });
    const host = new LocalStudioHost({ pool: poolFor(connection), clock: CLOCK, limiter, store: newStore() });
    const outcome = await host.invoke({ server: "render-mcp", tool: "health_check" });
    expect(outcome).toMatchObject({ ok: false, state: "failed", error: { code: "SERVER_UNAVAILABLE" } });
    expect(seen?.aborted).toBe(true);
    // discover's health_check is bounded the same way.
    const snapshot = await host.discover();
    expect(snapshot.servers["render-mcp"].readiness).toBe("unavailable");
  });

  it("bounds the number of tool calls running at once and refuses beyond the queue", async () => {
    let running = 0;
    let most = 0;
    const release: Array<() => void> = [];
    const connection: ServerConnection = {
      ...stubConnection({}),
      callTool: async () => {
        running += 1;
        most = Math.max(most, running);
        await new Promise<void>((resolve) => release.push(resolve));
        running -= 1;
        return { structuredContent: { status: "ready", checks: [] } };
      },
    };
    const limiter = new CallLimiter({ maxConcurrent: 2, maxQueued: 2, timeoutMs: 10_000 });
    const host = new LocalStudioHost({ pool: poolFor(connection), clock: CLOCK, limiter, store: newStore() });
    const calls = Array.from({ length: 5 }, () => host.invoke({ server: "render-mcp", tool: "health_check" }));
    while (release.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(most).toBe(2);
    while (release.length > 0 || running > 0) {
      release.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const outcomes = await Promise.all(calls);
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(4);
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual([
      expect.objectContaining({ error: expect.objectContaining({ code: "SERVER_UNAVAILABLE", error: expect.stringMatching(/busy/) }) }),
    ]);
    expect(most).toBe(2);
  });
});

describe("LocalStudioHost methods of later phases", () => {
  it("settles ask with the assistant unavailable, and importFiles with the page's own picker", async () => {
    const host = hostWith(stubConnection({}));
    expect(await host.importFiles({ accept: ["score"] })).toMatchObject({ ok: false, error: { code: "FEATURE_UNAVAILABLE" } });
    expect(
      await host.ask({ kind: "chat", text: "hi", sessionId: "s", contextVersion: "c", history: [], context: {} }),
    ).toMatchObject({ ok: false, error: { code: "ASSISTANT_UNAVAILABLE" } });
  });
});

const SCORE_TYPE = "application/vnd.recordare.musicxml+xml";
const SCORE_TEXT = '<?xml version="1.0"?><score-partwise version="4.0"><part-list/></score-partwise>';
/** A one-part score with one note, C4. */
const NOTE_SCORE_TEXT =
  '<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>' +
  '<part id="P1"><measure number="1"><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>';
const PDF_BYTES = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(3000, 7)]);
const CONTRACTS = fileURLToPath(new URL("../../../test/fixtures/contracts/", import.meta.url));

/** A connection whose tools answer from a script; records every call with its arguments. */
function scripted(answers: Record<string, (args: Record<string, unknown>) => ToolCallResult | Promise<ToolCallResult>>) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const connection: ServerConnection = {
    ...stubConnection({}, ["health_check", ...Object.keys(answers)]),
    callTool: async (name, args) => {
      calls.push({ name, args });
      const answer = answers[name];
      if (answer === undefined) throw new Error(`no answer for ${name}`);
      return answer(args);
    },
  };
  return { connection, calls };
}

/** render-mcp's get_pdf and read_pdf_chunk over PDF_BYTES, 1000 bytes per chunk. */
function pdfTools(bytes: Buffer = PDF_BYTES) {
  return {
    get_pdf: () => ({ structuredContent: { pdf_id: "server-pdf-7", byte_length: bytes.length, page_count: 1, backend: "verovio" } }),
    read_pdf_chunk: (args: Record<string, unknown>) => {
      const offset = args.offset as number;
      const slice = bytes.subarray(offset, offset + 1000);
      return {
        structuredContent: {
          artifact_id: args.pdf_id,
          offset,
          length: slice.length,
          byte_length: bytes.length,
          eof: offset + slice.length >= bytes.length,
          data_b64: slice.toString("base64"),
        },
      };
    },
  };
}

const WAV_BYTES = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(2500, 3)]);

/** synth-mcp's synthesize, read_audio_chunk (1000 bytes per chunk) and get_score_xml over WAV_BYTES. */
function synthTools(bytes: Buffer = WAV_BYTES) {
  return {
    synthesize: () => ({
      structuredContent: {
        audio_id: "server-audio-3",
        byte_length: bytes.length,
        channels: 1,
        count_in_seconds: 0,
        duration_seconds: 1,
        parts: [{ id: "P1", name: "Soprano", gain: 1 }],
        sample_rate: 44100,
        tempo_factor: 1,
      },
    }),
    read_audio_chunk: (args: Record<string, unknown>) => {
      const offset = args.offset as number;
      const slice = bytes.subarray(offset, offset + 1000);
      return {
        structuredContent: {
          artifact_id: args.audio_id,
          offset,
          length: slice.length,
          byte_length: bytes.length,
          eof: offset + slice.length >= bytes.length,
          data_b64: slice.toString("base64"),
        },
      };
    },
    get_score_xml: (args: Record<string, unknown>) =>
      args.audio_id === "server-audio-3"
        ? { structuredContent: { audio_id: args.audio_id, musicxml: SCORE_TEXT } }
        : { isError: true, structuredContent: { error: "Unknown or expired artifact id", error_code: "INVALID_PARAMETER" } },
  };
}

/** pitch-mcp's session tools: one session, "pitch-s1" unless load_score is given another id. */
function pitchTools() {
  return {
    load_score: (_args: Record<string, unknown>, session_id = "pitch-s1"): ToolCallResult => ({
      structuredContent: { session_id, part_id: "P1", part_name: "Soprano", measure_count: 4, tempo_bpm: 120, duration_seconds: 8 },
    }),
    start_monitoring: (args: Record<string, unknown>): ToolCallResult => ({
      content: [{ type: "text", text: JSON.stringify({ session_id: args.session_id, state: "monitoring", source: args.source }) }],
    }),
    push_audio_chunk: (args: Record<string, unknown>): ToolCallResult => ({
      structuredContent: { session_id: args.session_id, measure: 1, beat: 1, expected_note: "C4", sung_pitch_hz: 261.6, accuracy_cents: 2, status: "on_pitch" },
    }),
    list_sessions: (): ToolCallResult => ({
      content: [{
        type: "text",
        text: JSON.stringify({
          idle_timeout_minutes: 10,
          sessions: [
            { session_id: "pitch-s0", part_id: "P2", part_name: "Alto", state: "monitoring", idle_seconds: 1 },
            { session_id: "pitch-s1", part_id: "P1", part_name: "Soprano", state: "monitoring", idle_seconds: 0 },
          ],
        }),
      }],
    }),
    stop_monitoring: (args: Record<string, unknown>): ToolCallResult => ({
      content: [{ type: "text", text: JSON.stringify({ session_id: args.session_id, timed_out: false, summary: {} }) }],
    }),
  };
}

async function uploadedScore(host: LocalStudioHost, name = "Ave verum.musicxml", text = SCORE_TEXT): Promise<StudioReference> {
  const outcome = await host.importUpload({ kind: "score", name, bytes: Buffer.from(text) });
  if (!outcome.ok) throw new Error(outcome.error.error);
  return outcome.references[0]!;
}

describe("LocalStudioHost.importUpload (phase 3)", () => {
  it("refuses an upload when the run's storage is full, and keeps what it has", async () => {
    const folder = mkdtempSync(join(tmpdir(), "studio-host-test-"));
    folders.push(folder);
    const store = ReferenceStore.create(folder, undefined, SCORE_TEXT.length + 10);
    const host = hostWith(stubConnection({}), "render-mcp", store);
    const first = await host.importUpload({ kind: "score", name: "a.musicxml", bytes: Buffer.from(SCORE_TEXT) });
    expect(first.ok).toBe(true);
    const second = await host.importUpload({ kind: "score", name: "b.musicxml", bytes: Buffer.from(SCORE_TEXT) });
    expect(second).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE", error: expect.stringMatching(/storage .* full/), recoverable: false } });
    expect(readdirSync(store.folder)).toHaveLength(1);
  });

  it("stores an uploaded score in its own folder under a name it chooses and returns an opaque reference", async () => {
    const store = newStore();
    const host = hostWith(stubConnection({}), "render-mcp", store);
    const outcome = await host.importUpload({ kind: "score", name: "../../Ave verum.musicxml", bytes: Buffer.from(SCORE_TEXT) });
    expect(outcome).toMatchObject({ ok: true, references: [{ kind: "score", version: 1, mediaType: SCORE_TYPE, label: "Ave verum", provenance: { origin: "host" } }] });
    if (!outcome.ok) return;
    const [reference] = outcome.references;
    expect(isStudioReference(reference)).toBe(true);
    expect(readdirSync(store.folder)).toEqual([reference!.id]);
    expect(readFileSync(join(store.folder, reference!.id), "utf8")).toBe(SCORE_TEXT);
  });

  it("unpacks a compressed MusicXML (.mxl) upload and keeps only the contained score, never the archive", async () => {
    const store = newStore();
    const host = hostWith(stubConnection({}), "render-mcp", store);
    const archive = zip([
      { name: "META-INF/container.xml", data: '<container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>' },
      { name: "score.xml", data: SCORE_TEXT },
    ]);
    const outcome = await host.importUpload({ kind: "score", name: "Ave verum.mxl", bytes: archive });
    expect(outcome).toMatchObject({ ok: true, references: [{ kind: "score", mediaType: SCORE_TYPE, label: "Ave verum" }] });
    if (!outcome.ok) return;
    expect(readdirSync(store.folder)).toEqual([outcome.references[0]!.id]);
    expect(readFileSync(join(store.folder, outcome.references[0]!.id), "utf8")).toBe(SCORE_TEXT);
    expect(await host.read(outcome.references[0]!)).toMatchObject({ ok: true, content: { encoding: "text", text: SCORE_TEXT } });
  });

  it("refuses an .mxl whose score is not safe MusicXML or is larger than the score bound, and keeps nothing", async () => {
    const store = newStore();
    const pool = new ServerPool({ resolve: () => undefined, connect: async () => stubConnection({}) });
    const host = new LocalStudioHost({ pool, store, maxUploadBytes: 1024 });
    const unsafe = zip([{ name: "score.xml", data: '<!DOCTYPE score-partwise [<!ENTITY x "y">]><score-partwise/>' }]);
    expect(await host.importUpload({ kind: "score", name: "a.mxl", bytes: unsafe })).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FORMAT" } });
    // 3000 bytes of score compress to far less than the 1 KiB upload bound, but are refused once inflated.
    const large = zip([{ name: "score.xml", data: `<score-partwise>${" ".repeat(3000)}</score-partwise>` }]);
    expect(large.length).toBeLessThan(1024);
    expect(await host.importUpload({ kind: "score", name: "a.mxl", bytes: large })).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE" } });
    expect(readdirSync(store.folder)).toEqual([]);
  });

  it("refuses content that is not a score, a kind it does not import, and a file over the bound", async () => {
    const store = newStore();
    const pool = new ServerPool({ resolve: () => undefined, connect: async () => stubConnection({}) });
    const host = new LocalStudioHost({ pool, store, maxUploadBytes: 1024 });
    expect(await host.importUpload({ kind: "score", name: "a.musicxml", bytes: Buffer.from("<html></html>") })).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FORMAT" } });
    expect(await host.importUpload({ kind: "source-image", name: "a.png", bytes: Buffer.from("x") })).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FORMAT" } });
    const large = await host.importUpload({ kind: "score", name: "a.musicxml", bytes: Buffer.from(`<score-partwise>${"x".repeat(2000)}</score-partwise>`) });
    expect(large).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE", error: expect.stringMatching(/1 KiB/) } });
    expect(readdirSync(store.folder)).toEqual([]);
  });
});

describe("LocalStudioHost.invoke with references (phase 3)", () => {
  it("sends the referenced score's text to render_page_svg and returns the page", async () => {
    const page = { svg: "<svg/>", page: 1, page_count: 2 };
    const { connection, calls } = scripted({ render_page_svg: () => ({ structuredContent: page }) });
    const host = hostWith(connection);
    const score = await uploadedScore(host);
    const outcome = await host.invoke({ server: "render-mcp", tool: "render_page_svg", args: { page: 1, width_px: 800, zoom: 1 }, refs: { musicxml: score } });
    expect(outcome).toEqual({ ok: true, state: "succeeded", data: page, references: [] });
    expect(calls).toEqual([{ name: "render_page_svg", args: { page: 1, width_px: 800, zoom: 1, musicxml: SCORE_TEXT } }]);
  });

  it("replays render-mcp's recorded render_page_svg result (UIP-2) as the page reads it", async () => {
    const recorded = JSON.parse(readFileSync(join(CONTRACTS, "render-mcp", "render_page_svg.json"), "utf8")) as ToolCallResult;
    const host = hostWith(scripted({ render_page_svg: () => recorded }).connection);
    const outcome = await host.invoke({ server: "render-mcp", tool: "render_page_svg", args: { musicxml: SCORE_TEXT, page: 1, width_px: 800, zoom: 1 } });
    expect(outcome).toEqual({ ok: true, state: "succeeded", data: recorded.structuredContent, references: [] });
    expect(outcome.ok && typeof outcome.data.svg === "string" && typeof outcome.data.page_count === "number").toBe(true);
  });

  it("refuses a path input and an outdated parent before calling the server", async () => {
    const { connection, calls } = scripted(pdfTools());
    const store = newStore();
    const host = hostWith(connection, "render-mcp", store);
    const score = await uploadedScore(host);
    expect(await host.invoke({ server: "render-mcp", tool: "render_page_svg", args: { musicxml_path: "/home/singer/a.musicxml", page: 1, width_px: 800, zoom: 1 } })).toMatchObject({
      ok: false,
      state: "failed",
      error: { code: "PATH_REJECTED" },
    });
    store.add({ kind: "score", mediaType: SCORE_TYPE, bytes: Buffer.from(SCORE_TEXT), continues: score, provenance: { origin: "musicxml-abc-mcp", parent: score.id } });
    expect(await host.invoke({ server: "render-mcp", tool: "get_pdf", parent: score, refs: { musicxml: score } })).toMatchObject({
      ok: false,
      error: { code: "STALE_REFERENCE" },
    });
    expect(calls).toEqual([]);
  });

  it("fails an export whose copy does not fit the run's storage, without storing part of it", async () => {
    const folder = mkdtempSync(join(tmpdir(), "studio-host-test-"));
    folders.push(folder);
    const store = ReferenceStore.create(folder, undefined, SCORE_TEXT.length + PDF_BYTES.length - 1);
    const { connection, calls } = scripted(pdfTools());
    const host = hostWith(connection, "render-mcp", store);
    const score = await uploadedScore(host);
    expect(await host.invoke({ server: "render-mcp", tool: "get_pdf", parent: score, refs: { musicxml: score } })).toMatchObject({
      ok: false,
      state: "failed",
      error: { code: "FILE_TOO_LARGE", error: expect.stringMatching(/storage .* full/) },
    });
    // The server said how large the file is, so the host does not read it first.
    expect(calls.map((call) => call.name)).toEqual(["get_pdf"]);
    expect(readdirSync(store.folder)).toEqual([score.id]);
  });

  it("copies get_pdf's artifact through read_pdf_chunk and hands the page a PDF reference in place of the server's id", async () => {
    const { connection, calls } = scripted(pdfTools());
    const host = hostWith(connection);
    const score = await uploadedScore(host);
    const outcome = await host.invoke({ server: "render-mcp", tool: "get_pdf", parent: score, refs: { musicxml: score } });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [pdf] = outcome.references;
    expect(outcome.references).toHaveLength(1);
    expect(isStudioReference(pdf)).toBe(true);
    expect(pdf).toMatchObject({ kind: "pdf", mediaType: "application/pdf", version: 1, label: "Ave verum", provenance: { origin: "render-mcp", tool: "get_pdf", parent: score.id } });
    expect(outcome.data).toEqual({ pdf_id: pdf!.id, byte_length: PDF_BYTES.length, page_count: 1, backend: "verovio" });
    expect(JSON.stringify(outcome)).not.toContain("server-pdf-7");
    expect(calls.map((call) => call.name)).toEqual(["get_pdf", "read_pdf_chunk", "read_pdf_chunk", "read_pdf_chunk", "read_pdf_chunk"]);
    expect(calls[0]!.args).toEqual({ musicxml: SCORE_TEXT });
    expect(calls[1]!.args).toEqual({ pdf_id: "server-pdf-7", offset: 0, length: 1024 * 1024 });

    const read = await host.read(pdf!);
    expect(read).toEqual({ ok: true, reference: pdf, mediaType: "application/pdf", content: { encoding: "base64", base64: PDF_BYTES.toString("base64") } });
  });

  it("refuses an artifact larger than the bound and keeps nothing of it", async () => {
    const store = newStore();
    const pool = new ServerPool({ resolve: () => ({ command: "fake", args: [], env: {} }), connect: async () => scripted(pdfTools()).connection });
    const host = new LocalStudioHost({ pool, store, maxArtifactBytes: 2048 });
    const score = await uploadedScore(host);
    const outcome = await host.invoke({ server: "render-mcp", tool: "get_pdf", refs: { musicxml: score } });
    expect(outcome).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE" } });
    expect(readdirSync(store.folder)).toEqual([score.id]);
  });

  it("discards the product of a call aborted while its artifact is read", async () => {
    const store = newStore();
    const controller = new AbortController();
    const tools = pdfTools();
    const { connection } = scripted({
      ...tools,
      read_pdf_chunk: (args) => {
        controller.abort();
        return tools.read_pdf_chunk(args);
      },
    });
    const host = hostWith(connection, "render-mcp", store);
    const score = await uploadedScore(host);
    const outcome = await host.invoke({ server: "render-mcp", tool: "get_pdf", refs: { musicxml: score } }, { signal: controller.signal });
    expect(outcome).toMatchObject({ ok: false, state: "canceled", error: { code: "CANCELED" } });
    expect(readdirSync(store.folder)).toEqual([score.id]);
  });
});

describe("LocalStudioHost Practice (phase 4)", () => {
  it("copies synthesize's WAV through read_audio_chunk and hands the page an audio reference in place of the server's id", async () => {
    const { connection, calls } = scripted(synthTools());
    const host = hostWith(connection, "synth-mcp");
    const score = await uploadedScore(host);
    const outcome = await host.invoke({ server: "synth-mcp", tool: "synthesize", args: { preset: "learning", focus_part: "P1" }, parent: score, refs: { musicxml: score } });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [audio] = outcome.references;
    expect(outcome.references).toHaveLength(1);
    expect(audio).toMatchObject({ kind: "audio", mediaType: "audio/wav", version: 1, label: "Ave verum", provenance: { origin: "synth-mcp", tool: "synthesize", parent: score.id } });
    expect(outcome.data).toMatchObject({ audio_id: audio!.id, byte_length: WAV_BYTES.length, sample_rate: 44100 });
    expect(JSON.stringify(outcome)).not.toContain("server-audio-3");
    expect(calls.map((call) => call.name)).toEqual(["synthesize", "read_audio_chunk", "read_audio_chunk", "read_audio_chunk"]);
    expect(calls[0]!.args).toEqual({ preset: "learning", focus_part: "P1", musicxml: SCORE_TEXT });
    expect(await host.read(audio!)).toEqual({
      ok: true,
      reference: audio,
      mediaType: "audio/wav",
      content: { encoding: "base64", base64: WAV_BYTES.toString("base64") },
    });
  });

  it("answers get_score_xml for an audio reference it issued, sending the server its own id and never returning it", async () => {
    const { connection, calls } = scripted(synthTools());
    const host = hostWith(connection, "synth-mcp");
    const score = await uploadedScore(host);
    const made = await host.invoke({ server: "synth-mcp", tool: "synthesize", refs: { musicxml: score } });
    if (!made.ok) throw new Error(made.error.error);
    const audio = made.references[0]!;
    const outcome = await host.invoke({ server: "synth-mcp", tool: "get_score_xml", args: { audio_id: audio.id } });
    expect(outcome).toEqual({ ok: true, state: "succeeded", data: { audio_id: audio.id, musicxml: SCORE_TEXT }, references: [] });
    expect(calls.at(-1)).toEqual({ name: "get_score_xml", args: { audio_id: "server-audio-3" } });
  });

  it("refuses get_score_xml for an id it did not issue, without calling the server", async () => {
    const { connection, calls } = scripted(synthTools());
    const host = hostWith(connection, "synth-mcp");
    const score = await uploadedScore(host);
    for (const audio_id of ["server-audio-3", score.id, "ref-00000000000000000000000000000000"]) {
      expect(await host.invoke({ server: "synth-mcp", tool: "get_score_xml", args: { audio_id } }), audio_id).toMatchObject({
        ok: false,
        error: { code: "RESOURCE_NOT_FOUND" },
      });
    }
    expect(calls).toEqual([]);
  });

  it("refuses the page a chunk read", async () => {
    const { connection, calls } = scripted(synthTools());
    const host = hostWith(connection, "synth-mcp");
    expect(await host.invoke({ server: "synth-mcp", tool: "read_audio_chunk", args: { audio_id: "server-audio-3", offset: 0, length: 10 } })).toMatchObject({
      error: { code: "TOOL_UNAVAILABLE" },
    });
    expect(calls).toEqual([]);
  });
});

/** synth-mcp 0.5.0's starting_pitches: the clip as an audio_id read like a track, or no clip. */
function startingPitchesTools(clip: boolean, bytes: Buffer = WAV_BYTES) {
  const synth = synthTools(bytes);
  return {
    read_audio_chunk: synth.read_audio_chunk,
    starting_pitches: (): ToolCallResult => ({
      content: [{ type: "text", text: JSON.stringify({ text: "S: D5", audio_path: "/srv/out/audio/starting-pitches.wav" }) }],
      structuredContent: clip
        ? { text: "S: D5", parts: [{ id: "P1", name: "Soprano", label: "S", pitch: "D5" }], duration_seconds: 1.5, audio_id: "server-audio-3", byte_length: bytes.length }
        : { text: "S: D5", parts: [{ id: "P1", name: "Soprano", label: "S", pitch: "D5" }], duration_seconds: null, audio_unavailable: "No soundfont is configured." },
    }),
  };
}

describe("LocalStudioHost starting pitches", () => {
  it("copies the clip through read_audio_chunk and hands the page an audio reference in place of the server's id", async () => {
    const { connection, calls } = scripted(startingPitchesTools(true));
    const host = hostWith(connection, "synth-mcp");
    const score = await uploadedScore(host);
    const outcome = await host.invoke({ server: "synth-mcp", tool: "starting_pitches", parent: score, refs: { musicxml: score } });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [clip] = outcome.references;
    expect(outcome.references).toHaveLength(1);
    expect(clip).toMatchObject({ kind: "audio", mediaType: "audio/wav", version: 1, provenance: { origin: "synth-mcp", tool: "starting_pitches", parent: score.id } });
    expect(outcome.data).toMatchObject({ text: "S: D5", audio_id: clip!.id, byte_length: WAV_BYTES.length });
    expect(JSON.stringify(outcome)).not.toContain("server-audio-3");
    expect(JSON.stringify(outcome)).not.toContain("/srv/");
    expect(calls.map((call) => call.name)).toEqual(["starting_pitches", "read_audio_chunk", "read_audio_chunk", "read_audio_chunk"]);
    expect(calls[0]!.args).toEqual({ musicxml: SCORE_TEXT });
    expect(await host.read(clip!)).toMatchObject({ ok: true, content: { encoding: "base64", base64: WAV_BYTES.toString("base64") } });
  });

  it("answers the text alone when there is no clip", async () => {
    const { connection, calls } = scripted(startingPitchesTools(false));
    const host = hostWith(connection, "synth-mcp");
    const score = await uploadedScore(host);
    const outcome = await host.invoke({ server: "synth-mcp", tool: "starting_pitches", refs: { musicxml: score } });
    expect(outcome).toMatchObject({ ok: true, references: [], data: { text: "S: D5", audio_unavailable: "No soundfont is configured." } });
    if (outcome.ok) expect(outcome.data).not.toHaveProperty("audio_id");
    expect(calls.map((call) => call.name)).toEqual(["starting_pitches"]);
  });

  it("refuses an output_path or a score path without calling the server", async () => {
    const { connection, calls } = scripted(startingPitchesTools(true));
    const host = hostWith(connection, "synth-mcp");
    const score = await uploadedScore(host);
    for (const args of [{ output_path: "clip.wav" }, { musicxml_path: "score.musicxml" }]) {
      expect(await host.invoke({ server: "synth-mcp", tool: "starting_pitches", args, refs: { musicxml: score } }), JSON.stringify(args)).toMatchObject({
        ok: false,
        error: { code: "PATH_REJECTED" },
      });
    }
    expect(calls).toEqual([]);
  });

  it("refuses the clip's server id later: the page reads the clip through its reference only", async () => {
    const { connection } = scripted(startingPitchesTools(true));
    const host = hostWith(connection, "synth-mcp");
    const score = await uploadedScore(host);
    await host.invoke({ server: "synth-mcp", tool: "starting_pitches", refs: { musicxml: score } });
    expect(await host.invoke({ server: "synth-mcp", tool: "read_audio_chunk", args: { audio_id: "server-audio-3", offset: 0, length: 10 } })).toMatchObject({
      error: { code: "TOOL_UNAVAILABLE" },
    });
  });

  it("plays starting pitches with the fake synth server over stdio: a clip for a score with notes, text alone for one without", async () => {
    const pool = new ServerPool({
      resolve: (server) => (server === "synth-mcp" ? fakeSpec("synth") : undefined),
      connect: stdioConnector({ startTimeoutMs: 5_000 }),
    });
    pools.push(pool);
    const host = new LocalStudioHost({ pool, clock: CLOCK, store: newStore() });
    const withNotes = await uploadedScore(host, "Notes.musicxml", NOTE_SCORE_TEXT);
    const clip = await host.invoke({ server: "synth-mcp", tool: "starting_pitches", refs: { musicxml: withNotes } });
    expect(clip).toMatchObject({ ok: true, data: { text: expect.stringContaining("C4") }, references: [{ kind: "audio" }] });
    if (!clip.ok) return;
    expect(clip.data.audio_id).toBe(clip.references[0]!.id);
    const read = await host.read(clip.references[0]!);
    expect(read.ok && read.content.encoding === "base64" ? Buffer.from(read.content.base64, "base64").subarray(0, 4).toString("latin1") : "").toBe("RIFF");

    const silent = await uploadedScore(host, "Rests.musicxml", SCORE_TEXT);
    const text = await host.invoke({ server: "synth-mcp", tool: "starting_pitches", refs: { musicxml: silent } });
    expect(text).toMatchObject({ ok: true, references: [], data: { audio_unavailable: expect.any(String) } });
    if (text.ok) expect(text.data).not.toHaveProperty("audio_id");
  });
});

describe("LocalStudioHost Coach (phase 4)", () => {
  const PCM = Buffer.alloc(3_200).toString("base64");
  const push = (session_id = "pitch-s1"): ToolCall => ({ server: "pitch-mcp", tool: "push_audio_chunk", args: { session_id, pcm_b64: PCM, sample_rate: 16_000 } });

  async function coachHost(answers: Parameters<typeof scripted>[0] = pitchTools()) {
    const { connection, calls } = scripted(answers);
    const host = hostWith(connection, "pitch-mcp");
    const score = await uploadedScore(host);
    return { host, calls, score };
  }

  it("runs the Coach's session tools on a live socket only", async () => {
    const { host, calls, score } = await coachHost();
    const pageCalls: ToolCall[] = [
      { server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } },
      { server: "pitch-mcp", tool: "list_sessions" },
      push(),
    ];
    for (const call of pageCalls) {
      expect(await host.invoke(call), call.tool).toMatchObject({ ok: false, error: { code: "FEATURE_UNAVAILABLE" } });
    }
    expect(calls).toEqual([]);
  });

  it("never turns on the server microphone from a page request", async () => {
    const { host, calls, score } = await coachHost();
    const live = host.openLiveScope();
    await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });
    for (const args of [{ session_id: "pitch-s1" }, { session_id: "pitch-s1", source: "server_mic" }]) {
      expect(await live.invoke({ server: "pitch-mcp", tool: "start_monitoring", args })).toMatchObject({ ok: false, error: { code: "FEATURE_UNAVAILABLE" } });
    }
    expect(await live.invoke({ server: "pitch-mcp", tool: "start_practice", args: { part: "P1" }, refs: { musicxml: score } })).toMatchObject({
      error: { code: "TOOL_UNAVAILABLE" },
    });
    expect(await live.invoke({ server: "pitch-mcp", tool: "get_current_position", args: { session_id: "pitch-s1" } })).toMatchObject({
      error: { code: "TOOL_UNAVAILABLE" },
    });
    expect(calls.map((call) => call.name)).toEqual(["load_score"]);
    await live.close();
  });

  it("opens a session, forwards the pushes for it only, and stops it when the socket closes", async () => {
    const { host, calls, score } = await coachHost();
    const live = host.openLiveScope();
    const opened = await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });
    expect(opened).toMatchObject({ ok: true, data: { session_id: "pitch-s1", part_name: "Soprano" } });
    expect(await live.invoke({ server: "pitch-mcp", tool: "start_monitoring", args: { session_id: "pitch-s1", source: "pushed" } })).toMatchObject({ ok: true });
    for (let index = 0; index < 3; index += 1) {
      expect(await live.invoke(push())).toMatchObject({ ok: true, data: { session_id: "pitch-s1", status: "on_pitch" } });
    }
    expect(await live.invoke(push("pitch-s0"))).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
    expect(await live.invoke({ server: "pitch-mcp", tool: "list_sessions" })).toMatchObject({
      ok: true,
      data: { sessions: [{ session_id: "pitch-s1", state: "monitoring" }] },
    });
    expect(calls.filter((call) => call.name === "push_audio_chunk")).toHaveLength(3);

    await live.close();
    expect(calls.at(-1)).toEqual({ name: "stop_monitoring", args: { session_id: "pitch-s1" } });
    expect(await live.invoke(push())).toMatchObject({ ok: false, state: "canceled" });
  });

  it("keeps a socket from using another socket's session", async () => {
    const { host, calls, score } = await coachHost();
    const first = host.openLiveScope();
    const second = host.openLiveScope();
    await first.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });
    expect(await second.invoke(push())).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
    expect(await second.invoke({ server: "pitch-mcp", tool: "stop_monitoring", args: { session_id: "pitch-s1" } })).toMatchObject({
      ok: false,
      error: { code: "SESSION_NOT_FOUND" },
    });
    expect(await second.invoke({ server: "pitch-mcp", tool: "list_sessions" })).toMatchObject({ ok: true, data: { sessions: [] } });
    expect(calls.map((call) => call.name)).toEqual(["load_score", "list_sessions"]);
    await first.close();
    await second.close();
  });

  it("holds one session per socket: a new one stops the one before", async () => {
    let next = 0;
    const tools = pitchTools();
    const { host, calls, score } = await coachHost({ ...tools, load_score: () => tools.load_score({}, `pitch-s${(next += 1)}`) });
    const live = host.openLiveScope();
    await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });
    await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P2" }, refs: { musicxml: score } });
    expect(calls.map((call) => `${call.name} ${String(call.args.session_id ?? "")}`.trim())).toEqual(["load_score", "stop_monitoring pitch-s1", "load_score"]);
    expect(await live.invoke(push("pitch-s1"))).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
    expect(await live.invoke(push("pitch-s2"))).toMatchObject({ ok: true });
    await live.close();
    expect(calls.at(-1)).toEqual({ name: "stop_monitoring", args: { session_id: "pitch-s2" } });
  });

  it("stops a session that opens after its socket has closed", async () => {
    let answer: (() => void) | undefined;
    const tools = pitchTools();
    const { host, calls, score } = await coachHost({
      ...tools,
      load_score: () => new Promise<ToolCallResult>((resolve) => (answer = () => resolve(tools.load_score({})))),
    });
    const live = host.openLiveScope();
    const opening = live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });
    await vi.waitFor(() => expect(answer).toBeDefined());
    await live.close();
    answer!();
    expect(await opening).toMatchObject({ ok: false, state: "canceled" });
    expect(calls.map((call) => call.name)).toEqual(["load_score", "stop_monitoring"]);
  });

  it("keeps a session whose stop failed, so closing the socket stops it", async () => {
    let stops = 0;
    const tools = pitchTools();
    const { host, calls, score } = await coachHost({
      ...tools,
      stop_monitoring: (args) => {
        stops += 1;
        if (stops === 1) throw new Error("the server did not answer");
        return tools.stop_monitoring(args);
      },
    });
    const live = host.openLiveScope();
    await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });
    expect(await live.invoke({ server: "pitch-mcp", tool: "stop_monitoring", args: { session_id: "pitch-s1" } })).toMatchObject({ ok: false });
    await live.close();
    expect(calls.map((call) => call.name)).toEqual(["load_score", "stop_monitoring", "stop_monitoring"]);
  });

  it("keeps the session a new load_score replaces while pitch-mcp is unreachable, and stops it at the close", async () => {
    let next = 0;
    const tools = pitchTools();
    const { host, calls, score } = await coachHost({ ...tools, load_score: () => tools.load_score({}, `pitch-s${(next += 1)}`) });
    const live = host.openLiveScope();
    await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });
    const acquire = vi.spyOn(ServerPool.prototype, "acquire").mockResolvedValueOnce({ availability: "unreachable", reason: "Restarting." });
    try {
      expect(await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P2" }, refs: { musicxml: score } })).toMatchObject({
        ok: false,
        error: { code: "SERVER_UNAVAILABLE" },
      });
    } finally {
      acquire.mockRestore();
    }
    // The replaced session is no longer usable, but the host still owes it a stop.
    expect(await live.invoke(push("pitch-s1"))).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
    await live.close();
    expect(calls.map((call) => `${call.name} ${String(call.args.session_id ?? "")}`.trim())).toEqual(["load_score", "stop_monitoring pitch-s1"]);
  });

  it("opens no new session while the one it replaces has not stopped, and stops every owed session at the close", async () => {
    let next = 0;
    let stopsFail = true;
    const tools = pitchTools();
    const { host, calls, score } = await coachHost({
      ...tools,
      load_score: () => tools.load_score({}, `pitch-s${(next += 1)}`),
      stop_monitoring: (args) => {
        if (stopsFail) throw new Error("the server did not answer");
        return tools.stop_monitoring(args);
      },
    });
    const live = host.openLiveScope();
    await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });
    expect(await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P2" }, refs: { musicxml: score } })).toMatchObject({
      ok: false,
      error: { code: "SERVER_UNAVAILABLE", error: expect.stringMatching(/previous Coach session/) },
    });
    expect(calls.map((call) => call.name)).toEqual(["load_score", "stop_monitoring"]);
    stopsFail = false;
    await live.close();
    expect(calls.map((call) => `${call.name} ${String(call.args.session_id ?? "")}`.trim())).toEqual([
      "load_score",
      "stop_monitoring pitch-s1",
      "stop_monitoring pitch-s1",
    ]);
  });

  it("counts a stop the server answers with SESSION_NOT_FOUND as done", async () => {
    let next = 0;
    const tools = pitchTools();
    const { host, calls, score } = await coachHost({
      ...tools,
      load_score: () => tools.load_score({}, `pitch-s${(next += 1)}`),
      stop_monitoring: (args) =>
        args.session_id === "pitch-s1"
          ? { structuredContent: { error: "Session 'pitch-s1' was closed after 10 minutes idle.", error_code: "SESSION_NOT_FOUND" } }
          : tools.stop_monitoring(args),
    });
    const live = host.openLiveScope();
    await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });
    expect(await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P2" }, refs: { musicxml: score } })).toMatchObject({ ok: true });
    await live.close();
    expect(calls.map((call) => `${call.name} ${String(call.args.session_id ?? "")}`.trim())).toEqual([
      "load_score",
      "stop_monitoring pitch-s1",
      "load_score",
      "stop_monitoring pitch-s2",
    ]);
  });

  it(`holds at most ${MAX_LIVE_COACH_SESSIONS} Coach sessions across live sockets, and frees a place when a socket closes`, async () => {
    let next = 0;
    const tools = pitchTools();
    const { host, calls, score } = await coachHost({ ...tools, load_score: () => tools.load_score({}, `pitch-s${(next += 1)}`) });
    const load = { server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } } satisfies ToolCall;
    const sockets = Array.from({ length: MAX_LIVE_COACH_SESSIONS + 1 }, () => host.openLiveScope());
    for (const live of sockets.slice(0, MAX_LIVE_COACH_SESSIONS)) expect(await live.invoke(load)).toMatchObject({ ok: true });
    const last = sockets[MAX_LIVE_COACH_SESSIONS]!;
    expect(await last.invoke(load)).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE", error: expect.stringMatching(/Coach sessions/) } });
    expect(calls.filter((call) => call.name === "load_score")).toHaveLength(MAX_LIVE_COACH_SESSIONS);
    await sockets[0]!.close();
    expect(await last.invoke(load)).toMatchObject({ ok: true });
    await Promise.all(sockets.slice(1).map((live) => live.close()));
  });

  it("refuses a malformed push and forgets a session the page stopped, without calling the server for either", async () => {
    const { host, calls, score } = await coachHost();
    const live = host.openLiveScope();
    await live.invoke({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });
    expect(await live.invoke({ server: "pitch-mcp", tool: "push_audio_chunk", args: { session_id: "pitch-s1", pcm_b64: "AAA", sample_rate: 16_000 } })).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT" },
    });
    expect(await live.invoke({ server: "pitch-mcp", tool: "stop_monitoring", args: { session_id: "pitch-s1" } })).toMatchObject({ ok: true });
    expect(await live.invoke(push())).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
    await live.close();
    expect(calls.map((call) => call.name)).toEqual(["load_score", "stop_monitoring"]);
  });
});

describe("LocalStudioHost Coach stop retries", () => {
  const first = COACH_STOP_RETRY.delaysMs[0]!;
  const load = (score: StudioReference): ToolCall => ({ server: "pitch-mcp", tool: "load_score", args: { part: "P1" }, refs: { musicxml: score } });

  async function retryHost(answers: Parameters<typeof scripted>[0], connectionFor?: (base: ServerConnection) => ServerConnection) {
    const { connection, calls } = scripted(answers);
    const timers = manualTimers();
    const log = vi.fn();
    const connections: ServerConnection[] = [];
    const pool = new ServerPool({
      resolve: (id) => (id === "pitch-mcp" ? { command: "fake", args: [], env: {} } : undefined),
      connect: async () => {
        const made = connectionFor === undefined ? connection : connectionFor(connection);
        connections.push(made);
        return made;
      },
    });
    pools.push(pool);
    const host = new LocalStudioHost({ pool, clock: CLOCK, store: newStore(), coachStopRetry: { timers: timers.timers, log } });
    const score = await uploadedScore(host);
    return { host, calls, score, log, connections, ...timers };
  }

  const stops = (calls: Array<{ name: string }>) => calls.filter((call) => call.name === "stop_monitoring").length;

  it("retries a stop that failed after the close, and frees the place only once it is confirmed", async () => {
    let attempts = 0;
    const tools = pitchTools();
    const { host, calls, score, advance } = await retryHost({
      ...tools,
      stop_monitoring: (args) => {
        attempts += 1;
        if (attempts === 1) throw new Error("busy");
        return tools.stop_monitoring(args);
      },
    });
    const sockets = Array.from({ length: MAX_LIVE_COACH_SESSIONS + 1 }, () => host.openLiveScope());
    for (const live of sockets.slice(0, MAX_LIVE_COACH_SESSIONS)) expect(await live.invoke(load(score))).toMatchObject({ ok: true });
    const extra = sockets[MAX_LIVE_COACH_SESSIONS]!;
    await sockets[0]!.close();
    expect(stops(calls)).toBe(1);
    expect(await extra.invoke(load(score))).toMatchObject({ ok: false, error: { error: expect.stringMatching(/Coach sessions/) } });
    await advance(first);
    expect(stops(calls)).toBe(2);
    expect(await extra.invoke(load(score))).toMatchObject({ ok: true });
    await advance(120_000);
    expect(stops(calls)).toBe(2);
    await Promise.all(sockets.slice(1).map((live) => live.close()));
  });

  it("gives up after the last retry, frees the place and logs one line without a session id", async () => {
    const tools = pitchTools();
    const { host, calls, score, advance, log, pending } = await retryHost({
      ...tools,
      stop_monitoring: () => {
        throw new Error("busy");
      },
    });
    const live = host.openLiveScope();
    await live.invoke(load(score));
    await live.close();
    await advance(120_000);
    expect(stops(calls)).toBe(1 + COACH_STOP_RETRY.delaysMs.length);
    expect(pending()).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]![0])).not.toContain("pitch-s1");
    // The place is free again: every other socket can open one.
    const others = Array.from({ length: MAX_LIVE_COACH_SESSIONS }, () => host.openLiveScope());
    for (const other of others) expect(await other.invoke(load(score))).toMatchObject({ ok: true });
    await Promise.all(others.map((other) => other.close()));
  });

  it("treats an unknown session as confirmed", async () => {
    const tools = pitchTools();
    const { host, calls, score, advance, pending } = await retryHost({
      ...tools,
      stop_monitoring: () => ({ structuredContent: { error: "Session 'pitch-s1' is unknown.", error_code: "SESSION_NOT_FOUND" } }),
    });
    const live = host.openLiveScope();
    await live.invoke(load(score));
    await live.close();
    expect(stops(calls)).toBe(1);
    expect(pending()).toBe(0);
    await advance(120_000);
    expect(stops(calls)).toBe(1);
  });

  it("makes no further calls and keeps no timer once the host stops", async () => {
    const tools = pitchTools();
    const { host, calls, score, advance, pending, log } = await retryHost({
      ...tools,
      stop_monitoring: () => {
        throw new Error("busy");
      },
    });
    const live = host.openLiveScope();
    await live.invoke(load(score));
    await live.close();
    expect(pending()).toBe(1);
    await host.stop();
    expect(pending()).toBe(0);
    await advance(120_000);
    expect(stops(calls)).toBe(1);
    expect(log).not.toHaveBeenCalled();
    // A close after the stop schedules nothing either.
    await host.openLiveScope().close();
    expect(pending()).toBe(0);
  });

  it("does not retry when the pitch-mcp process has exited, and frees the place", async () => {
    let exit!: () => void;
    const tools = pitchTools();
    const { host, calls, score, advance, pending } = await retryHost(
      {
        ...tools,
        stop_monitoring: () => {
          throw new Error("busy");
        },
      },
      (base) => ({ ...base, closed: new Promise<void>((resolve) => (exit = resolve)) }),
    );
    const sockets = Array.from({ length: MAX_LIVE_COACH_SESSIONS + 1 }, () => host.openLiveScope());
    for (const live of sockets.slice(0, MAX_LIVE_COACH_SESSIONS)) await live.invoke(load(score));
    await sockets[0]!.close();
    expect(pending()).toBe(1);
    exit();
    await advance(first);
    expect(pending()).toBe(0);
    expect(stops(calls)).toBe(1);
    expect(await sockets[MAX_LIVE_COACH_SESSIONS]!.invoke(load(score))).toMatchObject({ ok: true });
    await Promise.all(sockets.map((live) => live.close()));
  });
});

describe("LocalStudioHost.read and deliver (phase 3)", () => {
  it("reads a score as text and refuses a reference it did not issue", async () => {
    const host = hostWith(stubConnection({}));
    const score = await uploadedScore(host);
    expect(await host.read(score)).toEqual({ ok: true, reference: score, mediaType: SCORE_TYPE, content: { encoding: "text", text: SCORE_TEXT } });
    expect(await host.read({ ...score, version: 3 })).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    expect(await host.read("../etc/passwd" as unknown as StudioReference)).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    const controller = new AbortController();
    controller.abort();
    expect(await host.read(score, { signal: controller.signal })).toMatchObject({ ok: false, error: { code: "CANCELED" } });
  });

  it("names a delivery from the base name it was given, with the kind's extension, and writes nothing", async () => {
    const store = newStore();
    const host = hostWith(stubConnection({}), "render-mcp", store);
    const score = await uploadedScore(host);
    expect(await host.deliver({ reference: score, name: "../../outside/Ave.musicxml" })).toEqual({
      ok: true,
      receipt: { referenceId: score.id, name: "Ave.musicxml", mediaType: SCORE_TYPE },
    });
    expect(await host.deliver({ reference: score })).toMatchObject({ ok: true, receipt: { name: "Ave verum v1.musicxml" } });
    expect(await host.deliver({ reference: { ...score, id: "ref-other" } })).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    expect(readdirSync(store.folder)).toEqual([score.id]);
  });
});

describe("createStudioHost", () => {
  it("builds launches from the config and skips a checkout folder that has no pyproject.toml", async () => {
    const connect = vi.fn<Connector>(async () => stubConnection({ structuredContent: { status: "ready", checks: [] } }));
    const host = createStudioHost({
      config: {
        servers: {
          "render-mcp": { kind: "checkout", directory: "/repo/render-mcp" },
          "synth-mcp": { kind: "checkout", directory: "/repo/missing" },
          "pitch-mcp": { kind: "uvx", version: "0.3.0" },
        },
      },
      outputRoot: "/out",
      env: { PATH: "/usr/bin" },
      connect,
      fileExists: (path) => path === "/repo/render-mcp/pyproject.toml",
      clock: CLOCK,
      store: newStore(),
    });
    const snapshot = await host.discover();
    expect(snapshot.servers["render-mcp"].availability).toBe("reachable");
    expect(snapshot.servers["synth-mcp"].availability).toBe("not_configured");
    expect(snapshot.servers["pitch-mcp"].availability).toBe("reachable");
    const commands = connect.mock.calls.map(([spec]) => [spec.command, ...spec.args]).sort();
    expect(commands).toEqual([
      ["uv", "run", "--frozen", "--directory", "/repo/render-mcp", "render-mcp"],
      ["uvx", "pitch-mcp==0.3.0"],
    ]);
    await host.stop();
  });
});
