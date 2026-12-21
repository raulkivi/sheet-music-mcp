// The kit's SVG sanitizer against the browser's own parser (UIP-6). The sanitizer is a tokenizer;
// this checks that what the browser builds from its output holds nothing that runs: no handler
// fires, no element keeps an event attribute, and no image, script or frame element appears.
import { expect, test } from "@playwright/test";
import { sanitizeSvg } from "../../../packages/kit/src/score/sanitizeSvg.ts";

const HIT = "window.__hit=(window.__hit||0)+1";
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
];

type Outcome = { hits: number; live: number; active: number };

async function assign(page: import("@playwright/test").Page, html: string): Promise<Outcome> {
  return page.evaluate(async (markup) => {
    const scope = window as unknown as { __hit?: number };
    scope.__hit = 0;
    const target = document.getElementById("target") as HTMLElement;
    target.innerHTML = markup;
    await new Promise((done) => setTimeout(done, 150));
    const elements = [...target.querySelectorAll("*")];
    const live = elements.filter((el) => [...el.attributes].some((a) => a.name.startsWith("on") || /^\s*javascript:/i.test(a.value)));
    return { hits: scope.__hit ?? 0, live: live.length, active: target.querySelectorAll("img,script,iframe,object,embed").length };
  }, html);
}

test("nothing in sanitized score SVG runs or becomes a live element in the browser", async ({ page }) => {
  await page.setContent('<!doctype html><div id="target"></div>');
  // The check must be able to fail: the first input, unsanitized, does fire.
  expect((await assign(page, INPUTS[0] as string)).hits).toBeGreaterThan(0);
  for (const input of INPUTS) {
    expect(await assign(page, sanitizeSvg(input)), input).toEqual({ hits: 0, live: 0, active: 0 });
  }
});
