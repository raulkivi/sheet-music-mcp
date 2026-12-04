/** Number formats shared by every UI app, so one value reads the same wherever it shows. */

/** What a singer needs to read a cents figure. */
export const CENTS_HELP = "100 cents = one semitone";

const MINUS = "−";

/** "65 %": whole percent with a space, the style the Studio's resume line uses. */
export function formatPercent(value: number): string {
  // `+ 0` turns a rounded -0 into 0.
  return `${Math.round(value) + 0} %`;
}

/** "+12", "-12" with a minus sign (U+2212), not a hyphen, and "0": rounded to whole numbers. */
export function formatSignedNumber(value: number): string {
  const whole = Math.round(value);
  if (whole === 0) return "0";
  return whole > 0 ? `+${whole}` : `${MINUS}${Math.abs(whole)}`;
}

/** "+51 cents", "-1 cent", "0 cents" (minus sign as above). */
export function formatSignedCents(cents: number): string {
  return `${formatSignedNumber(cents)} ${Math.abs(Math.round(cents)) === 1 ? "cent" : "cents"}`;
}
