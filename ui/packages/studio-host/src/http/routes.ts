// The HTTP API's JSON routes: one per StudioHost method except invoke, which runs on the live
// socket, and importFiles, whose picker runs in the page and whose files arrive on the upload
// route (server.ts). Each handler takes the checked JSON body and returns what the host returned.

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

/** The JSON routes' paths; nothing else is served under the API. */
export const API_ROUTE_PATHS: readonly string[] = [STUDIO_WIRE.paths.discover, STUDIO_WIRE.paths.read, STUDIO_WIRE.paths.deliver, STUDIO_WIRE.paths.ask];

/**
 * Runs the route at `path`, or returns undefined when there is none. Each route is a fixed call:
 * the path only chooses among them, it never names what is called.
 */
export function runApiRoute(host: StudioHost, path: string, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> | undefined {
  if (path === STUDIO_WIRE.paths.discover) return host.discover({ signal });
  if (path === STUDIO_WIRE.paths.read) return host.read(field(body, "reference") as never, { signal });
  if (path === STUDIO_WIRE.paths.deliver) return host.deliver(field(body, "request") as never, { signal });
  if (path === STUDIO_WIRE.paths.ask) return host.ask(field(body, "request") as never, { signal });
  return undefined;
}
