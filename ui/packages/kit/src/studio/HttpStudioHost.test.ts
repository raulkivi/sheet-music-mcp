import { describe, expect, it } from "vitest";
import { SERVER_IDS } from "./serverInventory.ts";
import type { StudioReference } from "./references.ts";
import type { CapabilitySnapshot, InvokeOutcome, ProgressEvent } from "./StudioHost.ts";
import { HttpStudioHost, STUDIO_WIRE, takeSessionToken, type LiveSocket, type PickedFile, type StudioFiles } from "./HttpStudioHost.ts";

const ORIGIN = "http://127.0.0.1:4180";
const TOKEN = "t0ken_AbC-123";

const score: StudioReference = {
  id: "score-1",
  kind: "score",
  lineage: "score-1",
  version: 1,
  mediaType: "application/vnd.recordare.musicxml+xml",
  provenance: { origin: "host" },
};

const SNAPSHOT: CapabilitySnapshot = {
  servers: Object.fromEntries(SERVER_IDS.map((server) => [server, { server, availability: "reachable", tools: ["health_check"] }])) as unknown as CapabilitySnapshot["servers"],
  assistant: "not_configured",
  observedAt: "2026-12-21T10:00:00.000Z",
};

interface Recorded {
  url: string;
  init: RequestInit;
}

