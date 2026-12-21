import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { BodyError, readJsonBody, readUploadBody } from "./requestBody.ts";

function request(body: string | Buffer, headers: Record<string, string> = {}): IncomingMessage {
  const stream = Readable.from([Buffer.from(body)]) as unknown as IncomingMessage;
  stream.headers = { "content-type": "application/json", ...headers };
  return stream;
}

describe("readJsonBody", () => {
  it("reads a JSON object", async () => {
    await expect(readJsonBody(request('{"a":1}'), 100)).resolves.toEqual({ a: 1 });
  });

  it("treats an empty body as an empty object", async () => {
    await expect(readJsonBody(request(""), 100)).resolves.toEqual({});
  });

  it("refuses a body larger than the bound, by its declared length or by what arrives", async () => {
    const declared = await readJsonBody(request("{}", { "content-length": "101" }), 100).catch((e: unknown) => e);
    expect(declared).toBeInstanceOf(BodyError);
    expect(declared).toMatchObject({ status: 413, message: expect.stringMatching(/larger than/) });
    const streamed = await readJsonBody(request(`{"a":"${"x".repeat(200)}"}`), 100).catch((e: unknown) => e);
    expect(streamed).toMatchObject({ status: 413 });
  });

  it("refuses another content type, invalid JSON and a value that is not an object", async () => {
    await expect(readJsonBody(request("{}", { "content-type": "text/plain" }), 100)).rejects.toMatchObject({ status: 415 });
    await expect(readJsonBody(request("{"), 100)).rejects.toMatchObject({ status: 400 });
    await expect(readJsonBody(request("[1]"), 100)).rejects.toMatchObject({ status: 400 });
  });
});

describe("readUploadBody", () => {
  const upload = (body: Buffer, headers: Record<string, string> = {}) => request(body, { "content-type": "application/octet-stream", ...headers });

  it("reads the bytes of an octet-stream body", async () => {
    await expect(readUploadBody(upload(Buffer.from([0, 1, 2, 255])), 100)).resolves.toEqual(Buffer.from([0, 1, 2, 255]));
  });

  it("refuses a body larger than the bound, by its declared length or by what arrives, naming the bound", async () => {
    await expect(readUploadBody(upload(Buffer.alloc(10), { "content-length": "2048" }), 1024)).rejects.toMatchObject({
      status: 413,
      message: "The file is larger than 1 KiB.",
    });
    await expect(readUploadBody(upload(Buffer.alloc(2048)), 1024)).rejects.toMatchObject({ status: 413 });
    await expect(readUploadBody(upload(Buffer.alloc(10)), 16 * 1024 * 1024 - 1)).resolves.toHaveLength(10);
  });

  it("refuses another content type", async () => {
    await expect(readUploadBody(request("{}"), 100)).rejects.toMatchObject({ status: 415 });
    await expect(readUploadBody(request("x", { "content-type": "multipart/form-data; boundary=x" }), 100)).rejects.toMatchObject({ status: 415 });
  });
});
