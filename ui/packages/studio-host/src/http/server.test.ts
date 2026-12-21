// The loopback listener end to end over real sockets, with a stub StudioHost behind it.

import { createHash } from "node:crypto";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { STUDIO_WIRE } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import type {
  CapabilitySnapshot,
  InvokeOptions,
  InvokeOutcome,
  StudioHost,
  ToolCall,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { UploadedFile } from "../uploads.ts";
import { startStudioServer, type StudioServer, type StudioServerOptions } from "./server.ts";

const SCRIPT = 'console.log("studio")';
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><script type="module">${SCRIPT}</script></head><body></body></html>`;
const SNAPSHOT: CapabilitySnapshot = {
  servers: Object.fromEntries(
    SERVER_IDS.map((server) => [server, { server, availability: "reachable", tools: ["health_check"] }]),
  ) as unknown as CapabilitySnapshot["servers"],
  assistant: "not_configured",
  observedAt: "2026-12-21T10:00:00.000Z",
};
const unavailable = { ok: false, error: { error: "Not yet.", code: "SERVER_UNAVAILABLE", recoverable: true } };

/** Records calls; invoke reports progress, then waits for `release` or an abort. */
class StubHost implements StudioHost {
  readonly calls: Array<{ method: string; argument?: unknown }> = [];
  invokeSignal: AbortSignal | undefined;
  release: ((outcome: InvokeOutcome) => void) | undefined;
  failRead = false;

  async discover(): Promise<CapabilitySnapshot> {
    this.calls.push({ method: "discover" });
    return SNAPSHOT;
  }

  invoke(call: ToolCall, options?: InvokeOptions): Promise<InvokeOutcome> {
    this.calls.push({ method: "invoke", argument: call });
    this.invokeSignal = options?.signal;
    options?.onProgress?.({ state: "running", progress: 1, total: 2 });
    return new Promise((resolve) => {
      this.release = resolve;
      options?.signal?.addEventListener("abort", () =>
        resolve({ ok: false, state: "canceled", error: { error: "Canceled.", code: "CANCELED", recoverable: true } }),
      );
    });
  }

  async read(reference: unknown) {
    this.calls.push({ method: "read", argument: reference });
    if (this.failRead) throw new Error("Cannot open /home/singer/secret/score.musicxml\n    at read (/srv/host.ts:1:1)");
    return unavailable as never;
  }

  async deliver(request: unknown) {
    this.calls.push({ method: "deliver", argument: request });
    return unavailable as never;
  }

  async importFiles(request: unknown) {
    this.calls.push({ method: "importFiles", argument: request });
    return unavailable as never;
  }

  async importUpload(file: UploadedFile) {
    this.calls.push({ method: "importUpload", argument: { kind: file.kind, name: file.name, bytes: Buffer.from(file.bytes).toString("hex") } });
    return { ok: true as const, references: [] };
  }

  async listLibrary() {
    this.calls.push({ method: "listLibrary" });
    return { ok: true as const, available: true as const, items: [], usedBytes: 0, capBytes: 1024, full: false };
  }

  async deleteFromLibrary(request: unknown) {
    this.calls.push({ method: "deleteFromLibrary", argument: request });
    return { ok: true as const, removed: [] };
  }

  async ask(request: unknown) {
    this.calls.push({ method: "ask", argument: request });
    return { ok: false, error: { error: "No assistant.", code: "ASSISTANT_UNAVAILABLE", recoverable: true } } as never;
  }
}

const running: StudioServer[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.close()));
});

async function start(options: Partial<StudioServerOptions> = {}): Promise<{ server: StudioServer; host: StubHost; log: string[] }> {
  const host = new StubHost();
  const log: string[] = [];
  const server = await startStudioServer({ host, page: PAGE, log: (line) => log.push(line), ...options });
  running.push(server);
  return { server, host, log };
}

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function send(server: StudioServer, options: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer }): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server.port,
        method: options.method ?? "GET",
        path: options.path ?? "/",
        headers: { host: `127.0.0.1:${server.port}`, ...options.headers },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

function upload(server: StudioServer, bytes: Buffer, headers: Record<string, string> = {}): Promise<Answer> {
  return send(server, {
    method: "POST",
    path: STUDIO_WIRE.paths.importFiles,
    headers: {
      "content-type": "application/octet-stream",
      [STUDIO_WIRE.tokenHeader]: server.token,
      [STUDIO_WIRE.fileKindHeader]: "score",
      [STUDIO_WIRE.fileNameHeader]: encodeURIComponent("Ave verum.musicxml"),
      ...headers,
    },
    body: bytes,
  });
}

function api(server: StudioServer, path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Answer> {
  return send(server, {
    method: "POST",
    path,
    headers: { "content-type": "application/json", [STUDIO_WIRE.tokenHeader]: server.token, ...headers },
    body: JSON.stringify(body),
  });
}

/** A WebSocket upgrade request: the status code of the answer (101 when accepted). */
function upgrade(server: StudioServer, headers: Record<string, string> = {}, path: string = STUDIO_WIRE.paths.live): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1",
      port: server.port,
      path,
      headers: {
        host: `127.0.0.1:${server.port}`,
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        "sec-websocket-protocol": `${STUDIO_WIRE.protocol}, ${STUDIO_WIRE.tokenProtocolPrefix}${server.token}`,
        ...headers,
      },
    });
    req.on("upgrade", (_response, socket) => {
      socket.destroy();
      resolve(101);
    });
    req.on("response", (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

function live(server: StudioServer, protocols = [STUDIO_WIRE.protocol, `${STUDIO_WIRE.tokenProtocolPrefix}${server.token}`]) {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}${STUDIO_WIRE.paths.live}`, protocols);
  const messages: unknown[] = [];
  socket.onmessage = (event) => messages.push(JSON.parse(String(event.data)));
  const opened = new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("socket error"));
  });
  const closed = new Promise<number>((resolve) => (socket.onclose = (event) => resolve(event.code)));
  return { socket, messages, opened, closed };
}

