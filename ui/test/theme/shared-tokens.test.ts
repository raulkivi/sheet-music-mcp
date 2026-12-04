import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs without type declarations
import { APPS } from "../../apps.config.mjs";
import { parseRules } from "./css-vars.ts";

// Guard for the shared Kannel tokens (docs/design/shared-tokens-plan.md, T3). Apps import the kit's
// tokens.css and chrome.css and declare no tokens, fallbacks, hex colors, tricolor or font sizes of
// their own. A ratchet keeps the suite green while apps migrate: an app listed in PENDING must
// still violate the case (so a fixed app has to be removed from the list); an app not listed must
// satisfy it. T4 to T11 delete entries; the table ends empty.

type CaseId = "imports" | "localTokens" | "fallbacks" | "hex" | "fontSize" | "tricolor" | "tricolorMarkup" | "device";

const ALL: string[] = Object.keys(APPS);
const PENDING: Record<CaseId, Set<string>> = {
  imports: new Set(ALL),
  localTokens: new Set(["score-viewer", "practice-player", "setup-doctor", "abc-workbench", "practice-coach"]),
  fallbacks: new Set(["rehearsal-studio", "setup-doctor"]),
  hex: new Set(["score-viewer", "practice-player", "setup-doctor", "abc-workbench", "practice-coach", "rehearsal-studio"]),
  fontSize: new Set(ALL),
  tricolor: new Set(["score-viewer", "practice-coach", "rehearsal-studio"]),
  tricolorMarkup: new Set(ALL),
  device: new Set(ALL),
};

const appDir = (name: string): string => fileURLToPath(new URL(`../../apps/${name}/`, import.meta.url));
const read = (name: string, file: string): string => readFileSync(`${appDir(name)}${file}`, "utf8");

