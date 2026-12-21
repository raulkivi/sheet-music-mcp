// Reading an MCP tool result: its structured data, its text, and the server's `{error,
// error_code}` as a StudioError whose message has passed through publicMessage.

import { studioError, type StudioError } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { SERVER_ERROR_CODES, type ServerErrorCode } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import type { ToolCallResult } from "./connection.ts";
import { publicMessage } from "./publicMessage.ts";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The result's structured content, or the first text block that parses as a JSON object. */
export function resultData(result: ToolCallResult): Record<string, unknown> | undefined {
  if (isRecord(result.structuredContent)) return result.structuredContent;
  return textData(result);
}

/** The first text block that parses as a JSON object, whatever the structured content holds. */
export function textData(result: ToolCallResult): Record<string, unknown> | undefined {
  for (const block of result.content ?? []) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
      try {
        const parsed: unknown = JSON.parse(block.text);
        if (isRecord(parsed)) return parsed;
      } catch {
        // Not JSON: plain text carries no structured data.
      }
    }
  }
  return undefined;
}

function firstText(result: ToolCallResult): string | undefined {
  for (const block of result.content ?? []) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") return block.text;
  }
  return undefined;
}

/** The server's `{error, error_code}` as a StudioError, or undefined for a success. */
export function resultError(result: ToolCallResult, data: Record<string, unknown> | undefined): StudioError | undefined {
  const reported = data !== undefined && typeof data.error === "string" && typeof data.error_code === "string";
  if (result.isError !== true && !reported) return undefined;
  const code = SERVER_ERROR_CODES.includes(data?.error_code as ServerErrorCode)
    ? (data?.error_code as ServerErrorCode)
    : "UNKNOWN_ERROR";
  const message = typeof data?.error === "string" ? data.error : (firstText(result) ?? "The server reported an error.");
  return studioError(code, publicMessage(message));
}
