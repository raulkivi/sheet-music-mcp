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

/** Chooses the Studio-wide part in the context bar; Load ABC reads it from there. */
async function chooseContextPart(frame: FrameLocator, id: string): Promise<void> {
  await frame.locator("#context-part").selectOption(id);
}

test("T10 Load ABC opens full text and review unlocks on change", async ({ page }) => {
  const frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await chooseContextPart(frame, "P1");
  await frame.getByRole("tab", { name: "Edit" }).click();
  await frame.getByRole("button", { name: "Load ABC" }).click();

  const abc = frame.locator("#edit-abc");
  await expect(abc).toBeVisible();
  await expect.poll(async () => (await abc.inputValue()).length).toBeGreaterThan(10);
  await expect(frame.getByRole("button", { name: "Full text" })).toHaveAttribute("aria-pressed", "true");
  const review = frame.getByRole("button", { name: "Review hunks" });
  await expect(review).toBeDisabled();

  const original = await abc.inputValue();
  await abc.fill(original.replace("B4", "G4"));
  await expect(review).toBeEnabled();
  await abc.fill(original);
  await expect(review).toBeDisabled();
  await abc.fill(original.replace("B4", "G4"));
  await expect(review).toBeEnabled();
  await review.click();
  await expect(frame.locator("input[data-hunk]")).toHaveCount(1);
});
