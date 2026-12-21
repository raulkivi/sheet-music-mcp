// Response headers. The page is self-contained (scripts, styles, fonts and the Verovio WASM are
// inlined), so its policy allows nothing from elsewhere: scripts by hash, WebAssembly for Verovio,
// blob: scripts for the Coach's AudioWorklet module, and connections to its own origin only.
// script-src keeps blob: because a worklet module is a script, not a worker: worker-src does not
// cover it, and the local-host browser spec fails to load the module without it. No
// response carries a CORS header, so no other origin may read any of them.

export type Headers = Record<string, string>;

const COMMON: Headers = {
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
};

export interface PageHeaderOptions {
  /** CSP hash sources of the page's inline scripts. */
  scriptHashes: readonly string[];
  /** The checked Host of the request, `name:port`. */
  host: string;
}

export function pageHeaders(options: PageHeaderOptions): Headers {
  const csp = [
    "default-src 'none'",
    `script-src ${[...options.scriptHashes, "'wasm-unsafe-eval'", "blob:"].join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    `connect-src 'self' ws://${options.host} data: blob:`,
    "worker-src 'self' blob:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join("; ");
  return {
    ...COMMON,
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": csp,
    "x-frame-options": "DENY",
    "cross-origin-opener-policy": "same-origin",
    // STU-3: the browser asks for the microphone (Coach) and allows clipboard writes (Setup's copy)
    // for this page only, and for nothing else.
    "permissions-policy":
      "microphone=(self), clipboard-write=(self), fullscreen=(self), camera=(), geolocation=(), usb=(), payment=(), display-capture=()",
  };
}

export function apiHeaders(): Headers {
  return {
    ...COMMON,
    "content-type": "application/json; charset=utf-8",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  };
}
