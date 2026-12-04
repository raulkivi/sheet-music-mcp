import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadCoachView } from "./load-coach-view.mjs";

const kitRoot = new URL("../../../ui/packages/kit/src/", import.meta.url);

/** Declarations of the kit's light :root block (the first block of tokens.css). */
async function kitLightTokens() {
  const css = await readFile(new URL("tokens.css", kitRoot), "utf8");
  const block = css.match(/:root\s*\{([\s\S]*?)\n\}/)[1];
  return new Map([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

/** The text of every <style> element and every style="" attribute, as declaration sources. */
function styleSources(html) {
  const blocks = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  const inline = [...html.matchAll(/\sstyle="([^"]*)"/g)].map((m) => m[1]);
  return { blocks, inline };
}

/** Every var(--name, fallback) with balanced parentheses. */
function varsWithFallback(text) {
  const found = [];
  for (let i = text.indexOf("var(--"); i >= 0; i = text.indexOf("var(--", i + 1)) {
    let depth = 0;
    let end = i + 3;
    for (; end < text.length; end += 1) {
      if (text[end] === "(") depth += 1;
      if (text[end] === ")" && (depth -= 1) === 0) break;
    }
    const inner = text.slice(i + 4, end);
    const comma = inner.indexOf(",");
    if (comma > 0) found.push({ name: inner.slice(0, comma).trim(), fallback: inner.slice(comma + 1).trim() });
  }
  return found;
}

const root = new URL(".", import.meta.url);

test("canvas consumes the canonical Kannel tokens", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.match(html, /href="\/design-tokens\.css"/);
  assert.doesNotMatch(html, /--accent:\s*#[0-9a-f]{3,8}/i);
  assert.match(html, /--font-sans/);
});

test("canvas preserves key design-system interaction rules", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.match(html, /outline:\s*2px solid var\(--color-ring-primary\)/);
  assert.match(html, /transition:\s*transform 120ms ease/);
  assert.match(html, /min-height:\s*var\(--kannel-target-min, 32px\)/);
});

test("canvas server serves the repository design tokens", async () => {
  const server = await readFile(new URL("server.mjs", root), "utf8");

  assert.match(server, /\/design-tokens\.css/);
  assert.match(server, /ui\/packages\/kit\/src\/tokens\.css/);
  assert.match(server, /\/design-chrome\.css/);
  assert.match(server, /ui\/packages\/kit\/src\/chrome\.css/);
});

test("canvas links the kit chrome after the tokens", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const tokens = html.indexOf('href="/design-tokens.css"');
  const chrome = html.indexOf('href="/design-chrome.css"');
  assert.ok(tokens >= 0 && chrome > tokens);
});

test("canvas fixes key UX and accessibility regressions", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  // Four-part SATB SVG includes Tenor staff
  assert.match(html, />T\.<\/text>/);
  // No double-escaped literal newlines in ABC editor render
  assert.doesNotMatch(html, /X:1\\\\nT:Ave verum corpus/);
  // Distinct non-color status icons for Setup checks
  assert.match(html, /id="icon-status-ready"/);
  assert.match(html, /id="icon-status-check"/);
  assert.match(html, /id="icon-status-must-fix"/);
  // Accessible scrubbable timeline input
  assert.match(html, /type="range"[^>]*data-action="seek"/);
});

test("canvas fallbacks equal the kit light values (D11)", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const kit = await kitLightTokens();
  const { blocks, inline } = styleSources(html);
  const checked = varsWithFallback([...blocks, ...inline].join("\n")).filter((v) =>
    /^--(kannel|color|font|border-radius)-/.test(v.name),
  );

  assert.ok(checked.length > 20, "expected the canvas to use kit tokens with fallbacks");
  for (const { name, fallback } of checked) {
    if (name.startsWith("--font-size-")) continue; // covered by the type-scale test
    assert.ok(kit.has(name), `${name} is not a kit token`);
    assert.equal(fallback, kit.get(name), `${name} fallback differs from the kit light value`);
  }
});

test("canvas does not redeclare kit tokens", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const kit = await kitLightTokens();
  const { blocks } = styleSources(html);
  for (const name of kit.keys()) {
    assert.doesNotMatch(blocks.join("\n"), new RegExp(`(^|[;{\\s])${name}\\s*:`), `${name} is declared locally`);
  }
});