/** The entry is whichever of main.ts and mount.ts imports ./style.css (the Studio uses mount.ts). */
function entryFile(name: string): string {
  const entry = ["main.ts", "mount.ts"].find((file) => existsSync(`${appDir(name)}${file}`) && /import\s+["']\.\/style\.css["']/.test(read(name, file)));
  if (!entry) throw new Error(`${name}: no main.ts or mount.ts imports ./style.css`);
  return entry;
}

const TOKEN_IMPORTS = ["@sheet-music-mcp/ui-kit/tokens.css", "@sheet-music-mcp/ui-kit/chrome.css", "./style.css"];

function importViolations(name: string): string[] {
  const entry = entryFile(name);
  const source = read(name, entry);
  const positions = TOKEN_IMPORTS.map((target) => source.indexOf(`import "${target}"`));
  const missing = TOKEN_IMPORTS.filter((_target, index) => positions[index]! < 0).map((target) => `${name}/${entry}: missing import "${target}"`);
  if (missing.length) return missing;
  return positions.every((position, index) => index === 0 || position > positions[index - 1]!)
    ? []
    : [`${name}/${entry}: imports are out of order, want ${TOKEN_IMPORTS.join(" then ")}`];
}

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
const declarations = (name: string): { selectors: string[]; property: string; value: string }[] =>
  parseRules(read(name, "style.css")).flatMap((rule) => rule.declarations.map(([property, value]) => ({ selectors: rule.selectors, property, value })));
const cssViolations = (name: string, offending: (d: ReturnType<typeof declarations>[number]) => boolean): string[] =>
  declarations(name).filter(offending).map((d) => `${name}/style.css: ${d.selectors.join(", ")} { ${d.property}: ${d.value} }`);

const LOCAL_TOKEN = /^--(kannel-|abc-|ok-|warn-|fail-|mono$)/;
const FALLBACK = /var\(\s*--(?:kannel|color|border-radius|font)-[\w-]*\s*,|light-dark\(/;
const HEX = /#[0-9a-fA-F]{3,8}(?![\w-])/;
const SIZE_VALUE = /^(?:var\(--font-size-[\w-]+\)|inherit)$/;

function fontSizeViolation(property: string, value: string): boolean {
  if (property === "font-size") return !SIZE_VALUE.test(value);
  if (property === "font") return value !== "inherit" && !/var\(--font-size-/.test(value);
  return false;
}

function tricolorViolations(name: string): string[] {
  const css = stripComments(read(name, "style.css"));
  const rules = parseRules(css).flatMap((rule) =>
    rule.selectors.filter((selector) => /\.tricolor\b/.test(selector)).map((selector) => `${name}/style.css: rule ${selector}`),
  );
  const gradients = declarations(name)
    .filter((d) => /linear-gradient/.test(d.value) && /flag-blue|#0072ce/i.test(d.value) && /flag-black|#15171c/i.test(d.value))
    .map((d) => `${name}/style.css: ${d.selectors.join(", ")} { ${d.property}: ${d.value} }`);
  return [...rules, ...gradients];
}

function tricolorMarkupViolations(name: string): string[] {
  const html = stripComments(readFileSync(`${appDir(name)}index.html`, "utf8").replace(/<!--[\s\S]*?-->/g, ""));
  const first = /<body[^>]*>\s*<(\w+)([^>]*)>/.exec(html);
  const attributes = first?.[2] ?? "";
  const ok = /\bclass="[^"]*\bkannel-tricolor\b[^"]*"/.test(attributes) && /\baria-hidden="true"/.test(attributes);
  return ok ? [] : [`${name}/index.html: first element in body is ${first ? `<${first[1]}${attributes}>` : "missing"}, want class="kannel-tricolor" aria-hidden="true"`];
}

function deviceViolations(name: string): string[] {
  const callers = readdirSync(appDir(name)).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && /\bapplyTheme\(/.test(read(name, file)));
  if (callers.length === 0) return [`${name}: no source file calls applyTheme`];
  return callers.filter((file) => !/\bapplyDeviceCapabilities\(/.test(read(name, file))).map((file) => `${name}/${file}: calls applyTheme but not applyDeviceCapabilities`);
}

const CHECKS: Record<CaseId, { title: string; violations: (name: string) => string[] }> = {
  imports: { title: "entry imports tokens.css, chrome.css, then style.css", violations: importViolations },
  localTokens: {
    title: "style.css declares no --kannel-*, --abc-*, --ok-*, --warn-*, --fail-*, --mono",
    violations: (name) => cssViolations(name, (d) => LOCAL_TOKEN.test(d.property)),
  },
  fallbacks: { title: "style.css has no token fallbacks and no light-dark()", violations: (name) => cssViolations(name, (d) => FALLBACK.test(d.value)) },
  hex: { title: "style.css has no hex color literals", violations: (name) => cssViolations(name, (d) => HEX.test(d.value)) },
  fontSize: { title: "style.css font sizes are var(--font-size-*) or inherit", violations: (name) => cssViolations(name, (d) => fontSizeViolation(d.property, d.value)) },
  tricolor: { title: "style.css declares no .tricolor rule or tricolor gradient", violations: tricolorViolations },
  tricolorMarkup: { title: "index.html starts body with the kannel-tricolor bar", violations: tricolorMarkupViolations },
  device: { title: "the file calling applyTheme also calls applyDeviceCapabilities", violations: deviceViolations },
};

describe.each(Object.entries(CHECKS) as [CaseId, (typeof CHECKS)[CaseId]][])("shared tokens: %s", (id, check) => {
  it.each(ALL)(`${check.title}: %s`, (name) => {
    const violations = check.violations(name);
    if (PENDING[id].has(name)) {
      expect(violations, `${name} now satisfies "${check.title}": remove ${name} from PENDING.${id}`).not.toEqual([]);
    } else {
      expect(violations).toEqual([]);
    }
  });
});

describe("shared tokens: the ratchet", () => {
  it("lists only apps that exist", () => {
    for (const apps of Object.values(PENDING)) for (const name of apps) expect(ALL).toContain(name);
  });
});

describe("shared tokens: matchers", () => {
  it("reads hex colors in values only, never an id selector", () => {
    expect(HEX.test("1px solid #abc")).toBe(true);
    expect(HEX.test("light-dark(#e4f2e8, #17301f)")).toBe(true);
    expect(HEX.test("var(--kannel-accent)")).toBe(false);
    expect(parseRules("#abc-text { color: var(--x); }").flatMap((rule) => rule.declarations.map(([, value]) => value)).some((value) => HEX.test(value))).toBe(false);
  });
  it("finds fallbacks and font sizes", () => {
    expect(FALLBACK.test("var(--kannel-accent, #0072ce)")).toBe(true);
    expect(FALLBACK.test("var(--kannel-accent)")).toBe(false);
    expect(fontSizeViolation("font-size", "13px")).toBe(true);
    expect(fontSizeViolation("font-size", "var(--font-size-sm)")).toBe(false);
    expect(fontSizeViolation("font", "13px/1.4 var(--font-sans)")).toBe(true);
  });
});
