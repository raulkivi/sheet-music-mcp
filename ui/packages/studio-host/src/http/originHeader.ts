// Cross-origin guard. A browser names the page that made a request in the Origin header; the host
// accepts a request without one (a typed address, a tool such as curl) or from its own origin,
// and refuses every other page, including opaque "null" origins.

/** True when `origin` is absent or is exactly `http://<host>`, `host` being the checked Host. */
export function allowedOrigin(origin: string | undefined, host: string): boolean {
  if (origin === undefined) return true;
  return origin === `http://${host}`;
}
