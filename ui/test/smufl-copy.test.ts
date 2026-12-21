import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url));

describe("the SMuFL text map", () => {
  it("is the same file in the kit and in render-mcp (npm run sync:smufl writes the copy)", () => {
    const kit = read("../packages/kit/src/score/smufl-text-map.json");
    const copy = read("../../render-mcp/src/render_mcp/smufl-text-map.json");
    expect(copy.equals(kit)).toBe(true);
  });
});
