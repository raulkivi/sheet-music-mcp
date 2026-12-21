import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { sanitizeSvg, setSvg } from "./sanitizeSvg.ts";
import { ScoreView } from "./ScoreView.ts";

// Verovio scopes every style rule with the root svg's id; the sanitizer keeps only such rules.
const SCOPE = ' id="s"';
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
      wrap('<style>@import url(https://evil.example/a.css); #s g.page{font-family:serif} @font-face{src:url(data:font/woff;base64,AA==)} #s .x{background:url(https://evil.example/b)}</style><g style="fill:red"/><g style="background:url(https://evil.example/c)"/>', SCOPE),
    );
    expect(out).not.toMatch(/evil/);
    expect(out).toContain("svg#s g.page{font-family:serif}");
    expect(out).toContain("url(data:font/woff;base64,AA==)");
    expect(out).toContain('style="fill:red"');
  });

  it("drops styles that hide a fetch behind CSS escapes or use a fetching function without url()", () => {
    const out = sanitizeSvg(
      wrap(
        '<style>#s .a{background:u\\72l(https://evil.example/a)}</style>' +
          '<style>#s .b{fill:red} #s .c{background:image-set("https://evil.example/b" 1x)} #s .d{color:blue}</style>' +
          '<style>@\\69mport "https://evil.example/c.css";</style>' +
          '<g style="background:u\\72l(https://evil.example/d)"/><g style="background:IMAGE-SET(\'https://evil.example/e\' 1x)"/>',
        SCOPE,
      ),
    );
    expect(out).not.toMatch(/evil/);
    expect(out).toContain("svg#s .b{fill:red}");
    expect(out).toContain("svg#s .d{color:blue}");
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
        '<style>@&#105;mport "https://evil.example/x.css"; #s g&#123;fill:&#117;rl(https://evil.example/y)&#125; #s .a&#x7b;cursor:url&#40;//evil.example/z)&#x7d;</style>' +
          '<style>#s .b{background:u&#92;72l(https://evil.example/w)}</style>' +
          '<style>#s .c{background:-webkit-cross-fade(url(#a), "https://evil.example/v", 50%)} #s .d{fill:&#114;ed}</style>' +
          "<style>#s .e&gt;.f{fill:blue}</style>" +
          "<style>#s .g{fill:url&lpar;https://evil.example/u)}</style>" +
          '<g style="fill:url&lpar;https://evil.example/t)" mask="url&lpar;https://evil.example/s)"/>',
        SCOPE,
      ),
    );
    expect(out).not.toMatch(/evil/);
    expect(out).toContain("svg#s .d{fill:red}");
    expect(out).toContain("svg#s .e&gt;.f{fill:blue}");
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

