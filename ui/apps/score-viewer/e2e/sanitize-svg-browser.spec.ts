// The kit's SVG sanitizer against the browser's own parser (UIP-6). The sanitizer is a tokenizer
// with allow-lists; this checks that what the browser builds from its output holds nothing that
// runs or fetches: no handler fires, no element keeps an event attribute or an outside link, no
// request leaves the page, and every element the browser built is one the allow-list names. A real
// engraved score must come through unchanged: the same elements and the same size.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { sanitizeSvg } from "../../../packages/kit/src/score/sanitizeSvg.ts";
import { ALLOWED_ELEMENT_NAMES } from "../../../packages/kit/src/score/svgAllowList.ts";
import { ScoreView } from "../../../packages/kit/src/score/ScoreView.ts";

const HIT = "window.__hit=(window.__hit||0)+1";
const SVG_DATA = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIG9ubG9hZD0nd2luZG93Ll9faGl0PTEnLz4=";
const INPUTS = [
  `<svg></svg><style><a title="</style><img src=x onerror=${HIT}>"></a></style>`,
  `<svg></svg><textarea><a title="</textarea><img src=x onerror=${HIT}>"></a></textarea>`,
  `<svg><p><style><a title="</style><img src=x onerror=${HIT}>">x</a></style></svg>`,
  `<svg><title><a title='</title><img src=x onerror=${HIT}>'></a></title></svg>`,
  `<svg></svg><title><a title='</title><img src=x onerror=${HIT}>'></a></title>`,
  `<svg></svg><style><!--</style><img src=x onerror=${HIT}>--></style>`,
  `<svg></svg><style>&lt;/style&gt;&lt;img src=x onerror=${HIT}&gt;</style>`,
  `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=${HIT}&gt;">`,
  `<svg><![CDATA[<img src=x onerror=${HIT}>]]></svg>`,
  `<svg><desc><![CDATA[</desc><img src=x onerror=${HIT}>]]></desc></svg>`,
  `<form><math><mtext></form><form><mglyph><style></math><img src onerror=${HIT}>`,
  `<svg><p title='"><img src=x onerror=${HIT}>'>`,
  `<svg><a title="x`,
  `<svg></svg><xmp><a title="</xmp><img src=x onerror=${HIT}>"></a></xmp>`,
  `<svg></svg><noscript><a title="</noscript><img src=x onerror=${HIT}>"></a></noscript>`,
  `<svg><style><a id="</style><svg onload=${HIT}>"></a></style></svg>`,
  `<svg><foreignObject><img src=x onerror=${HIT}></foreignObject><image href="x" onerror="${HIT}"/><animate onbegin="${HIT}" attributeName="x" dur="1s"/></svg>`,
  `<svg><a href="javascript:${HIT}"><text>t</text></a><use href="data:image/svg+xml,<svg onload='${HIT}'/>"/></svg>`,
  // Namespace confusion through MathML: its text integration points switch the parser between HTML and foreign content.
  `<svg><math><mi xlink:href="javascript:${HIT}">m</mi><mglyph><svg><mtext><textarea><path id="</textarea><img src=x onerror=${HIT}>"></path></textarea></mtext></svg></mglyph></math></svg>`,
  `<math><mtext><svg><style><img src=x onerror=${HIT}></style></svg></mtext></math>`,
  // An SVG inside a foreign object is a fresh SVG root in HTML content.
  `<svg><foreignObject><svg onload="${HIT}"><image href="x" onerror="${HIT}"/></svg><iframe srcdoc="<script>parent.${HIT}</script>"></iframe></foreignObject></svg>`,
  // use that points outside the document or at an SVG document in a data URL.
  `<svg><use href="https://evil.example/sprite.svg#a"/><use xlink:href="//evil.example/s.svg#b"/><use href="${SVG_DATA}#c"/><image href="${SVG_DATA}"/></svg>`,
  // Animation that rewrites a link, with SMIL values holding javascript:.
  `<svg><a href="#t"><set attributeName="href" to="javascript:${HIT}" begin="0s"/><animate attributeName="xlink:href" values="#t;javascript:${HIT}" begin="0s" dur="0.01s" fill="freeze"/><text id="t">t</text></a></svg>`,
  `<svg><animate attributeName="href" values="javascript:${HIT}" begin="0s"/><animateTransform onbegin="${HIT}" begin="0s"/><discard onbegin="${HIT}"/></svg>`,
  // Unknown elements with event attributes, in SVG and in HTML.
  `<svg><foo onload="${HIT}" onmouseover="${HIT}"><bar onclick=${HIT} /></foo><blink onbegin=${HIT} /><x:script>${HIT}</x:script></svg><details open ontoggle="${HIT}"></details>`,
  // Styles that would fetch: from an at-rule, a style attribute and a presentation attribute.
  `<svg><style>@import url(https://evil.example/a.css); @font-face{font-family:x;src:url(https://evil.example/f.woff)} g{fill:url(https://evil.example/p#x)}</style><g style="fill:url(https://evil.example/s)"><rect filter="url(https://evil.example/f)" width="9" height="9"/></g></svg>`,
];