function fakeFetch(answer: (url: string, init: RequestInit) => Response | Promise<Response>): { fetch: typeof fetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return answer(url, init ?? {});
  }) as typeof fetch;
  return { fetch: fetchStub, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A scripted WebSocket: records what the client sends; the test plays the host. */
class FakeSocket implements LiveSocket {
  static instances: FakeSocket[] = [];
  readonly sent: unknown[] = [];
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.instances.push(this);
  }

  send(text: string): void {
    this.sent.push(JSON.parse(text));
  }

  close(): void {
    this.drop();
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  reply(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  drop(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

/** A scripted picker and download: `picked` is what the next pick returns; `saved` records downloads. */
function fakeFiles(picked: readonly PickedFile[] = []) {
  const picks: Array<{ accept: readonly string[]; multiple: boolean }> = [];
  const saved: Array<{ name: string; mediaType: string; text: string }> = [];
  const files: StudioFiles = {
    async pick(accept, multiple) {
      picks.push({ accept, multiple });
      return picked;
    },
    save(name, mediaType, bytes) {
      saved.push({ name, mediaType, text: new TextDecoder().decode(bytes) });
    },
  };
  return { files, picks, saved };
}

const picked = (name: string, text: string): PickedFile => ({ name, arrayBuffer: async () => new TextEncoder().encode(text).buffer as ArrayBuffer });

function host(answer: Parameters<typeof fakeFetch>[0] = () => json({}), files?: StudioFiles) {
  FakeSocket.instances = [];
  const network = fakeFetch(answer);
  const studio = new HttpStudioHost({ origin: ORIGIN, token: TOKEN, fetch: network.fetch, WebSocket: FakeSocket, ...(files === undefined ? {} : { files }) });
  return { studio, calls: network.calls };
}

async function nextSocket(): Promise<FakeSocket> {
  for (let tries = 0; tries < 50 && FakeSocket.instances.length === 0; tries += 1) await Promise.resolve();
  const socket = FakeSocket.instances.at(-1);
  if (!socket) throw new Error("no socket was opened");
  return socket;
}

async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

describe("HttpStudioHost over HTTP", () => {
  it("maps discover to a POST with the token in a header and nowhere in the URL", async () => {
    const { studio, calls } = host(() => json(SNAPSHOT));
    expect(await studio.discover()).toEqual(SNAPSHOT);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call!.url).toBe(`${ORIGIN}${STUDIO_WIRE.paths.discover}`);
    expect(call!.url).not.toContain(TOKEN);
    expect(call!.init.method).toBe("POST");
    expect(call!.init.headers).toMatchObject({ "content-type": "application/json", [STUDIO_WIRE.tokenHeader]: TOKEN });
    expect(call!.init.credentials).toBe("omit");
    expect(call!.init.referrerPolicy).toBe("no-referrer");
    expect(call!.init.cache).toBe("no-store");
  });

  it("maps read, deliver and ask to their paths and bodies, and deliver offers the content as a download", async () => {
    const outcomes: Record<string, unknown> = {
      [STUDIO_WIRE.paths.read]: { ok: true, reference: score, mediaType: "text/plain", content: { encoding: "text", text: "<score-partwise/>" } },
      [STUDIO_WIRE.paths.deliver]: { ok: true, receipt: { referenceId: "score-1", name: "a.musicxml", mediaType: "application/vnd.recordare.musicxml+xml" } },
      [STUDIO_WIRE.paths.ask]: { ok: true, reply: "hi", proposals: [] },
    };
    const files = fakeFiles();
    const { studio, calls } = host((url) => json(outcomes[new URL(url).pathname]), files.files);
    const request = { kind: "chat" as const, text: "Hi", sessionId: "s", contextVersion: "v", history: [], context: {} };
    expect(await studio.read(score)).toEqual(outcomes[STUDIO_WIRE.paths.read]);
    expect(await studio.deliver({ reference: score, name: "a" })).toEqual(outcomes[STUDIO_WIRE.paths.deliver]);
    expect(await studio.ask(request)).toEqual(outcomes[STUDIO_WIRE.paths.ask]);
    expect(calls.map((call) => [new URL(call.url).pathname, JSON.parse(String(call.init.body))])).toEqual([
      [STUDIO_WIRE.paths.read, { reference: score }],
      [STUDIO_WIRE.paths.deliver, { request: { reference: score, name: "a" } }],
      [STUDIO_WIRE.paths.read, { reference: score }],
      [STUDIO_WIRE.paths.ask, { request }],
    ]);
    expect(files.saved).toEqual([{ name: "a.musicxml", mediaType: "application/vnd.recordare.musicxml+xml", text: "<score-partwise/>" }]);
  });

  it("decodes base64 content for the download and reports a download the browser refused", async () => {
    const pdf = { ...score, id: "pdf-1", kind: "pdf" as const, lineage: "pdf-1", mediaType: "application/pdf" };
    const outcomes: Record<string, unknown> = {
      [STUDIO_WIRE.paths.read]: { ok: true, reference: pdf, mediaType: "application/pdf", content: { encoding: "base64", base64: btoa("%PDF-1.7") } },
      [STUDIO_WIRE.paths.deliver]: { ok: true, receipt: { referenceId: "pdf-1", name: "a.pdf", mediaType: "application/pdf" } },
    };
    const files = fakeFiles();
    const { studio } = host((url) => json(outcomes[new URL(url).pathname]), files.files);
    expect(await studio.deliver({ reference: pdf })).toMatchObject({ ok: true });
    expect(files.saved).toEqual([{ name: "a.pdf", mediaType: "application/pdf", text: "%PDF-1.7" }]);

    const refusing: StudioFiles = { pick: async () => [], save: () => { throw new Error("blocked"); } };
    const blocked = host((url) => json(outcomes[new URL(url).pathname]), refusing);
    expect(await blocked.studio.deliver({ reference: pdf })).toMatchObject({ ok: false, error: { code: "UNKNOWN_ERROR" } });
  });

  it("never reports a delivery it cannot offer: without a way to save files, deliver fails before any request", async () => {
    const { studio, calls } = host(() => json({ ok: true, receipt: { referenceId: "score-1", name: "a", mediaType: "x" } }));
    expect(await studio.deliver({ reference: score })).toMatchObject({ ok: false, error: { code: "FEATURE_UNAVAILABLE" } });
    expect(await studio.importFiles({ accept: ["score"] })).toMatchObject({ ok: false, error: { code: "FEATURE_UNAVAILABLE" } });
    expect(calls).toEqual([]);
  });

  it("settles every transport failure as an outcome instead of throwing", async () => {
    const failures: Array<() => Response | Promise<Response>> = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => new Response("<html>", { status: 200 }),
      () => json({ unexpected: true }),
      () => new Response("", { status: 502 }),
    ];
    for (const failure of failures) {
      const { studio } = host(failure, fakeFiles([picked("a.musicxml", "<score-partwise/>")]).files);
      expect(await studio.importFiles({ accept: ["score"] })).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
      expect(await studio.read(score)).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
      expect(await studio.deliver({ reference: score })).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
      expect(

        await studio.ask({ kind: "chat", text: "x", sessionId: "s", contextVersion: "v", history: [], context: {} }),
      ).toMatchObject({ ok: false, error: { code: "ASSISTANT_UNAVAILABLE" } });
      const snapshot = await studio.discover();
      expect(Object.keys(snapshot.servers).sort()).toEqual([...SERVER_IDS].sort());
      for (const server of SERVER_IDS) expect(snapshot.servers[server]).toEqual({ server, availability: "unreachable", tools: [] });
      expect(snapshot.assistant).toBe("unreachable");
    }
  });

  it("shows the host's own error and explains a refused session with its own code", async () => {
    const refused = host(() => json({ error: "Wrong token.", code: "UNAUTHORIZED", recoverable: false }, 401));
    expect(await refused.studio.read(score)).toMatchObject({
      ok: false,
      error: { code: "UNAUTHORIZED", error: expect.stringMatching(/session/i), recoverable: false },
    });
    expect(await refused.studio.ask({ kind: "chat", text: "x", sessionId: "s", contextVersion: "v", history: [], context: {} })).toMatchObject({
      ok: false,
      error: { code: "UNAUTHORIZED" },
    });
    const forbidden = host(() => json({ error: "Requests from other web pages are refused.", code: "UNAUTHORIZED", recoverable: false }, 403));
    expect(await forbidden.studio.read(score)).toMatchObject({
      ok: false,
      error: { code: "UNAUTHORIZED", error: "Requests from other web pages are refused." },
    });
    const reported = host(() => json({ error: "The request is larger than 256 KiB.", code: "FILE_TOO_LARGE", recoverable: false }, 413));
    expect(await reported.studio.read(score)).toMatchObject({
      ok: false,
      error: { code: "FILE_TOO_LARGE", error: "The request is larger than 256 KiB." },
    });
  });

  it("settles an aborted request as canceled", async () => {
    const { studio } = host(() => new Promise<Response>(() => {}));
    const controller = new AbortController();
    controller.abort();
    expect(await studio.read(score, { signal: controller.signal })).toMatchObject({ ok: false, error: { code: "CANCELED" } });
  });
});

describe("HttpStudioHost library (scores kept between runs)", () => {
  const kept = { ...score, id: "ref-1", lineage: "ref-1" };
  const listing = { ok: true, available: true, items: [{ reference: kept, createdAt: "2026-12-21T10:00:00.000Z", sizeBytes: 120 }], usedBytes: 120, capBytes: 2048, full: false };

  it("lists the library and deletes from it on their own paths, with the token in a header", async () => {
    const answers: Record<string, unknown> = {
      [STUDIO_WIRE.paths.library]: listing,
      [STUDIO_WIRE.paths.libraryDelete]: { ok: true, removed: ["ref-1"] },
    };
    const { studio, calls } = host((url) => json(answers[new URL(url).pathname]));
    expect(await studio.listLibrary()).toEqual(listing);
    expect(await studio.deleteFromLibrary({ reference: kept, wholeLineage: true })).toEqual({ ok: true, removed: ["ref-1"] });
    expect(calls.map((call) => [new URL(call.url).pathname, JSON.parse(String(call.init.body))])).toEqual([
      [STUDIO_WIRE.paths.library, {}],
      [STUDIO_WIRE.paths.libraryDelete, { request: { reference: kept, wholeLineage: true } }],
    ]);
    for (const call of calls) {
      expect((call.init.headers as Record<string, string>)[STUDIO_WIRE.tokenHeader]).toBe(TOKEN);
      expect(call.url).not.toContain(TOKEN);
    }
  });

  it("takes a listing that keeps nothing, and refuses a malformed listing or delete answer", async () => {
    expect(await host(() => json({ ok: true, available: false })).studio.listLibrary()).toEqual({ ok: true, available: false });
    for (const answer of [
      { ok: true, available: true, items: [{ reference: { ...kept, id: "/home/me/a.musicxml" }, createdAt: "x", sizeBytes: 1 }], usedBytes: 1, capBytes: 2, full: false },
      { ok: true, available: true, items: [], usedBytes: -1, capBytes: 2, full: false },
      { ok: true },
    ]) {
      expect(await host(() => json(answer)).studio.listLibrary()).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    }
    expect(await host(() => json({ ok: true, removed: [7] })).studio.deleteFromLibrary({ reference: kept })).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    expect(await host(() => Promise.reject(new TypeError("down"))).studio.listLibrary()).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    const refused = { ok: false, error: { error: "This score is not in the Studio library.", code: "RESOURCE_NOT_FOUND", recoverable: false } };
    expect(await host(() => json(refused)).studio.deleteFromLibrary({ reference: kept })).toEqual(refused);
  });
});

describe("HttpStudioHost importFiles: the browser's picker, then one upload per file", () => {
  it("uploads each picked file's bytes with its kind and encoded name, the token in a header", async () => {
    const second = { ...score, id: "score-2", lineage: "score-2" };
    const answers = [score, second];
    const files = fakeFiles([picked("Ave verum.musicxml", "<score-partwise>1</score-partwise>"), picked("K\u00fcrie.xml", "<score-partwise>2</score-partwise>")]);
    const { studio, calls } = host(() => json({ ok: true, references: [answers.shift()] }), files.files);
    expect(await studio.importFiles({ accept: ["score"], multiple: true })).toEqual({ ok: true, references: [score, second] });
    expect(files.picks).toEqual([{ accept: ["score"], multiple: true }]);
    expect(calls).toHaveLength(2);
    const [first] = calls;
    expect(first!.url).toBe(`${ORIGIN}${STUDIO_WIRE.paths.importFiles}`);
    expect(first!.url).not.toContain(TOKEN);
    expect(first!.init.method).toBe("POST");
    expect(first!.init.headers).toEqual({
      "content-type": "application/octet-stream",
      [STUDIO_WIRE.tokenHeader]: TOKEN,
      [STUDIO_WIRE.fileKindHeader]: "score",
      [STUDIO_WIRE.fileNameHeader]: "Ave%20verum.musicxml",
    });
    expect(new TextDecoder().decode(first!.init.body as Uint8Array)).toBe("<score-partwise>1</score-partwise>");
    expect((calls[1]!.init.headers as Record<string, string>)[STUDIO_WIRE.fileNameHeader]).toBe("K%C3%BCrie.xml");
  });

  it("takes one file unless several are asked for, and settles a dismissed picker as canceled", async () => {
    const files = fakeFiles([picked("a.musicxml", "<a/>"), picked("b.musicxml", "<b/>")]);
    const { studio, calls } = host(() => json({ ok: true, references: [score] }), files.files);
    expect(await studio.importFiles({ accept: ["score"] })).toEqual({ ok: true, references: [score] });
    expect(calls).toHaveLength(1);
    const dismissed = host(() => json({}), fakeFiles([]).files);
    expect(await dismissed.studio.importFiles({ accept: ["score"] })).toMatchObject({ ok: false, error: { code: "CANCELED" } });
    expect(dismissed.calls).toEqual([]);
  });

  it("stops at the first refused file and shows the host's reason", async () => {
    const files = fakeFiles([picked("a.mxl", "PK"), picked("b.musicxml", "<b/>")]);
    const refusal = { ok: false, error: { error: "Compressed MusicXML (.mxl) cannot be imported yet.", code: "UNSUPPORTED_FORMAT", recoverable: false } };
    const { studio, calls } = host(() => json(refusal), files.files);
    expect(await studio.importFiles({ accept: ["score"], multiple: true })).toEqual(refusal);
    expect(calls).toHaveLength(1);
    const tooLarge = host(() => json({ error: "The file is larger than 16 MiB.", code: "FILE_TOO_LARGE", recoverable: false }, 413), fakeFiles([picked("a.musicxml", "<a/>")]).files);
    expect(await tooLarge.studio.importFiles({ accept: ["score"] })).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE", error: "The file is larger than 16 MiB." } });
  });

  it("refuses an answer whose references are not opaque references", async () => {
    const files = fakeFiles([picked("a.musicxml", "<a/>")]);
    const { studio } = host(() => json({ ok: true, references: [{ id: "/home/singer/a.musicxml" }] }), files.files);
    expect(await studio.importFiles({ accept: ["score"] })).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
  });
});

describe("HttpStudioHost invoke over the WebSocket", () => {
  it("opens the live socket with the token as a subprotocol, never in the URL", async () => {
    const { studio } = host();
    const pending = studio.invoke({ server: "render-mcp", tool: "health_check" });
    const socket = await nextSocket();
    expect(socket.url).toBe(`ws://127.0.0.1:4180${STUDIO_WIRE.paths.live}`);
    expect(socket.url).not.toContain(TOKEN);
    expect(socket.protocols).toEqual([STUDIO_WIRE.protocol, `${STUDIO_WIRE.tokenProtocolPrefix}${TOKEN}`]);
    socket.open();
    await settle();
    const [message] = socket.sent as Array<{ type: string; id: string; call: unknown }>;
    expect(message).toMatchObject({ type: "invoke", call: { server: "render-mcp", tool: "health_check" } });
    const outcome: InvokeOutcome = { ok: true, state: "succeeded", data: { status: "ready" }, references: [] };
    socket.reply({ type: "outcome", id: message!.id, outcome });
    expect(await pending).toEqual(outcome);
  });

  it("forwards progress and keeps concurrent calls apart on one socket", async () => {
    const { studio } = host();
    const events: ProgressEvent[] = [];
    const first = studio.invoke({ server: "omr-mcp", tool: "health_check" }, { onProgress: (event) => events.push(event) });
    const second = studio.invoke({ server: "render-mcp", tool: "health_check" });
    const socket = await nextSocket();
    socket.open();
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
    const [a, b] = socket.sent as Array<{ id: string }>;
    expect(a!.id).not.toBe(b!.id);
    socket.reply({ type: "progress", id: a!.id, event: { state: "running", progress: 1, total: 2 } });
    socket.reply({ type: "outcome", id: b!.id, outcome: { ok: true, state: "succeeded", data: { n: 2 }, references: [] } });
    socket.reply({ type: "outcome", id: a!.id, outcome: { ok: true, state: "succeeded", data: { n: 1 }, references: [] } });
    expect(await first).toMatchObject({ data: { n: 1 } });
    expect(await second).toMatchObject({ data: { n: 2 } });
    expect(events).toEqual([{ state: "running", progress: 1, total: 2 }]);
  });

  it("sends cancel on abort and settles as canceled", async () => {
    const { studio } = host();
    const controller = new AbortController();
    const pending = studio.invoke({ server: "render-mcp", tool: "health_check" }, { signal: controller.signal });
    const socket = await nextSocket();
    socket.open();
    await settle();
    const [message] = socket.sent as Array<{ id: string }>;
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, state: "canceled", error: { code: "CANCELED" } });
    expect(socket.sent.at(-1)).toEqual({ type: "cancel", id: message!.id });
  });

  it("settles pending calls when the socket drops and reconnects for the next call", async () => {
    const { studio } = host();
    const pending = studio.invoke({ server: "render-mcp", tool: "health_check" });
    const socket = await nextSocket();
    socket.open();
    await settle();
    socket.drop();
    expect(await pending).toMatchObject({ ok: false, state: "failed", error: { code: "SERVER_UNAVAILABLE" } });

    const next = studio.invoke({ server: "render-mcp", tool: "health_check" });
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    const fresh = FakeSocket.instances[1]!;
    fresh.drop();
    expect(await next).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
  });

  it("settles a call when the socket reports an error before opening and no close follows", async () => {
    const { studio } = host(() => json({}));
    const call = studio.invoke({ server: "render-mcp", tool: "health_check" });
    const socket = FakeSocket.instances.at(-1)!;
    let closed = false;
    let errors = 0;
    socket.close = () => {
      closed = true;
      // Some runtimes report the error again while closing a socket that never opened.
      errors += 1;
      if (errors < 50) socket.onerror?.({});
    };
    socket.onerror?.({});
    expect(errors).toBe(1);
    expect(await call).toMatchObject({ ok: false, state: "failed", error: { code: "SERVER_UNAVAILABLE" } });
    expect(closed).toBe(true);
  });

  it("settles a malformed outcome as an unknown error", async () => {
    const { studio } = host();
    const pending = studio.invoke({ server: "render-mcp", tool: "health_check" });
    const socket = await nextSocket();
    socket.open();
    await settle();
    const [message] = socket.sent as Array<{ id: string }>;
    socket.onmessage?.({ data: "not json" });
    socket.reply({ type: "outcome", id: message!.id, outcome: { ok: "maybe" } });
    expect(await pending).toMatchObject({ ok: false, state: "failed", error: { code: "UNKNOWN_ERROR" } });
  });
});

describe("takeSessionToken", () => {
  it("reads the token from the host's meta element and removes the element", () => {
    let removed = false;
    const element = { content: TOKEN, remove: () => (removed = true) };
    const doc = { querySelector: (selector: string) => (selector === `meta[name="${STUDIO_WIRE.sessionMeta}"]` ? element : null) };
    expect(takeSessionToken(doc)).toBe(TOKEN);
    expect(removed).toBe(true);
    expect(takeSessionToken({ querySelector: () => null })).toBeUndefined();
    expect(takeSessionToken({ querySelector: () => ({ content: "", remove: () => {} }) })).toBeUndefined();
  });
});
