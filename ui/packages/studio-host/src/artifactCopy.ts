// Copies a server artifact into the host. Server artifact ids expire (an hour by default), so the
// host reads a product through its chunk tool as soon as the producing call returns, 1 MiB at a
// time, and keeps the bytes in its reference store. The page never sees the server's id.

import { studioError, type StudioError } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { ToolCallResult } from "./connection.ts";
import { resultData, resultError } from "./toolResults.ts";

/** The servers' largest chunk (MAX_CHUNK_BYTES in sheet_music_mcp_core.artifacts). */
export const CHUNK_BYTES = 1024 * 1024;
/** The largest artifact the host copies: a long practice track or a large PDF. */
export const DEFAULT_MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export interface CopyRequest {
  /** One call of the chunk tool with these arguments (it runs through the call limiter). */
  readChunk: (args: Record<string, unknown>) => Promise<ToolCallResult>;
  /** The chunk tool's input that names the artifact (`pdf_id`, `audio_id`). */
  idKey: string;
  artifactId: string;
  /** The size the producing tool reported, when it did. */
  declaredBytes?: number;
  maxBytes: number;
}

export type CopyOutcome = { ok: true; bytes: Buffer } | { ok: false; error: StudioError };

function tooLarge(maxBytes: number): CopyOutcome {
  return { ok: false, error: studioError("FILE_TOO_LARGE", `The result is larger than ${Math.floor(maxBytes / (1024 * 1024))} MiB.`) };
}

const BROKEN: CopyOutcome = { ok: false, error: studioError("PROCESSING_FAILED", "The server sent a result the Studio host could not read.") };

/** Reads the whole artifact; throws only what `readChunk` throws (a refused or aborted call). */
export async function copyArtifact(request: CopyRequest): Promise<CopyOutcome> {
  const { maxBytes } = request;
  if (request.declaredBytes !== undefined && request.declaredBytes > maxBytes) return tooLarge(maxBytes);
  const chunks: Buffer[] = [];
  let offset = 0;
  // Each round ends the copy or moves forward by at least one byte, and never past maxBytes.
  for (;;) {
    const result = await request.readChunk({ [request.idKey]: request.artifactId, offset, length: CHUNK_BYTES });
    const data = resultData(result);
    const error = resultError(result, data);
    if (error !== undefined) return { ok: false, error };
    if (
      data === undefined ||
      data.offset !== offset ||
      typeof data.data_b64 !== "string" ||
      !BASE64.test(data.data_b64) ||
      typeof data.byte_length !== "number" ||
      typeof data.eof !== "boolean"
    ) {
      return BROKEN;
    }
    if (data.byte_length > maxBytes) return tooLarge(maxBytes);
    const bytes = Buffer.from(data.data_b64, "base64");
    if (data.length !== bytes.length) return BROKEN;
    offset += bytes.length;
    if (offset > maxBytes) return tooLarge(maxBytes);
    chunks.push(bytes);
    if (data.eof) return offset === data.byte_length ? { ok: true, bytes: Buffer.concat(chunks) } : BROKEN;
    if (bytes.length === 0) return BROKEN;
  }
}