type Outcome = { hits: number; live: number; active: number; unknown: string[] };

async function assign(page: Page, html: string): Promise<Outcome> {
  return page.evaluate(
    async ({ markup, allowed }) => {
      const scope = window as unknown as { __hit?: number };
      scope.__hit = 0;
      const target = document.getElementById("target") as HTMLElement;
      target.innerHTML = markup;
      await new Promise((done) => setTimeout(done, 150));
      const elements = [...target.querySelectorAll("*")];
      const outside = (a: Attr) => /href$/i.test(a.name) && !a.value.startsWith("#") && !/^data:image\/(png|jpeg|gif|webp)[;,]/.test(a.value);
      const live = elements.filter((el) => [...el.attributes].some((a) => a.name.startsWith("on") || /^\s*javascript:/i.test(a.value) || outside(a)));
      const unknown = elements.filter((el) => !allowed.includes(el.localName.toLowerCase())).map((el) => `${el.namespaceURI} ${el.localName}`);
      return { hits: scope.__hit ?? 0, live: live.length, active: target.querySelectorAll("img,script,iframe,object,embed").length, unknown };
    },
    { markup: html, allowed: ALLOWED_ELEMENT_NAMES.map((name) => name.toLowerCase()) },
  );
}

test("nothing in sanitized score SVG runs, fetches or becomes a live element in the browser", async ({ page }) => {
  const requests: string[] = [];
  await page.route("**/*", (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  await page.setContent('<!doctype html><div id="target"></div>');
  // The check must be able to fail: the first input, unsanitized, does fire.
  expect((await assign(page, INPUTS[0] as string)).hits).toBeGreaterThan(0);
  for (const input of INPUTS) {
    expect(await assign(page, sanitizeSvg(input)), input).toEqual({ hits: 0, live: 0, active: 0, unknown: [] });
  }
  expect(requests).toEqual([]);
});

// Style rules that try to hide or restyle the page around the score: unscoped, scoped with a
// sibling combinator, mixed into a scoped list, or scoped to a root svg id the page also uses.
const RESTYLE =
  '<svg id="s"><style>body{display:none} *{visibility:hidden} #controls button{display:none} button{color:red;opacity:0}' +
  " #s ~ button{display:none} #s + div{display:none} #s g, #outside{color:red;opacity:0}</style><g/></svg>" +
  '<svg id="controls"><style>#controls button{display:none} #controls{visibility:hidden}</style></svg>';

test("a hostile style in a sanitized score cannot hide or restyle the page outside the score", async ({ page }) => {
  await page.setContent('<!doctype html><div id="controls"><button id="outside">Play</button></div><div id="target"></div>');
  const look = (markup: string) =>
    page.evaluate((html) => {
      (document.getElementById("target") as HTMLElement).innerHTML = html;
      const style = getComputedStyle(document.getElementById("outside") as HTMLElement);
      return { display: style.display, visibility: style.visibility, color: style.color, opacity: style.opacity };
    }, markup);
  const untouched = await look("");
  // The check must be able to fail: unsanitized, the style does hide the button.
  expect(await look(RESTYLE)).not.toEqual(untouched);
  expect(await look(sanitizeSvg(RESTYLE))).toEqual(untouched);
});

type Drawing = { counts: Record<string, number>; box: number[]; root: number[]; stroke: string };

async function draw(page: Page, markup: string): Promise<Drawing> {
  return page.evaluate((html) => {
    const target = document.getElementById("target") as HTMLElement;
    target.innerHTML = html;
    const counts: Record<string, number> = {};
    for (const selector of ["svg", "g", "path", "use", "ellipse", "text", "tspan", "style", "*"]) counts[selector] = target.querySelectorAll(selector).length;
    const svg = target.querySelector("svg") as SVGSVGElement;
    const rect = svg.getBoundingClientRect();
    const box = svg.getBBox();
    // Staff lines carry only a stroke width: their color comes from Verovio's style element.
    const line = target.querySelector("g.staff > path") as SVGPathElement;
    return { counts, box: [box.x, box.y, box.width, box.height], root: [rect.width, rect.height], stroke: getComputedStyle(line).stroke };
  }, markup);
}

test("a real engraved score looks the same after sanitizing: same elements, same size", async ({ page }) => {
  await page.setContent('<!doctype html><div id="target" style="width:1000px"></div>');
  const view = await ScoreView.create();
  for (const fixture of ["satb-4bars.musicxml", "satb-long.musicxml"]) {
    view.load(readFileSync(new URL(`../../../test/fixtures/${fixture}`, import.meta.url), "utf8"));
    view.layout(1000);
    const svg = view.svg(1);
    const before = await draw(page, svg);
    const after = await draw(page, sanitizeSvg(svg));
    expect(before.counts.path, fixture).toBeGreaterThan(50);
    expect(after, fixture).toEqual(before);
    expect(after.stroke, fixture).not.toBe("none");
  }
});
