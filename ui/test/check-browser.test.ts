import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs without type declarations
import { browserProblem } from "../scripts/lib/browser.mjs";

const bundled = "/cache/ms-playwright/chromium-1234/chrome-linux/chrome";

describe("browserProblem", () => {
  it("is fine when Playwright's own browser is installed", () => {
    expect(browserProblem({ env: {}, bundledPath: bundled, exists: (p: string) => p === bundled })).toBeUndefined();
  });

  it("is fine when the configured executable exists, whatever the bundled one does", () => {
    const env = { PLAYWRIGHT_CHROMIUM_EXECUTABLE: "/opt/chromium" };
    expect(browserProblem({ env, bundledPath: bundled, exists: (p: string) => p === "/opt/chromium" })).toBeUndefined();
  });

  it("names both ways out when no browser is installed", () => {
    const message = browserProblem({ env: {}, bundledPath: bundled, exists: () => false });
    expect(message).toContain(bundled);
    expect(message).toContain("npx playwright install chromium");
    expect(message).toContain("PLAYWRIGHT_CHROMIUM_EXECUTABLE");
  });

  it("says when the configured executable is missing, instead of using the bundled one", () => {
    const env = { PLAYWRIGHT_CHROMIUM_EXECUTABLE: "/opt/gone" };
    const message = browserProblem({ env, bundledPath: bundled, exists: (p: string) => p === bundled });
    expect(message).toContain("/opt/gone");
    expect(message).toContain("does not exist");
  });
});
