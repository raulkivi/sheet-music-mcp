import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { inlineScriptHashes, SESSION_META_NAME, withSessionToken } from "./pageDocument.ts";

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><script type="module" crossorigin>console.log("a")</script></head><body><script>1</script><script src="x.js"></script></body></html>`;

describe("withSessionToken", () => {
  it("puts the token in a meta element at the start of the head", () => {
    const html = withSessionToken(PAGE, "abc_DEF-123");
    expect(html).toContain(`<head><meta name="${SESSION_META_NAME}" content="abc_DEF-123"><meta charset="utf-8">`);
  });

  it("refuses a token that is not URL-safe base64 and a page without a head", () => {
    expect(() => withSessionToken(PAGE, 'x"><script>')).toThrow();
    expect(() => withSessionToken("<html><body></body></html>", "abc")).toThrow();
  });
});

describe("inlineScriptHashes", () => {
  it("hashes every inline script and skips external ones", () => {
    const sha = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
    expect(inlineScriptHashes(PAGE)).toEqual([sha('console.log("a")'), sha("1")]);
  });
});