async function until(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("startStudioServer: loopback only (security 1)", () => {
  it("listens on 127.0.0.1 by default", async () => {
    const { server } = await start();
    expect(server.address).toBe("127.0.0.1");
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/`);
  });

  it("refuses to listen on any address that is not loopback", async () => {
    const host = new StubHost();
    for (const address of ["0.0.0.0", "::", "192.168.1.10", "localhost"]) {
      await expect(startStudioServer({ host, page: PAGE, address }), address).rejects.toThrow(/loopback/);
    }
  });
});

describe("the served page (security 3 and 10)", () => {
  it("carries the session token in the document, with a strict CSP and no caching", async () => {
    const { server } = await start();
    const answer = await send(server, { path: "/?mode=coach" });
    expect(answer.status).toBe(200);
    expect(answer.body).toContain(`<meta name="${STUDIO_WIRE.sessionMeta}" content="${server.token}">`);
    expect(server.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const hash = createHash("sha256").update(SCRIPT).digest("base64");
    expect(answer.headers["content-security-policy"]).toContain(`script-src 'sha256-${hash}' 'wasm-unsafe-eval' blob:`);
    expect(answer.headers["content-security-policy"]).toContain(`connect-src 'self' ws://127.0.0.1:${server.port}`);
    expect(answer.headers["x-content-type-options"]).toBe("nosniff");
    expect(answer.headers["cache-control"]).toBe("no-store");
    expect(answer.headers["referrer-policy"]).toBe("no-referrer");
    expect(answer.headers["permissions-policy"]).toContain("microphone=(self)");
    expect(Object.keys(answer.headers).filter((name) => name.startsWith("access-control-"))).toEqual([]);
  });

  it("refuses the page to another site's fetch, frame or navigation (fetch metadata)", async () => {
    const { server } = await start();
    for (const site of ["cross-site", "same-site"]) {
      const answer = await send(server, { headers: { "sec-fetch-site": site } });
      expect(answer.status, site).toBe(403);
      expect(answer.body).not.toContain(server.token);
    }
    expect((await send(server, { headers: { "sec-fetch-site": "none" } })).status).toBe(200);
    expect((await send(server, { headers: { "sec-fetch-site": "same-origin" } })).status).toBe(200);
  });
});

describe("Host and Origin checks (security 2)", () => {
  it("refuses a request whose Host is not a loopback name with the bound port", async () => {
    const { server } = await start();
    for (const host of ["evil.example", `evil.example:${server.port}`, `127.0.0.1:${server.port + 1}`, "127.0.0.1"]) {
      const page = await send(server, { headers: { host } });
      expect(page.status, host).toBe(403);
      expect(JSON.parse(page.body), host).toMatchObject({ code: "UNAUTHORIZED" });
      expect(page.body).not.toContain(server.token);
      expect((await api(server, STUDIO_WIRE.paths.discover, {}, { host })).status, host).toBe(403);
      expect(await upgrade(server, { host }), host).toBe(403);
    }
    expect((await send(server, { headers: { host: `localhost:${server.port}` } })).status).toBe(200);
  });

  it("refuses a foreign Origin on the page, the API and the WebSocket upgrade", async () => {
    const { server, host } = await start();
    for (const origin of ["https://evil.example", "null", `http://localhost:${server.port}`, `http://127.0.0.1:${server.port + 1}`]) {
      expect((await send(server, { headers: { origin } })).status, origin).toBe(403);
      expect((await api(server, STUDIO_WIRE.paths.discover, {}, { origin })).status, origin).toBe(403);
      expect(await upgrade(server, { origin }), origin).toBe(403);
    }
    expect(host.calls).toEqual([]);
    const own = `http://127.0.0.1:${server.port}`;
    expect((await api(server, STUDIO_WIRE.paths.discover, {}, { origin: own })).status).toBe(200);
    expect(await upgrade(server, { origin: own })).toBe(101);
  });

  it("answers no CORS preflight and never sends an Access-Control header", async () => {
    const { server } = await start();
    const answer = await send(server, {
      method: "OPTIONS",
      path: STUDIO_WIRE.paths.discover,
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(answer.status).toBe(403);
    const own = await send(server, { method: "OPTIONS", path: STUDIO_WIRE.paths.discover });
    expect(own.status).toBe(405);
    for (const headers of [answer.headers, own.headers]) {
      expect(Object.keys(headers).filter((name) => name.startsWith("access-control-"))).toEqual([]);
    }
  });
});

describe("the session token (security 3)", () => {
  it("is required on every API request and on the WebSocket upgrade", async () => {
    const { server, host } = await start();
    const wrong = `${server.token.slice(0, -2)}xx`;
    for (const path of Object.values(STUDIO_WIRE.paths).filter((path) => path !== STUDIO_WIRE.paths.live)) {
      const missing = await api(server, path, {}, { [STUDIO_WIRE.tokenHeader]: "" });
      expect(missing.status, path).toBe(401);
      expect(JSON.parse(missing.body), path).toMatchObject({ code: "UNAUTHORIZED", recoverable: false });
      expect((await api(server, path, {}, { [STUDIO_WIRE.tokenHeader]: wrong })).status, path).toBe(401);
    }
    expect(await upgrade(server, { "sec-websocket-protocol": STUDIO_WIRE.protocol })).toBe(401);
    expect(await upgrade(server, { "sec-websocket-protocol": `${STUDIO_WIRE.protocol}, ${STUDIO_WIRE.tokenProtocolPrefix}${wrong}` })).toBe(401);
    expect(await upgrade(server, { "sec-websocket-protocol": `${STUDIO_WIRE.tokenProtocolPrefix}${server.token}` })).toBe(401);
    expect(host.calls).toEqual([]);
  });

  it("differs on every run and never appears in the log", async () => {
    const first = await start();
    const second = await start();
    expect(first.server.token).not.toBe(second.server.token);
    const { server, log } = first;
    await api(server, STUDIO_WIRE.paths.discover, {}, { [STUDIO_WIRE.tokenHeader]: "wrong-token-value" });
    await upgrade(server, { "sec-websocket-protocol": `${STUDIO_WIRE.protocol}, ${STUDIO_WIRE.tokenProtocolPrefix}also-wrong` });
    await send(server, { headers: { host: "evil.example" } });
    await send(server, { path: `/${server.token}` });
    await api(server, STUDIO_WIRE.paths.discover);
    expect(log.length).toBeGreaterThan(0);
    const text = log.join("\n");
    expect(text).not.toContain(server.token);
    expect(text).not.toContain("wrong-token-value");
    expect(text).not.toContain("also-wrong");
  });
});

describe("request bounds (security 4)", () => {
  it("refuses a body larger than the bound with a clear error", async () => {
    const { server, host } = await start({ maxBodyBytes: 1024 });
    const answer = await api(server, STUDIO_WIRE.paths.read, { reference: { id: "x".repeat(2048) } });
    expect(answer.status).toBe(413);
    expect(JSON.parse(answer.body)).toMatchObject({ code: "FILE_TOO_LARGE", error: "The request is larger than 1 KiB." });
    expect(host.calls).toEqual([]);
  });

  it("refuses a body that is not JSON", async () => {
    const { server } = await start();
    const answer = await send(server, {
      method: "POST",
      path: STUDIO_WIRE.paths.discover,
      headers: { "content-type": "text/plain", [STUDIO_WIRE.tokenHeader]: server.token },
      body: "{}",
    });
    expect(answer.status).toBe(415);
  });

  it("refuses a live message larger than the bound and live sockets beyond the limit", async () => {
    const { server } = await start({ maxLiveMessageBytes: 512, maxLiveSockets: 1 });
    const first = live(server);
    await first.opened;
    expect(await upgrade(server)).toBe(503);
    first.socket.send(JSON.stringify({ type: "invoke", id: "a", call: { server: "render-mcp", tool: "x".repeat(1000) } }));
    expect(await first.closed).toBe(1009);
  });
});

describe("the API routes", () => {
  it("maps each route to the host method with the request's body", async () => {
    const { server, host } = await start();
    expect(JSON.parse((await api(server, STUDIO_WIRE.paths.discover)).body)).toEqual(SNAPSHOT);
    const reference = { id: "score-1" };
    expect(JSON.parse((await api(server, STUDIO_WIRE.paths.read, { reference })).body)).toEqual(unavailable);
    await api(server, STUDIO_WIRE.paths.deliver, { request: { reference } });
    await api(server, STUDIO_WIRE.paths.ask, { request: { text: "hi" } });
    expect(host.calls).toEqual([
      { method: "discover" },
      { method: "read", argument: reference },
      { method: "deliver", argument: { reference } },
      { method: "ask", argument: { text: "hi" } },
    ]);
    expect((await api(server, STUDIO_WIRE.paths.read, {})).status).toBe(400);
    expect((await api(server, "/api/nothing")).status).toBe(404);
    expect((await send(server, { path: "/elsewhere" })).status).toBe(404);
  });

  it("lists and deletes library scores through the fixed routes, with the request as sent", async () => {
    const { server, host } = await start();
    const listing = JSON.parse((await api(server, STUDIO_WIRE.paths.library)).body);
    expect(listing).toEqual({ ok: true, available: true, items: [], usedBytes: 0, capBytes: 1024, full: false });
    const request = { reference: { id: "ref-1" }, wholeLineage: true };
    await api(server, STUDIO_WIRE.paths.libraryDelete, { request });
    expect(host.calls).toEqual([{ method: "listLibrary" }, { method: "deleteFromLibrary", argument: request }]);
    expect((await api(server, STUDIO_WIRE.paths.libraryDelete, {})).status).toBe(400);
    expect(JSON.stringify(listing)).not.toMatch(/folder|path|dir/i);
  });

  it("keeps a host failure's message, paths and stack out of the answer (security 7)", async () => {
    const { server, host } = await start();
    host.failRead = true;
    const answer = await api(server, STUDIO_WIRE.paths.read, { reference: { id: "x" } });
    expect(answer.status).toBe(500);
    expect(answer.body).not.toContain("/home");
    expect(answer.body).not.toContain("/srv");
    expect(answer.body).not.toMatch(/\bat read\b/);
    expect(JSON.parse(answer.body)).toMatchObject({ code: "UNKNOWN_ERROR" });
  });
});

describe("the upload (phase 3)", () => {
  it("hands the host the file's bytes with the kind and the decoded name, and answers its outcome", async () => {
    const { server, host } = await start();
    const answer = await upload(server, Buffer.from([0x3c, 0x00, 0xff]), { [STUDIO_WIRE.fileNameHeader]: encodeURIComponent("Kyrie \u00e9l\u00e9ison/../x.musicxml") });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ ok: true, references: [] });
    expect(host.calls).toEqual([{ method: "importUpload", argument: { kind: "score", name: "Kyrie \u00e9l\u00e9ison/../x.musicxml", bytes: "3c00ff" } }]);
    expect(answer.headers["x-content-type-options"]).toBe("nosniff");
    expect(answer.headers["cache-control"]).toBe("no-store");
  });

  it("refuses a file larger than the upload bound with its own message, before the host sees it", async () => {
    const { server, host } = await start({ maxUploadBytes: 1024 });
    const answer = await upload(server, Buffer.alloc(4096, 0x41));
    expect(answer.status).toBe(413);
    expect(JSON.parse(answer.body)).toMatchObject({ code: "FILE_TOO_LARGE", error: "The file is larger than 1 KiB." });
    expect(host.calls).toEqual([]);
  });

  it("refuses an upload without the token, from another origin, as JSON or without a kind or a readable name", async () => {
    const { server, host, log } = await start();
    expect((await upload(server, Buffer.from("x"), { [STUDIO_WIRE.tokenHeader]: "wrong" })).status).toBe(401);
    expect((await upload(server, Buffer.from("x"), { origin: "https://evil.example" })).status).toBe(403);
    expect((await upload(server, Buffer.from("{}"), { "content-type": "application/json" })).status).toBe(415);
    expect((await upload(server, Buffer.from("x"), { [STUDIO_WIRE.fileKindHeader]: "" })).status).toBe(400);
    expect((await upload(server, Buffer.from("x"), { [STUDIO_WIRE.fileNameHeader]: "%E0%A4%A" })).status).toBe(400);
    expect((await upload(server, Buffer.from("x"), { [STUDIO_WIRE.fileNameHeader]: "x".repeat(2000) })).status).toBe(400);
    expect(host.calls).toEqual([]);
    expect(log.join("\n")).not.toContain("Ave");
  });
});

describe("the live socket", () => {
  it("carries invoke with progress and the outcome", async () => {
    const { server, host } = await start();
    const { socket, messages, opened } = live(server);
    await opened;
    expect(socket.protocol).toBe(STUDIO_WIRE.protocol);
    const call = { server: "render-mcp", tool: "health_check" };
    socket.send(JSON.stringify({ type: "invoke", id: "c1", call }));
    await until(() => host.release !== undefined && messages.length > 0);
    expect(messages[0]).toEqual({ type: "progress", id: "c1", event: { state: "running", progress: 1, total: 2 } });
    const outcome: InvokeOutcome = { ok: true, state: "succeeded", data: { status: "ready" }, references: [] };
    host.release!(outcome);
    await until(() => messages.length > 1);
    expect(messages[1]).toEqual({ type: "outcome", id: "c1", outcome });
    expect(host.calls).toEqual([{ method: "invoke", argument: call }]);
    socket.close();
  });

  it("aborts the host call on cancel and when the socket closes", async () => {
    const { server, host } = await start();
    const first = live(server);
    await first.opened;
    first.socket.send(JSON.stringify({ type: "invoke", id: "c1", call: { server: "render-mcp", tool: "health_check" } }));
    await until(() => host.invokeSignal !== undefined);
    first.socket.send(JSON.stringify({ type: "cancel", id: "c1" }));
    await until(() => host.invokeSignal!.aborted);

    host.invokeSignal = undefined;
    first.socket.send(JSON.stringify({ type: "invoke", id: "c2", call: { server: "render-mcp", tool: "health_check" } }));
    await until(() => host.invokeSignal !== undefined);
    first.socket.close();
    await until(() => host.invokeSignal!.aborted);
  });

  it("gives each live socket its own scope for its calls, and closes the scope with the socket (phase 4)", async () => {
    const host = new StubHost();
    const scopes: Array<{ calls: ToolCall[]; closed: boolean }> = [];
    const scoped = Object.assign(host, {
      openLiveScope() {
        const scope = { calls: [] as ToolCall[], closed: false };
        scopes.push(scope);
        return {
          invoke: async (call: ToolCall): Promise<InvokeOutcome> => {
            scope.calls.push(call);
            return { ok: true, state: "succeeded", data: {}, references: [] };
          },
          close: async () => {
            scope.closed = true;
          },
        };
      },
    });
    const server = await startStudioServer({ host: scoped, page: PAGE });
    running.push(server);
    const first = live(server);
    const second = live(server);
    await Promise.all([first.opened, second.opened]);
    const call = { server: "pitch-mcp", tool: "list_sessions" };
    first.socket.send(JSON.stringify({ type: "invoke", id: "c1", call }));
    await until(() => first.messages.length > 0);
    expect(scopes.map((scope) => scope.calls)).toEqual([[call], []]);
    expect(host.calls).toEqual([]);
    first.socket.close();
    await until(() => scopes[0]!.closed);
    expect(scopes[1]!.closed).toBe(false);
    second.socket.close();
    await until(() => scopes[1]!.closed);
  });

  it("closes the socket on a malformed message", async () => {
    const { server } = await start();
    for (const message of ["not json", JSON.stringify({ type: "invoke", id: "bad id!", call: {} }), JSON.stringify({ type: "other" })]) {
      const { socket, opened, closed } = live(server);
      await opened;
      socket.send(message);
      expect(await closed, message).toBe(1008);
    }
  });
});

describe("close", () => {
  it("stops listening and ends open sockets", async () => {
    const { server } = await start();
    const { opened, closed } = live(server);
    await opened;
    await server.close();
    running.splice(running.indexOf(server), 1);
    await closed;
    await expect(send(server, {})).rejects.toThrow();
  });
});
