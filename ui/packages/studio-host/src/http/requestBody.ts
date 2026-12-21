// Request bodies, bounded in size before and while they arrive: JSON objects for the API, raw
// bytes (application/octet-stream) for the upload.

import type { IncomingMessage } from "node:http";
import { sizeText } from "../sizeText.ts";

/** A body the host refuses; `status` is the HTTP status to answer with. */
export class BodyError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "BodyError";
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tooLarge(maxBytes: number): BodyError {
  return new BodyError(413, `The request is larger than ${Math.ceil(maxBytes / 1024)} KiB.`);
}

function contentType(request: IncomingMessage): string {
  return (request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
}

/** The body's bytes, refused with 413 past `maxBytes` (declared or arrived) and `tooLargeError`'s message. */
async function readBounded(request: IncomingMessage, maxBytes: number, tooLargeError: () => BodyError): Promise<Buffer> {
  const declared = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLargeError();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > maxBytes) throw tooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/** Reads the body as a JSON object of at most `maxBytes`; an empty body is `{}`. */
export async function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  if (contentType(request) !== "application/json") throw new BodyError(415, "The request must be JSON.");
  const text = (await readBounded(request, maxBytes, () => tooLarge(maxBytes))).toString("utf8");
  if (text.trim() === "") return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BodyError(400, "The request is not valid JSON.");
  }
  if (!isRecord(value)) throw new BodyError(400, "The request must be a JSON object.");
  return value;
}

/** Reads an uploaded file's bytes (application/octet-stream) of at most `maxBytes`. */
export async function readUploadBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  if (contentType(request) !== "application/octet-stream") throw new BodyError(415, "Upload the file as application/octet-stream.");
  return readBounded(request, maxBytes, () => new BodyError(413, `The file is larger than ${sizeText(maxBytes)}.`));
}
