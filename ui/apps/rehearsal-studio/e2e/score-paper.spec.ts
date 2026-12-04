import { expect, test } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";
import { GOLD, paintOf, PAPER } from "../../../test/e2e/paper.ts";

// Score paper (docs/design/shared-tokens-plan.md, T9): every container that shows notation is white
// with dark ink in the dark theme, and marks drawn on it use the light values.

const CONTAINERS = ["#practice-score", "#coach-score-wrap", "#recognition-score", "#score-page", "#compare-reference", "#compare-target"];

test("every score container is on white paper in the dark theme", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const frame = await openHost(page, { app: "rehearsal-studio", host: "claude", theme: "dark" });
  await expect(frame.locator(".studio-shell")).toBeVisible();
  for (const selector of CONTAINERS) expect(await paintOf(frame.locator(selector)), selector).toEqual(PAPER);
  expect(await frame.locator("#coach-score-wrap").evaluate((el) => {
    const probe = document.createElement("i");
    probe.style.color = "var(--kannel-marker)";
    el.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  })).toBe(GOLD);
});

test("the paper keeps the light accent for marks drawn on it in the dark theme", async ({ page }) => {
  const frame = await openHost(page, { app: "rehearsal-studio", host: "claude", theme: "dark" });
  await expect(frame.locator(".studio-shell")).toBeVisible();
  const accent = await frame.locator("#compare-target").evaluate((el) => getComputedStyle(el).getPropertyValue("--studio-accent").trim());
  expect(accent).toBe("#0072ce");
  expect(await frame.locator("#compare-target").evaluate((el) => {
    const probe = document.createElement("i");
    probe.style.color = "var(--studio-muted)";
    el.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  })).toBe("rgb(75, 85, 99)");
});

test("the compare panes are on white paper in the light theme", async ({ page }) => {
  const frame = await openHost(page, { app: "rehearsal-studio", host: "claude", theme: "light" });
  await expect(frame.locator(".studio-shell")).toBeVisible();
  expect(await paintOf(frame.locator("#compare-target"))).toEqual(PAPER);
});
