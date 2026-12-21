// Phases 2 to 4 of the local Studio host (ui/docs/rehearsal-studio-host-design.md): the built page
// is opened from the real host's loopback listener, not from the mock host. Its Setup tab lists the
// servers the host started; a score picked in the browser is uploaded to the host, shown in View
// and exported as a PDF download; Practice plays the track the host copied from synth-mcp; the
// Coach listens through the browser's (fake) microphone and pushes its audio through the host.
// The servers are the Node fake MCP server of the studio-host tests, so no Python is needed. Run
// `npm run build` first, as for every spec.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, test, type Page } from "@playwright/test";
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
  "synth-mcp": fakeSpec("synth"),
  "pitch-mcp": fakeSpec("pitch"),
  "comparer-mcp": fakeSpec("crash"),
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
  await expect(reports.locator('[data-server="pitch-mcp"]')).toHaveAttribute("data-status", "ready");
  await expect(reports.locator('[data-server="comparer-mcp"]')).toHaveAttribute("data-status", "unavailable");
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

/** The tool calls the page sends on its live socket. */
function liveCalls(page: Page): Array<{ server: string; tool: string; args?: Record<string, unknown> }> {
  const calls: Array<{ server: string; tool: string; args?: Record<string, unknown> }> = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      const message = JSON.parse(String(payload)) as { type?: string; call?: { server: string; tool: string; args?: Record<string, unknown> } };
      if (message.type === "invoke" && message.call !== undefined) calls.push(message.call);
    });
  });
  return calls;
}

/** Picks the fixture score and its soprano part in the context bar. */
async function openSoprano(page: Page, url: string): Promise<void> {
  await page.goto(url);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add scores" }).click();
  await (await chooser).setFiles(SCORE);
  await chooseScore(page, /satb-4bars|Practice SATB/);
  await page.locator("#context-part").selectOption("P1");
}

/** Plays the practice track; the page read it from the host's audio reference. */
async function practice(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "Practice" }).click();
  await expect(page.locator("#practice-play")).toBeEnabled({ timeout: 90_000 });
  await page.locator("#practice-play").click();
  await expect(page.locator("#practice-play")).toHaveText("Pause");
  await page.locator("#practice-play").click();
  await expect(page.locator("#practice-play")).toHaveText("Play");
}

/** Starts a take with the browser microphone, waits for a graded reading, stops and shows the report. */
async function coach(page: Page, reading: RegExp): Promise<void> {
  await page.getByRole("tab", { name: "Coach" }).click();
  await expect(page.locator("#coach-mic-server")).toBeDisabled();
  await expect(page.locator("#coach-mic-browser")).toBeChecked();
  await page.locator("#coach-start").click();
  await expect(page.locator("#coach-listen-badge")).toHaveText("Listening", { timeout: 60_000 });
  await expect(page.locator("#coach-status")).toHaveAttribute("data-status", reading, { timeout: 30_000 });
  await page.locator("#coach-stop").click();
  await expect(page.locator("#coach-report")).toBeVisible({ timeout: 30_000 });
}

test("Practice plays the track the host copied, and the Coach grades the browser microphone through the host", async ({ page }) => {
  const violations = cspViolations(page);
  const calls = liveCalls(page);
  await openSoprano(page, server.url);
  await practice(page);
  await coach(page, /on_pitch/);
  const tools = calls.map((call) => `${call.server}/${call.tool}`);
  expect(tools).toContain("synth-mcp/synthesize");
  expect(tools).toContain("pitch-mcp/push_audio_chunk");
  // The page read the track through the host, and asked for no server microphone.
  expect(tools).not.toContain("synth-mcp/read_audio_chunk");
  expect(calls.filter((call) => call.tool === "start_monitoring").map((call) => call.args?.source)).toEqual(["pushed"]);
  expect(violations).toEqual([]);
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

// The phase 4 exit check with the real synth-mcp and pitch-mcp from this checkout: Practice renders
// and plays a track, and the Coach grades a sung tone from Chromium's fake microphone, which plays
// a WAV of the soprano's first note (D5). Skipped unless uv is on PATH, both servers have their
// environment (`uv sync --frozen --extra dev`) and a soundfont is found (SYNTH_SOUNDFONT_PATH or
// the system's TimGM6mb.sf2).
const SYNTH_MCP = fileURLToPath(new URL("../../../../synth-mcp", import.meta.url));
const PITCH_MCP = fileURLToPath(new URL("../../../../pitch-mcp", import.meta.url));
const SOUNDFONT = process.env.SYNTH_SOUNDFONT_PATH ?? "/usr/share/sounds/sf2/TimGM6mb.sf2";
const practiceReady =
  spawnSync("uv", ["--version"], { stdio: "ignore" }).status === 0 &&
  existsSync(`${SYNTH_MCP}/.venv`) &&
  existsSync(`${PITCH_MCP}/.venv`) &&
  existsSync(SOUNDFONT);

/** A 16-bit mono WAV of a steady sine tone. */
function toneWav(hz: number, seconds: number, rate = 48_000): Buffer {
  const samples = Math.round(rate * seconds);
  const data = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    data.writeInt16LE(Math.round(10_000 * Math.sin((2 * Math.PI * hz * index) / rate)), index * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}


test.describe("with the real synth-mcp and pitch-mcp", () => {
  test.skip(!practiceReady, "synth-mcp or pitch-mcp has no environment in this checkout, or no soundfont was found");
  let realHost: LocalStudioHost;
  let realServer: StudioServer;
  let realRun: string;
  let tone: string;

  test.beforeAll(async () => {
    realRun = mkdtempSync(join(tmpdir(), "studio-host-e2e-practice-"));
    // Outside the run folder, which holds only what the host and the servers write.
    tone = join(mkdtempSync(join(tmpdir(), "studio-host-e2e-tone-")), "d5.wav");
    writeFileSync(tone, toneWav(587.33, 4));
    realHost = createStudioHost({
      config: {
        servers: {
          "synth-mcp": { kind: "checkout", directory: SYNTH_MCP },
          "pitch-mcp": { kind: "checkout", directory: PITCH_MCP },
        },
      },
      outputRoot: realRun,
      store: ReferenceStore.create(realRun),
      env: { ...process.env, SYNTH_SOUNDFONT_PATH: SOUNDFONT },
    });
    realServer = await startStudioServer({ host: realHost, page: readFileSync(PAGE, "utf8") });
  });

  test.afterAll(async () => { // codespell:ignore afterall
    await realServer?.close();
    await realHost?.stop();
    if (realRun !== undefined) rmSync(realRun, { recursive: true, force: true });
    if (tone !== undefined) rmSync(dirname(tone), { recursive: true, force: true });
  });

  test("Practice renders and plays a track, and the Coach grades a sung tone through the host", async () => {
    test.setTimeout(240_000);
    // Its own browser: the fake microphone plays the tone file, which a launch option sets.
    const browser = await chromium.launch({
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${tone}`],
    });
    const page = await browser.newPage();
    try {
      await practiceAndCoach(page);
    } finally {
      await browser.close();
    }
  });

  async function practiceAndCoach(page: Page): Promise<void> {
    const violations = cspViolations(page);
    const calls = liveCalls(page);
    await openSoprano(page, realServer.url);
    await practice(page);
    await coach(page, /on_pitch/);
    expect(calls.filter((call) => call.tool === "push_audio_chunk").length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  }
});
