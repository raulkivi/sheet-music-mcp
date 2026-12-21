// APP-3: written repeats. Verovio's timemap names the second pass of a repeated bar and its notes
// with a "-rend2" suffix that the drawn SVG does not have; the playhead must map them back.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { ScoreView } from "@sheet-music-mcp/ui-kit/score/ScoreView";
import { ScoreFollower } from "./follower.ts";
import type { PlayheadPoint } from "./playhead.ts";

const REPEAT = readFileSync(new URL("../../test/fixtures/repeat-3bars.musicxml", import.meta.url), "utf8");

let follower: ScoreFollower;
let marked: PlayheadPoint | null = null;
let svg = "";

beforeAll(async () => {
  const view = await ScoreView.create();
  follower = new ScoreFollower(view, { showPage: (page) => (svg = page), showPlayhead: (point) => (marked = point) }, () => false);
  await follower.open(REPEAT, 1000);
});

const drawnIds = () => new Set([...svg.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));

describe("ScoreFollower with a real Verovio timemap of a repeated section (APP-3)", () => {
  it("plays bars 1, 2, 1, 2, 3 and labels each pass with its printed number", () => {
    // Whole notes at quarter = 120: one bar every 2 s, five bars with the repeat.
    expect(follower.musicSeconds).toBe(10);
    expect([0.5, 2.5, 4.5, 6.5, 8.5].map((s) => follower.update(s, true))).toEqual(["Bar 1", "Bar 2", "Bar 1", "Bar 2", "Bar 3"]);
  });

  it("marks notes and bars that exist in the drawn page on the second pass", () => {
    follower.update(4.5, true);
    const point = marked as PlayheadPoint | null;
    expect(point?.notes).toHaveLength(1);
    const ids = drawnIds();
    for (const id of [...(point?.notes ?? []), point?.measure]) expect(ids.has(id as string), String(id)).toBe(true);
    follower.update(0.5, true);
    expect((marked as PlayheadPoint | null)?.measure).toBe(point?.measure);
  });
});
