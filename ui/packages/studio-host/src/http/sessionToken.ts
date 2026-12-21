// The per-run session token. 256 bits from the operating system's cryptographic source, created
// once per run and held only in memory. The page receives it in the document it loads from the
// host (a meta element); every API request carries it in a header and the WebSocket upgrade in its
// subprotocol list, never in a URL. It is compared in constant time and never logged.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** The header that carries the token on API requests. */
export const TOKEN_HEADER = "x-studio-token";
/** The WebSocket subprotocol prefix that carries the token on the upgrade request. */
export const TOKEN_PROTOCOL_PREFIX = "token.";

export function createSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

function digest(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

/** Constant-time comparison: both sides are hashed to the same length first. */
export function tokenMatches(expected: string, given: string | undefined): boolean {
  const same = timingSafeEqual(digest(expected), digest(given ?? ""));
  return same && given !== undefined && given.length > 0;
}
