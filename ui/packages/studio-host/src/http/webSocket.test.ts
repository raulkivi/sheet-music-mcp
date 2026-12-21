import { createServer, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { acceptKey, acceptWebSocket, type WebSocketPeer } from "./webSocket.ts";

const servers: Server[] = [];
const sockets: Array<{ destroy(): void }> = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

/** An echo server: every text message comes back upper-cased. */
async function echoServer(maxMessageBytes = 1024): Promise<{ port: number; peers: WebSocketPeer[] }> {
  const peers: WebSocketPeer[] = [];
  const server = createServer((_request, response) => response.writeHead(404).end());
  server.on("upgrade", (request, socket, head) => {
    sockets.push(socket);
    const peer = acceptWebSocket(request, socket, head, { protocol: "test.v1", maxMessageBytes });
    if (peer === undefined) return;
    peers.push(peer);
    peer.onMessage((text) => peer.send(text.toUpperCase()));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.on("connection", (socket) => socket.unref());
  return { port: (server.address() as AddressInfo).port, peers };
}

function frame(opcode: number, payload: Buffer, options: { mask?: boolean; fin?: boolean } = {}): Buffer {
  const mask = options.mask ?? true;
  const head = [((options.fin ?? true) ? 0x80 : 0) | opcode];
  if (payload.length < 126) head.push((mask ? 0x80 : 0) | payload.length);
  else head.push((mask ? 0x80 : 0) | 126, payload.length >> 8, payload.length & 0xff);
  const key = Buffer.from([1, 2, 3, 4]);
  const body = mask ? Buffer.from(payload.map((byte, index) => byte ^ key[index % 4]!)) : payload;
  return Buffer.concat([Buffer.from(head), mask ? key : Buffer.alloc(0), body]);
}

/** A raw client that has completed the handshake; collects everything the server sends. */
async function rawClient(port: number): Promise<{ socket: Socket; received: () => Buffer; ended: Promise<void> }> {
  const socket = connect(port, "127.0.0.1");
  let data = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => (data = Buffer.concat([data, chunk])));
  const ended = new Promise<void>((resolve) => socket.on("close", () => resolve()));
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  socket.write(
    [
      "GET / HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      "Sec-WebSocket-Protocol: test.v1",
      "",
      "",
    ].join("\r\n"),
  );
  while (!data.includes("\r\n\r\n")) await new Promise((resolve) => setTimeout(resolve, 5));
  const headerEnd = data.indexOf("\r\n\r\n") + 4;
  expect(data.subarray(0, headerEnd).toString()).toContain("101 Switching Protocols");
  data = data.subarray(headerEnd);
  return { socket, received: () => data, ended };
}

function closeCode(bytes: Buffer): number | undefined {
  const at = bytes.findIndex((byte, index) => byte === 0x88 && index + 3 < bytes.length);
  return at < 0 ? undefined : bytes.readUInt16BE(at + 2);
}

describe("acceptKey", () => {
  it("computes the RFC 6455 accept value", () => {
    expect(acceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  });
});

describe("acceptWebSocket", () => {
  it("talks to a standard WebSocket client and selects the offered protocol", async () => {
    const { port } = await echoServer();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/`, ["test.v1", "token.abc"]);
    const reply = await new Promise<string>((resolve, reject) => {
      socket.onopen = () => socket.send("hello");
      socket.onmessage = (event) => resolve(String(event.data));
      socket.onerror = () => reject(new Error("socket error"));
    });
    expect(reply).toBe("HELLO");
    expect(socket.protocol).toBe("test.v1");
    socket.close();
  });

  it("carries a message larger than 64 KiB in one frame", async () => {
    const { port } = await echoServer(200_000);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/`, ["test.v1"]);
    const text = "a".repeat(100_000);
    const reply = await new Promise<string>((resolve) => {
      socket.onopen = () => socket.send(text);
      socket.onmessage = (event) => resolve(String(event.data));
    });
    expect(reply).toBe(text.toUpperCase());
    socket.close();
  });

  it("closes with 1009 on a message larger than the bound", async () => {
    const { port } = await echoServer(100);
    const client = await rawClient(port);
    client.socket.write(frame(0x1, Buffer.alloc(200, 0x61)));
    await client.ended;
    expect(closeCode(client.received())).toBe(1009);
  });

  it("closes with 1009 when fragments add up to more than the bound", async () => {
    const { port } = await echoServer(100);
    const client = await rawClient(port);
    client.socket.write(frame(0x1, Buffer.alloc(80, 0x61), { fin: false }));
    client.socket.write(frame(0x0, Buffer.alloc(80, 0x61)));
    await client.ended;
    expect(closeCode(client.received())).toBe(1009);
  });

  it("closes with 1002 on an unmasked client frame", async () => {
    const { port } = await echoServer();
    const client = await rawClient(port);
    client.socket.write(frame(0x1, Buffer.from("hi"), { mask: false }));
    await client.ended;
    expect(closeCode(client.received())).toBe(1002);
  });

  it("closes with 1003 on a binary message and 1007 on invalid UTF-8", async () => {
    const { port } = await echoServer();
    const binary = await rawClient(port);
    binary.socket.write(frame(0x2, Buffer.from([1, 2, 3])));
    await binary.ended;
    expect(closeCode(binary.received())).toBe(1003);
    const invalid = await rawClient(port);
    invalid.socket.write(frame(0x1, Buffer.from([0xc3, 0x28])));
    await invalid.ended;
    expect(closeCode(invalid.received())).toBe(1007);
  });

  it("answers a ping with a pong and reassembles fragments", async () => {
    const { port } = await echoServer();
    const client = await rawClient(port);
    client.socket.write(frame(0x9, Buffer.from("p")));
    client.socket.write(frame(0x1, Buffer.from("ab"), { fin: false }));
    client.socket.write(frame(0x0, Buffer.from("cd")));
    while (client.received().length < 7) await new Promise((resolve) => setTimeout(resolve, 5));
    const bytes = client.received();
    expect([...bytes.subarray(0, 3)]).toEqual([0x8a, 1, 0x70]);
    expect([...bytes.subarray(3, 5)]).toEqual([0x81, 4]);
    expect(bytes.subarray(5, 9).toString()).toBe("ABCD");
    client.socket.destroy();
  });

  it("refuses an upgrade that is not a WebSocket version 13 handshake", async () => {
    const { port } = await echoServer();
    const socket = connect(port, "127.0.0.1");
    let text = "";
    socket.on("data", (chunk) => (text += chunk.toString()));
    const ended = new Promise((resolve) => socket.on("close", resolve));
    socket.write(
      ["GET / HTTP/1.1", `Host: 127.0.0.1:${port}`, "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Version: 8", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "", ""].join("\r\n"),
    );
    await ended;
    expect(text).toMatch(/^HTTP\/1.1 400/);
  });
});
