// DNS rebinding guard. A web page that makes its own domain resolve to 127.0.0.1 still sends its
// own name in the Host header, so the host answers only requests addressed to a loopback name and
// the port it is bound to.

const LOOPBACK_NAMES: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The normalized `name:port` when the Host header names this host, otherwise undefined. */
export function allowedHost(header: string | undefined, port: number): string | undefined {
  if (header === undefined) return undefined;
  const separator = header.lastIndexOf(":");
  if (separator <= 0) return undefined;
  const name = header.slice(0, separator).toLowerCase();
  const portText = header.slice(separator + 1);
  if (!LOOPBACK_NAMES.has(name) || portText !== String(port)) return undefined;
  return `${name}:${portText}`;
}
