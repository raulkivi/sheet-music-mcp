// A minimal RFC 6455 WebSocket server endpoint on Node's own modules, so the host needs no
// third-party runtime dependency. It carries text messages only, bounded in size; anything else
// (binary data, unmasked or reserved-bit frames, invalid UTF-8, oversized control frames) closes
// the connection with the matching status code. The caller checks Host, Origin and the token
// before it calls acceptWebSocket.

import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const CLOSE_TIMEOUT_MS = 1_000;

export const CLOSE = {
  normal: 1000,
  goingAway: 1001,
  protocolError: 1002,
  unsupportedData: 1003,
  invalidData: 1007,
  policy: 1008,
  tooBig: 1009,
} as const;

export interface WebSocketOptions {
  /** The subprotocol the server speaks; selected when the client offers it. */
  protocol: string;
  /** The largest text message accepted, after reassembling fragments. */
  maxMessageBytes: number;
}

export interface WebSocketPeer {
  readonly open: boolean;
  send(text: string): void;
  close(code?: number, reason?: string): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
}

export function acceptKey(key: string): string {
  return createHash("sha1").update(key + GUID).digest("base64");
}

/** The comma-separated values of a header, trimmed. */
export function headerList(value: string | string[] | undefined): string[] {
  const joined = Array.isArray(value) ? value.join(",") : (value ?? "");
  return joined
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

function refuse(socket: Duplex, status: number, reason: string): undefined {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  return undefined;
}

function frameHeader(opcode: number, length: number): Buffer {
  if (length < 126) return Buffer.from([0x80 | opcode, length]);
  if (length < 65_536) {
    const header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
    return header;
  }
  const header = Buffer.alloc(10);
  header[0] = 0x80 | opcode;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(length), 2);
  return header;
}

/**
 * Completes the handshake and returns the connection, or answers 400 and returns undefined when
 * the request is not a version 13 WebSocket handshake.
 */
