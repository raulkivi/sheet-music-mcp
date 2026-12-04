import { describe, expect, it } from "vitest";
import { nearestPitch, nearestPitchPhrase } from "./nearestPitch.ts";

describe("nearestPitch", () => {
  it("rounds to the nearest semitone: 49 stays, 50 and 51 move", () => {
    expect(nearestPitch("B3", 49)).toBeNull();
    expect(nearestPitch("B3", 50)).toBe("C4");
    expect(nearestPitch("B3", 51)).toBe("C4");
    expect(nearestPitch("B3", -49)).toBeNull();
    expect(nearestPitch("C4", -50)).toBe("B3");
    expect(nearestPitch("C4", -51)).toBe("B3");
  });

  it("moves several semitones for a large deviation", () => {
    expect(nearestPitch("C4", 149)).toBe("C#4");
    expect(nearestPitch("C4", 150)).toBe("D4");
    expect(nearestPitch("D4", -250)).toBe("B3");
  });

  it("crosses octave boundaries in both directions", () => {
    expect(nearestPitch("B3", 70)).toBe("C4");
    expect(nearestPitch("C4", -70)).toBe("B3");
    expect(nearestPitch("B4", 100)).toBe("C5");
    expect(nearestPitch("C0", -100)).toBe("B-1");
  });

  it("spells like the expected note: sharps after a sharp, flats after a flat", () => {
    expect(nearestPitch("F#4", 100)).toBe("G4");
    expect(nearestPitch("F#4", 200)).toBe("G#4");
    expect(nearestPitch("Bb3", -100)).toBe("A3");
    expect(nearestPitch("Bb3", 300)).toBe("Db4");
    expect(nearestPitch("Bb3", 100)).toBe("B3");
  });

  it("spells a natural note by the direction it moved", () => {
    expect(nearestPitch("G3", 100)).toBe("G#3");
    expect(nearestPitch("G3", -100)).toBe("Gb3");
    expect(nearestPitch("D4", 100)).toBe("D#4");
    expect(nearestPitch("D4", -100)).toBe("Db4");
  });

  it("reads Unicode accidentals and gives null for what it cannot read", () => {
    expect(nearestPitch("F♯4", 100)).toBe("G4");
    expect(nearestPitch("", 60)).toBeNull();
    expect(nearestPitch("rest", 60)).toBeNull();
    expect(nearestPitch("B3", Number.NaN)).toBeNull();
  });
});

describe("nearestPitchPhrase", () => {
  it("says what was sung and what was expected", () => {
    expect(nearestPitchPhrase("B3", 70)).toBe("sang about C4, expected B3");
  });

  it("is null when the nearest pitch is the expected one", () => {
    expect(nearestPitchPhrase("B3", 49)).toBeNull();
  });
});
