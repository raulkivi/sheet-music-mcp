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

async function coachReport(
  page: Parameters<typeof openHost>[0],
  width?: string,
  take?: string,
): Promise<FrameLocator> {
  const frame = await openHost(page, {
    app: "rehearsal-studio",
    scenario: "studio-seeded",
    ...(width === undefined ? {} : { width }),
    ...(take === undefined ? {} : { take }),
  });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.locator("#context-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Practice" }).click();
  await expect(frame.locator("#practice-play")).toBeEnabled();
  await frame.getByRole("tab", { name: "Coach" }).click();
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-listen-badge")).toHaveText("Listening");
  await expect(frame.locator("#coach-where")).toContainText(take === "wide" ? "Bar 4" : "Bar 3");
  await frame.locator("#coach-stop").click();
  await expect(frame.locator("#coach-report")).toBeVisible();
  await expect(frame.locator("#coach-highlights li").first()).toBeVisible();
  return frame;
}

test("a finding row offers loop and slow actions that name its bars", async ({ page }) => {
  const frame = await coachReport(page);
  const row = frame.locator("#coach-highlights li").first();
  await expect(row.locator("button")).toHaveCount(3);
  await expect(row.locator("button").last()).toHaveText("Ask Kratt");
  await expect(row.getByRole("button", { name: /^Loop bars? \d/ })).toHaveText(/^Loop th(ese|is) bars?$/);
  await expect(row.getByRole("button", { name: /^Slow bars? .* to 65 % of quarter = \d+ \(quarter = \d+\)$/ }))
    .toHaveText(/^Slow to 65 % of quarter = \d+$/);
});

test("Loop these bars opens Practice with the finding's bars looped", async ({ page }) => {
  const frame = await coachReport(page);
  const row = frame.locator("#coach-highlights li").first();
  const bars = (await row.locator("strong").textContent())!.match(/bars? (\d+)(?:–(\d+))?/)!;
  const first = bars[1]!;
  const last = bars[2] ?? first;
  await row.getByRole("button", { name: /^Loop bars? / }).click();
  await expect(frame.getByRole("tab", { name: "Practice" })).toHaveAttribute("aria-selected", "true");
  await expect(frame.locator("#context-bars")).toHaveText(
    first === last ? `Bar ${first}` : `Bars ${first}–${last}`,
  );
  await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "true");
  await expect(frame.locator("#practice-tempo-label")).toHaveText("100 %");
});

test("Slow to 65 % also sets the Practice tempo", async ({ page }) => {
  const frame = await coachReport(page);
  await frame.locator("#coach-highlights li").first().getByRole("button", { name: /^Slow / }).click();
  await expect(frame.getByRole("tab", { name: "Practice" })).toHaveAttribute("aria-selected", "true");
  await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "true");
  await expect(frame.locator("#practice-tempo-label")).toHaveText("65 %");
});

test("finding actions are 40 px targets that fit at 390 px", async ({ page }) => {
  const frame = await coachReport(page, "390");
  for (const button of await frame.locator("#coach-highlights li").first().locator("button").all()) {
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  }
});

test("a multi-bar highlight row loops all its bars and asks Kratt", async ({ page }) => {
  const frame = await coachReport(page, undefined, "wide");
  const row = frame.locator("#coach-highlights li").first();
  await expect(row.locator("button")).toHaveCount(3);
  await expect(row.getByRole("button", { name: "Loop bars 2 to 4" })).toHaveText("Loop these bars");
  await expect(row.locator("button").last()).toHaveText("Ask Kratt");
  await row.getByRole("button", { name: "Loop bars 2 to 4" }).click();
  await expect(frame.getByRole("tab", { name: "Practice" })).toHaveAttribute("aria-selected", "true");
  await expect(frame.locator("#context-bars")).toHaveText("Bars 2–4");
  await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "true");
});
