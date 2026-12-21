import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs without type declarations
import { APPS } from "../apps.config.mjs";
// @ts-expect-error -- plain .mjs without type declarations
import { wheelProblems, zipEntries } from "../scripts/lib/wheel.mjs";

interface Target { server: string; pkg: string }
type Registry = Record<string, { targets: Target[] }>;
const problems = wheelProblems as (apps: Registry, server: string, entries: Map<string, number>) => string[];
const entriesOf = zipEntries as (bytes: Uint8Array) => Map<string, number>;

const apps: Registry = {
  viewer: { targets: [{ server: "render-mcp", pkg: "render_mcp" }] },
  doctor: { targets: [{ server: "render-mcp", pkg: "render_mcp" }, { server: "synth-mcp", pkg: "synth_mcp" }] },
  studio: { targets: [] },
};
const wheel = (...names: string[]) => new Map(names.map((name) => [name, 1000] as const));

describe("wheelProblems", () => {
  it("accepts a wheel that holds every page of its server and no other page", () => {
    expect(problems(apps, "render-mcp", wheel("render_mcp/server.py", "render_mcp/ui/assets/viewer.html", "render_mcp/ui/assets/doctor.html"))).toEqual([]);
    expect(problems(apps, "synth-mcp", wheel("synth_mcp/ui/assets/doctor.html"))).toEqual([]);
  });

  it("names each page a wheel built without copy-assets lacks", () => {
    const found = problems(apps, "render-mcp", wheel("render_mcp/server.py"));
    expect(found).toHaveLength(2);
    expect(found.join("\n")).toContain("render_mcp/ui/assets/viewer.html");
    expect(found.join("\n")).toContain("render_mcp/ui/assets/doctor.html");
  });

  it("rejects an empty page file", () => {
    const entries = wheel("render_mcp/ui/assets/doctor.html");
    entries.set("render_mcp/ui/assets/viewer.html", 0);
    expect(problems(apps, "render-mcp", entries).join("\n")).toContain("empty");
  });

  it("rejects a page the registry does not give this server, such as one left over from a local build", () => {
    const found = problems(apps, "synth-mcp", wheel("synth_mcp/ui/assets/doctor.html", "synth_mcp/ui/assets/viewer.html"));
    expect(found.join("\n")).toContain("synth_mcp/ui/assets/viewer.html");
    expect(found.join("\n")).toContain("not registered");
  });

  it("expects nothing of a server that serves no page", () => {
    expect(problems(apps, "pitch-mcp", wheel("pitch_mcp/server.py"))).toEqual([]);
  });

  it("holds for the real registry: every server's pages are checked", () => {
    const entries = wheel(...Object.entries(APPS as Registry).flatMap(([name, app]) => app.targets.filter((t) => t.server === "pitch-mcp").map((t) => `${t.pkg}/ui/assets/${name}.html`)));
    expect(problems(APPS, "pitch-mcp", entries)).toEqual([]);
    expect(problems(APPS, "pitch-mcp", wheel("pitch_mcp/server.py")).length).toBeGreaterThan(0);
  });
});

describe("zipEntries", () => {
  it("reads the names and sizes of a real zip file", () => {
    const dir = mkdtempSync(join(tmpdir(), "wheel-test-"));
    try {
      const work = join(dir, "src");
      execFileSync("mkdir", ["-p", join(work, "pkg", "ui", "assets")]);
      writeFileSync(join(work, "pkg", "a.py"), "print(1)\n");
      writeFileSync(join(work, "pkg", "ui", "assets", "page.html"), "<!doctype html>".repeat(100));
      execFileSync("zip", ["-qr", join(dir, "x.whl"), "pkg"], { cwd: work });
      const bytes = new Uint8Array(execFileSync("cat", [join(dir, "x.whl")]));
      const entries = entriesOf(bytes);
      expect(entries.get("pkg/a.py")).toBe(9);
      expect(entries.get("pkg/ui/assets/page.html")).toBe(1500);
      expect(readdirSync(dir)).toContain("x.whl");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects bytes that are not a zip file", () => {
    expect(() => entriesOf(new TextEncoder().encode("not a zip"))).toThrow(/zip/i);
  });
});

