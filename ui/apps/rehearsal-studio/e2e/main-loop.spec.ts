// Release gate: the singer's main loop, end to end in the mock host, at a desktop and a phone size.
import { expect, test, type FrameLocator } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";
import { scrollsSideways } from "../../../test/e2e/layout.ts";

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

const SIZES = [
  { width: 1360, height: 800 },
  { width: 390, height: 844 },
];

for (const size of SIZES) {
  test(`main loop at ${size.width} px: score, part, Coach take, finding loop, export`, async ({ page }) => {
    await page.setViewportSize(size);
    const frame = await openHost(page, {
      app: "rehearsal-studio",
      scenario: "studio-seeded",
      width: String(size.width),
    });
    const tab = (name: string) => frame.getByRole("tab", { name, exact: true });
    const noSidewaysScroll = async () => {
      const app = page.frames().find((candidate) => candidate !== page.mainFrame())!;
      expect(await scrollsSideways(app)).toBe(false);
    };

    // 1. Choose a score.
    await tab("Library").click();
    await frame.getByRole("button", { name: "Add scores" }).click();
    await chooseScore(frame, /Ave verum current/);
    await expect(frame.locator("#active-score")).toContainText("Ave verum");
    await noSidewaysScroll();

    // 2. Set the part in Practice; the context bar follows.
    await tab("Practice").click();
    await expect(frame.locator("#practice-focus")).toBeEnabled();
    // My part lives in the mixer drawer, closed on phones.
    if (size.width <= 540) await frame.locator("#practice-drawer summary").click();
    await frame.locator("#practice-focus").selectOption("P2");
    await expect(frame.locator("#context-part")).toHaveValue("P2");
    await noSidewaysScroll();

    // 3. Coach: Start is ready, the mock take finishes with findings.
    await tab("Coach").click();
    await expect(frame.locator("#coach-start")).toBeEnabled();
    await frame.locator("#coach-start").click();
    await expect(frame.locator("#coach-listen-badge")).toHaveText("Listening");
    await expect(frame.locator("#coach-where")).toContainText("Bar 4");
    await frame.locator("#coach-stop").click();
    await expect(frame.locator("#coach-report")).toBeVisible();
    const row = frame.locator("#coach-highlights li").first();
    await expect(row).toBeVisible();
    await noSidewaysScroll();

    // 4. A finding loops its bars in Practice.
    const bars = (await row.locator("strong").textContent())!.match(/bars? (\d+)(?:–(\d+))?/)!;
    await row.getByRole("button", { name: /^Loop bars? / }).click();
    await expect(tab("Practice")).toHaveAttribute("aria-selected", "true");
    await expect(frame.locator("#context-bars")).toHaveText(
      bars[2] === undefined ? `Bar ${bars[1]}` : `Bars ${bars[1]}–${bars[2]}`,
    );
    await expect(frame.locator("#practice-loop")).toHaveAttribute("aria-pressed", "true");
    await noSidewaysScroll();

    // 5. Export finishes and the header says so.
    await tab("Export").click();
    await frame.locator("#export-format").selectOption("pdf");
    await frame.getByRole("button", { name: "Prepare export" }).click();
    await expect(frame.locator("#export-status")).toContainText("ready");
    await expect(frame.locator("#connection-status")).toHaveText("6 servers ready. Export ready: PDF.");
    await noSidewaysScroll();
  });
}
