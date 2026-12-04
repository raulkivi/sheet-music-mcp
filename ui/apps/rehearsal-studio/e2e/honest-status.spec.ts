import { expect, test, type FrameLocator } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";

function openStudio(page: Parameters<typeof openHost>[0], options: Record<string, string> = {}) {
  return openHost(page, { app: "rehearsal-studio", ...options });
}

async function chooseScore(frame: FrameLocator, name: RegExp): Promise<void> {
  const picker = frame.locator("#library-select");
  if (await picker.isVisible()) {
    const option = picker.locator("option").filter({ hasText: name }).first();
    await picker.selectOption((await option.getAttribute("value")) ?? "");
    return;
  }
  await frame.getByRole("button", { name }).click();
}

test("T2 header names the last operation", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await expect(frame.locator("#connection-status")).toHaveText(
    "6 servers ready. No workflow operation has run.",
  );
  await frame.getByRole("tab", { name: "Import" }).click();
  await frame.getByRole("button", { name: "Choose page images" }).click();
  await frame.getByRole("button", { name: "Recognize pages" }).click();
  await expect(frame.locator("#recognition-status")).toContainText("completed with warnings");
  await expect(frame.locator("#connection-status")).toHaveText(
    "6 servers ready. Recognition finished with 2 warnings.",
  );
});

test("T2 header shows the export format", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "Export" }).click();
  await frame.locator("#export-format").selectOption("pdf");
  await frame.getByRole("button", { name: "Prepare export" }).click();
  await expect(frame.locator("#export-status")).toContainText("ready");
  await expect(frame.locator("#connection-status")).toHaveText("6 servers ready. Export ready: PDF.");
});

test("T2 disabled Coach Start looks disabled and a second take can start", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded", storage: "1", width: "1100" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "Coach" }).click();
  const start = frame.locator("#coach-start");
  await expect(start).toBeDisabled();
  const look = await start.evaluate((el) => {
    const style = getComputedStyle(el);
    return { opacity: Number(style.opacity), cursor: style.cursor };
  });
  expect(look.opacity).toBeGreaterThan(0.4);
  expect(look.opacity).toBeLessThan(0.5);
  expect(look.cursor).toBe("not-allowed");

  await frame.locator("#context-part").selectOption("P2");
  await expect(start).toBeEnabled();
  await start.click();
  await expect(frame.locator("#coach-listen-badge")).toHaveText("Listening");
  await frame.locator("#coach-stop").click();
  await expect(frame.locator("#coach-report")).toBeVisible();
  await expect(start).toBeEnabled();
  await start.click();
  await expect(frame.locator("#coach-listen-badge")).toHaveText("Listening");
  await expect(frame.locator("#coach-part")).toHaveText("Alto");
});
