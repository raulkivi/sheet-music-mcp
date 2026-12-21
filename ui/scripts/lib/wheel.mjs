// What a built wheel must hold (UIP-8). Pure: the caller reads the wheel's entries. The zip reader
// reads only the central directory, which is all a name and size check needs.

import { assetDir } from "./apps.mjs";

/** The wheel's entry names mapped to their uncompressed sizes. Throws for bytes that are not a zip. */
export function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder();
  // The end-of-central-directory record is the last 22 bytes, or earlier when a comment follows.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("Not a zip file: no end-of-central-directory record.");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("Not a zip file: damaged central directory.");
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    entries.set(text.decode(bytes.subarray(at + 46, at + 46 + nameLength)), size);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** One message per problem; empty when the wheel holds exactly the pages the registry gives `server`. */
export function wheelProblems(apps, server, entries) {
  const problems = [];
  const expected = new Map();
  for (const [name, app] of Object.entries(apps)) {
    for (const target of app.targets) {
      if (target.server !== server) continue;
      const dir = assetDir(target).replace(/^\.\.\/[^/]+\/src\//, "");
      expected.set(`${dir}/${name}.html`, target.pkg);
    }
  }
  for (const path of expected.keys()) {
    if (!entries.has(path)) problems.push(`missing page ${path} (was copy-assets run before the build?)`);
    else if (entries.get(path) === 0) problems.push(`empty page ${path}`);
  }
  const packages = new Set(expected.values());
  for (const path of entries.keys()) {
    const page = /^([a-z][a-z0-9_]*)\/ui\/assets\/[^/]+\.html$/.exec(path);
    if (page && !expected.has(path)) problems.push(`unexpected page ${path}: not registered for ${server}${packages.size === 0 ? " in apps.config.mjs" : ""}`);
  }
  return problems;
}
