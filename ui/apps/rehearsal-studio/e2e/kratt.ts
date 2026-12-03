import type { FrameLocator } from "@playwright/test";

/** Kratt starts closed; the header button opens it. Safe to call when it is already open. */
export async function openKratt(frame: FrameLocator): Promise<void> {
  const toggle = frame.locator("#assistant-toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
}
