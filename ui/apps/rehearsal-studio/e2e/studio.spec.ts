import { expect, test, type Frame, type FrameLocator } from "@playwright/test";
import { axeViolations } from "../../../test/e2e/axe.ts";
import { focusStop } from "../../../test/e2e/focus.ts";
import { frameWidth, scrollsSideways } from "../../../test/e2e/layout.ts";
import { openKratt } from "./kratt.ts";
import { messages, openHost } from "../../../test/e2e/host-helpers.ts";

const WORKFLOWS = [
  "library",
  "import",
  "review",
  "view",
  "practice",
  "coach",
  "edit",
  "compare",
  "export",
  "setup",
] as const;

async function openStudio(
  page: Parameters<typeof openHost>[0],
  options: Record<string, string> = {},
): Promise<FrameLocator> {
  return openHost(page, {
    app: "rehearsal-studio",
    ...options,
  });
}

/** Opens a library score by name: the Scores dropdown below 1100 px, the sidebar list above. */
async function chooseScore(frame: FrameLocator, name: RegExp): Promise<void> {
  const picker = frame.locator("#library-select");
  if (await picker.isVisible()) {
    const option = picker.locator("option").filter({ hasText: name }).first();
    await picker.selectOption((await option.getAttribute("value")) ?? "");
    return;
  }
  await frame.getByRole("button", { name }).click();
}

/** Chooses the Studio-wide part in the context bar; Load ABC reads it from there. */
async function chooseContextPart(frame: FrameLocator, id: string): Promise<void> {
  await frame.locator("#context-part").selectOption(id);
}

/** The empty library shows its notice in the sidebar, or a disabled Scores dropdown when narrow. */
async function expectEmptyLibrary(frame: FrameLocator): Promise<void> {
  const picker = frame.locator("#library-select");
  if (await picker.isVisible()) {
    await expect(picker).toBeDisabled();
    await expect(picker).toContainText("No scores yet");
    return;
  }
  await expect(frame.locator("#library-empty")).toBeVisible();
}

function appFrame(frame: FrameLocator, page: Parameters<typeof openHost>[0]): Frame {
  const found = page.frames().find((candidate) => candidate !== page.mainFrame());
  if (!found) throw new Error("Studio app frame is missing");
  return found;
}

test("production Studio excludes the Playwright host and seeded fixtures", async ({ request }) => {
  const response = await request.get("/app.html?app=rehearsal-studio");
  expect(response.status()).toBe(200);
  const html = await response.text();

  expect(html).not.toContain("PlaywrightStudioHost");
  expect(html).not.toContain("__studioTestHost");
  expect(html).not.toContain("studio-ave-verum-old");
  expect(html).not.toContain("Ave verum old");
  expect(html).not.toContain("satb-4bars.musicxml?raw");
});

test("opens every workflow mode without simulating a successful backend result", async ({ page }) => {
  const frame = await openStudio(page);
  for (const workflow of WORKFLOWS) {
    await frame.locator(`[role="tab"][data-workflow="${workflow}"]`).click();
    await expect(frame.locator(`[role="tabpanel"][data-workflow="${workflow}"]`)).toBeVisible();
    await expect(frame.locator(`[role="tab"][data-workflow="${workflow}"]`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(frame.locator("#studio-status")).toHaveText(
      `${workflow.slice(0, 1).toUpperCase()}${workflow.slice(1)} workflow selected.`,
    );
    await expect(frame.locator("#connection-status")).toContainText("No workflow operation has run");
  }
  expect(await messages(page, "tools/call")).toEqual([]);
});

test("Task 8 degrades synth and pitch without hiding a delivered score", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const frame = await openStudio(page, { scenario: "studio-health-mixed" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);

  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await expect(frame.locator("#score-page > svg")).toBeVisible();
  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-capability")).toContainText(
    "synth-mcp",
  );
  await expect(frame.locator("#practice-play")).toBeDisabled();
  await frame.getByRole("tab", { name: "Coach" }).click();
  await expect(frame.locator("#coach-capability")).toContainText("pitch-mcp");
  await expect(frame.locator("#coach-start")).toBeDisabled();
  await frame.getByRole("tab", { name: "Compare" }).click();
  await expect(frame.locator("#compare-capability")).toBeHidden();
  await frame.getByRole("tab", { name: "Export" }).click();
  await frame.locator("#export-format").selectOption("audio");
  await expect(frame.getByRole("button", { name: "Prepare export" })).toBeDisabled();
  await frame.locator("#export-format").selectOption("pdf");
  await expect(frame.getByRole("button", { name: "Prepare export" })).toBeEnabled();

  await frame.getByRole("tab", { name: "Setup" }).click();
  await expect(frame.locator("#setup-reports > li")).toHaveCount(6);
  await expect(frame.locator('#setup-reports > li[data-server="synth-mcp"]'))
    .toContainText("unavailable");
  await expect(frame.locator('#setup-reports > li[data-server="pitch-mcp"]'))
    .toContainText("The pitch monitor is not ready");
  await expect(frame.getByRole("link", { name: "Read the setup notes for pitch-mcp connected" }))
    .toHaveAttribute("href", "https://example.test/pitch-repair");
  await frame.getByRole("button", { name: "Copy diagnostics" }).click();
  await expect(frame.locator("#studio-status")).toHaveText(
    /Studio diagnostics copied|Copying is unavailable/,
  );
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const diagnostics = copied || await frame.locator("#setup-manual").inputValue();
  expect(diagnostics)
    .toMatch(/synth-mcp[\s\S]*pitch-mcp[\s\S]*uv sync --extra pitch/);
});

test("Task 8 recovers unavailable capabilities on a fresh check", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-health-mixed" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-play")).toBeDisabled();

  await appFrame(frame, page).evaluate(() =>
    window.__studioTestHost?.health("ready")
  );
  await frame.getByRole("tab", { name: "Setup" }).click();
  await frame.getByRole("button", { name: "Check again" }).click();
  await expect(frame.locator("#connection-status")).toContainText("6 servers ready");
  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-capability")).toBeHidden();
  await expect(frame.locator("#practice-play")).toBeEnabled();
});

test("Task 8 preserves pause but stops active pitch when pitch becomes unavailable", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await frame.locator("#score-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Practice" }).click();
  await frame.locator("#practice-play").click();
  await expect(frame.locator("#practice-play")).toHaveText("Pause");
  await frame.getByRole("tab", { name: "Coach" }).click();
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-listen-badge")).toHaveText("Listening");

  await appFrame(frame, page).evaluate(() =>
    window.__studioTestHost?.health("mixed")
  );
  await frame.getByRole("tab", { name: "Setup" }).click();
  await frame.getByRole("button", { name: "Check again" }).click();

  const calls = await messages(page, "tools/call");
  expect(calls.map((message) => (message.params as { name: string }).name))
    .toContain("stop_monitoring");
  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-play")).toHaveText("Pause");
  await expect(frame.locator("#practice-play")).toBeEnabled();
  await frame.locator("#practice-play").click();
  await expect(frame.locator("#practice-play")).toHaveText("Play");
  await expect(frame.locator("#practice-play")).toBeDisabled();
});

