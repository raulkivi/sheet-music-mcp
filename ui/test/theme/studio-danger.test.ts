import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { declaredValue } from "./css-vars.ts";

// Rehearsal Studio's failure marks must use the Kannel danger token (packages/kit/src/tokens.css),
// which has a light and a dark value, instead of a literal red that ignores the theme.

const read = (path: string): string => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const TOKENS_CSS = read("../../packages/kit/src/tokens.css");
const STUDIO_CSS = read("../../apps/rehearsal-studio/style.css");

describe("Rehearsal Studio danger color", () => {
  it.each([":root", ':root[data-theme="dark"]'])("aliases the Kannel danger token with its fallback (%s)", (selector) => {
    const token = declaredValue(TOKENS_CSS, selector, "--kannel-danger-text");
    expect(declaredValue(STUDIO_CSS, selector, "--studio-danger")).toBe(`var(--kannel-danger-text, ${token})`);
  });

  it("has no literal danger red outside the alias", () => {
    expect(STUDIO_CSS.toLowerCase()).not.toContain("#b42318");
  });
});
