// COACH-17: the Library tab is gone (the rail and the Scores dropdown are the library navigation)
// and every tab has the same spacing.
import { expect, test, type FrameLocator } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";

const TABS = ["Import", "Review", "View", "Practice", "Coach", "Edit", "Compare", "Export", "Setup"];

const SIZES = [
  { width: 1360, height: 800 },
  { width: 390, height: 844 },
];

async function open(
  page: Parameters<typeof openHost>[0],
  width: number,
  scenario?: string,
): Promise<FrameLocator> {
  await page.setViewportSize({ width, height: 800 });
  return openHost(page, {
    app: "rehearsal-studio",
    width: String(width),
    ...(scenario ? { scenario } : {}),
  });
}

for (const size of SIZES) {
  test(`no Library tab, and Add scores reaches the library at ${size.width} px`, async ({ page }) => {
    const frame = await open(page, size.width, "studio-seeded");
    await expect(frame.getByRole("tablist", { name: "Studio workflows" }).getByRole("tab"))
      .toHaveText(TABS);
    await expect(frame.getByRole("tab", { name: "Library" })).toHaveCount(0);

    const add = frame.getByRole("button", { name: "Add scores" });
    await expect(add).toHaveCount(1);
    await expect(add).toBeVisible();
    await expect(add).toBeEnabled();
    await add.click();
    if (size.width < 1100) {
      await expect(frame.locator("#library-select option").filter({ hasText: /Ave verum current/ }))
        .toHaveCount(1);
    } else {
      await expect(frame.getByRole("button", { name: /Ave verum current/ }).first()).toBeVisible();
    }
  });

  test(`every pair of adjacent tabs has the same gap between their labels at ${size.width} px`, async ({
    page,
  }) => {
    const frame = await open(page, size.width);
    const gaps = await frame.locator("#workflow-tabs").evaluate((strip) => {
      const labels = [...strip.querySelectorAll("button")].map((button) => {
        const range = document.createRange();
        range.selectNodeContents(button);
        const text = range.getBoundingClientRect();
        const box = button.getBoundingClientRect();
        return { left: text.left, right: text.right, boxLeft: box.left, boxRight: box.right };
      });
      return {
        label: labels.slice(1).map((next, i) => next.left - labels[i]!.right),
        box: labels.slice(1).map((next, i) => next.boxLeft - labels[i]!.boxRight),
      };
    });
    expect(gaps.label).toHaveLength(TABS.length - 1);
    for (const gap of gaps.label) expect(gap).toBeCloseTo(gaps.label[0]!, 0);
    // The box gap is the flex gap alone, so the paddings are equal too.
    for (const gap of gaps.box) expect(gap).toBeCloseTo(gaps.box[0]!, 0);
  });
}

test("the tab strip still scrolls sideways on a phone and keeps arrow-key navigation", async ({ page }) => {
  const frame = await open(page, 390);
  const strip = frame.locator("#workflow-tabs");
  expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

  await frame.getByRole("tab", { name: "Practice", exact: true }).focus();
  await page.keyboard.press("Home");
  await expect(frame.getByRole("tab", { name: "Import", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(frame.getByRole("tab", { name: "Setup", exact: true })).toBeFocused();
  await expect(frame.getByRole("tab", { name: "Setup", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("ArrowRight");
  await expect(frame.getByRole("tab", { name: "Import", exact: true })).toBeFocused();
});

test("a host asking for the old library mode opens Practice", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 800 });
  const frame = await openHost(page, { app: "rehearsal-studio", mode: "library", width: "1360" });
  await expect(frame.getByRole("tab", { name: "Practice", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(frame.getByRole("button", { name: "Add scores" })).toBeVisible();
});