export function acceptWebSocket(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options: WebSocketOptions,
): WebSocketPeer | undefined {
  const key = request.headers["sec-websocket-key"];
  const upgrade = headerList(request.headers.upgrade).map((value) => value.toLowerCase());
  const connection = headerList(request.headers.connection).map((value) => value.toLowerCase());
  if (
    request.method !== "GET" ||
    !upgrade.includes("websocket") ||
    !connection.includes("upgrade") ||
    request.headers["sec-websocket-version"] !== "13" ||
    typeof key !== "string" ||
    Buffer.from(key, "base64").length !== 16
  ) {
    return refuse(socket, 400, "Bad Request");
  }
  const offered = headerList(request.headers["sec-websocket-protocol"]).includes(options.protocol);
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${acceptKey(key)}`,
      ...(offered ? [`Sec-WebSocket-Protocol: ${options.protocol}`] : []),
      "",
      "",
    ].join("\r\n"),
  );
  return new Peer(socket, head, options.maxMessageBytes);
}

class Peer implements WebSocketPeer {
  readonly #socket: Duplex;
  readonly #maxBytes: number;
  readonly #messageListeners: Array<(text: string) => void> = [];
  readonly #closeListeners: Array<() => void> = [];
  readonly #decoder = new TextDecoder("utf-8", { fatal: true });
  #buffer: Buffer = Buffer.alloc(0);
  #fragments: Buffer[] = [];
  #fragmentBytes = 0;
  #fragmented = false;
  #closing = false;
  #ended = false;

  constructor(socket: Duplex, head: Buffer, maxBytes: number) {
    this.#socket = socket;
    this.#maxBytes = maxBytes;
    socket.on("data", (chunk: Buffer) => this.#receive(chunk));
    socket.on("close", () => this.#finish());
    socket.on("error", () => socket.destroy());
    if (head.length > 0) this.#receive(head);
  }

  get open(): boolean {
    return !this.#closing && !this.#ended;
  }

  onMessage(listener: (text: string) => void): void {
    this.#messageListeners.push(listener);
  }

  onClose(listener: () => void): void {
    if (this.#ended) listener();
    else this.#closeListeners.push(listener);
  }

  send(text: string): void {
    if (!this.open) return;
    const payload = Buffer.from(text, "utf8");
    this.#socket.write(Buffer.concat([frameHeader(0x1, payload.length), payload]));
  }

  close(code: number = CLOSE.normal, reason = ""): void {
    if (this.#closing || this.#ended) return;
    this.#closing = true;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason.slice(0, 120)));
    payload.writeUInt16BE(code, 0);
    payload.write(reason.slice(0, 120), 2, "utf8");
    this.#socket.write(Buffer.concat([frameHeader(0x8, payload.length), payload]));
    this.#socket.end();
    setTimeout(() => this.#socket.destroy(), CLOSE_TIMEOUT_MS).unref();
  }

  #finish(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#buffer = Buffer.alloc(0);
    this.#fragments = [];
    for (const listener of this.#closeListeners.splice(0)) listener();
  }

  #receive(chunk: Buffer): void {
    if (this.#closing || this.#ended) return;
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    while (!this.#closing && this.#parseFrame()) {
      // One frame handled per pass.
    }
  }

  /** Handles one complete frame from the buffer; false when more bytes are needed. */
  #parseFrame(): boolean {
    const bytes = this.#buffer;
    if (bytes.length < 2) return false;
    const fin = (bytes[0]! & 0x80) !== 0;
    const reserved = bytes[0]! & 0x70;
    const opcode = bytes[0]! & 0x0f;
    const masked = (bytes[1]! & 0x80) !== 0;
    let length = bytes[1]! & 0x7f;
    let offset = 2;
    if (reserved !== 0 || !masked) {
      this.close(CLOSE.protocolError, "Protocol error");
      return false;
    }
    if (length === 126) {
      if (bytes.length < 4) return false;
      length = bytes.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (bytes.length < 10) return false;
      const long = bytes.readBigUInt64BE(2);
      if (long > BigInt(this.#maxBytes)) {
        this.close(CLOSE.tooBig, "Message too big");
        return false;
      }
      length = Number(long);
      offset = 10;
    }
    const control = opcode >= 0x8;
    if (control && (length > 125 || !fin)) {
      this.close(CLOSE.protocolError, "Protocol error");
      return false;
    }
    if (!control && length > this.#maxBytes) {
      this.close(CLOSE.tooBig, "Message too big");
      return false;
    }
    if (bytes.length < offset + 4 + length) return false;
    const mask = bytes.subarray(offset, offset + 4);
    const payload = Buffer.from(bytes.subarray(offset + 4, offset + 4 + length));
    for (let index = 0; index < payload.length; index += 1) payload[index]! ^= mask[index % 4]!;
    this.#buffer = bytes.subarray(offset + 4 + length);
    this.#frame(opcode, fin, payload);
    return true;
  }

  #frame(opcode: number, fin: boolean, payload: Buffer): void {
    switch (opcode) {
      case 0x0:
        if (!this.#fragmented) return this.close(CLOSE.protocolError, "Protocol error");
        return this.#data(fin, payload);
      case 0x1:
        if (this.#fragmented) return this.close(CLOSE.protocolError, "Protocol error");
        return this.#data(fin, payload);
      case 0x2:
        return this.close(CLOSE.unsupportedData, "Text messages only");
      case 0x8:
        this.close(payload.length >= 2 ? payload.readUInt16BE(0) : CLOSE.normal);
        return;
      case 0x9:
        if (this.open) this.#socket.write(Buffer.concat([frameHeader(0xa, payload.length), payload]));
        return;
      case 0xa:
        return;
      default:
        return this.close(CLOSE.protocolError, "Protocol error");
    }
  }

  #data(fin: boolean, payload: Buffer): void {
    this.#fragmentBytes += payload.length;
    if (this.#fragmentBytes > this.#maxBytes) return this.close(CLOSE.tooBig, "Message too big");
    this.#fragments.push(payload);
    this.#fragmented = !fin;
    if (!fin) return;
    const message = Buffer.concat(this.#fragments);
    this.#fragments = [];
    this.#fragmentBytes = 0;
    let text: string;
    try {
      text = this.#decoder.decode(message);
    } catch {
      return this.close(CLOSE.invalidData, "Invalid UTF-8");
    }
    for (const listener of this.#messageListeners) listener(text);
  }
}
