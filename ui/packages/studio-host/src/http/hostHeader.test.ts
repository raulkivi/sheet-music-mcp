import { describe, expect, it } from "vitest";
import { allowedHost } from "./hostHeader.ts";

describe("allowedHost (DNS rebinding)", () => {
  it("accepts a loopback name with the bound port, in any letter case", () => {
    expect(allowedHost("127.0.0.1:4180", 4180)).toBe("127.0.0.1:4180");
    expect(allowedHost("localhost:4180", 4180)).toBe("localhost:4180");
    expect(allowedHost("LocalHost:4180", 4180)).toBe("localhost:4180");
    expect(allowedHost("[::1]:4180", 4180)).toBe("[::1]:4180");
  });

  it("refuses another name, another port, no port or no header", () => {
    for (const header of [
      undefined,
      "",
      "evil.example:4180",
      "127.0.0.1.evil.example:4180",
      "localhost.:4180",
      "127.0.0.1:4181",
      "127.0.0.1",
      "localhost",
      "127.0.0.1:4180:4180",
      "0.0.0.0:4180",
      "[::]:4180",
      "user@127.0.0.1:4180",
      "127.0.0.1:04180",
    ]) {
      expect(allowedHost(header, 4180), String(header)).toBeUndefined();
    }
  });
});
