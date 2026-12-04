import { expect, test, type FrameLocator } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";

const LAYOUTS = [
  { width: 1360, height: 800 },
  { width: 390, height: 844 },
] as const;

type Page = Parameters<typeof openHost>[0];

function openStudio(page: Page, width: number) {
  return openHost(page, {
    app: "rehearsal-studio",
    scenario: "studio-seeded",
    storage: "1",
    width: String(width),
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
  await frame.getByRole("button", { name }).first().click();
}

async function addScores(frame: FrameLocator): Promise<void> {
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
}

/** Practice at 80 % on bars 2 to 3 of the Alto part, then one Coach take. */
async function practiceAndTakeOne(frame: FrameLocator): Promise<void> {
  await addScores(frame);
  await chooseScore(frame, /Ave verum current/);
  await frame.locator("#context-part").selectOption("P2");
  await frame.locator("#context-bars").click();
  await frame.locator("#context-first-bar").fill("2");
  await frame.locator("#context-last-bar").fill("3");
  await frame.locator("#context-bars-apply").click();
  await expect(frame.locator("#context-bars")).toContainText("2");
  await frame.getByRole("tab", { name: "Practice" }).click();
  await frame.locator("#practice-tempo").fill("80");
  await frame.getByRole("tab", { name: "Coach" }).click();
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-listen-badge")).toHaveText("Listening");
  await expect(frame.locator("#coach-where")).toContainText("Bar 4");
  await frame.locator("#coach-stop").click();
  await expect(frame.locator("#coach-report")).toBeVisible();
}

for (const layout of LAYOUTS) {
  test(`T12 library item resumes part, tempo and last take at ${layout.width} px`, async ({ page }) => {
    await page.setViewportSize(layout);
    let frame = await openStudio(page, layout.width);
    await practiceAndTakeOne(frame);

    await page.reload();
    frame = page.frameLocator("iframe");
    await frame.getByRole("tab", { name: "Library" }).click();
    await expect(frame.getByRole("button", { name: "Add scores" })).toBeEnabled();
    await frame.getByRole("button", { name: "Add scores" }).click();
    const resume = /Alto · 80 % · last take \d+ % on pitch/;
    if (layout.width >= 1100) {
      await expect(frame.locator("#library-scores")).toContainText(resume);
      await expect(frame.locator("#recent-block")).toHaveCount(0);
    } else {
      await expect(
        frame.locator("#library-select option").filter({ hasText: /Ave verum current/ }),
      ).toHaveText(new RegExp(`Ave verum current.*: ${resume.source}`));
      await expect(frame.locator("#library-select optgroup")).toHaveCount(0);
    }

    // Leave the score, then pick it up again from the library.
    await chooseScore(frame, /Salve Regina/);
    await expect(frame.locator("#context-part")).not.toHaveValue("P2");
    if (layout.width >= 1100) {
      await frame.getByRole("button", { name: /Continue Ave verum current in Practice/ }).click();
    } else {
      await chooseScore(frame, /Ave verum current/);
      await frame.locator("#library-continue").click();
    }

    await expect(frame.getByRole("tab", { name: "Practice" })).toHaveAttribute("aria-selected", "true");
    await expect(frame.locator("#context-part")).toHaveValue("P2");
    await expect(frame.locator("#context-bars")).toContainText("2");
    await expect(frame.locator("#context-bars")).toContainText("3");
    await expect(frame.locator("#practice-tempo")).toHaveValue("80");
    await expect(frame.locator("#practice-tempo-label")).toHaveText("80 %");
  });

  test(`T12 Kratt starts closed at ${layout.width} px and opens from the header or a finding`, async ({ page }) => {
    await page.setViewportSize(layout);
    const frame = await openStudio(page, layout.width);
    const kratt = frame.getByRole("dialog", { name: "Kratt" });
    await expect(kratt).toBeHidden();
    await expect(frame.locator("#assistant-toggle")).toHaveText("Show assistant");

    await frame.locator("#assistant-toggle").click();
    await expect(kratt).toBeVisible();
    await frame.locator("#assistant-toggle").click();
    await expect(kratt).toBeHidden();

    // A stored "open" never reopens it on the next visit.
    await frame.locator("#assistant-toggle").click();
    await expect(kratt).toBeVisible();
    await page.reload();
    await expect(page.frameLocator("iframe").getByRole("dialog", { name: "Kratt" })).toBeHidden();

    const reloaded = page.frameLocator("iframe");
    await practiceAndTakeOne(reloaded);
    const ask = reloaded.locator("#coach-highlights button.finding-ask").first();
    await expect(reloaded.locator("#coach-report")).toBeVisible();
    await ask.click();
    await expect(reloaded.getByRole("dialog", { name: "Kratt" })).toBeVisible();
    await expect(reloaded.locator("#assistant-prompt")).toHaveValue(
      /^How do I fix bars? \d+( to \d+)? in the Alto part\? We were (flat|sharp) by \d+ cents? on average over \d+ (notes?|samples?)(, possibly a wrong note)?\.$/,
    );
  });
}
