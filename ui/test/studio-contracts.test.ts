// Ties the Studio contracts to their sources: the six servers' Python code, the Phase 2 mock-up
// and the app modules the Studio may import directly. A drift on either side fails here.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PHASE2_ACTIONS, PHASE2_CONTROLS, STUDIO_ACTION_IDS, controlOutcomes } from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
import { REFERENCE_MEDIA_TYPES } from "@sheet-music-mcp/ui-kit/studio/references";
import { SERVER_ERROR_CODES, SERVER_IDS, SERVER_INVENTORY, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const ui = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(join(repo, path), "utf8");

function pythonFiles(dir: string): string[] {
  return readdirSync(join(repo, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__pycache__" ? [] : pythonFiles(path);
    return entry.name.endsWith(".py") ? [path] : [];
  });
}

interface DeclaredTools {
  names: string[];
  app: string[];
  deprecated: string[];
}

/** Tool declarations as the server source writes them: `name="..."` opens each Tool(...) block. */
function declaredTools(server: ServerId): DeclaredTools {
  const declared: DeclaredTools = { names: [], app: [], deprecated: [] };
  const files = pythonFiles(`${server}/src/${SERVER_INVENTORY[server].pythonPackage}`);
  for (const file of files) {
    const blocks = read(file).split(/^\s+name="([a-z_]+)",?\s*$/m);
    for (let index = 1; index < blocks.length; index += 2) {
      const name = blocks[index] as string;
      const body = blocks[index + 1] ?? "";
      declared.names.push(name);
      if (/app_only=True/.test(body)) declared.app.push(name);
      if (/description=_deprecated\(|description="\(Deprecated/.test(body)) declared.deprecated.push(name);
    }
  }
  if (files.some((file) => /\bDESCRIBE_SCORE_TOOL\b/.test(read(file)))) declared.names.push("describe_score");
  return { names: declared.names.sort(), app: declared.app.sort(), deprecated: declared.deprecated.sort() };
}

describe("server inventory against the Python sources", () => {
  it.each(SERVER_IDS)("%s declares exactly the inventoried tools", (server) => {
    const tools = SERVER_INVENTORY[server].tools;
    const declared = declaredTools(server);
    expect(tools.map((tool) => tool.name).sort()).toEqual(declared.names);
    expect(tools.filter((tool) => tool.visibility === "app").map((tool) => tool.name).sort()).toEqual(declared.app);
    expect(tools.filter((tool) => tool.deprecated).map((tool) => tool.name).sort()).toEqual(declared.deprecated);
  });

  it("uses each server's UI namespace for its tool UIs", () => {
    for (const server of SERVER_IDS) {
      const { uiNamespace, tools } = SERVER_INVENTORY[server];
      for (const tool of tools) if (tool.ui) expect(tool.ui).toMatch(new RegExp(`^ui://${uiNamespace}/[a-z-]+$`));
      expect(read(`${server}/src/${SERVER_INVENTORY[server].pythonPackage}/server.py`)).toContain(`ui://${uiNamespace}/`);
    }
  });

  it("knows only error codes the servers can send", () => {
    const sources = [...pythonFiles("sheet-music-mcp-core/src"), ...SERVER_IDS.flatMap((server) => pythonFiles(`${server}/src`))]
      .map(read)
      .join("\n");
    for (const code of SERVER_ERROR_CODES) expect(sources, code).toContain(`"${code}"`);
  });

  it("uses the media types the servers deliver", () => {
    expect(read("sheet-music-mcp-core/src/sheet_music_mcp_core/references.py")).toContain(`SCORE_MIME_TYPE = "${REFERENCE_MEDIA_TYPES.score}"`);
    expect(read("synth-mcp/src/synth_mcp/server.py")).toContain(`"${REFERENCE_MEDIA_TYPES.audio}"`);
    expect(REFERENCE_MEDIA_TYPES["source-image"]).toBe("image/jpeg");
    expect(read("omr-mcp/src/omr_mcp/previews.py")).toContain('image.save(temporary, "JPEG"');
  });
});

describe("omr-mcp features against its capabilities", () => {
  const omr = read("omr-mcp/src/omr_mcp/server.py");

  it("reports the pdf input format only when the optional extra imports", () => {
    expect(omr).toMatch(/\*\(\["pdf"\] if pdf_support_available\(\) else \[\]\)/);
    expect(read("omr-mcp/src/omr_mcp/health.py")).toContain('"PDF pages (optional)"');
  });

  it("names the pdf feature wherever the inventory or the capability map uses it", () => {
    const formats = SERVER_INVENTORY["omr-mcp"].tools.flatMap((tool) => tool.inputFormats ?? []);
    expect(formats.filter((input) => input.feature !== undefined).map((input) => [input.format, input.feature])).toEqual([
      ["pdf", "pdf"],
      ["pdf", "pdf"],
    ]);
    const required = Object.values(PHASE2_ACTIONS)
      .flatMap((contract) => ("variants" in contract ? Object.values(contract.variants) : [contract]))
      .flatMap((outcome) => (outcome.kind === "tool" ? (outcome.requires ?? []) : []))
      .filter((requirement) => requirement.server === "omr-mcp")
      .map((requirement) => requirement.feature);
    expect([...new Set(required)].sort()).toEqual(["engine:audiveris", "pdf"]);
  });
});

const mockup = ".github/extensions/kannel-rehearsal-studio";

/** Every interactive control in the Phase 2 mock-up, by the id the capability map uses. */
function mockupControls(html: string): string[] {
  // Controls the page builds in script set `dataset.action` instead of writing the attribute.
  const actions = [...html.matchAll(/data-action="([a-z-]+)"|dataset\.action = "([a-z-]+)"/g)].map((match) => (match[1] ?? match[2]) as string);
  const fields = [...html.matchAll(/<(?:input|form|select)\b(?![^>]*data-action)[^>]*\bid="([a-z-]+)"/g)].map((match) => `#${match[1]}`);
  const extras = [
    [/data-prompt="/, "[data-prompt]"],
    [/class="[^"]*\bprofile-button\b/, "profile"],
    [/class="skip-link"/, "skip-link"],
    [/\.mode-tabs"\)\.addEventListener\("keydown"/, "key:mode-tabs"],
    [/event\.code === "Space"/, "key:space"],
    [/event\.key === "l"/, "key:l"],
    [/event\.key === "Escape"/, "key:escape"],
  ] as const;
  const found = extras.filter(([pattern]) => pattern.test(html)).map(([, id]) => id);
  return [...new Set([...actions, ...fields, ...found])].sort();
}

describe("Phase 2 controls against the mock-up", () => {
  const html = read(`${mockup}/studio.html`);

  it("maps every visible control, and nothing the mock-up does not show", () => {
    expect(Object.keys(PHASE2_CONTROLS).sort()).toEqual(mockupControls(html));
  });

  it("gives every literal control value exactly one outcome", () => {
    const pairs = [...html.matchAll(/data-action="([a-z-]+)"[^>]*?\bdata-value="([^"$]+)"/g)];
    expect(pairs.length).toBeGreaterThan(40);
    for (const [, control, value] of pairs) {
      expect(controlOutcomes(control as string, value), `${control}=${value}`).toHaveLength(1);
    }
  });

  it("binds each control to the reducer action the mock-up dispatches", () => {
    // ask-revise sends a revise request with the selected hunks, not a free chat message.
    const renamed: Record<string, string> = { "ask-revise": "ask_revise" };
    // The run(...) must belong to the same if: never cross a block end or the next control's test.
    const dispatches = [
      ...html.matchAll(/action === "([a-z-]+)"(?:\s*\|\|\s*action === "([a-z-]+)")?\)\s*\{?(?:(?!action ===)[^}])*?run\("([a-z_]+)"/g),
    ];
    expect(dispatches.length).toBeGreaterThan(30);
    for (const [, first, second, reducer] of dispatches) {
      for (const control of [first, second].filter((value): value is string => value !== undefined)) {
        expect(PHASE2_CONTROLS[control]?.action, control).toBe(renamed[control] ?? reducer);
      }
    }
  });

  it("knows every action the mock-up reducer handles or dispatches", () => {
    const reducer = [...read(`${mockup}/state.mjs`).matchAll(/^\s+case "([a-z_]+)":/gm)].map((match) => match[1] as string);
    const dispatched = [...html.matchAll(/\brun\("([a-z_]+)"/g)].map((match) => match[1] as string);
    expect(reducer.length).toBeGreaterThan(30);
    for (const action of [...reducer, ...dispatched]) expect(STUDIO_ACTION_IDS, action).toContain(action);
  });
});

/**
 * App controllers and models the Studio may import directly: none touches the DOM, and each
 * reaches the host only through the kit's HostBridge. The DOM wiring (dom.ts, main.ts,
 * diff-viewer/panes.ts, practice-coach/scoreDom.ts, recognition-review/score.ts,
 * setup-doctor/clipboard.ts) stays with each page.
 */
const REUSABLE_APP_MODULES = [
  "apps/abc-workbench/messages.ts",
  "apps/abc-workbench/review.ts",
  "apps/abc-workbench/validation.ts",
  "apps/abc-workbench/workbench.ts",
  "apps/diff-viewer/messages.ts",
  "apps/diff-viewer/model.ts",
  "apps/diff-viewer/viewer.ts",
  "apps/practice-coach/coach.ts",
  "apps/practice-coach/histogram.ts",
  "apps/practice-coach/history.ts",
  "apps/practice-coach/messages.ts",
  "apps/practice-coach/meter.ts",
  "apps/practice-coach/polling.ts",
  "apps/practice-coach/pushQueue.ts",
  "apps/practice-coach/scoreAnnotator.ts",
  "apps/practice-coach/scoreMap.ts",
  "apps/practice-coach/scoreStage.ts",
  "apps/practice-coach/status.ts",
  "apps/practice-coach/tips.ts",
  "apps/practice-player/audio.ts",
  "apps/practice-player/follower.ts",
  "apps/practice-player/mixer.ts",
  "apps/practice-player/player.ts",
  "apps/practice-player/playhead.ts",
  "apps/practice-player/ports.ts",
  "apps/practice-player/tempo.ts",
  "apps/practice-player/track.ts",
  "apps/recognition-review/advice.ts",
  "apps/recognition-review/issues.ts",
  "apps/recognition-review/measures.ts",
  "apps/recognition-review/messages.ts",
  "apps/recognition-review/preview.ts",
  "apps/recognition-review/review.ts",
  "apps/recognition-review/reviewer.ts",
  "apps/score-viewer/messages.ts",
  "apps/score-viewer/viewer.ts",
  "apps/setup-doctor/doctor.ts",
  "apps/setup-doctor/report.ts",
];

/** Browser adapters a reusable controller imports: browser APIs only inside functions, behind a port. */
const IMPORT_SAFE_ADAPTERS = ["apps/practice-coach/audioCapture.ts"];

describe("app modules the Studio may reuse", () => {
  it.each(REUSABLE_APP_MODULES)("%s is free of DOM code", (module) => {
    // Comments may name the DOM type a port stands in for, and a field may be called "window"; only DOM globals count.
    const code = readFileSync(join(ui, module), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/(?<![.\w])(document|window|navigator)\b(?!\s*\??:)|\bnew AudioContext\b|\bHTML[A-Za-z]*Element\b/);
  });

  it.each(REUSABLE_APP_MODULES)("%s imports only reusable modules and the kit", (module) => {
    const source = readFileSync(join(ui, module), "utf8");
    for (const [, specifier] of source.matchAll(/from\s+"([^"]+)"/g)) {
      if (specifier?.startsWith("@sheet-music-mcp/ui-kit/")) {
        expect(specifier, module).not.toBe("@sheet-music-mcp/ui-kit/score/ScoreView");
        continue;
      }
      const target = relative(ui, join(ui, module, "..", specifier as string));
      expect([...REUSABLE_APP_MODULES, ...IMPORT_SAFE_ADAPTERS], `${module} → ${specifier}`).toContain(target);
    }
  });

  it("names only modules that exist", () => {
    for (const module of [...REUSABLE_APP_MODULES, ...IMPORT_SAFE_ADAPTERS]) expect(existsSync(join(ui, module)), module).toBe(true);
  });
});
