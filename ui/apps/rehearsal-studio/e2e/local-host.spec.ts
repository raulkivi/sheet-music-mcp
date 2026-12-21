// Phase 2 of the local Studio host (ui/docs/rehearsal-studio-host-design.md): the built page is
// opened from the real host's loopback listener, not from the mock host, and its Setup tab lists
// the servers the host started. The servers are the Node fake MCP server of the studio-host tests,
// so no Python is needed. Run `npm run build` first, as for every spec.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { stdioConnector } from "../../../packages/studio-host/src/connection.ts";
import { LocalStudioHost } from "../../../packages/studio-host/src/host.ts";
import { startStudioServer, type StudioServer } from "../../../packages/studio-host/src/http/server.ts";
import type { LaunchSpec } from "../../../packages/studio-host/src/launchConfig.ts";
import { ServerPool } from "../../../packages/studio-host/src/pool.ts";
import { ReferenceStore } from "../../../packages/studio-host/src/referenceStore.ts";
import { fakeSpec } from "../../../packages/studio-host/src/testing.ts";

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
