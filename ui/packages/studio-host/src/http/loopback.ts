// The only addresses the Studio host listens on. The owner's decision is "this computer only"
// (design decision 9), so no option, config field or environment variable can name another one;
// every caller goes through loopbackAddress, which refuses anything else.

export const LOOPBACK_ADDRESSES = ["127.0.0.1", "::1"] as const;
export type LoopbackAddress = (typeof LOOPBACK_ADDRESSES)[number];

/** The address to bind: 127.0.0.1 by default, or ::1. Throws for any other value. */
export function loopbackAddress(requested: string | undefined): LoopbackAddress {
  if (requested === undefined) return "127.0.0.1";
  const found = LOOPBACK_ADDRESSES.find((address) => address === requested);
  if (found === undefined) {
    throw new Error("The Studio host listens on the loopback interface only (127.0.0.1 or ::1).");
  }
  return found;
}
