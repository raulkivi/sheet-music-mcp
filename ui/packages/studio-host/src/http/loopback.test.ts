import { describe, expect, it } from "vitest";
import { loopbackAddress, LOOPBACK_ADDRESSES } from "./loopback.ts";

describe("loopbackAddress", () => {
  it("defaults to 127.0.0.1 and accepts ::1", () => {
    expect(loopbackAddress(undefined)).toBe("127.0.0.1");
    expect(loopbackAddress("127.0.0.1")).toBe("127.0.0.1");
    expect(loopbackAddress("::1")).toBe("::1");
    expect(LOOPBACK_ADDRESSES).toEqual(["127.0.0.1", "::1"]);
  });

  it("refuses every other address, including names and wildcard addresses", () => {
    for (const address of ["0.0.0.0", "::", "", "localhost", "127.0.0.2", "192.168.1.10", "::ffff:127.0.0.1", " 127.0.0.1"]) {
      expect(() => loopbackAddress(address), address).toThrow(/loopback/);
    }
  });
});
