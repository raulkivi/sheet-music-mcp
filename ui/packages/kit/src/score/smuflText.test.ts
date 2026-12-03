import { describe, expect, it } from "vitest";
import table from "./smufl-text-map.json" with { type: "json" };
import { toSystemText } from "./smuflText.ts";

const run = (text: string, family = "Leipzig") => `<tspan font-family="${family}" font-size="720px">${text}</tspan>`;
const chars = (hex: string) => hex.split(" ").map((cp) => String.fromCodePoint(parseInt(cp, 16))).join("");

describe("toSystemText", () => {
  it.each(table.glyphs)("maps $name U+$from to the Unicode symbol", ({ from, to }) => {
    const out = toSystemText(run(chars(from)));
    expect(out).toBe(run(chars(to), table.fontFamily));
  });

  it("removes the embedded @font-face rule", () => {
    const svg = '<svg><defs><style>@font-face{font-family:"Leipzig";src:url(data:font/woff2;base64,AAAA) format("woff2");}\n.x{fill:red}</style></defs></svg>';
    expect(toSystemText(svg)).toBe("<svg><defs><style>.x{fill:red}</style></defs></svg>");
  });

  it("leaves text in other fonts untouched", () => {
    const svg = `<text font-family="Times">${chars("E1D5")}</text>${run("hello", "Times")}`;
    expect(toSystemText(svg)).toBe(svg);
  });

  it("switches unmapped Leipzig glyphs to the system font without changing them", () => {
    expect(toSystemText(run(""))).toBe(run("", table.fontFamily));
  });

  it("rewrites a tempo mark and keeps the rest byte-identical", () => {
    const svg = `<svg><g class="tempo"><text x="1"><tspan font-weight="bold">Allegro</tspan>${run(chars("ECA5"))}<tspan> = 90</tspan></text></g></svg>`;
    expect(toSystemText(svg)).toBe(
      `<svg><g class="tempo"><text x="1"><tspan font-weight="bold">Allegro</tspan>${run("♩", table.fontFamily)}<tspan> = 90</tspan></text></g></svg>`,
    );
  });
});
