// The content security policies the mock host applies to a page, one per `csp` query value.
// Pure (no server, no fs), so test/mock-host/csp.test.ts checks them against the specification.

// The MCP Apps specification's default for a resource that declares no `_meta.ui.csp` (apps.mdx,
// "Host Behavior", checked against the 2026-01-26 text). Nothing here may be looser: no blob: in
// script-src, and no worker-src (workers fall back to default-src 'none').
const SPEC_DEFAULT = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self' data:",
  "connect-src 'none'",
];

const withScriptSource = (directives, source) =>
  directives.map((d) => (d.startsWith("script-src") ? `${d} ${source}` : d));

export const CSP = {
  // Exactly the specification's default.
  spec: SPEC_DEFAULT.join("; "),
  // Plus the one keyword WebAssembly compilation needs: a host that lets Verovio start.
  "spec-wasm": withScriptSource(SPEC_DEFAULT, "'wasm-unsafe-eval'").join("; "),
  // Plus blob: scripts and workers: a host that lets an AudioWorklet module load from a Blob URL.
  // The specification's default does not allow it; a page must not depend on it.
  "spec-wasm-blob": [...withScriptSource(SPEC_DEFAULT, "'wasm-unsafe-eval' blob:"), "worker-src blob:"].join("; "),
};

export const DEFAULT_CSP = "spec-wasm";

/** The policy for a `csp` query value (null = the default); an unknown name throws. */
export function cspFor(name) {
  const key = name ?? DEFAULT_CSP;
  if (!Object.hasOwn(CSP, key)) throw new Error(`Unknown csp=${key}; expected one of ${Object.keys(CSP).join(", ")}`);
  return CSP[key];
}