test("canvas font sizes come from the kit type scale", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const kit = await kitLightTokens();
  const { blocks, inline } = styleSources(html);
  const css = [...blocks, ...inline].join("\n");
  const scaled = /var\((--font-size-(?:xs|sm|md|lg|xl|2xl)),\s*(\d+px)\)/g;

  for (const m of css.matchAll(scaled)) {
    assert.equal(m[2], kit.get(m[1]), `${m[1]} fallback differs from the kit`);
  }
  const bare = css.replace(scaled, "SCALED");
  for (const m of bare.matchAll(/font-size:[ \t]*([^;}"\n]+)/g)) {
    const value = m[1].trim();
    assert.ok(value === "inherit" || value === "0" || !/\d(px|rem|em|pt)\b/.test(value), `font-size: ${value}`);
  }
  for (const m of bare.matchAll(/(?:^|[;{\s])font:[ \t]*([^;}"\n]+)/g)) {
    assert.doesNotMatch(m[1], /\d(px|rem|em|pt)\b(?!\s*\))/, `font: ${m[1]}`);
  }
});

test("canvas uses the shared tricolor once, first in the app shell", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.equal(html.match(/class="[^"]*\bkannel-tricolor\b/g)?.length, 1);
  assert.match(html, /<div class="prototype"[^>]*>\s*<div class="kannel-tricolor" aria-hidden="true"><\/div>/);
  assert.doesNotMatch(html, /linear-gradient\([^)]*#0072ce/i);
  assert.doesNotMatch(html, /#15171c 1px 2px/);
});

test("canvas score panes are kannel-paper", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.match(html, /<div class="score-stage kannel-paper">/);
  assert.doesNotMatch(html, /\.score-stage\s*\{[^}]*background/);
});

test("canvas controls use the target token and the phone state is touch", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const { blocks } = styleSources(html);
  const control =
    /button|input|select|textarea|\[role="tab"\]|\.(quiet-button|primary|secondary|pill|mode-tab|icon-button|send-button|play-button|global-nav-btn|source-button|score-item|library-action|mix-preset|tempo-chip|toggle-button|loop-input)\b/;

  for (const [, selector, body] of blocks.join("\n").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!control.test(selector)) continue;
    for (const m of body.matchAll(/min-height:\s*([^;]+)/g)) {
      const value = m[1].trim();
      const px = /^(\d+)px$/.exec(value);
      assert.ok(
        value === "var(--kannel-target-min, 32px)" || value === "0" || (px && Number(px[1]) > 40),
        `${selector.trim()} min-height: ${value}`,
      );
    }
  }
  assert.doesNotMatch(html, /style="[^"]*min-height:\s*\d+px/);
  assert.match(html, /prototype\.dataset\.touch\s*=/);
  assert.match(html, /document\.documentElement\.dataset\.touch\s*=/);
});

/** Repeats a removal until nothing changes, so a removal cannot leave a new match behind. */
function removeAll(text, pattern) {
  let previous;
  do {
    previous = text;
    text = text.replace(pattern, "");
  } while (text !== previous);
  return text;
}

/** The markup a singer reads: no styles, style attributes or scripts. */
function visibleMarkup(html) {
  let text = removeAll(html, /<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi);
  text = removeAll(text, /<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi);
  return removeAll(text, /\sstyle="[^"]*"/gi);
}

/** The source of the Coach panel: <section ... data-panel="coach"> to its closing tag. */
function coachPanel(html) {
  const open = html.search(/<section[^>]*data-panel="coach"/);
  assert.ok(open > 0, "the Canvas has a Coach panel");
  let depth = 0;
  const tags = /<\/?section\b/g;
  tags.lastIndex = open;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    depth += m[0] === "<section" ? 1 : -1;
    if (depth === 0) return html.slice(open, html.indexOf(">", m.index) + 1);
  }
  throw new Error("the Coach panel is not closed");
}

// COACH-17: no Library tab or Home screen; the rail's "Add scores" is the one way to add scores.
test("canvas has no Library tab and exactly one Add scores button", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.doesNotMatch(html, /role="tab"[^>]*data-value="library"/);
  assert.doesNotMatch(html, /data-value="library"/);
  assert.doesNotMatch(html, /data-panel="library"/);
  assert.equal(visibleMarkup(html).match(/>\s*Add scores\s*</g)?.length, 1);
});

// COACH-11, T12: Kratt is the only assistant, with one header entry point.
test("canvas has one Kratt entry point in the header and no Ask Claude", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.doesNotMatch(html, /Ask Claude/);
  assert.doesNotMatch(html, /Claude for tips/);
  assert.equal(html.match(/data-action="chat-toggle"/g)?.length, 1);
  assert.doesNotMatch(html, /class="mobile-chat-button"/);
  assert.doesNotMatch(html, /data-action="chat-open"/);
});

