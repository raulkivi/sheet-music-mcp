import { expect, test, type FrameLocator } from "@playwright/test";
import { openKratt } from "./kratt.ts";
import { openHost } from "../../../test/e2e/host-helpers.ts";

function openStudio(page: Parameters<typeof openHost>[0], options: Record<string, string> = {}) {
  return openHost(page, { app: "rehearsal-studio", ...options });
}

function appFrame(page: Parameters<typeof openHost>[0]) {
  const found = page.frames().find((candidate) => candidate !== page.mainFrame());
  if (!found) throw new Error("Studio app frame is missing");
  return found;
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

async function askForProposal(page: Parameters<typeof openHost>[0]): Promise<FrameLocator> {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.getByRole("tab", { name: "Library" }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await appFrame(page).evaluate(() => window.__studioTestHost?.assistant("proposal"));
  await openKratt(frame);
  await frame.locator("#assistant-prompt").fill("Help me focus the phrase in the current score.");
  await frame.getByRole("button", { name: "Ask Kratt" }).click();
  await expect(frame.locator("#assistant-state")).toContainText("1 proposal ready");
  return frame;
}

test("T9 card says proposed changes before and applied changes after Apply", async ({ page }) => {
  const frame = await askForProposal(page);
  const card = frame.locator("#assistant-proposals article").first();
  await expect(card).toContainText("2 proposed changes");
  await expect(card).not.toContainText("confirmed");
  await card.getByRole("button", { name: "Review changes" }).click();
  await frame.getByRole("dialog").getByRole("button", { name: "Apply", exact: true }).click();
  await expect(frame.locator("#assistant-proposal-dialog")).toBeHidden();
  await expect(card).toContainText("2 applied changes");
  await expect(card).not.toContainText("proposed changes");
});

test("T9 dialog hides developer detail under Details and offers one way out", async ({ page }) => {
  const frame = await askForProposal(page);
  await frame.getByRole("button", { name: "Review changes" }).click();
  const dialog = frame.locator("#assistant-proposal-dialog");
  await expect(dialog).toBeVisible();

  const visibleText = await dialog.evaluate((node) => {
    const copy = node.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("details").forEach((d) => d.remove());
    return copy.textContent ?? "";
  });
  expect(visibleText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  expect(visibleText).not.toContain("Required capabilities");
  expect(visibleText).not.toContain("Expires");
  expect(visibleText).toContain("Based on");
  expect(visibleText).toContain("65%");

  await expect(dialog.getByRole("button", { name: "Apply", exact: true })).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: "Not now", exact: true })).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: /reject/i })).toHaveCount(0);
  await expect(dialog.getByRole("button")).toHaveCount(2);

  const details = dialog.locator("details");
  await expect(details).toHaveCount(1);
  await expect(details.locator("summary")).toHaveText("Details");
  await details.locator("summary").click();
  await expect(details).toContainText("Required capabilities");
  await expect(details).toContainText("set_tempo");
  await expect(details).toContainText("Expires");
});

test("T9 Not now closes the dialog and leaves the proposal reviewable state settled", async ({ page }) => {
  const frame = await askForProposal(page);
  await frame.getByRole("button", { name: "Review changes" }).click();
  await frame.getByRole("dialog").getByRole("button", { name: "Not now", exact: true }).click();
  await expect(frame.locator("#assistant-proposal-dialog")).toBeHidden();
  await expect(frame.locator("#assistant-proposals article").first()).toContainText("2 proposed changes");
});

test("T9 header button opens the Setup tab and no capabilities dialog exists", async ({ page }) => {
  const frame = await openStudio(page, { scenario: "studio-seeded" });
  await frame.locator("#capabilities-button").click();
  await expect(frame.getByRole("tab", { name: "Setup" })).toHaveAttribute("aria-selected", "true");
  await expect(frame.getByRole("dialog", { name: "Studio capabilities" })).toHaveCount(0);
  await expect(frame.locator("#capabilities-dialog")).toHaveCount(0);
});