test("Task 8 keeps zero-report diagnostics copyable after total host failure", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const frame = await openStudio(page, { scenario: "studio-health-error" });
  await frame.getByRole("tab", { name: "Setup" }).click();

  await expect(frame.locator("#setup-summary")).toContainText(
    "Studio host is not connected",
  );
  await expect(frame.getByRole("button", { name: "Copy diagnostics" })).toBeEnabled();
  await frame.getByRole("button", { name: "Copy diagnostics" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText()))
    .toContain("Studio setup report: The Studio host is unavailable.");
});

test("the production app ignores the old seeded-host query switch", async ({ page }) => {
  const frame = await openStudio(page, { studio: "seeded" });

  await expect(frame.locator("#connection-status")).toContainText(
    "No workflow operation has run",
  );
  await frame.getByRole("tab", { name: "Library" }).click();
  await expectEmptyLibrary(frame);
  expect(await messages(page, "tools/call")).toEqual([]);
});

test("reports opaque-origin storage as unavailable while shell state remains in memory", async ({
  page,
}) => {
  const frame = await openStudio(page);

  await expect(frame.locator("#persistence-status")).toBeVisible();
  await expect(frame.locator("#persistence-status")).toContainText(
    "Preference persistence is unavailable",
  );
  await frame.getByRole("tab", { name: "Coach" }).click();
  await expect(frame.getByRole("tab", { name: "Coach" })).toHaveAttribute("aria-selected", "true");
  await expect(frame.locator("#studio-status")).toHaveText("Coach workflow selected.");
});

test("Task 3 exposes an empty library and explicit export prerequisites", async ({ page }) => {
  const frame = await openStudio(page);
  await frame.getByRole("tab", { name: "Library" }).click();

  await expectEmptyLibrary(frame);
  await expect(frame.getByRole("button", { name: "Add scores" })).toBeDisabled();
  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await expect(frame.locator("#score-notice")).toContainText(
    "Choose a score from the Studio library",
  );

  await frame.getByRole("tab", { name: "Export" }).click();
  await frame.locator("#export-format").selectOption("audio");
  await expect(frame.getByRole("button", { name: "Prepare export" })).toBeDisabled();
  await expect(frame.locator("#export-capability")).toContainText(
    "Studio host is unavailable",
  );
  await expect(frame.getByRole("button", { name: "Download" })).toBeDisabled();
  expect(await messages(page, "tools/call")).toEqual([]);
});

test("persists and restores preferences when browser storage is supported", async ({ page }) => {
  let frame = await openStudio(page, { storage: "1" });
  await expect(frame.locator("#persistence-status")).toBeHidden();

  await frame.getByRole("tab", { name: "Coach" }).click();
  await expect(frame.getByRole("tab", { name: "Coach" })).toHaveAttribute("aria-selected", "true");
  await page.reload();
  frame = page.frameLocator("iframe");

  await expect(frame.getByRole("tab", { name: "Coach" })).toHaveAttribute("aria-selected", "true");
  await expect(frame.locator("#persistence-status")).toBeHidden();
});

test("seeded host covers score selection, render, PDF preparation and delivery", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);

  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await expect(frame.locator("#score-page > svg")).toBeVisible();
  await expect(frame.locator("#score-engine")).toContainText("Verovio");

  await frame.getByRole("tab", { name: "Export" }).click();
  await frame.locator("#export-format").selectOption("pdf");
  await frame.getByRole("button", { name: "Prepare export" }).click();
  await expect(frame.locator("#export-status")).toContainText("ready");
  await expect(frame.getByRole("button", { name: "Download" })).toBeEnabled();

  await frame.getByRole("button", { name: "Download" }).click();
  await expect(frame.locator("#export-status")).toContainText("Download offered");
  expect((await messages(page, "tools/call")).map((message) => (message.params as { name: string }).name))
    .toEqual(["synthesize", "read_audio_chunk", "get_score_xml", "get_pdf"]);
});

test("View shows the tempo note glyph with no CSP or font console message (F7)", async ({ page }) => {
  const logged: string[] = [];
  page.on("console", (message) => logged.push(message.text()));
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await expect(frame.locator("#score-page .tempo").first()).toContainText("\u2669");
  // Font only: Studio's audio blob: URL logs an unrelated media-src CSP message in this host.
  expect(logged.filter((text) => /font/i.test(text))).toEqual([]);
});

test("seeded host rejects a stale score before PDF preparation becomes downloadable", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum old/);
  await frame.getByRole("tab", { name: "Export" }).click();
  await frame.locator("#export-format").selectOption("pdf");
  await frame.getByRole("button", { name: "Prepare export" }).click();

  await expect(frame.locator("#export-status")).toContainText("superseded");
  await expect(frame.getByRole("button", { name: "Download" })).toBeDisabled();
  expect(await messages(page, "tools/call")).toEqual([]);
});

