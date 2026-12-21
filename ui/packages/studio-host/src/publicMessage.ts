// Errors that reach the page must not reveal where files live on this computer. Every message the
// host returns passes through publicMessage, which replaces absolute paths and bounds the length.

const MAX_LENGTH = 500;
const FALLBACK = "The request failed.";

// An absolute path starts after the start of the text, whitespace, a quote, a bracket or "=".
// A ":" is not a start, so the "//" of a web address is kept.
const PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/[^\s'"()<>]*/g,
  /(?<=^|[\s'"(\[{=,])(?:~\/|\/)[^\s'"()<>\[\]{},]+/g,
  /(?<=^|[\s'"(\[{=,])[A-Za-z]:\\[^\s'"()<>]*/g,
  /(?<=^|[\s'"(\[{=,])\\\\[^\s'"()<>]+/g,
];

/** The message with absolute paths replaced by "<path>", at most 500 characters. */
export function publicMessage(message: string): string {
  let text = message;
  for (const pattern of PATH_PATTERNS) text = text.replace(pattern, "<path>");
  text = text.trim();
  if (text === "") return FALLBACK;
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 3)}...` : text;
}
