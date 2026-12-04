import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FALLBACK_VARIABLES } from "../../packages/kit/src/theme.ts";
import { contrastRatio, parseColor, type Rgb } from "./contrast.ts";
import { declaredValue, parseRules } from "./css-vars.ts";

// Kannel design tokens (packages/kit/src/tokens.css, identity in docs/design/design-system.md).
// Checks the palette itself, before any page uses it:
//   - every colour key the kit reads has a light and a dark value (the identity is the fallback
//     a host without theme variables sees, so nothing may be missing);
//   - the Estonian flag blue is exact;
//   - the WCAG 2.2 pairs the design system promises hold in light and dark: text 4.5:1
//     (1.4.3), non-text marks 3:1 (1.4.11).

const TOKENS_CSS = readFileSync(fileURLToPath(new URL("../../packages/kit/src/tokens.css", import.meta.url)), "utf8");

const LIGHT = ":root";
const DARK = ':root[data-theme="dark"]';

function token(selector: string, name: string): string {
  return declaredValue(TOKENS_CSS, selector, name);
}

function rgb(selector: string, name: string): Rgb {
  return parseColor(token(selector, name));
}

const TEXT = 4.5;
const MARK = 3;

interface Pair {
  label: string;
  foreground: string;
  ground: string;
  minimum: number;
}

// Each pair is a token name on each side; resolved per theme below.
const PAIRS: Pair[] = [
  { label: "primary text on page", foreground: "--color-text-primary", ground: "--color-background-primary", minimum: TEXT },
  { label: "primary text on panel", foreground: "--color-text-primary", ground: "--color-background-secondary", minimum: TEXT },
  { label: "secondary text on page", foreground: "--color-text-secondary", ground: "--color-background-primary", minimum: TEXT },
  { label: "secondary text on panel", foreground: "--color-text-secondary", ground: "--color-background-secondary", minimum: TEXT },
  { label: "secondary text on tint", foreground: "--color-text-secondary", ground: "--kannel-tint", minimum: TEXT },
  { label: "accent text (links, active tab) on page", foreground: "--kannel-accent-text", ground: "--color-background-primary", minimum: TEXT },
  { label: "label on accent button", foreground: "--kannel-on-accent", ground: "--kannel-accent", minimum: TEXT },
  { label: "label on pressed accent button", foreground: "--kannel-on-accent", ground: "--kannel-accent-pressed", minimum: TEXT },
  { label: "success text on success tint", foreground: "--kannel-success-text", ground: "--kannel-success-tint", minimum: TEXT },
  { label: "warning text on warning tint", foreground: "--kannel-warning-text", ground: "--kannel-warning-tint", minimum: TEXT },
  { label: "danger text on danger tint", foreground: "--kannel-danger-text", ground: "--kannel-danger-tint", minimum: TEXT },
  { label: "button edge on page", foreground: "--color-text-secondary", ground: "--color-background-primary", minimum: MARK },
  { label: "focus ring on page", foreground: "--color-ring-primary", ground: "--color-background-primary", minimum: MARK },
  { label: "playhead marker on page", foreground: "--kannel-marker", ground: "--color-background-primary", minimum: MARK },
  { label: "score ink on paper", foreground: "--kannel-paper-ink", ground: "--kannel-paper", minimum: TEXT },
];

// Inside .kannel-paper the light values apply in both themes, on the paper ground.
const PAPER_PAIRS: Pair[] = [
  { label: "playhead marker on paper", foreground: "--kannel-marker", ground: "--kannel-paper", minimum: MARK },
  { label: "accent fill on paper", foreground: "--kannel-accent", ground: "--kannel-paper", minimum: MARK },
  { label: "label on accent fill", foreground: "--kannel-on-accent", ground: "--kannel-accent", minimum: TEXT },
  { label: "accent text on paper", foreground: "--kannel-accent-text", ground: "--kannel-paper", minimum: TEXT },
  { label: "success text on paper", foreground: "--kannel-success-text", ground: "--kannel-paper", minimum: TEXT },
  { label: "warning text on paper", foreground: "--kannel-warning-text", ground: "--kannel-paper", minimum: TEXT },
  { label: "danger text on paper", foreground: "--kannel-danger-text", ground: "--kannel-paper", minimum: TEXT },
];

const NEW_TOKENS: Record<string, { light: string; dark: string }> = {
  "--kannel-tricolor-white": { light: "#ffffff", dark: "#101217" },
  "--kannel-paper": { light: "#ffffff", dark: "#ffffff" },
  "--kannel-paper-ink": { light: "#15171c", dark: "#15171c" },
  "--font-size-xs": { light: "12px", dark: "12px" },
  "--font-size-sm": { light: "14px", dark: "14px" },
  "--font-size-md": { light: "16px", dark: "16px" },
  "--font-size-lg": { light: "20px", dark: "20px" },
  "--font-size-xl": { light: "24px", dark: "24px" },
  "--font-size-2xl": { light: "32px", dark: "32px" },
  "--font-text-xs-size": { light: "12px", dark: "12px" },
  "--font-text-sm-size": { light: "14px", dark: "14px" },
  "--font-text-md-size": { light: "16px", dark: "16px" },
  "--font-text-lg-size": { light: "20px", dark: "20px" },
};
const MEDIA_DARK = ':root:not([data-theme="light"])';
const PAPER = ".kannel-paper";
const PAPER_OVERRIDES = [
  "--kannel-marker", "--kannel-accent", "--kannel-accent-pressed", "--kannel-accent-text", "--kannel-on-accent",
  "--kannel-tint", "--kannel-success-text", "--kannel-success-tint", "--kannel-warning-text", "--kannel-warning-tint",
  "--kannel-danger-text", "--kannel-danger-tint", "--color-text-primary", "--color-text-secondary", "--color-border-primary",
];

