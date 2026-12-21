import { describe, expect, it } from "vitest";
import { SERVER_IDS } from "./serverInventory.ts";
import type { StudioReference } from "./references.ts";
import type { CapabilitySnapshot, InvokeOutcome, ProgressEvent } from "./StudioHost.ts";
import { HttpStudioHost, STUDIO_WIRE, takeSessionToken, type LiveSocket } from "./HttpStudioHost.ts";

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

function host(answer: Parameters<typeof fakeFetch>[0] = () => json({})) {
  FakeSocket.instances = [];
  const network = fakeFetch(answer);
  const studio = new HttpStudioHost({ origin: ORIGIN, token: TOKEN, fetch: network.fetch, WebSocket: FakeSocket });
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

  it("maps read, deliver, importFiles and ask to their paths and bodies", async () => {
    const outcomes: Record<string, unknown> = {
      [STUDIO_WIRE.paths.read]: { ok: true, reference: score, mediaType: "text/plain", content: { encoding: "text", text: "x" } },
      [STUDIO_WIRE.paths.deliver]: { ok: true, receipt: { referenceId: "score-1", name: "a.musicxml", mediaType: "x" } },
      [STUDIO_WIRE.paths.importFiles]: { ok: true, references: [score] },
      [STUDIO_WIRE.paths.ask]: { ok: true, reply: "hi", proposals: [] },
    };
    const { studio, calls } = host((url) => json(outcomes[new URL(url).pathname]));
    const request = { kind: "chat" as const, text: "Hi", sessionId: "s", contextVersion: "v", history: [], context: {} };
    expect(await studio.read(score)).toEqual(outcomes[STUDIO_WIRE.paths.read]);
    expect(await studio.deliver({ reference: score, name: "a" })).toEqual(outcomes[STUDIO_WIRE.paths.deliver]);
    expect(await studio.importFiles({ accept: ["score"] })).toEqual(outcomes[STUDIO_WIRE.paths.importFiles]);
    expect(await studio.ask(request)).toEqual(outcomes[STUDIO_WIRE.paths.ask]);
    expect(calls.map((call) => [new URL(call.url).pathname, JSON.parse(String(call.init.body))])).toEqual([
      [STUDIO_WIRE.paths.read, { reference: score }],
      [STUDIO_WIRE.paths.deliver, { request: { reference: score, name: "a" } }],
      [STUDIO_WIRE.paths.importFiles, { request: { accept: ["score"] } }],
      [STUDIO_WIRE.paths.ask, { request }],
    ]);
  });

  it("settles every transport failure as an outcome instead of throwing", async () => {
    const failures: Array<() => Response | Promise<Response>> = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => new Response("<html>", { status: 200 }),
      () => json({ unexpected: true }),
      () => new Response("", { status: 502 }),
    ];
    for (const failure of failures) {
      const { studio } = host(failure);
      expect(await studio.read(score)).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
      expect(await studio.deliver({ reference: score })).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
      expect(await studio.importFiles({ accept: ["score"] })).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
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
