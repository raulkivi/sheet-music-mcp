// COACH-03: the take summary says which bars were graded and whether the take stopped early.
import { expect, test, type FrameLocator } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";

async function takeSummary(
  page: Parameters<typeof openHost>[0],
  take: string | undefined,
  lastBar: string,
): Promise<FrameLocator> {
  const frame = await openHost(page, {
    app: "rehearsal-studio",
    scenario: "studio-seeded",
    ...(take === undefined ? {} : { take }),
  });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  const picker = frame.locator("#library-select");
  if (await picker.isVisible()) {
    const option = picker.locator("option").filter({ hasText: /Ave verum current/ }).first();
    await picker.selectOption((await option.getAttribute("value")) ?? "");
  } else {
    await frame.getByRole("button", { name: /Ave verum current/ }).click();
  }
  await frame.locator("#context-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Coach" }).click();
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-where")).toContainText(lastBar);
  await frame.locator("#coach-stop").click();
  await expect(frame.locator("#coach-report")).toBeVisible();
  return frame;
}

test("a take stopped before the last bar says so", async ({ page }) => {
  const frame = await takeSummary(page, undefined, "Bar 2");
  const coverage = frame.locator("#coach-report-coverage");
  await expect(coverage).toBeVisible();
  await expect(coverage).toHaveText(
    /^Graded bars? [\d–, ]+ of 4 · stopped early at bar [23] \(bars? [34](–4)? not reached\)$/,
  );
});

test("a take that reaches the last bar is not labeled as stopped early", async ({ page }) => {
  const frame = await takeSummary(page, "wide", "Bar 4");
  await expect(frame.locator("#coach-report-coverage")).toHaveText(/^Graded bars? [\d–, ]+ of 4$/);
});