test("canvas Coach panel: one part, no select, one filled button, sections in the shipped order", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const panel = coachPanel(html);

  // COACH-10: the part is read-only text from the one part store.
  assert.doesNotMatch(panel, /<select/);
  assert.match(panel, /id="coach-part"/);
  // COACH-09: in the idle markup the start button is the only filled one.
  assert.equal(panel.match(/class="[^"]*\bprimary\b/g)?.length, 1);
  assert.match(panel, /<button[^>]*id="coach-start"[^>]*class="[^"]*\bprimary\b/);
  // COACH-14: one title; the page heading says Coach, the card says the score.
  assert.doesNotMatch(panel, /<h[1-6][^>]*>\s*Coach/);
  // COACH-01, -03, -06, -13: coverage, share on pitch, Where to work, bars, notes by result, Details.
  const order = ["coach-report-coverage", "coach-report-avg", "coach-highlights", "coach-heat", "coach-histogram", "coach-details"]
    .map((id) => panel.indexOf(`id="${id}"`));
  assert.ok(order.every((at) => at > 0), `every summary section is present: ${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // COACH-08: the details carry no buttons.
  const details = panel.slice(panel.indexOf('id="coach-details"'), panel.indexOf("</details>", panel.indexOf('id="coach-details"')));
  assert.doesNotMatch(details, /<button/);
  // COACH-04: no confidence figure.
  assert.doesNotMatch(panel, /confidence/i);
});

// COACH-15: "65 %", "+51 cents"; no cent sign and no bare "86%" in what a singer reads.
test("canvas number formats follow COACH-15", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.doesNotMatch(html, /¢/);
  assert.doesNotMatch(visibleMarkup(html), /\d%/);
  // A template ending in "%" is text unless it sets a style length.
  const percentText = html.split("\n").filter((line) => /\$\{[^}]*\}%/.test(line) && !/\.style\.\w+ = `/.test(line));
  assert.deepEqual(percentText, []);
});

test("Coach view model: score heading and tempo as the Studio words them (decisions 5 and 6)", async () => {
  const view = await loadCoachView();

  assert.deepEqual(
    { ...view.coachHeaderView({ scoreId: "ave-verum", partName: "Alto", range: [17, 24] }) },
    { title: "Ave verum corpus", subtitle: "Printed title: Ave verum corpus K. 618", sessionLabel: "Alto · 8 bars · quarter = 90" },
  );
  // The same title after normalizing case and punctuation is not repeated.
  assert.equal(view.coachHeaderView({ scoreId: "koome-kokku", partName: "Alto", range: [1, 4] }).subtitle, null);
  assert.equal(
    view.coachHeaderView({ scoreId: "mu-suda", partName: "Tenor", range: [17, 24] }).sessionLabel,
    "Tenor · 8 bars · quarter = 76, then 92 from bar 21",
  );
  assert.equal(view.practiceTempo(0.65, { measure: 1, unit: "quarter", dotted: false, perMinute: 90 }).label, "65 % of quarter = 90");
  assert.equal(view.practiceTempo(0.65, { measure: 1, unit: "quarter", dotted: false, perMinute: 90 }).resulting, "quarter = 59");
});

test("Coach view model: the take summary in the shipped order and words", async () => {
  const view = await loadCoachView();
  const report = view.coachReportView({ scoreId: "ave-verum", part: "Alto", range: [17, 24] });

  assert.equal(report.coverage, "Graded bars 17–22 of the selected bars 17–24 · stopped early at bar 22 (bars 23–24 not reached)");
  assert.equal(report.summary, "50 % of notes on pitch (6 of 12 graded notes within 25 cents)");
  // COACH-06: label and result are separate parts.
  const bar19 = report.bars.find((bar) => bar.measure === 19);
  assert.deepEqual(
    { label: bar19.label, detail: bar19.detail, tone: bar19.tone },
    { label: "Possibly wrong note", detail: "bar average +51 cents · 2 notes", tone: "danger" },
  );
  assert.equal(report.bars.find((bar) => bar.measure === 17).detail, "bar average −2 cents · 2 notes");
  assert.deepEqual(
    report.histogram.map((row) => `${row.label} ${row.count}`),
    ["On pitch 6", "Sharp 5", "Flat 1", "Not sure (not graded) 1", "No sound 0"],
  );
  assert.equal(report.whereEmpty, "Nothing stood out to work on.");
  assert.equal(view.CENTS_HELP, "100 cents = one semitone");
});