describe("Kannel tokens: coverage", () => {
  it.each(["light", "dark"] as const)("defines every kit fallback variable (%s)", (theme) => {
    const selector = theme === "light" ? LIGHT : DARK;
    for (const name of Object.keys(FALLBACK_VARIABLES[theme])) {
      expect(() => token(selector, name), name).not.toThrow();
    }
  });

  it("defines the brand tokens in both themes", () => {
    for (const selector of [LIGHT, DARK]) {
      for (const name of ["--kannel-accent", "--kannel-accent-text", "--kannel-tint", "--kannel-marker"]) {
        expect(() => token(selector, name), `${name} in ${selector}`).not.toThrow();
      }
    }
  });
});

describe("Kannel tokens: new tokens", () => {
  it.each(Object.entries(NEW_TOKENS))("%s has its light and dark value", (name, values) => {
    expect(token(LIGHT, name)).toBe(values.light);
    expect(token(DARK, name)).toBe(values.dark);
    expect(token(MEDIA_DARK, name)).toBe(values.dark);
  });

  it("raises the touch target to 40px for touch hosts and narrow viewports", () => {
    expect(token(':root[data-touch="true"]', "--kannel-target-min")).toBe("40px");
    expect(TOKENS_CSS).toMatch(/:root \{[^}]*--kannel-target-min: 32px/);
    expect(TOKENS_CSS).toMatch(/@media \(max-width: 480px\)\s*\{\s*:root\s*\{\s*--kannel-target-min:\s*40px/);
  });

  it("keeps the two dark blocks identical", () => {
    const names = (selector: string) => parseRules(TOKENS_CSS).filter((r) => r.selectors.includes(selector)).flatMap((r) => r.declarations);
    expect(names(MEDIA_DARK)).toEqual(names(DARK));
  });
});

describe("Kannel tokens: kit fallback", () => {
  it.each([
    { theme: "light", selector: LIGHT },
    { theme: "dark", selector: DARK },
  ] as const)("kit fallback values equal tokens.css ($theme)", ({ theme, selector }) => {
    for (const [name, value] of Object.entries(FALLBACK_VARIABLES[theme])) {
      expect(value, name).toBe(token(selector, name));
    }
  });
});

describe("Kannel tokens: identity", () => {
  it("uses the Estonian flag blue (#0072CE) as the accent", () => {
    expect(token(LIGHT, "--kannel-flag-blue").toLowerCase()).toBe("#0072ce");
    expect(token(LIGHT, "--kannel-accent").toLowerCase()).toBe("#0072ce");
  });

  it("carries the flag's black and white as tokens", () => {
    expect(token(LIGHT, "--kannel-flag-white").toLowerCase()).toBe("#ffffff");
    expect(token(LIGHT, "--kannel-flag-black").toLowerCase()).toBe("#15171c");
  });
});

describe.each([
  { theme: "light", selector: LIGHT },
  { theme: "dark", selector: DARK },
])("Kannel tokens: contrast in $theme", ({ selector }) => {
  it.each(PAIRS)("$label reaches $minimum:1", ({ foreground, ground, minimum }) => {
    const ratio = contrastRatio(rgbOf(selector, foreground), rgbOf(selector, ground));
    expect(ratio, `${foreground} on ${ground}`).toBeGreaterThanOrEqual(minimum);
  });
});

function rgbOf(selector: string, name: string): Rgb {
  return rgb(selector, name);
}

describe("Kannel tokens: .kannel-paper scope", () => {
  it("renders light ink on a light ground", () => {
    expect(token(PAPER, "color-scheme")).toBe("light");
    expect(token(PAPER, "background")).toBe("var(--kannel-paper)");
    expect(token(PAPER, "color")).toBe("var(--kannel-paper-ink)");
  });

  it.each(PAPER_OVERRIDES)("%s inside paper equals its light root value", (name) => {
    expect(token(PAPER, name)).toBe(token(LIGHT, name));
  });

  it.each(PAPER_PAIRS)("$label reaches $minimum:1 in the paper scope", ({ foreground, ground, minimum }) => {
    const value = (name: string) => parseColor(name in NEW_TOKENS ? NEW_TOKENS[name]!.light : token(PAPER, name));
    expect(contrastRatio(value(foreground), value(ground)), `${foreground} on ${ground}`).toBeGreaterThanOrEqual(minimum);
  });
});
