import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs without type declarations
import { CSP, cspFor } from "./csp.mjs";

// The default of the MCP Apps specification (apps.mdx, "Host Behavior"), word for word, for a
// resource that declares no `_meta.ui.csp`. Checked against the 2026-01-26 specification text.
const SPEC_DEFAULT = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self' data:",
  "connect-src 'none'",
];

const directives = (csp: string) => csp.split("; ");

describe("the mock host's content security policies", () => {
  it("spec is exactly the specification's default: no blob: scripts, no worker-src", () => {
    expect(directives(CSP.spec)).toEqual(SPEC_DEFAULT);
  });

  it("spec-wasm adds only the keyword WebAssembly compilation needs", () => {
    expect(directives(CSP["spec-wasm"])).toEqual(SPEC_DEFAULT.map((d) => (d.startsWith("script-src") ? `${d} 'wasm-unsafe-eval'` : d)));
  });

  it("spec-wasm-blob is the profile of a host that also allows blob: scripts and workers, named as such", () => {
    expect(directives(CSP["spec-wasm-blob"])).toEqual([
      ...SPEC_DEFAULT.map((d) => (d.startsWith("script-src") ? `${d} 'wasm-unsafe-eval' blob:` : d)),
      "worker-src blob:",
    ]);
  });

  it("an unknown profile is an error, not a quiet fallback to another one", () => {
    expect(() => cspFor("loose")).toThrow(/loose/);
    expect(cspFor(null)).toBe(CSP["spec-wasm"]);
  });
});
