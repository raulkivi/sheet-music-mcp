// Spec helper for the score paper (docs/design/shared-tokens-plan.md, T9): what a container paints.

import type { Locator } from "@playwright/test";

export const PAPER = { background: "rgb(255, 255, 255)", color: "rgb(21, 23, 28)" } as const;
export const GOLD = "rgb(183, 133, 15)";

export interface Paint {
  background: string;
  color: string;
}

export function paintOf(container: Locator): Promise<Paint> {
  return container.evaluate((el) => {
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, color: style.color };
  });
}
