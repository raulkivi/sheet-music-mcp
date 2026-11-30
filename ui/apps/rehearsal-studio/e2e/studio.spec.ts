import { expect, test, type Frame, type FrameLocator } from "@playwright/test";
import { axeViolations } from "../../../test/e2e/axe.ts";
import { focusStop } from "../../../test/e2e/focus.ts";
import { frameWidth, scrollsSideways } from "../../../test/e2e/layout.ts";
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
  const testHost = options.scenario === "studio-seeded";
  return openHost(page, {
    app: testHost ? "rehearsal-studio-test" : "rehearsal-studio",
    ...options,
  });
}

function appFrame(frame: FrameLocator, page: Parameters<typeof openHost>[0]): Frame {
  const found = page.frames().find((candidate) => candidate !== page.mainFrame());
  if (!found) throw new Error("Studio app frame is missing");
  return found;
}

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

test("the production app ignores the old seeded-host query switch", async ({ page }) => {
  const frame = await openStudio(page, { studio: "seeded" });

  await expect(frame.locator("#connection-status")).toContainText(
    "No workflow operation has run",
  );
  await frame.getByRole("tab", { name: "Library" }).click();
  await expect(frame.locator("#library-empty")).toBeVisible();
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

  await expect(frame.locator("#library-empty")).toBeVisible();
  await expect(frame.getByRole("button", { name: "Add scores" })).toBeDisabled();
  await frame.getByRole("tab", { name: "View", exact: true }).click();
  await expect(frame.locator("#score-notice")).toContainText(
    "Choose a score from the Studio library",
  );

  await frame.getByRole("tab", { name: "Export" }).click();
  await frame.locator("#export-format").selectOption("audio");
  await frame.getByRole("button", { name: "Prepare export" }).click();
  await expect(frame.locator("#export-status")).toContainText("Choose a score");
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
  await frame.getByRole("button", { name: /Ave verum current/ }).click();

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

test("seeded host rejects a stale score before PDF preparation becomes downloadable", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await frame.getByRole("button", { name: /Ave verum old/ }).click();
  await frame.getByRole("tab", { name: "Export" }).click();
  await frame.locator("#export-format").selectOption("pdf");
  await frame.getByRole("button", { name: "Prepare export" }).click();

  await expect(frame.locator("#export-status")).toContainText("superseded");
  await expect(frame.getByRole("button", { name: "Download" })).toBeDisabled();
  expect(await messages(page, "tools/call")).toEqual([]);
});

test("Task 5 keeps practice state while coaching and delivers synthesized audio", async ({
  page,
}) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await frame.getByRole("button", { name: /Ave verum current/ }).click();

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
  await expect(frame.locator("#coach-findings li").first()).toBeVisible();
  await frame.locator("#coach-tips").click();
  await expect(frame.locator("#coach-notice")).toContainText("could not be sent");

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

test("capabilities dialog traps focus with the native dialog and restores its opener", async ({ page }) => {
  const frame = await openStudio(page);
  const opener = frame.getByRole("button", { name: "Studio capabilities" });
  const dialog = frame.getByRole("dialog", { name: "Studio capabilities" });

  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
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
      expect(await axeViolations(frameObject)).toEqual([]);
      expect(await scrollsSideways(frameObject)).toBe(false);
      expect(await frameWidth(frameObject)).toBeLessThanOrEqual(width);

      await frame.getByRole("tab", { name: "Practice" }).focus();
      expect(await focusStop(frameObject)).toMatchObject({ name: "Practice", ringVisible: true });
    });
  }
}
