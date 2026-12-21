import * as crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createSessionToken, tokenMatches } from "./sessionToken.ts";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual), randomBytes: vi.fn(actual.randomBytes) };
});

describe("session token", () => {
  it("is 256 random bits from the cryptographic source, as URL-safe text", () => {
    const token = createSessionToken();
    expect(crypto.randomBytes).toHaveBeenCalledWith(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createSessionToken()).not.toBe(token);
  });

  it("matches only the same token, comparing in constant time", () => {
    const token = createSessionToken();
    vi.mocked(crypto.timingSafeEqual).mockClear();
    expect(tokenMatches(token, token)).toBe(true);
    expect(crypto.timingSafeEqual).toHaveBeenCalledTimes(1);
    expect(tokenMatches(token, `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toBe(false);
    expect(tokenMatches(token, token.slice(1))).toBe(false);
    expect(tokenMatches(token, "")).toBe(false);
    expect(tokenMatches(token, undefined)).toBe(false);
    expect(crypto.timingSafeEqual).toHaveBeenCalledTimes(5);
  });
});
