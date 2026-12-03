// COACH-06: the bar label and the result of a heat chip must not run together.
import { expect, test, type FrameLocator } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";

async function chooseScore(frame: FrameLocator, name: RegExp): Promise<void> {
  const picker = frame.locator("#library-select");
  if (await picker.isVisible()) {
    const option = picker.locator("option").filter({ hasText: name }).first();
    await picker.selectOption((await option.getAttribute("value")) ?? "");
    return;
  }
  await frame.getByRole("button", { name }).click();
}

test("heat chips separate the bar label from the result", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 800 });
  const frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-seeded", width: "1360" });
  await frame.getByRole("tab", { name: "Library", exact: true }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.getByRole("tab", { name: "Practice", exact: true }).click();
  await frame.locator("#practice-focus").selectOption("P2");
  await frame.getByRole("tab", { name: "Coach", exact: true }).click();
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-where")).toContainText("Bar 2");
  await frame.locator("#coach-stop").click();
  await expect(frame.locator("#coach-report")).toBeVisible();

  const chip = frame.locator("#coach-heat li").first();
  await expect(chip).toBeVisible();

  // Visible: the label and the result do not touch.
  const label = await chip.locator("span").nth(0).boundingBox();
  const result = await chip.locator("span:not(.sr-only)").nth(1).boundingBox();
  expect(label).not.toBeNull();
  expect(result).not.toBeNull();
  const gapX = result!.x - (label!.x + label!.width);
  const gapY = result!.y - (label!.y + label!.height);
  expect(Math.max(gapX, gapY)).toBeGreaterThan(0);

  // Accessible: the text reads "Bar 1, On pitch ..." and not "Bar 1On pitch".
  const text = (await chip.evaluate((el) => el.textContent)) ?? "";
  expect(text).toMatch(/^Bar \d+, \S/);
});
