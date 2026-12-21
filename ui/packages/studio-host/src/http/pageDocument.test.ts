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

describe("page scanning without regular-expression backtracking", () => {
  const sha = (text: string) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

  it("hashes a script whose end tag carries whitespace and stray attributes", () => {
    expect(inlineScriptHashes("<script>a()</script\t\n bar><script>b()</SCRIPT >")).toEqual([sha("a()"), sha("b()")]);
  });

  it("does not take a longer tag name for a script or a head", () => {
    expect(inlineScriptHashes("<scripts>a()</scripts>")).toEqual([]);
    expect(() => withSessionToken("<header></header>", "abc")).toThrow(/no head element/);
  });

  it("keeps offsets when characters before the head change length in lower case", () => {
    // "İ" (U+0130) lowers to two UTF-16 code units; a full-string toLowerCase() shifts every offset after it.
    const page = `<!doctype html><title>${"İ".repeat(8)}</title><head><meta charset="utf-8"></head>`;
    const html = withSessionToken(page, "abc");
    expect(html).toBe(page.replace("<head>", `<head><meta name="${SESSION_META_NAME}" content="abc">`));
    const script = `<p>${"İ".repeat(8)}</p><script>a()</script>`;
    expect(inlineScriptHashes(script)).toEqual([sha("a()")]);
  });

  it("puts the token in the real head, never in a commented-out one", () => {
    const page = `<!doctype html><html><!-- <head> --><head><meta charset="utf-8"></head></html>`;
    const html = withSessionToken(page, "abc");
    expect(html).toBe(
      `<!doctype html><html><!-- <head> --><head><meta name="${SESSION_META_NAME}" content="abc"><meta charset="utf-8"></head></html>`,
    );
  });

  it("fails closed when a comment before the head never ends", () => {
    expect(() => withSessionToken("<!doctype html><!-- <head> <head></head>", "abc")).toThrow(/no head element/);
  });

  it("stays fast on many repeated unclosed head and script openings", () => {
    const started = performance.now();
    expect(() => withSessionToken("<head ".repeat(200_000), "abc")).toThrow(/no head element/);
    expect(inlineScriptHashes("<script ".repeat(200_000))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
