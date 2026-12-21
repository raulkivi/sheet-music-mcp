import { describe, expect, it } from "vitest";
import { crc32, isZip, MAX_MXL_ENTRIES, unpackMxl } from "./mxl.ts";
import { zip } from "./testing.ts";

const SCORE = '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list/></score-partwise>';
const CONTAINER = (path: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><container><rootfiles><rootfile full-path="${path}" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>`;
const CAP = 1024 * 1024;

function unpacked(archive: Buffer, cap = CAP): string {
  const outcome = unpackMxl(archive, cap);
  if (!outcome.ok) throw new Error(`refused: ${outcome.error.error}`);
  return outcome.score.toString("utf8");
}

function refusal(archive: Buffer, cap = CAP) {
  const outcome = unpackMxl(archive, cap);
  expect(outcome.ok).toBe(false);
  if (outcome.ok) throw new Error("accepted");
  // Fixed wording only: no entry name, no path, no number from the archive.
  expect(outcome.error.error).not.toMatch(/\.\.|META-INF|score\.xml|\//);
  return outcome.error;
}

describe("isZip", () => {
  it("recognizes an archive by its first four bytes only", () => {
    expect(isZip(zip([{ name: "a.xml", data: SCORE }]))).toBe(true);
    expect(isZip(Buffer.from(SCORE))).toBe(false);
    expect(isZip(Buffer.from("PK\u0005\u0006"))).toBe(false);
    expect(isZip(Buffer.from("PK"))).toBe(false);
  });
});

describe("crc32", () => {
  it("matches the standard check value", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
    expect(crc32(Buffer.alloc(0))).toBe(0);
  });
});

describe("unpackMxl", () => {
  it("finds the score through META-INF/container.xml, deflated", () => {
    const archive = zip([
      { name: "META-INF/container.xml", data: CONTAINER("Ave verum.musicxml") },
      { name: "Ave verum.musicxml", data: SCORE },
    ]);
    expect(unpacked(archive)).toBe(SCORE);
  });

  it("takes the first rootfile of the container, in a subfolder, and stored entries", () => {
    const container = `<container><!-- <rootfile full-path="decoy.xml"/> --><rootfiles>\n<rootfile\n  media-type="x" full-path = 'scores/one.xml'/><rootfile full-path="two.xml"/></rootfiles></container>`;
    const archive = zip([
      { name: "META-INF/container.xml", data: container, method: 0 },
      { name: "scores/one.xml", data: SCORE, method: 0 },
      { name: "two.xml", data: "<not-a-score/>", method: 0 },
      { name: "decoy.xml", data: "<not-a-score/>", method: 0 },
    ]);
    expect(unpacked(archive)).toBe(SCORE);
  });

  it("falls back to the single top-level score outside META-INF when there is no container", () => {
    expect(unpacked(zip([{ name: "META-INF/other.xml", data: "<x/>" }, { name: "score.MusicXML", data: SCORE }]))).toBe(SCORE);
    expect(unpacked(zip([{ name: "folder/", data: "", method: 0 }, { name: "score.xml", data: SCORE }]))).toBe(SCORE);
  });

  it("refuses an archive where the fallback finds no score or more than one", () => {
    expect(refusal(zip([{ name: "readme.txt", data: "hi" }])).code).toBe("UNSUPPORTED_FORMAT");
    expect(refusal(zip([{ name: "folder/score.xml", data: SCORE }])).code).toBe("UNSUPPORTED_FORMAT");
    expect(refusal(zip([{ name: "a.xml", data: SCORE }, { name: "b.musicxml", data: SCORE }])).code).toBe("UNSUPPORTED_FORMAT");
  });

  it("refuses a container whose rootfile names no entry, or names none at all", () => {
    refusal(zip([{ name: "META-INF/container.xml", data: CONTAINER("missing.xml") }, { name: "score.xml", data: SCORE }]));
    refusal(zip([{ name: "META-INF/container.xml", data: "<container><rootfiles/></container>" }, { name: "score.xml", data: SCORE }]));
    refusal(zip([{ name: "META-INF/container.xml", data: CONTAINER("a&amp;b.xml") }, { name: "a&b.xml", data: SCORE }]));
  });

  it(`refuses more than ${MAX_MXL_ENTRIES} entries`, () => {
    const many = Array.from({ length: MAX_MXL_ENTRIES + 1 }, (_, index) => ({ name: `f${index}.txt`, data: "x", method: 0 }));
    refusal(zip([...many.slice(1), { name: "score.xml", data: SCORE }]));
    expect(unpacked(zip([...many.slice(2), { name: "score.xml", data: SCORE }]))).toBe(SCORE);
  });

  it("refuses encrypted entries", () => {
    refusal(zip([{ name: "score.xml", data: SCORE, flags: 1 }]));
    refusal(zip([{ name: "score.xml", data: SCORE, flags: 0x40 }]));
  });

  it("refuses ZIP64 and multi-disk archives", () => {
    refusal(zip([{ name: "score.xml", data: SCORE }], { zip64Locator: true }));
    refusal(zip([{ name: "score.xml", data: SCORE, size: 0xffffffff }]));
    refusal(zip([{ name: "score.xml", data: SCORE, compressedSize: 0xffffffff }]));
    refusal(zip([{ name: "score.xml", data: SCORE }], { entryCount: 0xffff }));
    refusal(zip([{ name: "score.xml", data: SCORE }], { disk: 1 }));
  });

  it("refuses compression methods other than stored and deflate", () => {
    for (const method of [1, 9, 12, 14, 93]) refusal(zip([{ name: "score.xml", data: SCORE, method, raw: Buffer.from(SCORE) }]));
  });

  it("refuses entry names that climb, start at the root, use backslashes or hold NUL, wherever they are", () => {
    for (const name of ["../score.xml", "a/../score.xml", "/score.xml", "a\\score.xml", "score\u0000.xml", ".."]) {
      refusal(zip([{ name: "score.xml", data: SCORE }, { name, data: "x" }]));
    }
  });

  it("refuses two entries with the same name, and a local header that names another entry", () => {
    refusal(zip([{ name: "score.xml", data: SCORE }, { name: "score.xml", data: "<x/>" }]));
    refusal(zip([{ name: "score.xml", data: SCORE, localName: "other.xml" }]));
  });

  it("stops inflating at the cap: a small declared size over a large output is refused", () => {
    const bomb = Buffer.alloc(8 * CAP);
    const archive = zip([{ name: "score.xml", data: bomb, size: 100, crc: crc32(bomb.subarray(0, 100)) }]);
    expect(refusal(archive).code).toBe("UNSUPPORTED_FORMAT");
  });

  it("refuses a declared size over the cap before inflating anything", () => {
    const big = Buffer.alloc(CAP + 1, 0x20);
    expect(refusal(zip([{ name: "score.xml", data: big }])).code).toBe("FILE_TOO_LARGE");
  });

  it("refuses a CRC-32 or a size that does not match the content", () => {
    refusal(zip([{ name: "score.xml", data: SCORE, crc: crc32(Buffer.from(SCORE)) ^ 1 }]));
    refusal(zip([{ name: "score.xml", data: SCORE, size: SCORE.length - 1 }]));
    refusal(zip([{ name: "score.xml", data: SCORE, method: 0, size: SCORE.length + 1 }]));
  });

  it("takes an entry with a data descriptor, checked against the directory's size and CRC-32", () => {
    expect(unpacked(zip([{ name: "score.xml", data: SCORE, flags: 8 }]))).toBe(SCORE);
    refusal(zip([{ name: "score.xml", data: SCORE, flags: 8, crc: 1 }]));
  });

  it("refuses a truncated archive, one with no end record and data outside the archive", () => {
    const archive = zip([{ name: "score.xml", data: SCORE }]);
    refusal(archive.subarray(0, archive.length - 5));
    refusal(archive.subarray(0, 40));
    refusal(Buffer.from("PK\u0003\u0004"));
    const outside = zip([{ name: "score.xml", data: SCORE, compressedSize: 100_000 }]);
    refusal(outside);
  });
});
