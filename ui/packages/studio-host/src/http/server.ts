// The loopback listener around a StudioHost: serves the Studio page, the HTTP API and the live
// WebSocket. Every request passes the same checks in this order: the Host header names this host
// (DNS rebinding), the Origin is absent or this host's own, and, for the API and the live socket,
// the session token matches. Nothing here knows how servers are started: the host core is passed
// in, so it stays usable without HTTP.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";
import { STUDIO_WIRE } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import { studioError, type StudioErrorCode, type StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { publicMessage } from "../publicMessage.ts";
import { allowedHost } from "./hostHeader.ts";
import { serveLiveChannel } from "./liveChannel.ts";
import { loopbackAddress } from "./loopback.ts";
import { allowedOrigin } from "./originHeader.ts";
import { inlineScriptHashes, withSessionToken } from "./pageDocument.ts";
import { BodyError, readJsonBody } from "./requestBody.ts";
import { apiHeaders, pageHeaders } from "./responseHeaders.ts";
import { apiRoutes } from "./routes.ts";
import { createSessionToken, tokenMatches } from "./sessionToken.ts";
import { acceptWebSocket, headerList, type WebSocketPeer } from "./webSocket.ts";

/** The largest API request body: a 64 KiB argument object with room for the JSON around it. */
export const DEFAULT_MAX_BODY_BYTES = 256 * 1024;
export const DEFAULT_MAX_LIVE_MESSAGE_BYTES = 256 * 1024;
export const DEFAULT_MAX_LIVE_SOCKETS = 8;
export const DEFAULT_MAX_PENDING_PER_SOCKET = 32;

export interface StudioServerOptions {
  host: StudioHost;
  /** The built Studio page (dist/rehearsal-studio.html). */
  page: string;
  /** 127.0.0.1 (default) or ::1; anything else is refused. */
  address?: string;
  /** 0 (default) picks a free port. */
  port?: number;
  maxBodyBytes?: number;
  maxLiveMessageBytes?: number;
  maxLiveSockets?: number;
  maxPendingPerSocket?: number;
  /** Receives one line per refused request: method, route and reason, never a token or a body. */
  log?: (line: string) => void;
}

export interface StudioServer {
  readonly address: string;
  readonly port: number;
  /** The address to open in a browser; it holds no token. */
  readonly url: string;
  /** This run's session token, for the served page and for tests; never print it. */
  readonly token: string;
  close(): Promise<void>;
}

const KNOWN_ROUTES: ReadonlySet<string> = new Set(["/", ...Object.values(STUDIO_WIRE.paths)]);

/** The route for the log: a known path or "(other path)", so no request text reaches the log. */
function routeName(url: string | undefined): string {
  const path = pathOf(url);
  return KNOWN_ROUTES.has(path) ? path : "(other path)";
}

function pathOf(url: string | undefined): string {
  const raw = url ?? "/";
  const end = raw.search(/[?#]/);
  return end < 0 ? raw : raw.slice(0, end);
}

const STATUS_CODE: Readonly<Record<number, StudioErrorCode>> = {
  400: "INVALID_INPUT",
  401: "SERVER_UNAVAILABLE",
  403: "SERVER_UNAVAILABLE",
  404: "SERVER_UNAVAILABLE",
  405: "SERVER_UNAVAILABLE",
  413: "FILE_TOO_LARGE",
  415: "INVALID_INPUT",
  426: "SERVER_UNAVAILABLE",
  500: "UNKNOWN_ERROR",
};

function reply(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, { ...apiHeaders(), "content-length": Buffer.byteLength(text) });
  response.end(text);
}

function refusal(status: number, message: string): unknown {
  return studioError(STATUS_CODE[status] ?? "UNKNOWN_ERROR", publicMessage(message));
}

function refuseUpgrade(socket: Duplex, status: number, reason: string): void {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export async function startStudioServer(options: StudioServerOptions): Promise<StudioServer> {
  const address = loopbackAddress(options.address);
  const token = createSessionToken();
  const page = withSessionToken(options.page, token);
  const scriptHashes = inlineScriptHashes(options.page);
  const routes = apiRoutes(options.host);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxLiveSockets = options.maxLiveSockets ?? DEFAULT_MAX_LIVE_SOCKETS;
  const log = options.log ?? (() => {});
  const peers = new Set<WebSocketPeer>();
  const upgraded = new Set<Duplex>();
  let port = 0;

  const refuse = (request: IncomingMessage, response: ServerResponse, status: number, message: string) => {
    log(`refused ${request.method ?? "?"} ${routeName(request.url)}: ${status} ${message}`);
    reply(response, status, refusal(status, message));
  };

  /** Host and Origin; the checked host (`name:port`) or undefined after refusing. */
  const checkAddressing = (request: IncomingMessage): { host: string } | { status: number; message: string } => {
    const host = allowedHost(request.headers.host, port);
    if (host === undefined) return { status: 403, message: "This request is not addressed to the Studio host." };
    if (!allowedOrigin(request.headers.origin, host)) return { status: 403, message: "Requests from other web pages are refused." };
    return { host };
  };

  const server = createServer(async (request, response) => {
    const addressing = checkAddressing(request);
    if ("status" in addressing) return refuse(request, response, addressing.status, addressing.message);
    const path = pathOf(request.url);

    if (path === "/") {
      if (request.method !== "GET") return refuse(request, response, 405, "Use GET for the Studio page.");
      // The page holds the token: only a typed address or the page itself may load it, never
      // another site's link, frame or fetch.
      const site = request.headers["sec-fetch-site"];
      if (site !== undefined && site !== "none" && site !== "same-origin") {
        return refuse(request, response, 403, "Open the Studio from the address the host printed.");
      }
      response.writeHead(200, { ...pageHeaders({ scriptHashes, host: addressing.host }), "content-length": Buffer.byteLength(page) });
      response.end(page);
      return;
    }

    if (!path.startsWith("/api/")) return refuse(request, response, 404, "Not found.");
    if (request.method !== "POST") {
      const status = path === STUDIO_WIRE.paths.live && request.method === "GET" ? 426 : 405;
      return refuse(request, response, status, status === 426 ? "Use a WebSocket for this address." : "Use POST for the Studio API.");
    }
    const given = request.headers[STUDIO_WIRE.tokenHeader];
    if (!tokenMatches(token, typeof given === "string" ? given : undefined)) {
      return refuse(request, response, 401, "The Studio session token is missing or wrong.");
    }
    const handler = routes.get(path);
    if (handler === undefined) return refuse(request, response, 404, "Not found.");

    const controller = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) controller.abort();
    });
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(request, maxBodyBytes);
    } catch (error) {
      if (error instanceof BodyError) {
        refuse(request, response, error.status, error.message);
        // Stop reading what is left of an oversized body.
        if (error.status === 413) request.socket.destroySoon?.();
        return;
      }
      return refuse(request, response, 400, "The request could not be read.");
    }
    let result: unknown;
    try {
      result = await handler(body, controller.signal);
    } catch (error) {
      if (error instanceof BodyError) return refuse(request, response, error.status, error.message);
      // The host core settles with outcomes; a throw is a bug. Its text may hold paths or a
      // stack, so the page gets a fixed message.
      return refuse(request, response, 500, "The Studio host could not complete the request.");
    }
    if (!response.destroyed) reply(response, 200, result);
  });

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const deny = (status: number, reason: string, message: string) => {
      log(`refused upgrade ${routeName(request.url)}: ${status} ${message}`);
      refuseUpgrade(socket, status, reason);
    };
    const addressing = checkAddressing(request);
    if ("status" in addressing) return deny(addressing.status, "Forbidden", addressing.message);
    if (pathOf(request.url) !== STUDIO_WIRE.paths.live) return deny(404, "Not Found", "Not found.");
    const protocols = headerList(request.headers["sec-websocket-protocol"]);
    const offered = protocols.find((protocol) => protocol.startsWith(STUDIO_WIRE.tokenProtocolPrefix));
    const given = offered?.slice(STUDIO_WIRE.tokenProtocolPrefix.length);
    if (!protocols.includes(STUDIO_WIRE.protocol) || !tokenMatches(token, given)) {
      return deny(401, "Unauthorized", "The Studio session token is missing or wrong.");
    }
    if (peers.size >= maxLiveSockets) return deny(503, "Service Unavailable", "Too many live connections.");
    const peer = acceptWebSocket(request, socket, head, {
      protocol: STUDIO_WIRE.protocol,
      maxMessageBytes: options.maxLiveMessageBytes ?? DEFAULT_MAX_LIVE_MESSAGE_BYTES,
    });
    if (peer === undefined) return;
    peers.add(peer);
    upgraded.add(socket);
    peer.onClose(() => {
      peers.delete(peer);
      upgraded.delete(socket);
    });
    serveLiveChannel(peer, options.host, { maxPending: options.maxPendingPerSocket ?? DEFAULT_MAX_PENDING_PER_SOCKET });
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 60_000;
  server.maxHeadersCount = 64;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: address, port: options.port ?? 0, exclusive: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;
  const shown = address === "::1" ? "[::1]" : address;

  let closing: Promise<void> | undefined;
  return {
    address,
    port,
    url: `http://${shown}:${port}/`,
    token,
    close() {
      closing ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const peer of peers) peer.close(1001, "The Studio host is stopping.");
        for (const socket of upgraded) (socket as Socket).destroy();
        server.closeAllConnections();
      });
      return closing;
    },
  };
}
