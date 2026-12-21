import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { sanitizeSvg, setSvg } from "./sanitizeSvg.ts";
import { ScoreView } from "./ScoreView.ts";

const wrap = (inner: string, attrs = "") => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"${attrs}>${inner}</svg>`;

describe("sanitizeSvg", () => {
  it("removes event attributes, keeping the rest of the element", () => {
    const out = sanitizeSvg(wrap('<g class="note" onclick="alert(1)" ONMOUSEOVER=\'x()\' id="n1"><path d="M0 0"/></g>'));
    expect(out).not.toMatch(/onclick|onmouseover|alert/i);
    expect(out).toContain('<g class="note" id="n1">');
    expect(out).toContain('<path d="M0 0"/>');
  });

  it("removes scripts and foreign objects with everything inside them", () => {
    const out = sanitizeSvg(wrap('<script>alert(1)</script><foreignObject><div onload="x"><b>hi</b></div></foreignObject><text>kept</text>'));
    expect(out).not.toMatch(/script|foreignObject|alert|<div|<b>/i);
    expect(out).toContain("<text>kept</text>");
  });

  it("removes scripting and embedding elements and attribute animation, whatever their case", () => {
    const out = sanitizeSvg(wrap('<SCRIPT>1</SCRIPT><iframe src="x"></iframe><object data="x"/><embed src="x"/><set attributeName="href" to="javascript:1"/><animate attributeName="href" values="javascript:1"/><rect/>'));
    expect(out).toBe(wrap("<rect/>"));
  });

  it("keeps internal references and inline images but drops any other link target", () => {
    const out = sanitizeSvg(
      wrap(
        '<use xlink:href="#glyph1"/><use href="#g2"/><image xlink:href="data:image/png;base64,AAA="/><a xlink:href="javascript:alert(1)"><text>x</text></a><a href="  JaVaScr&#x69;pt:alert(2)">y</a><image href="https://evil.example/x.png"/><image href="data:text/html,hi"/>',
      ),
    );
    expect(out).toContain('xlink:href="#glyph1"');
    expect(out).toContain('href="#g2"');
    expect(out).toContain('xlink:href="data:image/png;base64,AAA="');
    expect(out).not.toMatch(/javascript|JaVa|evil|text\/html/i);
    expect(out).toContain("<text>x</text>");
  });

  it("drops style attributes and rules that fetch something, keeps ones that do not", () => {
    const out = sanitizeSvg(
      wrap('<style>@import url(https://evil.example/a.css); g.page{font-family:serif} @font-face{src:url(data:font/woff;base64,AA==)} .x{background:url(https://evil.example/b)}</style><g style="fill:red"/><g style="background:url(https://evil.example/c)"/>'),
    );
    expect(out).not.toMatch(/evil/);
    expect(out).toContain("g.page{font-family:serif}");
    expect(out).toContain("url(data:font/woff;base64,AA==)");
    expect(out).toContain('style="fill:red"');
  });

  it("drops styles that hide a fetch behind CSS escapes or use a fetching function without url()", () => {
    const out = sanitizeSvg(
      wrap(
        '<style>.a{background:u\\72l(https://evil.example/a)}</style>' +
          '<style>.b{fill:red} .c{background:image-set("https://evil.example/b" 1x)} .d{color:blue}</style>' +
          '<style>@\\69mport "https://evil.example/c.css";</style>' +
          '<g style="background:u\\72l(https://evil.example/d)"/><g style="background:IMAGE-SET(\'https://evil.example/e\' 1x)"/>',
      ),
    );
    expect(out).not.toMatch(/evil/);
    expect(out).toContain(".b{fill:red}");
    expect(out).toContain(".d{color:blue}");
  });

  it("drops presentation attributes that point outside the document, keeps internal references", () => {
    const out = sanitizeSvg(
      wrap(
        '<g filter="url(https://evil.example/f#x)" mask="URL( \'https://evil.example/m\' )" fill="u\\72l(https://evil.example/p)" cursor="url(//evil.example/c), auto" clip-path="url(#clip)" marker-start="url( \'#arrow\' )" aria-label="bar 3 (repeat)"/>',
      ),
    );
    expect(out).not.toMatch(/evil/);
    expect(out).toContain('clip-path="url(#clip)"');
    expect(out).toContain("marker-start=");
    expect(out).toContain('aria-label="bar 3 (repeat)"');
  });

  it("checks style element text as the browser reads it: character references decoded", () => {
    const out = sanitizeSvg(
      wrap(
        '<style>@&#105;mport "https://evil.example/x.css"; g&#123;fill:&#117;rl(https://evil.example/y)&#125; .a&#x7b;cursor:url&#40;//evil.example/z)&#x7d;</style>' +
          '<style>.b{background:u&#92;72l(https://evil.example/w)}</style>' +
          '<style>.c{background:-webkit-cross-fade(url(#a), "https://evil.example/v", 50%)} .d{fill:&#114;ed}</style>' +
          "<style>.e&gt;.f{fill:blue}</style>" +
          "<style>.g{fill:url&lpar;https://evil.example/u)}</style>" +
          '<g style="fill:url&lpar;https://evil.example/t)" mask="url&lpar;https://evil.example/s)"/>',
      ),
    );
    expect(out).not.toMatch(/evil/);
    expect(out).toContain(".d{fill:red}");
    expect(out).toContain(".e&gt;.f{fill:blue}");
  });

  it("lets no attribute value end an HTML raw-text element and start a live tag", () => {
    const inputs = [
      '<svg></svg><style><a title="</style><img src=x onerror=alert(1)>"></a></style>',
      '<svg></svg><textarea><a title="</textarea><img src=x onerror=alert(1)>"></a></textarea>',
      '<svg><p><style><a title="</style><img src=x onerror=alert(1)>">x</a></style></svg>',
      "<svg><title><a title='</title><img src=x onerror=alert(1)>'></a></title></svg>",
    ];
    for (const input of inputs) {
      const out = sanitizeSvg(input);
      for (const value of out.match(/="[^"]*"/g) ?? []) expect(value).not.toMatch(/[<>]/);
      expect(out).not.toMatch(/<img/i);
      expect(out).not.toMatch(/<textarea/i);
    }
    expect(sanitizeSvg(wrap('<text aria-label="a &lt; b > c">t</text>'))).toContain('aria-label="a &lt; b &gt; c"');
  });

  it("keeps text, escapes it again, and drops comments, CDATA wrappers and doctypes", () => {
    const out = sanitizeSvg('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]>' + wrap('<!-- <script>1</script> --><text>a &amp; b &lt; c <![CDATA[<tag> & more]]></text>'));
    expect(out).not.toMatch(/DOCTYPE|ENTITY|<!--|CDATA|<script|<tag>/i);
    expect(out).toContain("<text>a &amp; b &lt; c &lt;tag&gt; &amp; more</text>");
    expect(out.startsWith("<svg")).toBe(true);
  });

  it("re-quotes attribute values, so an odd quote cannot reopen a tag", () => {
    const out = sanitizeSvg(wrap("<text id='a\"b' onfocus=\"x\">t</text>"));
    expect(out).toContain('id="a&quot;b"');
    expect(out).not.toContain("onfocus");
  });

  it("handles unquoted attributes and split tag names the way a browser would read them", () => {
    const out = sanitizeSvg(wrap("<g onload=alert(1) class=a><a href=javascript:alert(2)>x</a><scr<script>ipt>alert(3)</scr<script>ipt></g>"));
    expect(out).not.toMatch(/onload|javascript|<script/i);
    expect(out).toContain('<g class="a">');
  });

  it("returns nothing for text that holds no element, and for an unbalanced tail it closes nothing it did not open", () => {
    expect(sanitizeSvg("just text <b")).not.toContain("<b");
    expect(sanitizeSvg("")).toBe("");
  });
});

describe("sanitizeSvg on real engraving", () => {
  let view: ScoreView;
  beforeAll(async () => {
    view = await ScoreView.create();
  });

  it("leaves Verovio's pages as they were: same elements, same text", () => {
    const xml = readFileSync(new URL("../../../../test/fixtures/satb-4bars.musicxml", import.meta.url), "utf8");
    view.load(xml);
    view.layout(1000);
    const svg = view.svg(1);
    const out = sanitizeSvg(svg);
    const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;
    for (const pattern of [/<g\b/g, /<path\b/g, /<use\b/g, /<text\b/g, /<\/g>/g, /class="/g, /id="/g]) {
      expect(count(out, pattern), String(pattern)).toBe(count(svg, pattern));
    }
    expect(out.length).toBeGreaterThan(svg.length * 0.9);
  });
});

describe("setSvg", () => {
  it("assigns only the sanitized markup", () => {
    const target = { innerHTML: "" } as unknown as Element;
    setSvg(target, wrap('<g onclick="x()"/>'));
    expect(target.innerHTML).toBe(wrap("<g/>"));
  });
});