describe("sanitizeSvg allow-lists", () => {
  it("keeps only known score elements and drops every other element with its content", () => {
    const out = sanitizeSvg(
      wrap(
        '<g id="kept"><path d="M0 0"/></g>' +
          '<foo onload="x()"><text>inside foo</text></foo>' +
          '<math><mi xlink:href="javascript:x()">m</mi></math>' +
          '<svg:script>1</svg:script><x:g id="prefixed">p</x:g>' +
          '<pattern id="p"><image href="data:image/png;base64,AA=="/></pattern>' +
          '<filter id="f"><feImage href="#kept"/></filter>' +
          '<animateTransform attributeName="transform"/><animateMotion/><discard/><switch><text>s</text></switch>' +
          "<marker id=\"m\"><path d=\"M1 1\"/></marker><view/><cursor/><font-face-uri/><a2>a2</a2>" +
          '<text x="1">kept text</text>',
      ),
    );
    expect(out).toBe(wrap('<g id="kept"><path d="M0 0"/></g><text x="1">kept text</text>'));
  });

  it("writes allowed element and attribute names in their SVG spelling, whatever case they came in", () => {
    const out = sanitizeSvg(wrap('<DEFS><CLIPPATH ID="c" CLIPPATHUNITS="userSpaceOnUse"><RECT WIDTH="1"/></CLIPPATH><LINEARGRADIENT id="l"><STOP offset="1"/></LINEARGRADIENT></DEFS><SVG VIEWBOX="0 0 1 1"/>'));
    expect(out).toBe(
      wrap('<defs><clipPath id="c" clipPathUnits="userSpaceOnUse"><rect width="1"/></clipPath><linearGradient id="l"><stop offset="1"/></linearGradient></defs><svg viewBox="0 0 1 1"/>'),
    );
  });

  it("keeps the elements a score drawing needs", () => {
    const inner =
      '<defs><symbol id="s"><polygon points="0,0 1,1"/></symbol><mask id="k"><circle r="1"/></mask>' +
      '<radialGradient id="r"><stop offset="0"/></radialGradient></defs>' +
      '<g><title>t</title><desc>d</desc><line x1="0" y1="0" x2="1" y2="1"/><polyline points="0 0 1 1"/>' +
      '<ellipse cx="1" cy="1" rx="1" ry="1"/><use xlink:href="#s"/><text><tspan>x</tspan></text></g>';
    expect(sanitizeSvg(wrap(inner))).toBe(wrap(inner));
  });

  it("keeps only known attributes: never event, animation or fetching ones", () => {
    const out = sanitizeSvg(
      wrap(
        '<g id="a" class="b" transform="translate(1,2)" data-measure="3" aria-label="bar 3" role="img" xml:space="preserve" ' +
          'begin="0s" values="javascript:x()" attributeName="href" to="javascript:x()" target="_top" src="https://evil.example/s" ' +
          'formaction="https://evil.example/f" externalResourcesRequired="true" foo:href="#a" xlink:arcrole="https://evil.example/r" ' +
          'requiredExtensions="https://evil.example/e" data-="x" data-a&amp;b="y" onbegin="x()"/>',
      ),
    );
    expect(out).toBe(wrap('<g id="a" class="b" transform="translate(1,2)" data-measure="3" aria-label="bar 3" role="img" xml:space="preserve"/>'));
  });

  it("lets only image elements link to inline raster data; every other link must be an internal reference", () => {
    const out = sanitizeSvg(
      wrap(
        '<use href="data:image/png;base64,AA=="/><use href="https://evil.example/x.svg#a"/><use xlink:href="other.svg#a"/>' +
          '<use href="data:image/svg+xml;base64,PHN2Zy8+#a"/><use href="#ok"/><image href="data:image/png;base64,AA=="/><image href="#i"/>',
      ),
    );
    expect(out).toBe(wrap('<use/><use/><use/><use/><use href="#ok"/><image href="data:image/png;base64,AA=="/><image href="#i"/>'));
  });

  it("keeps style attribute declarations with known properties and values that cannot fetch", () => {
    const out = sanitizeSvg(
      wrap(
        '<g style="fill: rgb(1, 2, 3); stroke:currentColor; background:red; cursor:pointer; behavior:x; -moz-binding:x; content:\'x\'"/>' +
          '<g style="transform:translate(1px,2px) rotate(3deg) scale(2) matrix(1,0,0,1,0,0); opacity:.5; font-family:\'Times New Roman\', serif"/>' +
          '<g style="fill:attr(x); stroke:var(--x); color:env(x); clip-path:url(#c); mask:url(https://evil.example/m)"/>' +
          '<g style="font-family:\'unclosed; fill:red"/>' +
          '<g style="fill:hsl(1,2%,3%) !important"/>',
      ),
    );
    expect(out).toContain('<g style="fill:rgb(1, 2, 3);stroke:currentColor"/>');
    expect(out).toContain('<g style="transform:translate(1px,2px) rotate(3deg) scale(2) matrix(1,0,0,1,0,0);opacity:.5;font-family:\'Times New Roman\', serif"/>');
    expect(out).toContain('<g style="clip-path:url(#c)"/>');
    // An unclosed string runs to the end of the declarations, as the browser reads it.
    expect(out).toContain("<g/>");
    expect(out).toContain('<g style="fill:hsl(1,2%,3%) !important"/>');
    expect(out).not.toMatch(/background|cursor|behavior|binding|content|attr\(|var\(|env\(|evil|unclosed/);
  });

  it("checks presentation and geometry attribute values like CSS: known functions and internal references only", () => {
    const out = sanitizeSvg(
      wrap('<g fill="rgba(0,0,0,0.5)" stroke="attr(x)" color="var(--c)" transform="matrix(1 0 0 1 0 0) skewX(2)" mask="url(&quot;#m&quot;)" clip-path="url(data:image/png,AA)" width="calc(1px)" font-family="Leipzig, \'Times\'"/>'),
    );
    expect(out).toBe(wrap('<g fill="rgba(0,0,0,0.5)" transform="matrix(1 0 0 1 0 0) skewX(2)" mask="url(&quot;#m&quot;)" font-family="Leipzig, \'Times\'"/>'));
  });

  it("keeps only plain rules and inline font faces in style elements", () => {
    const out = sanitizeSvg(
      wrap(
        "<style>/* note */ @charset \"utf-8\"; @namespace x url(https://evil.example/n); @media screen { g { fill: red } } @supports (fill:red) { g { fill: red } }" +
          " @font-face { font-family: 'Leipzig'; src: url(data:application/font-woff2;charset=utf-8;base64,AAAA+/==) format('woff2'); font-weight: normal; }" +
          " @font-face { font-family: 'Far'; src: url(https://evil.example/f.woff2) format('woff2') }" +
          " @font-face { font-family: 'Html'; src: url(data:text/html,x) }" +
          " #s g.tempo, #s g.dir {font-weight:bold;} #s path {stroke:currentColor} #s g[id=x]:not(.y) > path {fill:red}" +
          " #s g\"x\" {fill:red} #s g@x {fill:red} #s g { background: red }</style>",
        SCOPE,
      ),
    );
    expect(out).toBe(
      wrap(
        "<style>@font-face{font-family:'Leipzig';src:url(data:application/font-woff2;charset=utf-8;base64,AAAA+/==) format('woff2');font-weight:normal}" +
          "svg#s g.tempo, svg#s g.dir{font-weight:bold}svg#s path{stroke:currentColor}svg#s g[id=x]:not(.y) &gt; path{fill:red}</style>",
        SCOPE,
      ),
    );
  });

  it("drops tags inside a style element with their content and keeps the rules in their order", () => {
    const out = sanitizeSvg(wrap('<style>#s .a{fill:red}<g id="x"><path d="M0 0"/>#s .hidden{fill:blue}</g>#s .b{fill:green}<rect/></style><g id="after"/>', SCOPE));
    expect(out).toBe(wrap('<style>svg#s .a{fill:red}svg#s .b{fill:green}</style><g id="after"/>', SCOPE));
  });

  it("keeps a style rule only when every selector starts with the id of a root svg, and writes it as svg#id", () => {
    const style = (css: string) => sanitizeSvg(wrap(`<style>${css}</style>`, SCOPE));
    const kept = (css: string) => wrap(`<style>${css}</style>`, SCOPE);
    for (const unscoped of [
      "body{display:none}",
      "*{visibility:hidden}",
      "#controls button{display:none}",
      ".b{fill:red}",
      "g #s{fill:red}",
      "#s.x g{fill:red}",
      "#sx g{fill:red}",
      "#s ~ button{display:none}",
      "#s + p{display:none}",
      "#s g, body{display:none}",
    ]) {
      expect(style(unscoped), unscoped).toBe(kept(""));
    }
    expect(style("#s{fill:red}")).toBe(kept("svg#s{fill:red}"));
    expect(style("#s  g.a ,#s > path{fill:red}")).toBe(kept("svg#s g.a, svg#s &gt; path{fill:red}"));
    expect(style("@font-face{font-family:x;src:url(data:font/woff;base64,AA==)}")).toBe(kept("@font-face{font-family:x;src:url(data:font/woff;base64,AA==)}"));
  });

  it("scopes to the id of any root svg, also one that comes after the style element, but not to a nested svg or another element", () => {
    const out = sanitizeSvg(
      '<style>#late g{fill:red} #inner g{fill:blue} #grp g{fill:green}</style>' +
        '<svg id="late"><svg id="inner"><g id="grp"/></svg></svg><svg id="second"><style>#second path{stroke:red}</style></svg>',
    );
    expect(out).toBe('<style>svg#late g{fill:red}</style><svg id="late"><svg id="inner"><g id="grp"/></svg></svg><svg id="second"><style>svg#second path{stroke:red}</style></svg>');
  });

  it("scopes only to root svg ids that are plain CSS names", () => {
    const out = sanitizeSvg('<svg id="a.b"><style>#a.b g{fill:red}</style></svg><svg id="9x"><style>#9x g{fill:red}</style></svg>');
    expect(out).toBe('<svg id="a.b"><style></style></svg><svg id="9x"><style></style></svg>');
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

describe("sanitizeSvg on malformed input", () => {
  // Each input once made every "<" cost a scan to the end of the text, so time grew with the square
  // of the length. The sizes are far above any real score; the limit is generous for slow machines.
  const cases: Array<[string, string]> = [
    ["start tags that never close", "<svg>" + "<g ".repeat(60_000)],
    ["start tags before an attribute whose quote never closes", "<g ".repeat(60_000) + 'x=">'],
    ["declarations before a late bracket", "<!a>".repeat(60_000) + "["],
    ["unclosed removed elements", "<script>".repeat(60_000)],
    ["end tags that never close", "</g ".repeat(60_000)],
  ];
  for (const [name, input] of cases) {
    it(`stays fast on ${name}`, () => {
      const started = performance.now();
      const out = sanitizeSvg(input);
      expect(performance.now() - started).toBeLessThan(1500);
      expect(out).not.toMatch(/<(?!\/?svg>)[a-z!]/i);
    });
  }

  it("treats a tag that meets another < before it closes as text", () => {
    expect(sanitizeSvg('<svg><g a=1 <path d="M0 0"/></svg>')).toBe('<svg>&lt;g a=1 <path d="M0 0"/></svg>');
    expect(sanitizeSvg("<svg><g id=a<b></svg>")).not.toMatch(/<b/);
  });
});
