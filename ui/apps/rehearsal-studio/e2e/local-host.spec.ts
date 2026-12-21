// Phases 2 to 5 of the local Studio host, and the follow-ups (starting pitches) (ui/docs/rehearsal-studio-host-design.md): the built page
// is opened from the real host's loopback listener, not from the mock host. Its Setup tab lists the
// servers the host started; a score picked in the browser is uploaded to the host, shown in View
// and exported as a PDF download; Practice plays the track the host copied from synth-mcp; the
// Coach listens through the browser's (fake) microphone and pushes its audio through the host.
// Phase 5: a page image is uploaded and recognized as a long job (repeat, re-run and cancel), an
// ABC edit becomes the next score version, and two scores are compared; no path crosses the wire.
// The library: a score uploaded to one host is found again by the next host over the same folder;
// a second host over a folder another host holds keeps nothing and says so.
// The servers are the Node fake MCP server of the studio-host tests, so no Python is needed. Run
// `npm run build` first, as for every spec.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { chromium, expect, test, type Page } from "@playwright/test";
import type { ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { stdioConnector } from "../../../packages/studio-host/src/connection.ts";
import { createStudioHost, LocalStudioHost } from "../../../packages/studio-host/src/host.ts";
import { startStudioServer, type StudioServer } from "../../../packages/studio-host/src/http/server.ts";
import type { LaunchSpec } from "../../../packages/studio-host/src/launchConfig.ts";
import { ServerPool } from "../../../packages/studio-host/src/pool.ts";
import { ReferenceStore } from "../../../packages/studio-host/src/referenceStore.ts";
import { ScoreLibrary } from "../../../packages/studio-host/src/library.ts";
import { fakeSpec, zip } from "../../../packages/studio-host/src/testing.ts";

const RENDER_MCP = fileURLToPath(new URL("../../../../render-mcp", import.meta.url));
const SCORE = fileURLToPath(new URL("../../../test/fixtures/satb-4bars.musicxml", import.meta.url));
const PAGE = fileURLToPath(new URL("../../../dist/rehearsal-studio.html", import.meta.url));
const PHOTO = fileURLToPath(new URL("../../../test/fixtures/recognition-photo.png", import.meta.url));
const SECOND_SCORE = fileURLToPath(new URL("../../../test/fixtures/repeat-3bars.musicxml", import.meta.url));
const FAKES: Partial<Record<ServerId, LaunchSpec>> = {
  "omr-mcp": fakeSpec("omr"),
  "render-mcp": fakeSpec("ok"),
  "synth-mcp": fakeSpec("synth"),
  "musicxml-abc-mcp": fakeSpec("abc"),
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
  await expect(reports.locator('[data-server="omr-mcp"]')).toHaveAttribute("data-status", "ready");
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

test("a compressed MusicXML (.mxl) file picked in the browser is unpacked by the host and shown in View", async ({ page }) => {
  const violations = cspViolations(page);
  const folder = mkdtempSync(join(tmpdir(), "studio-host-e2e-mxl-"));
  try {
    const archive = join(folder, "Compressed SATB.mxl");
    writeFileSync(archive, zip([
      { name: "META-INF/container.xml", data: '<container><rootfiles><rootfile full-path="score/satb.musicxml"/></rootfiles></container>' },
      { name: "score/satb.musicxml", data: readFileSync(SCORE) },
    ]));
    await page.goto(server.url);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Add scores" }).click();
    const picker = await chooser;
    expect(await picker.element().getAttribute("accept")).toContain(".mxl");
    await picker.setFiles(archive);
    await chooseScore(page, /Compressed SATB/);
    await page.getByRole("tab", { name: "View", exact: true }).click();
    await expect(page.locator("#score-page > svg")).toBeVisible();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  expect(violations).toEqual([]);
});

/** The tool calls the page sends on its live socket. */
type LiveCall = { server: string; tool: string; args?: Record<string, unknown>; refs?: Record<string, unknown> };

function liveCalls(page: Page): LiveCall[] {
  const calls: LiveCall[] = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      const message = JSON.parse(String(payload)) as { type?: string; call?: LiveCall };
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

/** Asks for the starting pitches in Practice: the notes show, and the clip plays from a data: URL. */
async function startingPitches(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "Practice" }).click();
  await expect(page.locator("#practice-pitches")).toBeEnabled({ timeout: 90_000 });
  await page.locator("#practice-pitches").click();
  // A real synth-mcp renders the clip first, which can take longer than the default wait.
  await expect(page.locator("#practice-pitches-text")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("#practice-pitches-text")).toContainText("Starting pitch");
  await expect(page.locator("#practice-clip")).toHaveAttribute("src", /^data:audio\/wav;base64,UklGR/, { timeout: 30_000 });
}

test("Starting pitches plays the clip the host copied, read through the host and never by the server's id", async ({ page }) => {
  const violations = cspViolations(page);
  const calls = liveCalls(page);
  const received: string[] = [];
  page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => received.push(String(payload))));
  await openSoprano(page, server.url);
  await startingPitches(page);
  const pitches = calls.filter((call) => call.tool === "starting_pitches");
  expect(pitches).toHaveLength(1);
  expect(pitches[0]!.refs).toHaveProperty("musicxml");
  expect(pitches[0]!.args ?? {}).not.toHaveProperty("output_path");
  expect(calls.map((call) => call.tool)).not.toContain("read_audio_chunk");
  // The page saw the host's audio reference, never the fake server's clip id.
  expect(received.join("\n")).not.toContain("fake-clip-");
  expect(received.join("\n")).toMatch(/"audio_id":"ref-[0-9a-f]{32}"/);
  await expect(page.locator("#practice-notice")).not.toContainText("starting pitches are not available");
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

// Phase 5 with fake omr-mcp, render-mcp, musicxml-abc-mcp and comparer-mcp: Import through
// recognition, Edit and Compare in the page, through the host.
test("a score kept in the library is found again after the host restarts, opened and deleted", async ({ browser }) => {
  const libraryFolder = join(mkdtempSync(join(tmpdir(), "studio-host-e2e-library-")), "library");
  const runs: string[] = [];
  const startHost = async () => {
    const run = mkdtempSync(join(tmpdir(), "studio-host-e2e-library-run-"));
    runs.push(run);
    const opened = ScoreLibrary.open(libraryFolder, { maxItemBytes: 16 * 1024 * 1024 });
    expect(opened.notes).toEqual([]);
    const pool = new ServerPool({ resolve: (id) => FAKES[id], connect: stdioConnector({ startTimeoutMs: 10_000 }) });
    const kept = new LocalStudioHost({ pool, store: ReferenceStore.create(run), library: opened.library! });
    return { host: kept, server: await startStudioServer({ host: kept, page: readFileSync(PAGE, "utf8") }) };
  };
  const stopHost = async (running: { host: LocalStudioHost; server: StudioServer }) => {
    await running.server.close();
    await running.host.stop();
  };
  try {
    const first = await startHost();
    const before = await browser.newPage();
    try {
      await before.goto(first.server.url);
      const chooser = before.waitForEvent("filechooser");
      await before.getByRole("button", { name: "Add scores" }).click();
      await (await chooser).setFiles(SCORE);
      await chooseScore(before, /satb-4bars|Practice SATB/);
      await before.locator("#kept-scores > summary").click();
      await expect(before.locator("#kept-scores-list .kept-score")).toHaveCount(1);
    } finally {
      await before.close();
      await stopHost(first);
    }

    // A new host and a new browser profile: only the library folder remembers the score.
    const second = await startHost();
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      const traffic: string[] = [];
      page.on("response", async (response) => {
        if (response.url().includes("/api/")) traffic.push(await response.text().catch(() => ""));
      });
      const violations = cspViolations(page);
      await page.goto(second.server.url);
      const library = page.locator("#kept-scores");
      await expect(library).toBeVisible();
      await library.locator("summary").click();
      const row = library.locator(".kept-score");
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(/satb-4bars|Practice SATB/);
      await expect(row).toContainText("version 1");
      await expect(row.locator(".kept-score-date")).toHaveText(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
      await expect(library).toContainText("of 2 GiB used.");

      await row.getByRole("button", { name: /^Open / }).click();
      await page.getByRole("tab", { name: "View", exact: true }).click();
      await expect(page.locator("#score-page > svg")).toBeVisible();

      page.once("dialog", (dialog) => void dialog.accept());
      await row.getByRole("button", { name: /^Delete / }).click();
      await expect(library.locator(".kept-score")).toHaveCount(0);
      await expect(page.locator("#kept-scores-status")).toHaveText("Deleted 1 score from the library.");
      await expect(page.locator("#active-score")).toHaveText("No score selected.");
      // The page never sees where the library lives.
      expect(traffic.join("\n")).not.toContain(libraryFolder);
      expect(violations).toEqual([]);
    } finally {
      await context.close();
      await stopHost(second);
    }
    // A third host finds nothing: the delete reached the folder.
    const opened = ScoreLibrary.open(libraryFolder, { maxItemBytes: 16 * 1024 * 1024 });
    expect(opened.library?.records()).toEqual([]);
  } finally {
    for (const run of runs) rmSync(run, { recursive: true, force: true });
    rmSync(dirname(libraryFolder), { recursive: true, force: true });
  }
});

test("a second host over a library another host holds says so, keeps nothing, and the library returns after the first stops", async ({ browser }) => {
  const libraryFolder = join(mkdtempSync(join(tmpdir(), "studio-host-e2e-locked-")), "library");
  const runs: string[] = [];
  const running: Array<{ host: LocalStudioHost; server: StudioServer }> = [];
  const startHost = async () => {
    const run = mkdtempSync(join(tmpdir(), "studio-host-e2e-locked-run-"));
    runs.push(run);
    const opened = ScoreLibrary.open(libraryFolder, { maxItemBytes: 16 * 1024 * 1024 });
    expect(opened.notes).toEqual([]);
    const pool = new ServerPool({ resolve: (id) => FAKES[id], connect: stdioConnector({ startTimeoutMs: 10_000 }) });
    const started = new LocalStudioHost({
      pool,
      store: ReferenceStore.create(run),
      ...(opened.library === undefined ? {} : { library: opened.library }),
      ...(opened.unavailable === "in_use" ? { libraryUnavailable: "in_use" as const } : {}),
    });
    const entry = { host: started, server: await startStudioServer({ host: started, page: readFileSync(PAGE, "utf8") }) };
    running.push(entry);
    return { ...entry, kept: opened.library !== undefined };
  };
  const stopHost = async (entry: { host: LocalStudioHost; server: StudioServer }) => {
    running.splice(running.indexOf(entry), 1);
    await entry.server.close();
    await entry.host.stop();
  };
  try {
    const first = await startHost();
    expect(first.kept).toBe(true);
    const uploaded = await first.host.importUpload({ kind: "score", name: "satb-4bars.musicxml", bytes: readFileSync(SCORE) });
    expect(uploaded.ok).toBe(true);
    const files = readdirSync(libraryFolder).sort();

    const second = await startHost();
    expect(second.kept).toBe(false);
    const page = await browser.newPage();
    try {
      const traffic: string[] = [];
      page.on("response", async (response) => {
        if (response.url().includes("/api/")) traffic.push(await response.text().catch(() => ""));
      });
      await page.goto(second.server.url);
      const library = page.locator("#kept-scores");
      await expect(library).toBeVisible();
      await expect(library.locator("summary")).toContainText("not kept this run");
      await library.locator("summary").click();
      await expect(page.locator("#kept-scores-notice")).toHaveText(/Another Studio on this computer is using the library, so scores from this session are not kept\./);
      await expect(page.locator("#kept-scores-list")).toBeHidden();
      // The second host works, but its upload stays in this run.
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Add scores" }).click();
      await (await chooser).setFiles(SECOND_SCORE);
      await chooseScore(page, /repeat-3bars/);
      await expect(page.locator("#kept-scores-notice")).toBeVisible();
      expect(readdirSync(libraryFolder).sort()).toEqual(files);
      expect(traffic.join("\n")).not.toContain(libraryFolder);
      expect(traffic.join("\n")).not.toMatch(/library\.lock|"pid"|"instance"/);
    } finally {
      await page.close();
      await stopHost(second);
    }
    await stopHost(first);

    // Once the first host stopped, a new host gets the library and finds the first host's score.
    const third = await startHost();
    expect(third.kept).toBe(true);
    const context = await browser.newContext();
    const later = await context.newPage();
    try {
      await later.goto(third.server.url);
      const library = later.locator("#kept-scores");
      await library.locator("summary").click();
      await expect(library.locator(".kept-score")).toHaveCount(1);
      await expect(library.locator(".kept-score")).toContainText(/satb-4bars|Practice SATB/);
      await expect(later.locator("#kept-scores-notice")).toBeHidden();
    } finally {
      await context.close();
    }
  } finally {
    for (const entry of [...running]) await stopHost(entry);
    for (const run of runs) rmSync(run, { recursive: true, force: true });
    rmSync(dirname(libraryFolder), { recursive: true, force: true });
  }
});

test.describe("Import, Edit and Compare through the host (phase 5)", () => {
  // Each fake recognition runs for 4 seconds, long enough for the page to cancel it.
  const WORKFLOW_FAKES: Partial<Record<ServerId, LaunchSpec>> = {
    "omr-mcp": { ...fakeSpec("omr"), env: { FAKE_RECOGNITION_MS: "4000" } },
    "render-mcp": fakeSpec("ok"),
    "musicxml-abc-mcp": fakeSpec("abc"),
    "comparer-mcp": fakeSpec("comparer"),
  };
  let workflowHost: LocalStudioHost;
  let workflowServer: StudioServer;
  let workflowRun: string;
  let serverLog: string[];

  test.beforeAll(async () => {
    workflowRun = mkdtempSync(join(tmpdir(), "studio-host-e2e-phase5-"));
    serverLog = [];
    const logs = new PassThrough();
    logs.on("data", (chunk) => serverLog.push(...String(chunk).split("\n")));
    const pool = new ServerPool({
      resolve: (id) => WORKFLOW_FAKES[id],
      connect: stdioConnector({ startTimeoutMs: 10_000, serverLogs: logs }),
    });
    workflowHost = new LocalStudioHost({ pool, store: ReferenceStore.create(workflowRun) });
    workflowServer = await startStudioServer({ host: workflowHost, page: readFileSync(PAGE, "utf8") });
  });

  test.afterAll(async () => { // codespell:ignore afterall
    await workflowServer?.close();
    await workflowHost?.stop();
    if (workflowRun !== undefined) rmSync(workflowRun, { recursive: true, force: true });
  });

  /** Every text frame the page sends on its live socket. */
  function sentFrames(page: Page): string[] {
    const frames: string[] = [];
    page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => frames.push(String(payload))));
    return frames;
  }

  /** Every request body and answer of the HTTP API, as text. */
  function apiTraffic(page: Page): string[] {
    const traffic: string[] = [];
    page.on("response", async (response) => {
      if (!response.url().includes("/api/")) return;
      const request = response.request();
      if (request.postData() !== null && !response.url().includes("/api/import")) traffic.push(request.postData() ?? "");
      traffic.push(await response.text().catch(() => ""));
    });
    page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => traffic.push(String(payload))));
    return traffic;
  }

  function expectPathFree(texts: readonly string[]): void {
    for (const text of texts) {
      expect(text).not.toMatch(/"\/(?:home|tmp|root|Users|var|srv)\//);
      expect(text).not.toContain("file:");
      expect(text).not.toMatch(/data:image|data:application/);
      expect(text).not.toMatch(/fake-job-|fake-diff-|fake-abc-|fake-preview-/);
    }
  }

  async function choosePages(page: Page): Promise<void> {
    await page.getByRole("tab", { name: "Import" }).click();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose page images" }).click();
    await (await chooser).setFiles(PHOTO);
    await expect(page.locator("#recognition-sources")).toContainText("recognition-photo.png");
  }

  test("a page image is uploaded and recognized as a job, repeated, re-run with Audiveris and accepted, with no path on the wire", async ({ page }) => {
    test.setTimeout(90_000);
    const violations = cspViolations(page);
    const calls = liveCalls(page);
    const frames = sentFrames(page);
    const traffic = apiTraffic(page);
    await page.goto(workflowServer.url);
    await choosePages(page);

    await page.getByRole("button", { name: "Recognize pages" }).click();
    await expect(page.locator("#recognition-status")).toContainText("Recognition completed", { timeout: 30_000 });
    // Repeat: the same pages again start a new job.
    await page.getByRole("button", { name: "Recognize pages" }).click();
    await expect(page.locator("#recognition-status")).toContainText("Recognition completed", { timeout: 30_000 });
    // Re-run: the same pages with the other engine.
    await page.getByRole("tab", { name: "Review", exact: true }).click();
    await expect(page.locator("#recognition-photo")).toBeVisible();
    await page.getByRole("button", { name: "Recognize with Audiveris" }).click();
    await expect(page.locator("#recognition-status")).toContainText("Recognition completed", { timeout: 30_000 });
    await page.getByRole("button", { name: "Accept and practice" }).click();
    await expect(page.getByRole("tab", { name: "Practice" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#active-score")).toContainText("version 1");

    const starts = calls.filter((call) => call.tool === "start_recognition");
    expect(starts.map((call) => call.args?.engine)).toEqual(["oemer", "oemer", "audiveris"]);
    for (const start of starts) {
      expect(start.args).not.toHaveProperty("images");
      expect(start.refs?.images).toHaveLength(1);
    }
    expect(calls.map((call) => call.tool)).toEqual(expect.arrayContaining(["get_recognition_job", "get_recognized_score", "get_source_preview"]));
    // Job ids the page held are the host's own.
    for (const call of calls.filter((call) => typeof call.args?.job_id === "string")) expect(call.args?.job_id).toMatch(/^job-[0-9a-f]{32}$/);
    expectPathFree(frames);
    expectPathFree(traffic);
    expect(violations).toEqual([]);
  });

  test("canceling a recognition cancels the job on omr-mcp, and closing the page cancels a running one", async ({ page }) => {
    test.setTimeout(60_000);
    const calls = liveCalls(page);
    await page.goto(workflowServer.url);
    await choosePages(page);
    await page.getByRole("button", { name: "Recognize pages" }).click();
    await expect(page.locator("#recognition-cancel")).toBeEnabled();
    await page.getByRole("button", { name: "Cancel recognition" }).click();
    await expect(page.locator("#recognition-status")).toContainText("canceled");
    expect(calls.map((call) => call.tool)).toContain("cancel_recognition");
    await expect.poll(() => serverLog.filter((line) => line.startsWith("canceled=")).length).toBeGreaterThan(0);

    const before = serverLog.filter((line) => line.startsWith("canceled=")).length;
    await page.getByRole("button", { name: "Recognize pages" }).click();
    await expect(page.locator("#recognition-cancel")).toBeEnabled();
    await page.close();
    await expect.poll(() => serverLog.filter((line) => line.startsWith("canceled=")).length, { timeout: 10_000 }).toBeGreaterThan(before);
  });

  test("an ABC edit becomes the next version of the score, and two scores are compared", async ({ page }) => {
    test.setTimeout(90_000);
    const violations = cspViolations(page);
    const calls = liveCalls(page);
    const frames = sentFrames(page);
    const traffic = apiTraffic(page);
    await page.goto(workflowServer.url);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Add scores" }).click();
    await (await chooser).setFiles([SCORE, SECOND_SCORE]);
    await chooseScore(page, /satb-4bars|Practice SATB/);
    await page.locator("#context-part").selectOption("P1");

    await page.getByRole("tab", { name: "Edit" }).click();
    await page.getByRole("button", { name: "Load ABC" }).click();
    await page.getByRole("button", { name: "Full text" }).click();
    const abc = page.locator("#edit-abc");
    await expect(abc).not.toHaveValue("");
    await abc.fill((await abc.inputValue()).replace("d2", "f2"));
    await expect(page.locator("#edit-validation")).toHaveText("Valid ABC");
    await page.getByRole("button", { name: "Accept selected hunks" }).click();
    await expect(page.locator("#edit-status")).toContainText("Accepted 1 of 1");
    await expect(page.locator("#active-score")).toContainText("version 2");
    const apply = calls.find((call) => call.tool === "apply_abc_edit");
    expect(apply?.args?.return).toBe("inline");

    await page.getByRole("tab", { name: "Compare" }).click();
    await page.locator("#compare-counterpart").selectOption({ label: "repeat-3bars" });
    await page.getByRole("button", { name: "Compare editions" }).click();
    await expect(page.locator("#compare-differences > li")).toHaveCount(1, { timeout: 30_000 });
    const tools = calls.map((call) => call.tool);
    expect(tools).toEqual(expect.arrayContaining(["musicxml_to_abc", "validate_abc", "apply_abc_edit", "compare_scores", "get_diff_scores"]));
    for (const call of calls.filter((call) => call.tool === "get_diff_scores")) expect(call.args?.diff_id).toMatch(/^ref-[0-9a-f]{32}$/);
    expectPathFree(frames);
    expect(traffic.join("\n")).not.toMatch(/fake-diff-|fake-abc-|\/fake\/output/);
    expect(violations).toEqual([]);
  });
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
    await startingPitches(page);
    await coach(page, /on_pitch/);
    expect(calls.filter((call) => call.tool === "push_audio_chunk").length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  }
});