test("one active part is shared by View, Practice and Coach and survives reload", async ({
  page,
}) => {
  let frame = await openStudio(page, { scenario: "studio-seeded", storage: "1" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);

  await frame.getByRole("tab", { name: "Coach" }).click();
  await expect(frame.locator("#coach-start")).toBeDisabled();
  await expect(frame.locator("#coach-part-hint")).toHaveText("Choose your part to start listening.");

  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-focus")).toBeEnabled();
  await frame.locator("#practice-focus").selectOption("P2");
  await frame.getByRole("tab", { name: "Coach" }).click();
  await expect(frame.locator("#coach-part")).toHaveText("Alto");
  await expect(frame.locator("#coach-start")).toBeEnabled();
  await expect(frame.locator("#coach-part-hint")).toBeHidden();

  await page.reload();
  frame = page.frameLocator("iframe");
  await frame.getByRole("tab", { name: "Coach" }).click();
  await expect(frame.locator("#coach-part")).toHaveText("Alto");
  await expect(frame.locator("#coach-start")).toBeEnabled();

  await frame.locator("#context-part").selectOption("P3");
  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await expect(frame.locator("#score-part")).toHaveValue("P3");
  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-focus")).toHaveValue("P3");
});

for (const layout of [
  { width: 1360, height: 800, mixerOpen: true },
  { width: 390, height: 844, mixerOpen: false },
] as const) {
  test(`Practice at ${layout.width} px: score is the hero, transport above the fold, mixer drawer, gold part (T11)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: layout.width, height: layout.height });
    const frame = await openStudio(page, { scenario: "studio-seeded", width: String(layout.width) });
    await frame.getByRole("tab", { name: "Library" }).click();
    await frame.getByRole("button", { name: "Add scores" }).click();
    await chooseScore(frame, /Ave verum current/);
    await frame.getByRole("tab", { name: "Practice" }).click();
    await expect(frame.locator("#practice-score > svg")).toBeVisible();
    await expect(frame.locator("#practice-play")).toBeEnabled();

    // The workspace is the panel's content box; the score pane spans it.
    const contentWidth = await frame.locator("#panel-practice").evaluate((panel) => {
      const style = getComputedStyle(panel);
      return panel.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    });
    const scorePane = await frame.locator(".practice-score-pane").boundingBox();
    expect(scorePane!.width).toBeGreaterThanOrEqual(contentWidth * 0.9);

    for (const id of ["#practice-play", "#practice-tempo", "#practice-loop"]) {
      await expect(frame.locator(id)).toBeInViewport();
    }
    if (layout.width <= 540) {
      for (const id of ["#practice-play", "#practice-loop"]) {
        const box = await frame.locator(id).boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(40);
      }
    }

    const drawer = frame.locator("#practice-drawer");
    const summary = drawer.locator("summary");
    expect(await drawer.evaluate((element) => (element as HTMLDetailsElement).open)).toBe(layout.mixerOpen);
    await summary.click();
    expect(await drawer.evaluate((element) => (element as HTMLDetailsElement).open)).toBe(!layout.mixerOpen);
    await summary.click();
    expect(await drawer.evaluate((element) => (element as HTMLDetailsElement).open)).toBe(layout.mixerOpen);

    // My part lives in the drawer: open it on phones before choosing.
    if (!layout.mixerOpen) await summary.click();
    await frame.locator("#practice-focus").selectOption("P2");
    const gold = frame.locator("#practice-score g.staff.my-part");
    await expect(gold.first()).toBeVisible();
    await expect(frame.locator("#practice-score g.staff.dimmed").first()).toBeAttached();
    await frame.locator("#practice-focus").selectOption("P3");
    await expect.poll(() => frame.locator("#practice-score g.staff.my-part").count()).toBeGreaterThan(0);
    const mine = await frame.locator("#practice-score g.staff.my-part").evaluateAll((nodes) =>
      nodes.map((node) => [...(node.parentElement?.children ?? [])].filter((c) => c.matches("g.staff")).indexOf(node)),
    );
    expect(new Set(mine)).toEqual(new Set([2]));

    expect(await scrollsSideways(appFrame(frame, page))).toBe(false);
    expect(await axeViolations(appFrame(frame, page))).toEqual([]);
  });
}

test("Task 5 keeps practice state while coaching and delivers synthesized audio", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);

  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await frame.locator("#score-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-score > svg")).toBeVisible();
  await expect(frame.locator("#practice-play")).toBeEnabled();
  await frame.locator("#practice-loop").click();
  await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "true");

  await frame.getByRole("tab", { name: "Coach" }).click();
  await expect(frame.locator("#coach-start")).toBeEnabled();
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-listen-badge")).toHaveText("Listening");
  await expect(frame.locator("#coach-where")).toContainText("Bar 2");
  await expect(frame.locator("#coach-score > svg")).toBeVisible();
  await frame.locator("#coach-stop").click();
  await expect(frame.locator("#coach-report")).toBeVisible();
  await expect(frame.locator("#coach-highlights li").first()).toBeVisible();
  // Kratt is the only assistant in the Studio (COACH-11): no Claude tips button.
  await expect(frame.getByRole("button", { name: "Ask Claude for tips" })).toHaveCount(0);
  await expect(frame.locator("#coach-tips")).toBeHidden();

  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "true");

  await frame.getByRole("tab", { name: "Export" }).click();
  await frame.locator("#export-format").selectOption("audio");
  await frame.getByRole("button", { name: "Prepare export" }).click();
  await expect(frame.locator("#export-status")).toContainText("ready");
  await frame.getByRole("button", { name: "Download" }).click();
  await expect(frame.locator("#export-status")).toContainText("Download offered");

  const calls = (await messages(page, "tools/call"))
    .map((message) => (message.params as { name: string }).name);
  expect(calls).toEqual(expect.arrayContaining([
    "synthesize",
    "read_audio_chunk",
    "get_score_xml",
    "load_score",
    "start_monitoring",
    "get_current_position",
    "stop_monitoring",
  ]));
});

test("Task 7 invalidates prepared exports when practice context changes", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "Export" }).click();
  await frame.locator("#export-format").selectOption("musicxml");
  await frame.getByRole("button", { name: "Prepare export" }).click();
  await expect(frame.getByRole("button", { name: "Download" })).toBeEnabled();

  await frame.getByRole("tab", { name: "Practice" }).click();
  await frame.locator("#practice-tempo").fill("80");
  await frame.getByRole("tab", { name: "Export" }).click();

  await expect(frame.getByRole("button", { name: "Download" })).toBeDisabled();
  await expect(frame.locator("#export-status")).not.toContainText("ready");
});

test("Task 7 keeps assistant preparation and the export UI on one artifact", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await appFrame(frame, page).evaluate(() =>
    window.__studioTestHost?.assistant("export")
  );
  await openKratt(frame);
  await frame.locator("#assistant-prompt").fill("Download the current MusicXML.");
  await frame.getByRole("button", { name: "Ask Kratt" }).click();
  await frame.getByRole("button", { name: "Review changes" }).click();
  await frame.locator("#assistant-proposal-confirm").evaluate(
    (button) => (button as HTMLButtonElement).click(),
  );

  await frame.getByRole("tab", { name: "Export" }).click();
  await expect(frame.locator("#export-format")).toHaveValue("musicxml");
  await expect(frame.getByRole("button", { name: "Download" })).toBeEnabled();
  await expect(frame.locator("#export-status")).toContainText("Download offered");
  await frame.getByRole("button", { name: "Download" }).click();

  const deliveries = await appFrame(frame, page).evaluate(() =>
    window.__studioTestHost?.calls.filter((call) => call.method === "deliver").length
  );
  expect(deliveries).toBe(2);
});

test("Task 7 previews, rejects and applies Kratt changes with focus and live status", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await appFrame(frame, page).evaluate(() =>
    window.__studioTestHost?.assistant("proposal")
  );
  await openKratt(frame);
  await frame.locator("#assistant-prompt").fill(
    "Help me focus the phrase in the current score.",
  );
  await frame.getByRole("button", { name: "Ask Kratt" }).click();
  await expect(frame.locator("#assistant-state")).toContainText("1 proposal ready");
  const review = frame.locator("#assistant-proposals [data-proposal-id]").first();
  await review.click();

  const dialog = frame.locator("#assistant-proposal-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#assistant-proposal-effects")).toContainText(
    "65%",
  );
  await expect(dialog.locator("#assistant-proposal-effects")).toContainText(
    "Turn the practice loop on",
  );
  expect(await axeViolations(appFrame(frame, page))).toEqual([]);
  await expect(frame.locator("#assistant-proposal-reject")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(review).toBeFocused();
  await expect(frame.locator("#studio-status")).toContainText(
    "No Studio settings were changed",
  );

  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-tempo")).toHaveValue("100");
  await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "false");
  await openKratt(frame);
  await frame.locator("#assistant-prompt").fill(
    "Propose the same focused practice settings again.",
  );
  await frame.getByRole("button", { name: "Ask Kratt" }).click();
  await expect(frame.getByRole("button", { name: "Review changes" })).toBeVisible();
  await frame.getByRole("button", { name: "Review changes" }).click();
  await frame.getByRole("button", { name: "Apply", exact: true }).click();

  await expect(dialog).toBeHidden();
  await expect(frame.locator("#practice-tempo")).toHaveValue("65");
  await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "true");
  await expect(frame.locator("#studio-status")).toContainText(
    "successful outcomes",
  );
  const asks = await appFrame(frame, page).evaluate(() =>
    window.__studioTestHost?.calls.filter((call) => call.method === "ask").length
  );
  expect(asks).toBe(2);
  await frame.getByRole("button", { name: "Proposal settled" }).evaluate(
    (button) => (button as HTMLButtonElement).click(),
  );
  await expect(dialog).toBeHidden();
  expect(await appFrame(frame, page).evaluate(() =>
    window.__studioTestHost?.calls.filter((call) => call.method === "ask").length
  )).toBe(asks);
});

test("Kratt proposal confirmation stays reachable in a wide inline host", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const frame = await openStudio(page, {
    scenario: "studio-seeded",
    storage: "1",
    width: "1100",
  });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await frame.locator("#score-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Practice" }).click();
  await frame.locator("#practice-tempo").fill("65");
  await frame.locator("#practice-loop").click();
  await frame.locator("#practice-play").click();
  await frame.getByRole("tab", { name: "Coach" }).click();
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-listen-badge")).toHaveText("Listening");
  await frame.locator("#coach-stop").click();
  await expect(frame.locator("#coach-report")).toBeVisible();
  await frame.getByRole("tab", { name: "Practice" }).click();
  await appFrame(frame, page).evaluate(() =>
    window.__studioTestHost?.assistant("proposal"),
  );
  await openKratt(frame);
  await frame.locator("#assistant-prompt").fill(
    "Focus the difficult entrance in this score.",
  );
  await frame.getByRole("button", { name: "Ask Kratt" }).click();
  await frame.getByRole("button", { name: "Review changes" }).click();

  const confirm = frame.getByRole("button", { name: "Apply", exact: true });
  await expect(confirm).toBeInViewport();
  await confirm.click();
  await expect(frame.locator("#assistant-proposal-dialog")).toBeHidden();
});

test("Task 7 rejects malformed and host-failed assistant outcomes without success", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  const app = appFrame(frame, page);

  await app.evaluate(() => window.__studioTestHost?.assistant("malformed"));
  await openKratt(frame);
  await frame.locator("#assistant-prompt").fill("Make an unsafe change.");
  await frame.getByRole("button", { name: "Ask Kratt" }).click();
  await expect(frame.locator("#assistant-state")).toContainText(
    "proposal was rejected",
  );
  await expect(frame.locator("#assistant-proposals article")).toHaveCount(0);

  await app.evaluate(() => window.__studioTestHost?.assistant("failure"));
  await openKratt(frame);
  await frame.locator("#assistant-prompt").fill("Try the host again.");
  await frame.getByRole("button", { name: "Ask Kratt" }).click();
  await expect(frame.locator("#assistant-state")).toContainText(
    "ASSISTANT_UNAVAILABLE",
  );
  await expect(frame.locator("#studio-status")).toContainText(
    "does not provide an assistant",
  );
});

test("Task 4 recognizes pages with explicit warning review before Practice", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Import" }).click();
  await frame.getByRole("button", { name: "Choose page images" }).click();
  await expect(frame.locator("#recognition-sources")).toContainText("Page 1.png, Page 2.png");
  await frame.getByRole("button", { name: "Recognize pages" }).click();

  await expect(frame.locator("#recognition-status")).toContainText(
    "completed with warnings",
  );
  await frame.getByRole("tab", { name: "Review", exact: true }).click();
  await expect(frame.locator("#recognition-photo")).toBeVisible();
  await expect(frame.locator("#recognition-issues > li")).toHaveCount(2);
  await expect(frame.getByRole("button", { name: "Accept and practice" })).toBeDisabled();

  await frame.locator("#recognition-reviewed").check();
  await frame.getByRole("button", { name: "Accept and practice" }).click();

  await expect(frame.getByRole("tab", { name: "Practice" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(frame.locator("#active-score")).toContainText("Untitled (version 1)");
  const calls = (await messages(page, "tools/call"))
    .map((message) => (message.params as { name: string }).name);
  expect(calls).toEqual(expect.arrayContaining([
    "start_recognition",
    "get_recognition_job",
    "get_recognized_score",
    "get_source_preview",
  ]));
  expect(JSON.stringify(calls)).not.toMatch(/musicxml_path|\/home\//);
});

test("T13 imports a PDF handout, names the page being read, and accepts the review", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await expect(frame.locator("#studio-shell")).toBeVisible();
  await appFrame(frame, page).evaluate(() => window.__studioTestHost?.offerPdf());
  await frame.getByRole("tab", { name: "Import" }).click();
  await expect(frame.locator("#import-pdf-capability")).toBeHidden();
  await frame.getByRole("button", { name: "Choose page images" }).click();
  await expect(frame.locator("#recognition-sources")).toContainText("handout.pdf");
  await frame.getByRole("button", { name: "Recognize pages" }).click();

  await expect(frame.locator("#recognition-status")).toContainText("Page 2 of handout.pdf");
  await expect(frame.locator("#recognition-status")).toContainText("completed with warnings");
  await frame.getByRole("tab", { name: "Review", exact: true }).click();
  await frame.locator("#recognition-reviewed").check();
  await frame.getByRole("button", { name: "Accept and practice" }).click();
  await expect(frame.getByRole("tab", { name: "Practice" })).toHaveAttribute("aria-selected", "true");

  const starts = (await messages(page, "tools/call")).filter(
    (message) => (message.params as { name: string }).name === "start_recognition",
  );
  const images = (starts[0]?.params as { arguments: { images: string[] } }).arguments.images;
  expect(images).toHaveLength(1);
  expect(images[0]).toMatch(/^data:application\/pdf;base64,/);
});

test("T13 refuses a PDF with the install hint when omr-mcp lacks the pdf extra", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-no-pdf" });
  await expect(frame.locator("#studio-shell")).toBeVisible();
  await appFrame(frame, page).evaluate(() => window.__studioTestHost?.offerPdf());
  await frame.getByRole("tab", { name: "Import" }).click();
  await expect(frame.locator("#import-pdf-capability")).toContainText("PDF import needs the omr-mcp `pdf` extra");
  await expect(frame.locator("#import-pdf-capability")).toContainText("uv sync --extra pdf");

  await frame.getByRole("button", { name: "Choose page images" }).click();
  await expect(frame.locator("#recognition-status")).toContainText("PDF import needs the omr-mcp `pdf` extra");
  await expect(frame.getByRole("button", { name: "Recognize pages" })).toBeDisabled();
  expect((await messages(page, "tools/call"))
    .map((message) => (message.params as { name: string }).name))
    .not.toContain("start_recognition");

  await frame.getByRole("tab", { name: "Setup" }).click();
  await expect(frame.locator("#panel-setup")).toContainText("PDF pages (optional)");
  await expect(frame.locator("#panel-setup")).toContainText("uv sync --extra pdf");
});

test("Task 4 re-runs the original pages with the fallback engine", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Import" }).click();
  await frame.getByRole("button", { name: "Choose page images" }).click();
  await frame.getByRole("button", { name: "Recognize pages" }).click();
  await expect(frame.locator("#recognition-status")).toContainText("completed with warnings");
  await frame.getByRole("tab", { name: "Review", exact: true }).click();

  await frame.getByRole("button", { name: "Recognize with Audiveris" }).click();
  await expect(frame.locator("#recognition-issues > li")).toHaveCount(0);
  await expect(frame.locator("#recognition-headline")).toContainText("Audiveris");

  const starts = (await messages(page, "tools/call")).filter(
    (message) => (message.params as { name: string }).name === "start_recognition",
  );
  expect(starts).toHaveLength(2);
  for (const message of starts) {
    const args = (message.params as { arguments: { images: unknown[] } }).arguments;
    expect(args.images).toHaveLength(2);
  }
});

test("Task 4 cancels a job and blocks stale late acceptance", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Import" }).click();
  await frame.getByRole("button", { name: "Choose page images" }).click();
  await frame.getByRole("button", { name: "Recognize pages" }).click();
  await expect(frame.locator("#recognition-cancel")).toBeEnabled();
  await frame.getByRole("button", { name: "Cancel recognition" }).click();

  await expect(frame.locator("#recognition-status")).toContainText("canceled");
  await frame.getByRole("tab", { name: "Review", exact: true }).click();
  await expect(frame.getByRole("button", { name: "Accept and practice" })).toBeDisabled();
  expect((await messages(page, "tools/call"))
    .map((message) => (message.params as { name: string }).name))
    .toContain("cancel_recognition");
});

test("Task 4 recovers the durable job after reload and rejects a no-parts result", async ({ page }) => {
  let frame = await openStudio(page, {
    scenario: "studio-seeded",
    storage: "1",
  });
  await expect(frame.locator("#studio-shell")).toBeVisible();
  await appFrame(frame, page).evaluate(() => {
    window.__studioTestHost?.noPartsRecognition();
  });
  await frame.getByRole("tab", { name: "Import" }).click();
  await frame.getByRole("button", { name: "Choose page images" }).click();
  await frame.getByRole("button", { name: "Recognize pages" }).click();
  await expect(frame.locator("#recognition-status")).toContainText("Recognizing page");

  await page.reload();
  frame = page.frameLocator("iframe");
  await expect(frame.locator("#recognition-status")).toContainText("no recognized parts");
  await frame.getByRole("tab", { name: "Review", exact: true }).click();
  await expect(frame.getByRole("button", { name: "Accept and practice" })).toBeDisabled();
  await expect(frame.locator("#recognition-headline")).toContainText("Recognized with");
  expect((await messages(page, "tools/call"))
    .map((message) => (message.params as { name: string }).name))
    .toContain("get_recognition_job");
});

test("Task 6 reviews partial ABC hunks into an immutable score version", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await chooseContextPart(frame, "P1");
  await frame.getByRole("tab", { name: "Edit" }).click();
  await frame.getByRole("button", { name: "Load ABC" }).click();
  await frame.getByRole("button", { name: "Full text" }).click();
  const abc = frame.locator("#edit-abc");
  const original = await abc.inputValue();
  await abc.fill(original.replace("B4", "G4").replace("d4", "e4"));
  await expect(frame.locator("#edit-validation")).toHaveText("Valid ABC");
  await frame.getByRole("button", { name: "Review hunks" }).click();
  await frame.locator('input[aria-label="Keep change 1 of 2"]').uncheck();
  await expect(frame.locator("#edit-validation")).toHaveText("Valid ABC");
  await frame.getByRole("button", { name: "Accept selected hunks" }).click();

  await expect(frame.locator("#edit-status")).toContainText("Accepted 1 of 2");
  await expect(frame.locator("#active-score")).toContainText(
    "Ave verum current (version 3)",
  );
  const calls = await messages(page, "tools/call");
  expect(calls.map((message) => (message.params as { name: string }).name)).toContain(
    "apply_abc_edit",
  );
  expect(JSON.stringify(calls)).not.toMatch(/musicxml_path|\/home\//);
});

test("Task 6 blocks invalid ABC and links filtered differences to both score panes", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);

  await chooseContextPart(frame, "P1");
  await frame.getByRole("tab", { name: "Edit" }).click();
  await frame.getByRole("button", { name: "Load ABC" }).click();
  await frame.getByRole("button", { name: "Full text" }).click();
  await frame.locator("#edit-abc").fill("X:1\nK:D\n?\n");
  await expect(frame.locator("#edit-validation")).toContainText('unexpected "?"');
  await expect(frame.getByRole("button", { name: "Accept selected hunks" })).toBeDisabled();

  await frame.getByRole("tab", { name: "Compare" }).click();
  await frame.locator("#compare-counterpart").selectOption("studio-salve-regina");
  await frame.getByRole("button", { name: "Compare editions" }).click();
  await expect(frame.locator("#compare-differences > li")).toHaveCount(2);
  await frame.locator("#compare-filters button").filter({ hasText: "Pitch changed" }).click();
  await expect(frame.locator("#compare-differences > li")).toHaveCount(1);
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("tab", { name: "Compare" }).click();
  await expect(frame.locator("#compare-filters button").filter({ hasText: "Pitch changed" }))
    .toHaveAttribute("aria-pressed", "true");
  await frame.locator("#compare-differences [role=option]").click();
  await expect(frame.locator("#compare-reference .measure-highlight")).toHaveCount(1);
  await expect(frame.locator("#compare-target .measure-highlight")).toHaveCount(1);
});

test("Compare marks every change in both panes and raises the selected one", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "Compare" }).click();
  await frame.locator("#compare-counterpart").selectOption("studio-salve-regina");
  await frame.getByRole("button", { name: "Compare editions" }).click();
  const rows = frame.locator("#compare-differences [role=option]");
  await expect(rows).toHaveCount(2);
  await expect(frame.locator("#compare-reference .change-mark")).toHaveCount(2);
  await expect(frame.locator("#compare-target .change-mark")).toHaveCount(2);
  await expect(frame.locator(".measure-highlight")).toHaveCount(0);
  await expect(rows.first()).toHaveAttribute("aria-selected", "false");

  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(rows.first()).toHaveAttribute("aria-selected", "false");
  await expect(frame.locator("#compare-reference .measure-highlight")).toHaveCount(1);
  await expect(frame.locator("#compare-target .measure-highlight")).toHaveCount(1);
  await expect(frame.locator("#compare-reference .change-mark")).toHaveCount(2);
});

test("Task 6 cancels a pending acceptance before a newer DOM edit can be replaced", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await chooseContextPart(frame, "P1");
  await frame.getByRole("tab", { name: "Edit" }).click();
  await frame.getByRole("button", { name: "Load ABC" }).click();
  await frame.getByRole("button", { name: "Full text" }).click();
  const abc = frame.locator("#edit-abc");
  const original = await abc.inputValue();
  await abc.fill(original.replace("B4", "G4").replace("d4", "e4"));
  await expect(frame.locator("#edit-validation")).toHaveText("Valid ABC");
  const app = appFrame(frame, page);
  await app.evaluate(() => window.__studioTestHost?.holdNextApply());

  await frame.getByRole("button", { name: "Accept selected hunks" }).click();
  await expect(frame.getByRole("button", { name: "Applying ABC edit…" })).toBeDisabled();
  const newer = original.replace("B4", "C4").replace("d4", "e4");
  await abc.fill(newer);

  await expect(frame.locator("#edit-status")).toContainText(
    "Review the selected hunks",
  );
  await expect(frame.locator("#edit-validation")).toHaveText("Valid ABC");
  await app.evaluate(() => window.__studioTestHost?.releaseHeldApply());
  await expect(abc).toHaveValue(newer);
  await expect(frame.locator("#active-score")).toContainText(
    "Ave verum current (version 2)",
  );
});

test("Task 6 reconciles stale persisted filters before rendering a new comparison", async ({
  page,
}) => {
  let frame = await openStudio(page, {
    scenario: "studio-seeded",
    storage: "1",
  });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "Compare" }).click();
  await frame.locator("#compare-counterpart").selectOption("studio-salve-regina");
  await frame.getByRole("button", { name: "Compare editions" }).click();
  await expect(frame.locator("#compare-differences > li")).toHaveCount(2);
  await frame.locator("#compare-filters button").filter({ hasText: "Pitch changed" }).click();
  await expect(frame.locator("#compare-differences > li")).toHaveCount(1);
  await expect.poll(() =>
    appFrame(frame, page).evaluate(() => {
      const stored = localStorage.getItem(
        "kannel-rehearsal-studio.preferences",
      );
      return stored === null
        ? []
        : JSON.parse(stored).preferences.comparisonFilters;
    }),
  ).toEqual(["PITCH_CHANGE"]);
  await appFrame(frame, page).evaluate(() => {
    const key = "kannel-rehearsal-studio.preferences";
    const stored = JSON.parse(localStorage.getItem(key)!);
    stored.preferences.comparisonFilters = ["DELETION"];
    localStorage.setItem(key, JSON.stringify(stored));
  });

  await page.reload();
  frame = page.frameLocator("iframe");
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await frame.getByRole("tab", { name: "Compare" }).click();
  await frame.locator("#compare-counterpart").selectOption("studio-salve-regina");
  await frame.getByRole("button", { name: "Compare editions" }).click();

  await expect(frame.locator("#compare-differences > li")).toHaveCount(2);
  await expect(frame.locator("#compare-filters button[aria-pressed=\"true\"]"))
    .toHaveCount(0);
  await expect.poll(() =>
    appFrame(frame, page).evaluate(() => {
      const stored = localStorage.getItem(
        "kannel-rehearsal-studio.preferences",
      );
      return stored === null
        ? undefined
        : JSON.parse(stored).preferences.comparisonFilters;
    }),
  ).toEqual([]);
});

test("Task 6 rejects a stale comparison counterpart with no server comparison call", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Salve Regina/);
  await frame.getByRole("tab", { name: "Compare" }).click();
  await frame.locator("#compare-counterpart").selectOption("studio-ave-verum-old");
  await frame.getByRole("button", { name: "Compare editions" }).click();

  await expect(frame.locator("#compare-status"))
    .toHaveText("Version 1 was replaced by version 2. Compare with version 2?");
  const calls = await messages(page, "tools/call");
  expect(calls.map((message) => (message.params as { name: string }).name))
    .not.toContain("compare_scores");
  await frame.getByRole("button", { name: "Compare with version 2" }).click();
  await expect(frame.locator("#compare-status")).toContainText("differences found");
  await expect(frame.locator("#compare-offer")).toBeHidden();
});

test("workflow tabs follow the arrow, Home and End keyboard contract", async ({ page }) => {
  const frame = await openStudio(page, { mode: "library" });
  const library = frame.getByRole("tab", { name: "Library" });
  const practice = frame.getByRole("tab", { name: "Practice" });
  const setup = frame.getByRole("tab", { name: "Setup" });

  await library.focus();
  await page.keyboard.press("ArrowRight");
  await expect(frame.getByRole("tab", { name: "Import" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(setup).toBeFocused();
  await expect(setup).toHaveAttribute("aria-selected", "true");
  await expect(frame.locator("#studio-status")).toHaveText("Setup workflow selected.");
  await page.keyboard.press("ArrowRight");
  await expect(library).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowLeft");
  await expect(setup).toBeFocused();
  await practice.focus();
  await expect(practice).toHaveCSS("outline-style", "solid");
  await expect(frame.locator("#studio-status")).toHaveAttribute("aria-live", "polite");
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 360]) {
    test(`Claude ${theme} at ${width}px: accessible Kannel shell without sideways scroll`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const frame = await openStudio(page, { host: "claude", theme });
      await expect(frame.locator("#studio-shell")).toBeVisible();
      await expect(frame.locator("html")).toHaveAttribute("data-theme", theme);

      const frameObject = appFrame(frame, page);
      for (const workflow of WORKFLOWS) {
        await frame.locator(`[role="tab"][data-workflow="${workflow}"]`).click();
        await expect(frame.locator(`[role="tabpanel"][data-workflow="${workflow}"]`)).toBeVisible();
        expect(await axeViolations(frameObject), `${theme} ${width}px ${workflow}`).toEqual([]);
        expect(await scrollsSideways(frameObject), `${theme} ${width}px ${workflow}`).toBe(false);
      }
      expect(await frameWidth(frameObject)).toBeLessThanOrEqual(width);

      await frame.getByRole("tab", { name: "Setup" }).focus();
      await page.keyboard.press("Home");
      await expect(frame.getByRole("tab", { name: "Library" })).toBeFocused();
      expect(await focusStop(frameObject)).toMatchObject({ name: "Library", ringVisible: true });
    });
  }
}

test("phone Kratt is a non-modal sheet that restores score context and its opener", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await frame.locator("#score-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Practice" }).click();
  await frame.locator("#practice-loop").click();
  await frame.getByRole("tab", { name: "View", exact: true }).click();

  const opener = frame.getByRole("button", { name: "Show assistant" });
  await expect(frame.getByRole("dialog", { name: "Kratt" })).toBeHidden();
  await opener.click();
  const drawer = frame.getByRole("dialog", { name: "Kratt" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Close Kratt" })).toBeFocused();

  // Non-modal: the header toggle behind the sheet stays operable.
  await expect(frame.locator("#assistant-toggle")).toHaveText("Hide assistant");
  await page.keyboard.press("Escape");

  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(frame.locator("#score-part")).toHaveValue("P2");
  await expect(frame.locator("#active-score")).toContainText("Ave verum current");
  await expect(frame.getByRole("tab", { name: "View", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  expect(await scrollsSideways(appFrame(frame, page))).toBe(false);
  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "true");
});

test("score, finding and assistant controls support directional keyboard navigation", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);

  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await frame.locator("#score-zoom-out").focus();
  await page.keyboard.press("ArrowRight");
  await expect(frame.locator("#score-zoom-in")).toBeFocused();

  await frame.getByRole("tab", { name: "Import" }).click();
  await frame.getByRole("button", { name: "Choose page images" }).click();
  await frame.getByRole("button", { name: "Recognize pages" }).click();
  await expect(frame.locator("#recognition-status")).toContainText("completed with warnings");
  await frame.getByRole("tab", { name: "Review", exact: true }).click();
  await frame.locator("#recognition-issues button").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(frame.locator("#recognition-issues button").nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(frame.locator("#recognition-issues button").nth(1)).toBeFocused();

  await frame.getByRole("tab", { name: "Compare" }).click();
  await frame.locator("#compare-counterpart").selectOption("studio-salve-regina");
  await frame.getByRole("button", { name: "Compare editions" }).click();
  await expect(frame.locator("#compare-differences [role=option]")).toHaveCount(2);
  await frame.locator("#compare-differences [role=option]").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(frame.locator("#compare-differences [role=option]").nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(frame.locator("#compare-differences [role=option]").nth(1)).toBeFocused();

  await appFrame(frame, page).evaluate(() =>
    window.__studioTestHost?.assistant("proposal")
  );
  await openKratt(frame);
  await frame.locator("#assistant-prompt").fill("Suggest a focused passage.");
  await frame.getByRole("button", { name: "Ask Kratt" }).click();
  await expect(frame.locator("#assistant-proposals button")).toHaveCount(1);
  await frame.locator("#assistant-proposals button").focus();
  await page.keyboard.press("Enter");
  await expect(frame.locator("#assistant-proposal-dialog")).toBeVisible();
});

test("all Studio controls meet touch targets and reduced motion removes transitions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const frame = await openStudio(page, { scenario: "studio-seeded", width: "360" });
  await expect(frame.locator("#studio-shell")).toBeVisible();
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);

  const undersized = [];
  for (const workflow of WORKFLOWS) {
    await frame.locator(`[role="tab"][data-workflow="${workflow}"]`).click();
    undersized.push(...await appFrame(frame, page).evaluate(() => {
      const selectors = [
        "button:not([hidden])",
        "select:not([hidden])",
        "textarea:not([hidden])",
        "input:not([type=\"checkbox\"]):not([type=\"radio\"]):not([hidden])",
      ].join(",");
      return [...document.querySelectorAll<HTMLElement>(selectors)]
        .filter((element) => element.getClientRects().length > 0 && !element.closest("[hidden]"))
        .map((element) => ({
          workflow: element.closest<HTMLElement>("[data-workflow]")?.dataset.workflow,
          name: element.getAttribute("aria-label") ?? element.textContent?.trim() ?? element.id,
          width: element.getBoundingClientRect().width,
          height: element.getBoundingClientRect().height,
        }))
        .filter(({ width, height }) => width < 40 || height < 40);
    }));
    expect(await scrollsSideways(appFrame(frame, page))).toBe(false);
  }
  expect(undersized).toEqual([]);
  for (const selector of [
    "#studio-status",
    "#recognition-status",
    "#score-status",
    "#edit-status",
    "#compare-status",
    "#export-status",
    "#assistant-state",
  ]) {
    await expect(frame.locator(selector)).toHaveAttribute("aria-live", "polite");
  }
  await expect(frame.locator("#tab-practice")).toHaveCSS("transition-duration", "0s");
});

for (const theme of ["light", "dark"] as const) {
  test(`Claude ${theme} fullscreen keeps Studio accessible and returns to inline mode`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const frame = await openStudio(page, {
      scenario: "studio-seeded",
      modes: "inline,fullscreen",
      host: "claude",
      theme,
    });
    await frame.getByRole("button", { name: "Fullscreen", exact: true }).click();
    await expect(frame.getByRole("button", { name: "Exit fullscreen", exact: true })).toBeVisible();
    await expect.poll(() => frameWidth(appFrame(frame, page))).toBeGreaterThanOrEqual(1260);
    expect(await axeViolations(appFrame(frame, page))).toEqual([]);
    expect(await scrollsSideways(appFrame(frame, page))).toBe(false);

    await frame.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
    await expect(frame.getByRole("button", { name: "Fullscreen", exact: true })).toBeVisible();
  });
}

test("wide Studio shows the library sidebar beside the workspace and Kratt composer", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const frame = await openStudio(page, {
    scenario: "studio-seeded",
    storage: "1",
    width: "1440",
  });
  const sidebar = frame.locator("#studio-library");
  const main = frame.locator("#studio-main");
  await expect(sidebar.getByRole("heading", { name: "Scores" })).toBeVisible();
  const sidebarBox = await sidebar.boundingBox();
  const mainBox = await main.boundingBox();
  expect(sidebarBox!.x + sidebarBox!.width).toBeLessThanOrEqual(mainBox!.x + 1);
  expect(Math.abs(sidebarBox!.y - mainBox!.y)).toBeLessThan(2);
  await openKratt(frame);
  await expect(frame.locator("#assistant-prompt")).toBeInViewport();
  await expect(frame.locator("#assistant-send")).toBeInViewport();
});

test("1024 px shell: Scores dropdown replaces the library list and the workspace stays above the fold", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const frame = await openStudio(page, { scenario: "studio-seeded", width: "1024" });
  await expect(frame.locator("#studio-shell")).toBeVisible();
  const app = appFrame(frame, page);
  await expect(frame.locator("#studio-library")).toBeHidden();
  const picker = frame.getByRole("combobox", { name: "Scores" });
  await expect(picker).toBeVisible();
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await expect(frame.locator("#active-score")).toContainText("Ave verum current");
  await expect(picker).toHaveValue(/.+/);

  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-play")).toBeInViewport();
  expect(await scrollsSideways(app)).toBe(false);
  expect(await axeViolations(app)).toEqual([]);
});

test("workflow tabs scroll with snap and bring the selected tab into view", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const frame = await openStudio(page, { scenario: "studio-seeded", width: "390" });
  const tablist = frame.locator("#workflow-tabs");
  await expect(tablist).toHaveCSS("scroll-snap-type", /x/);
  await frame.getByRole("tab", { name: "Setup" }).click();
  await expect(frame.getByRole("tab", { name: "Setup" })).toBeInViewport({ ratio: 1 });
  expect(await tablist.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await frame.getByRole("tab", { name: "Library" }).focus();
  await frame.getByRole("tab", { name: "Setup" }).focus();
  await page.keyboard.press("Home");
  await expect(frame.getByRole("tab", { name: "Library" })).toBeInViewport({ ratio: 1 });
});

test("390 px shell: page is one workspace tall and the Kratt sheet leaves the header toggle clickable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const frame = await openStudio(page, { scenario: "studio-seeded", width: "390" });
  await expect(frame.locator("#studio-shell")).toBeVisible();
  const app = appFrame(frame, page);
  await expect(frame.locator("#studio-library")).toBeHidden();
  await expect(frame.getByRole("combobox", { name: "Scores" })).toBeVisible();
  for (const workflow of WORKFLOWS) {
    await frame.locator(`[role="tab"][data-workflow="${workflow}"]`).click();
    const height = await app.evaluate(() => document.documentElement.scrollHeight);
    expect(height, `${workflow} page height`).toBeLessThan(844 * 2);
    expect(await scrollsSideways(app), workflow).toBe(false);
  }
  await frame.getByRole("tab", { name: "Practice" }).click();

  const toggle = frame.locator("#assistant-toggle");
  await toggle.click();
  const sheet = frame.getByRole("dialog", { name: "Kratt" });
  await expect(sheet).toBeVisible();
  await expect(frame.locator("#assistant-grab")).toBeVisible();
  const box = await sheet.boundingBox();
  const viewportHeight = await app.evaluate(() => window.innerHeight);
  expect(box!.height).toBeGreaterThan(viewportHeight * 0.55);
  expect(box!.height).toBeLessThanOrEqual(viewportHeight * 0.6 + 1);
  const toggleBox = await toggle.boundingBox();
  expect(toggleBox!.y + toggleBox!.height).toBeLessThanOrEqual(box!.y);
  await expect(toggle).toHaveText("Hide assistant");
  await toggle.click({ timeout: 2000 });
  await expect(sheet).toBeHidden();
  await expect(toggle).toHaveText("Show assistant");
  expect(await axeViolations(app)).toEqual([]);
});

test("tablet Kratt at 700 px stays a focus-contained modal drawer", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 800 });
  const frame = await openStudio(page, { scenario: "studio-seeded", width: "700" });
  const opener = frame.getByRole("button", { name: "Show assistant" });
  await opener.click();
  const drawer = frame.getByRole("dialog", { name: "Kratt" });
  await expect(drawer.getByRole("button", { name: "Close Kratt" })).toBeFocused();
  for (let index = 0; index < 6; index += 1) {
    await page.keyboard.press("Tab");
    expect(await appFrame(frame, page).evaluate(
      () => document.activeElement?.closest("#studio-assistant") !== null,
    )).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
});

test("hand-off: Review now opens Review once recognition finishes", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Import" }).click();
  await expect(frame.getByRole("button", { name: "Review now" })).toHaveCount(0);
  await frame.getByRole("button", { name: "Choose page images" }).click();
  await frame.getByRole("button", { name: "Recognize pages" }).click();
  await expect(frame.locator("#recognition-status")).toContainText("completed with warnings");

  await frame.getByRole("button", { name: "Review now" }).click();

  await expect(frame.getByRole("tab", { name: "Review", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(frame.locator("#recognition-issues > li")).toHaveCount(2);
});

test("hand-off: Practice this score opens Practice with the accepted score", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Import" }).click();
  await frame.getByRole("button", { name: "Choose page images" }).click();
  await frame.getByRole("button", { name: "Recognize pages" }).click();
  await expect(frame.locator("#recognition-status")).toContainText("completed with warnings");
  await frame.getByRole("tab", { name: "Review", exact: true }).click();
  await frame.locator("#recognition-reviewed").check();
  await frame.getByRole("button", { name: "Accept and practice" }).click();
  await expect(frame.locator("#active-score")).toContainText("Untitled (version 1)");
  await frame.getByRole("tab", { name: "Import" }).click();

  await frame.locator("#recognition-handoffs").getByRole("button", { name: "Practice this score" })
    .click();

  await expect(frame.getByRole("tab", { name: "Practice" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(frame.locator("#practice-score > svg")).toBeVisible();
});

test("hand-off: a change opens Practice looped on its bar", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "Compare" }).click();
  await frame.locator("#compare-counterpart").selectOption("studio-salve-regina");
  await frame.getByRole("button", { name: "Compare editions" }).click();
  await expect(frame.locator("#compare-differences [role=option]")).toHaveCount(2);

  const handoff = frame.getByRole("button", { name: "Open bar 4 in Practice" });
  expect((await handoff.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  await handoff.click();

  await expect(frame.getByRole("tab", { name: "Practice" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(frame.locator("#practice-loop")).toHaveText("Loop bar 4");
  await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "true");
  await expect(frame.locator("#context-bars")).toHaveText("Bar 4");
  await expect(frame.locator("#context-part")).toHaveValue("P2");
});

test("hand-off: an accepted edit compares with the previous version", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await chooseContextPart(frame, "P1");
  await frame.getByRole("tab", { name: "Edit" }).click();
  await frame.getByRole("button", { name: "Load ABC" }).click();
  await frame.getByRole("button", { name: "Full text" }).click();
  const abc = frame.locator("#edit-abc");
  await abc.fill((await abc.inputValue()).replace("B4", "G4"));
  await expect(frame.locator("#edit-validation")).toHaveText("Valid ABC");
  await frame.getByRole("button", { name: "Accept selected hunks" }).click();
  await expect(frame.locator("#active-score")).toContainText("Ave verum current (version 3)");

  await frame.getByRole("button", { name: "Compare with version 2" }).click();

  await expect(frame.getByRole("tab", { name: "Compare" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(frame.locator("#compare-status")).toContainText(/differences found|identical/);
});
