import { describe, expect, it } from "vitest";
import type { ToolCallResult } from "./connection.ts";
import { copyArtifact, CHUNK_BYTES } from "./artifactCopy.ts";

const BYTES = Buffer.from("%PDF-1.7 a small document for the copy test");

/** A chunk tool over `bytes`, recording what it was asked. */
function chunkTool(bytes: Buffer, chunk = 10): { read: (args: Record<string, unknown>) => Promise<ToolCallResult>; asked: Array<Record<string, unknown>> } {
  const asked: Array<Record<string, unknown>> = [];
  return {
    asked,
    read: async (args) => {
      asked.push(args);
      const offset = args.offset as number;
      const slice = bytes.subarray(offset, offset + Math.min(chunk, args.length as number));
      return {
        structuredContent: {
          artifact_id: args.pdf_id,
          offset,
          length: slice.length,
          byte_length: bytes.length,
          eof: offset + slice.length >= bytes.length,
          data_b64: slice.toString("base64"),
        },
      };
    },
  };
}

const answer = (data: Record<string, unknown>): ToolCallResult => ({ structuredContent: data });

describe("copyArtifact", () => {
  it("reads every chunk from the start until the end and joins them", async () => {
    const tool = chunkTool(BYTES);
    const copied = await copyArtifact({ readChunk: tool.read, idKey: "pdf_id", artifactId: "abc", maxBytes: 1024 });
    expect(copied).toEqual({ ok: true, bytes: BYTES });
    expect(tool.asked.map((args) => args.offset)).toEqual([0, 10, 20, 30, 40]);
    expect(tool.asked[0]).toEqual({ pdf_id: "abc", offset: 0, length: CHUNK_BYTES });
    expect(CHUNK_BYTES).toBe(1024 * 1024);
  });

  it("refuses an artifact larger than the bound, declared or read, with FILE_TOO_LARGE", async () => {
    const declared = await copyArtifact({ readChunk: chunkTool(BYTES).read, idKey: "pdf_id", artifactId: "abc", declaredBytes: 2048, maxBytes: 1024 });
    expect(declared).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE" } });
    const tool = chunkTool(BYTES);
    const read = await copyArtifact({ readChunk: tool.read, idKey: "pdf_id", artifactId: "abc", maxBytes: 16 });
    expect(read).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE" } });
    expect(tool.asked.length).toBeLessThanOrEqual(2);
  });

  it("passes on a chunk tool's error, without paths", async () => {
    const copied = await copyArtifact({
      readChunk: async () => ({ isError: true, structuredContent: { error: "Unknown artifact in /tmp/out/x.pdf", error_code: "INVALID_PARAMETER" } }),
      idKey: "pdf_id",
      artifactId: "abc",
      maxBytes: 1024,
    });
    expect(copied).toEqual({ ok: false, error: { code: "INVALID_PARAMETER", error: "Unknown artifact in <path>", recoverable: false } });
  });

  it("refuses chunks that do not fit together", async () => {
    const answers: ToolCallResult[] = [
      answer({ offset: 5, length: 2, byte_length: 4, eof: true, data_b64: "AAA=" }),
      answer({ offset: 0, length: 3, byte_length: 4, eof: true, data_b64: "not base64!" }),
      answer({ offset: 0, length: 0, byte_length: 4, eof: false, data_b64: "" }),
      answer({ offset: 0, length: 2, byte_length: 4, eof: true, data_b64: "AAA=" }),
      { content: [{ type: "text", text: "no data" }] },
    ];
    for (const result of answers) {
      const copied = await copyArtifact({ readChunk: async () => result, idKey: "pdf_id", artifactId: "abc", maxBytes: 1024 });
      expect(copied, JSON.stringify(result)).toMatchObject({ ok: false, error: { code: "PROCESSING_FAILED" } });
    }
  });
});
