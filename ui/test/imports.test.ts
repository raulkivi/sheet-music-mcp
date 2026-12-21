// Boundaries the kit relies on: one adapter per third-party engine, so an API change touches one file,
// and the Studio contracts reach servers only through StudioHost, never by importing or nesting them.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "e2e" ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(test|d)\.ts$/.test(entry.name) ? [relative(root, path)] : [];
  });
}

function importers(pattern: RegExp): string[] {
  return [...sources(join(root, "packages")), ...sources(join(root, "apps"))]
    .filter((file) => pattern.test(readFileSync(join(root, file), "utf8")))
    .sort();
}

describe("import boundaries", () => {
  it("only ExtAppsBridge imports the ext-apps SDK", () => {
    expect(importers(/from\s+["']@modelcontextprotocol\/ext-apps/)).toEqual(["packages/kit/src/host/ExtAppsBridge.ts"]);
  });

  it("only the WASM renderer imports Verovio", () => {
    expect(importers(/from\s+["']verovio/)).toEqual(["packages/kit/src/score/ScoreView.ts"]);
  });

  it("only the WASM renderer hands Verovio a score, and only with safe ids", () => {
    expect(importers(/\bloadData\s*\(/)).toEqual(["packages/kit/src/score/ScoreView.ts"]);
    const source = readFileSync(join(root, "packages/kit/src/score/ScoreView.ts"), "utf8");
    const calls = source.split("loadData(").length - 1;
    expect(calls).toBeGreaterThan(0);
    expect(source.split("loadData(withSafeIds(").length - 1).toBe(calls);
  });

  it("no UI code imports a server implementation module", () => {
    expect(importers(/from\s+["'][^"']*(-mcp\/src\/|\.py["'])/)).toEqual([]);
  });

  it("the Studio contracts import only each other", () => {
    const studio = sources(join(root, "packages/kit/src/studio"));
    expect(studio.length).toBeGreaterThan(0);
    for (const file of studio) {
      for (const [, specifier] of readFileSync(join(root, file), "utf8").matchAll(/from\s+["']([^"']+)["']/g)) {
        expect(specifier, file).toMatch(/^\.\/[A-Za-z]+\.ts$/);
      }
    }
  });

  it("the Studio contracts neither open nor nest app pages", () => {
    expect(importers(/<iframe|ui:\/\/[a-z]+\//).filter((file) => file.startsWith("packages/kit/src/studio/"))).toEqual([
      "packages/kit/src/studio/serverInventory.ts",
    ]);
    expect(importers(/<iframe|createElement\(["']iframe/)).toEqual([]);
  });
});
