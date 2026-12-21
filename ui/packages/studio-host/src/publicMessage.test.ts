import { describe, expect, it } from "vitest";
import { publicMessage } from "./publicMessage.ts";

describe("publicMessage", () => {
  it("replaces absolute POSIX, home, Windows and file URL paths", () => {
    expect(publicMessage("Cannot read /home/singer/scores/ave.musicxml now")).toBe("Cannot read <path> now");
    expect(publicMessage("missing '~/scores/a.xml'")).toBe("missing '<path>'");
    expect(publicMessage("open C:\\Users\\singer\\a.xml failed")).toBe("open <path> failed");
    expect(publicMessage("see \\\\server\\share\\a.xml")).toBe("see <path>");
    expect(publicMessage("at file:///tmp/x.wav")).toBe("at <path>");
    expect(publicMessage("(/var/tmp/out.pdf)")).toBe("(<path>)");
  });

  it("keeps relative words, ratios and web addresses", () => {
    expect(publicMessage("16 kHz mono, 3/4 time, see https://example.org/docs")).toBe(
      "16 kHz mono, 3/4 time, see https://example.org/docs",
    );
  });

  it("bounds the message length", () => {
    expect(publicMessage("x".repeat(2000)).length).toBeLessThanOrEqual(500);
  });

  it("gives a fallback for an empty message", () => {
    expect(publicMessage("")).toBe("The request failed.");
  });
});
