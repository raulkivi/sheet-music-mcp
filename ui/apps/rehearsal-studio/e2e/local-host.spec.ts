// Phases 2 and 3 of the local Studio host (ui/docs/rehearsal-studio-host-design.md): the built page
// is opened from the real host's loopback listener, not from the mock host. Its Setup tab lists the
// servers the host started; a score picked in the browser is uploaded to the host, shown in View
// and exported as a PDF download. The servers are the Node fake MCP server of the studio-host
// tests, so no Python is needed. Run `npm run build` first, as for every spec.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { stdioConnector } from "../../../packages/studio-host/src/connection.ts";
import { createStudioHost, LocalStudioHost } from "../../../packages/studio-host/src/host.ts";
import { startStudioServer, type StudioServer } from "../../../packages/studio-host/src/http/server.ts";
import type { LaunchSpec } from "../../../packages/studio-host/src/launchConfig.ts";
import { ServerPool } from "../../../packages/studio-host/src/pool.ts";
import { ReferenceStore } from "../../../packages/studio-host/src/referenceStore.ts";
import { fakeSpec } from "../../../packages/studio-host/src/testing.ts";

const RENDER_MCP = fileURLToPath(new URL("../../../../render-mcp", import.meta.url));
const SCORE = fileURLToPath(new URL("../../../test/fixtures/satb-4bars.musicxml", import.meta.url));
const PAGE = fileURLToPath(new URL("../../../dist/rehearsal-studio.html", import.meta.url));
const FAKES: Partial<Record<ServerId, LaunchSpec>> = {
  "render-mcp": fakeSpec("ok"),
  "synth-mcp": fakeSpec("ok"),
  "pitch-mcp": fakeSpec("crash"),
};

let host: LocalStudioHost;
let server: StudioServer;
let runFolder: string;

test.beforeAll(async () => {
  runFolder = mkdtempSync(join(tmpdir(), "studio-host-e2e-"));
  const pool = new ServerPool({ resolve: (id) => FAKES[id], connect: stdioConnector({ startTimeoutMs: 10_000 }) });
  host = new LocalStudioHost({ pool, store: ReferenceStore.create(runFolder) });
  server = await startStudioServer({ host, page: readFileSync(PAGE, "utf8") });
});

test.afterAll(async () => { // codespell:ignore afterall
  await server?.close();
  await host?.stop();
  if (runFolder !== undefined) rmSync(runFolder, { recursive: true, force: true });
});

test("the local host serves the page and its Setup tab shows the servers it started", async ({ page }) => {
  const violations: string[] = [];
  page.on("console", (message) => {
    if (/Content.Security.Policy|Refused to/i.test(message.text())) violations.push(message.text());
  });
  const response = await page.goto(server.url);
  expect(response?.status()).toBe(200);
  expect(response?.headers()["content-security-policy"]).toContain("default-src 'none'");
  // The page took the token and removed the element that carried it.
  await expect(page.locator('meta[name="sheet-music-studio-session"]')).toHaveCount(0);

  await page.getByRole("tab", { name: "Setup" }).click();
  const reports = page.locator("#setup-reports");
  await expect(reports.locator('[data-server="render-mcp"]')).toHaveAttribute("data-status", "ready");
  await expect(reports.locator('[data-server="synth-mcp"]')).toHaveAttribute("data-status", "ready");
  await expect(reports.locator('[data-server="pitch-mcp"]')).toHaveAttribute("data-status", "unavailable");
  await expect(reports.locator('[data-server="omr-mcp"]')).toContainText("not configured");
  await expect(reports.locator(".setup-report")).toHaveCount(6);
  await expect(page.locator("#connection-status")).not.toHaveText("Studio is not connected. Open Setup for details.");
  expect(violations).toEqual([]);
});

/** Collects the console messages that report a Content Security Policy refusal. */
function cspViolations(page: Page): string[] {
  const violations: string[] = [];
  page.on("console", (message) => {
    if (/Content.Security.Policy|Refused to/i.test(message.text())) violations.push(message.text());
  });
  return violations;
}

