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
  return openHost(page, { app: "rehearsal-studio", ...options });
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
