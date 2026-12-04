// Test helper: runs the Canvas's inline Coach view model (<script id="kannel-coach-view"> in
// studio.html) in this realm, so the tests check the strings the page really renders.
import { readFile } from "node:fs/promises";
import vm from "node:vm";

export async function studioHtml() {
  return readFile(new URL("./studio.html", import.meta.url), "utf8");
}

export async function loadCoachView() {
  const html = await studioHtml();
  const source = /<script id="kannel-coach-view">([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (source === undefined) throw new Error("studio.html has no <script id=\"kannel-coach-view\">.");
  const sandbox = {};
  vm.runInThisContext(`(function (globalThis) {${source}\n})`)(sandbox);
  if (!sandbox.KannelCoachView) throw new Error("The Coach view model did not define KannelCoachView.");
  return sandbox.KannelCoachView;
}