/** Opens a library score by name: the Scores dropdown when narrow, the sidebar list when wide. */
async function chooseScore(page: Page, name: RegExp): Promise<void> {
  const picker = page.locator("#library-select");
  if (await picker.isVisible()) {
    const option = picker.locator("option").filter({ hasText: name }).first();
    await picker.selectOption((await option.getAttribute("value")) ?? "");
    return;
  }
  await page.getByRole("button", { name }).click();
}

/** Picks the fixture score, shows it in View and downloads its PDF export, with no CSP refusal. */
async function viewAndExport(page: Page, url: string): Promise<void> {
  const violations = cspViolations(page);
  await page.goto(url);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add scores" }).click();
  await (await chooser).setFiles(SCORE);
  await chooseScore(page, /satb-4bars|Practice SATB/);

  await page.getByRole("tab", { name: "View", exact: true }).click();
  await expect(page.locator("#score-page > svg")).toBeVisible();

  await page.getByRole("tab", { name: "Export" }).click();
  await page.locator("#export-format").selectOption("pdf");
  await page.getByRole("button", { name: "Prepare export" }).click();
  await expect(page.locator("#export-status")).toContainText("ready", { timeout: 60_000 });
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.pdf$/);
  const path = await file.path();
  expect(readFileSync(path).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  await expect(page.locator("#export-status")).toContainText("Download offered");
  expect(violations).toEqual([]);
}

test("a score picked in the browser is uploaded, shown in View and exported as a PDF download", async ({ page }) => {
  await viewAndExport(page, server.url);
});

test("the page policy lets the Coach load its AudioWorklet module from a blob: URL", async ({ page }) => {
  // practice-coach/audioCapture.ts loads its processor this way; the policy must allow it.
  await page.goto(server.url);
  const loaded = await page.evaluate(async () => {
    const context = new AudioContext();
    const source = "registerProcessor('studio-csp-probe', class extends AudioWorkletProcessor { process() { return false; } });";
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    try {
      await context.audioWorklet.addModule(url);
      return "loaded";
    } catch (error) {
      return String(error);
    } finally {
      URL.revokeObjectURL(url);
      await context.close();
    }
  });
  expect(loaded).toBe("loaded");
});

test("a page from another origin can neither read the API nor open the live socket", async ({ page }) => {
  // The mock host's own origin stands in for any other web page.
  await page.goto("/host.js");
  const outcome = await page.evaluate(async (url) => {
    let api: string;
    try {
      const answer = await fetch(new URL("/api/discover", url), { method: "POST", body: "{}" });
      api = `status ${answer.status}`;
    } catch {
      api = "blocked";
    }
    const live = await new Promise<string>((resolve) => {
      const socket = new WebSocket(new URL("/api/live", url.replace("http:", "ws:")), ["sheet-music-studio.v1"]);
      socket.onopen = () => resolve("open");
      socket.onclose = () => resolve("closed");
    });
    return { api, live };
  }, server.url);
  expect(outcome).toEqual({ api: "blocked", live: "closed" });
});

// The phase 3 exit check with the real render-mcp from this checkout. Skipped unless uv is on PATH
// and render-mcp has its environment (`uv sync --frozen --extra dev` in render-mcp/).
const renderReady =
  spawnSync("uv", ["--version"], { stdio: "ignore" }).status === 0 && existsSync(`${RENDER_MCP}/.venv`);

test.describe("with the real render-mcp", () => {
  test.skip(!renderReady, "render-mcp has no environment in this checkout");
  let realHost: LocalStudioHost;
  let realServer: StudioServer;
  let realRun: string;

  test.beforeAll(async () => {
    realRun = mkdtempSync(join(tmpdir(), "studio-host-e2e-render-"));
    realHost = createStudioHost({
      config: { servers: { "render-mcp": { kind: "checkout", directory: RENDER_MCP } } },
      outputRoot: realRun,
      store: ReferenceStore.create(realRun),
    });
    realServer = await startStudioServer({ host: realHost, page: readFileSync(PAGE, "utf8") });
  });

  test.afterAll(async () => { // codespell:ignore afterall
    await realServer?.close();
    await realHost?.stop();
    if (realRun !== undefined) rmSync(realRun, { recursive: true, force: true });
  });

  test("View and PDF export work through the host", async ({ page }) => {
    test.setTimeout(120_000);
    await viewAndExport(page, realServer.url);
  });
});
