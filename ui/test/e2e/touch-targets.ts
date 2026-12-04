// Shared touch-target specs (docs/design/shared-tokens-plan.md, T10; design system §5): every
// visible control is at least 40 px on a phone and on a touch host, and 32 px with a pointer.

import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { openHost } from "./host-helpers.ts";

const CONTROLS = [
  "button",
  "select",
  "textarea",
  "summary",
  "[role=tab]",
  "a[href]",
  "input:not([type=hidden])",
].join(", ");

export interface TouchTargetApp {
  /** Registered app name (apps.config.mjs). */
  app: string;
  /** Mock-host scenario that opens the app with content. */
  scenario?: string;
  /** Suffix for the test titles when one app registers several states. */
  label?: string;
  /** Resolves once the app has drawn its first state. */
  ready: (frame: FrameLocator) => Promise<void>;
  /** Selectors of controls that are inline text links in prose; the reason goes next to each. */
  allow?: string[];
}

interface Box {
  name: string;
  width: number;
  height: number;
}

/** Sizes of the visible controls; a checkbox or radio is measured through its label, as the user taps that. */
export function measureControls(frame: FrameLocator, allow: string[]): Promise<Box[]> {
  return frame.locator("body").evaluate(
    (body, { selector, skip }) =>
      [...body.querySelectorAll<HTMLElement>(selector)]
        .filter((el) => !skip.some((s) => el.matches(s)))
        .map((el) => {
          const input = el as HTMLInputElement;
          const target =
            el instanceof HTMLInputElement && (input.type === "checkbox" || input.type === "radio")
              ? (input.closest("label") ?? el)
              : el;
          const rect = target.getBoundingClientRect();
          const hidden = getComputedStyle(el).visibility === "hidden" || getComputedStyle(target).visibility === "hidden";
          const name = el.getAttribute("aria-label") ?? (el.id || el.textContent?.trim().slice(0, 30) || el.tagName);
          return { name: `${el.tagName.toLowerCase()} ${name}`, width: rect.width, height: rect.height, hidden };
        })
        .filter((box) => box.width > 0 && box.height > 0 && !box.hidden),
    { selector: CONTROLS, skip: allow },
  );
}

async function check(
  page: Page,
  spec: TouchTargetApp,
  viewport: number,
  touch: boolean,
  minHeight: number,
  minWidth: number,
): Promise<void> {
  await page.setViewportSize({ width: viewport, height: 900 });
  const frame = await openHost(page, {
    app: spec.app,
    ...(spec.scenario ? { scenario: spec.scenario } : {}),
    width: String(viewport),
    ...(touch ? { touch: "1" } : {}),
  });
  await spec.ready(frame);
  const boxes = await measureControls(frame, spec.allow ?? []);
  expect(boxes.length, "controls found").toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.height, `${box.name} height`).toBeGreaterThanOrEqual(minHeight);
    expect(box.width, `${box.name} width`).toBeGreaterThanOrEqual(minWidth);
  }
}

/** Registers the three touch-target tests for one app. */
export function touchTargetSpecs(spec: TouchTargetApp): void {
  const suffix = spec.label ? ` (${spec.label})` : "";
  test(`every control is at least 40 x 40 px at 390 px${suffix}`, ({ page }) => check(page, spec, 390, false, 40, 40));
  test(`every control is at least 40 x 40 px at 1280 px on a touch host${suffix}`, ({ page }) =>
    check(page, spec, 1280, true, 40, 40));
  // Width has no minimum with a pointer: a text button is as wide as its label.
  test(`every control is at least 32 px tall at 1280 px with a pointer${suffix}`, ({ page }) =>
    check(page, spec, 1280, false, 32, 0));
}
