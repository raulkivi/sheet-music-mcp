import { describe, expect, it } from "vitest";
import { allowedOrigin } from "./originHeader.ts";

describe("allowedOrigin", () => {
  it("allows a request without an Origin header", () => {
    expect(allowedOrigin(undefined, "127.0.0.1:4180")).toBe(true);
  });

  it("allows only the host's own origin", () => {
    expect(allowedOrigin("http://127.0.0.1:4180", "127.0.0.1:4180")).toBe(true);
    expect(allowedOrigin("http://localhost:4180", "localhost:4180")).toBe(true);
    expect(allowedOrigin("http://[::1]:4180", "[::1]:4180")).toBe(true);
  });

  it("refuses a foreign, opaque or differently spelled origin", () => {
    for (const origin of [
      "https://evil.example",
      "http://evil.example:4180",
      "null",
      "",
      "https://127.0.0.1:4180",
      "http://127.0.0.1:4181",
      "http://localhost:4180",
      "http://127.0.0.1:4180/",
      "file://",
    ]) {
      expect(allowedOrigin(origin, "127.0.0.1:4180"), origin).toBe(false);
    }
  });
});
