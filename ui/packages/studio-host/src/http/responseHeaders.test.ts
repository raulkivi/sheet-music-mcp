import { describe, expect, it } from "vitest";
import { apiHeaders, pageHeaders } from "./responseHeaders.ts";

describe("pageHeaders", () => {
  const headers = pageHeaders({ scriptHashes: ["'sha256-AAA='"], host: "127.0.0.1:4180" });

  it("sets a CSP for a self-contained page that talks only to its own origin", () => {
    const csp = headers["content-security-policy"];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'sha256-AAA=' 'wasm-unsafe-eval' blob:");
    expect(csp).toContain("connect-src 'self' ws://127.0.0.1:4180");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).not.toMatch(/https?:/);
  });

  it("forbids sniffing, caching, framing and referrers, and allows no other origin", () => {
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["cache-control"]).toBe("no-store");
    expect(headers["referrer-policy"]).toBe("no-referrer");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(Object.keys(headers).some((name) => name.startsWith("access-control-"))).toBe(false);
  });

  it("declares the microphone and clipboard writes for this page only (STU-3)", () => {
    expect(headers["permissions-policy"]).toContain("microphone=(self)");
    expect(headers["permissions-policy"]).toContain("clipboard-write=(self)");
    expect(headers["permissions-policy"]).toContain("camera=()");
  });
});

describe("apiHeaders", () => {
  it("serves JSON that is never cached, sniffed or shared with another origin", () => {
    const headers = apiHeaders();
    expect(headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(headers["cache-control"]).toBe("no-store");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(Object.keys(headers).some((name) => name.startsWith("access-control-"))).toBe(false);
  });
});
