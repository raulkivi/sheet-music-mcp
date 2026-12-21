// Is there a Chromium for the Playwright run? Pure (the caller passes the environment, the path
// Playwright would use and a file check), unit-tested in test/check-browser.test.ts.

/** A message telling what to do when no browser can start; undefined when one is there. */
export function browserProblem({ env, bundledPath, exists }) {
  const configured = env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (configured) {
    return exists(configured)
      ? undefined
      : `PLAYWRIGHT_CHROMIUM_EXECUTABLE is set to ${configured}, which does not exist. Point it at a Chromium binary or unset it.`;
  }
  if (exists(bundledPath)) return undefined;
  return [
    `Playwright's Chromium is not installed (expected ${bundledPath}).`,
    "Run `npx playwright install chromium`, or set PLAYWRIGHT_CHROMIUM_EXECUTABLE to a Chromium binary.",
  ].join("\n");
}
