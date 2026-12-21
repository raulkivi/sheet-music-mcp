import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { BodyError, readJsonBody } from "./requestBody.ts";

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
