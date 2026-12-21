// The HTTP API: one route per StudioHost method except invoke, which runs on the live socket.
// Each handler takes the checked JSON body and returns what the host method returned.

import { STUDIO_WIRE } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { BodyError } from "./requestBody.ts";

export type ApiHandler = (body: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The body's `field`, which must be an object; the host core validates the rest. */
function field(body: Record<string, unknown>, name: string): never | Record<string, unknown> {
  const value = body[name];
  if (!isRecord(value)) throw new BodyError(400, `The request needs a "${name}" object.`);
  return value;
}

export function apiRoutes(host: StudioHost): ReadonlyMap<string, ApiHandler> {
  return new Map<string, ApiHandler>([
    [STUDIO_WIRE.paths.discover, (_body, signal) => host.discover({ signal })],
    [STUDIO_WIRE.paths.read, (body, signal) => host.read(field(body, "reference") as never, { signal })],
    [STUDIO_WIRE.paths.deliver, (body, signal) => host.deliver(field(body, "request") as never, { signal })],
    [STUDIO_WIRE.paths.importFiles, (body, signal) => host.importFiles(field(body, "request") as never, { signal })],
    [STUDIO_WIRE.paths.ask, (body, signal) => host.ask(field(body, "request") as never, { signal })],
  ]);
}