test("Coach view model: findings, tentative evidence and one action set per finding", async () => {
  const view = await loadCoachView();
  const report = view.coachReportView({ scoreId: "ave-verum", part: "Alto", range: [17, 24] });

  assert.deepEqual(
    report.findings.map((item) => `${item.title}: ${item.detail} [${item.tone}${item.tentative ? ", tentative" : ""}]`),
    [
      "Alto, bar 19: Possibly wrong note · sang about F4, expected E4 · bar average +51 cents · based on 2 notes [danger]",
      "Alto, bar 20: Sharp · bar average +31 cents · based on 3 notes [warn]",
      "Alto, bar 21: Possibly flat · bar average −30 cents · based on 1 note, too few to be sure [neutral, tentative]",
    ],
  );
  // The details carry no actions; Where to work has the actionable findings only.
  assert.ok(report.findings.every((item) => item.actions.length === 0));
  assert.deepEqual(report.workItems.map((item) => item.title), ["Alto, bar 19", "Alto, bar 20"]);
  const [top] = report.workItems;
  assert.deepEqual(
    top.actions.map((action) => [action.label, action.name]),
    [
      ["Loop this bar", "Loop bar 19"],
      ["Slow to 65 % of quarter = 90", "Slow bar 19 to 65 % of quarter = 90 (quarter = 59)"],
      ["Ask Kratt", "Ask Kratt about Alto, bar 19"],
    ],
  );
  assert.equal(
    top.question,
    "How do I fix bar 19 in the Alto part? We were sharp by 51 cents on average over 2 notes, possibly a wrong note.",
  );
});

test("Coach view model: exactly one primary action per state", async () => {
  const view = await loadCoachView();
  const report = view.coachReportView({ scoreId: "ave-verum", part: "Alto", range: [17, 24] });
  const work = report.workItems.map((item) => item.finding);

  assert.equal(view.primaryAction("idle", []).name, "Start listening");
  assert.equal(view.primaryAction("listening", []).name, "Stop and see summary");
  assert.deepEqual({ ...view.primaryAction("report", work) }.name, "Loop bar 19");
  assert.equal(report.primary.name, "Loop bar 19");
  // Nothing actionable: trying again is the next step.
  assert.equal(view.primaryAction("report", []).name, "Try again");
  assert.equal(view.coachReportView({ scoreId: "ave-verum", part: "Alto", range: [17, 18] }).primary.name, "Try again");
});

test("Coach view model: score marks, readout and the singer-facing status words", async () => {
  const view = await loadCoachView();
  const report = view.coachReportView({ scoreId: "ave-verum", part: "Alto", range: [17, 24] });
  const labels = report.marks.notes.map((mark) => mark.label);

  assert.ok(labels.includes("Bar 19 beat 3: possibly wrong note, +70 cents"));
  assert.ok(labels.includes("Bar 21 beat 3: not sure, not graded"));
  assert.deepEqual([...report.marks.shaded], [23, 24]);
  assert.equal(
    view.noteReadout(report.marks.notes.find((mark) => mark.measure === 19 && mark.beat === 3)),
    "Bar 19 · beat 3 · expected E4 · sung +70 cents, about F4 (possibly wrong note)",
  );
  // COACH-16 and T12: the status line and the library line.
  assert.deepEqual({ ...view.connectionStatus(null) }, { text: "Ready", tone: "ok" });
  assert.equal(view.connectionStatus({ kind: "export", ok: true, format: "pdf" }).text, "Export ready: PDF.");
  assert.equal(view.PERSISTENCE_TEXT, "Your settings won't be saved after you close this page.");
  assert.equal(
    view.resumeSummary({ partName: "Alto", tempo: 75, takeOnPitch: 50 }),
    "Alto · speed 75 % · last take 50 % on pitch",
  );
  assert.deepEqual(
    ["idle", "listening", "report"].map((phase) => view.MODE_BADGE[phase].text),
    ["Ready", "Listening", "Stopped"],
  );
});

test("canvas renders the Coach strings from the view model, not its own copy", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const main = html.slice(html.lastIndexOf("<script>"));

  for (const shipped of ["Possibly wrong note", "Where to work", "Not sure (not graded)", "Stop and see summary"]) {
    assert.doesNotMatch(main, new RegExp(`"${shipped}"`), `${shipped} is written outside the view model`);
  }
  assert.match(main, /KannelCoachView/);
});
