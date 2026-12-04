import { expect, test, type Frame, type FrameLocator, type Page } from "@playwright/test";
import { axeViolations } from "../../../test/e2e/axe.ts";
import { scrollsSideways } from "../../../test/e2e/layout.ts";
import { messages, openHost } from "../../../test/e2e/host-helpers.ts";

async function chooseScore(frame: FrameLocator, name: RegExp): Promise<void> {
  const picker = frame.locator("#library-select");
  if (await picker.isVisible()) {
    const option = picker.locator("option").filter({ hasText: name }).first();
    await picker.selectOption((await option.getAttribute("value")) ?? "");
    return;
  }
  await frame.getByRole("button", { name }).click();
}

function appFrame(page: Page): Frame {
  const found = page.frames().find((candidate) => candidate !== page.mainFrame());
  if (!found) throw new Error("Studio app frame is missing");
  return found;
}

async function toolCalls(page: Page, name: string): Promise<Array<Record<string, unknown>>> {
  return (await messages(page, "tools/call"))
    .map((message) => message.params as { name: string; arguments: Record<string, unknown> })
    .filter((params) => params.name === name)
    .map((params) => params.arguments);
}

async function openLibraryScore(frame: FrameLocator, name: RegExp): Promise<void> {
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, name);
}

test("the context bar drives Practice, Coach, Edit and survives a reload", async ({ page }) => {
  let frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-seeded", storage: "1" });
  await openLibraryScore(frame, /Ave verum current/);
  await expect(frame.locator("#active-score")).toContainText("(version 2)");
  await expect(frame.locator("#context-bars")).toHaveText("All bars");

  await frame.locator("#context-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-focus")).toHaveValue("P2");

  await frame.locator("#context-bars").click();
  await expect(frame.locator("#context-bars")).toHaveAttribute("aria-expanded", "true");
  await expect(frame.locator("#context-first-bar")).toBeFocused();
  await frame.locator("#context-first-bar").fill("2");
  await frame.locator("#context-last-bar").fill("3");
  await page.keyboard.press("Enter");
  await expect(frame.locator("#context-bars")).toHaveText("Bars 2–3");
  await expect(frame.locator("#context-bars")).toBeFocused();
  await expect(frame.locator("#context-bars")).toHaveAttribute("aria-expanded", "false");

  await expect(frame.locator("#practice-loop")).toHaveText("Loop bars 2 to 3");
  await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await toolCalls(page, "synthesize")).at(-1)).toMatchObject({
    measures: [2, 3],
    focus_part: "P2",
  });

  await frame.getByRole("tab", { name: "Coach" }).click();
  await expect(frame.locator("#coach-part")).toHaveText("Alto");
  await expect(frame.locator("#coach-start")).toBeEnabled();
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-listen-badge")).toHaveText("Listening");
  expect((await toolCalls(page, "load_score")).at(-1)).toMatchObject({ part: "P2", measures: [2, 3] });
  await frame.locator("#coach-stop").click();

  await frame.getByRole("tab", { name: "Edit" }).click();
  await expect(frame.locator("#edit-source")).toHaveText("Loads Alto, bars 2 to 3.");
  await frame.getByRole("button", { name: "Load ABC" }).click();
  await expect.poll(async () => (await toolCalls(page, "musicxml_to_abc")).at(-1)).toMatchObject({
    part: "P2",
    measures: [2, 3],
  });

  await frame.getByRole("tab", { name: "Coach" }).click();
  await frame.locator("#context-part").selectOption("P3");
  await expect(frame.locator("#context-part")).toHaveValue("P3");
  await expect(frame.locator("#coach-part")).toHaveText("Tenor");

  await page.reload();
  frame = page.frameLocator("iframe");
  await expect(frame.locator("#context-bars")).toHaveText("Bars 2–3");
  await expect(frame.locator("#context-part")).toHaveValue("P3");

  await frame.getByRole("tab", { name: "Practice" }).click();
  await frame.locator("#context-bars").click();
  await frame.getByRole("button", { name: "Use all bars" }).click();
  await expect(frame.locator("#context-bars")).toHaveText("All bars");
  await expect(frame.locator("#practice-loop")).toHaveText("Loop the whole piece");

  await frame.locator("#context-bars").click();
  await frame.locator("#context-first-bar").fill("7");
  await frame.locator("#context-last-bar").fill("9");
  await page.keyboard.press("Enter");
  await expect(frame.locator("#context-bars-message")).toHaveText("This score has bars 1 to 4.");
  await expect(frame.locator("#context-first-bar")).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Escape");
  await expect(frame.locator("#context-bars-editor")).toBeHidden();
  await expect(frame.locator("#context-bars")).toBeFocused();
});

test("a single-part score selects its part and enables Coach", async ({ page }) => {
  const frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-seeded" });
  await expect(frame.locator("#studio-shell")).toBeVisible();
  await appFrame(page).evaluate(() => window.__studioTestHost!.singlePartScore());
  await openLibraryScore(frame, /Unison melody/);

  await expect(frame.locator("#context-part-name")).toContainText("Soprano");
  await expect(frame.locator("#context-part")).toBeHidden();
  await frame.getByRole("tab", { name: "Coach" }).click();
  await expect(frame.locator("#coach-start")).toBeEnabled();
  await expect(frame.locator("#coach-part-hint")).toBeHidden();
  await expect(frame.locator("#coach-part-label")).toBeHidden();
});

test("390 px context bar: 40 px targets, no sideways scroll, axe clean, above the tabs", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-seeded", width: "390" });
  await openLibraryScore(frame, /Ave verum current/);
  await frame.locator("#context-bars").click();

  const boxes = await frame.locator("#context-bar").evaluate((bar) =>
    [...bar.querySelectorAll<HTMLElement>("select, button, input")]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => {
        const { width, height } = element.getBoundingClientRect();
        return { id: element.id, width, height };
      }),
  );
  expect(boxes.length).toBeGreaterThan(5);
  for (const box of boxes) {
    expect(box.width, box.id).toBeGreaterThanOrEqual(40);
    expect(box.height, box.id).toBeGreaterThanOrEqual(40);
  }
  expect(await scrollsSideways(appFrame(page))).toBe(false);
  expect(await axeViolations(appFrame(page))).toEqual([]);
  const tabs = (await frame.locator("#workflow-tabs").boundingBox())!;
  for (const id of ["#library-select", "#context-bars"]) {
    const box = (await frame.locator(id).boundingBox())!;
    expect(box.y + box.height, id).toBeLessThanOrEqual(tabs.y + 1);
  }
});
