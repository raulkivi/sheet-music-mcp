import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStudioTools } from "./studio-tools.ts";

const handout = readFileSync(new URL("../fixtures/handout.pdf", import.meta.url), "latin1");
const PDF_URL = `data:application/pdf;base64,${btoa(handout)}`;
const PNG_URL = "data:image/png;base64,iVBORw0KGgo=";

function call(name: string, args: Record<string, unknown>) {
  return createStudioTools().callTool({ name, arguments: args });
}

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

async function status(images: string[]) {
  const tools = createStudioTools();
  const started = await tools.callTool({ name: "start_recognition", arguments: { images } });
  const jobId = (started.structuredContent as { job_id: string }).job_id;
  const polls: Record<string, unknown>[] = [];
  for (let poll = 0; poll < 6; poll += 1) {
    const next = await tools.callTool({ name: "get_recognition_job", arguments: { job_id: jobId } });
    polls.push(next.structuredContent as Record<string, unknown>);
  }
  return polls;
}

describe("Studio mock start_recognition with a PDF", () => {
  it("reports one page_sources entry per PDF page and keeps the job running page by page", async () => {
    const polls = await status([PDF_URL]);
    const sources = [{ file: "inline PDF", page: 1 }, { file: "inline PDF", page: 2 }];
    expect(polls.map((poll) => poll.state)).toEqual(["running", "running", "partial", "partial", "partial", "partial"]);
    expect(polls.map((poll) => poll.progress)).toEqual([1, 2, 2, 2, 2, 2]);
    expect(polls.every((poll) => poll.total === 2)).toBe(true);
    expect(polls.every((poll) => JSON.stringify(poll.page_sources) === JSON.stringify(sources))).toBe(true);
  });

  it("lists plain images in a mixed request as inline images, in order", async () => {
    const [first] = await status([PNG_URL, PDF_URL]);
    expect(first?.page_sources).toEqual([
      { file: "inline image", page: 1 },
      { file: "inline PDF", page: 1 },
      { file: "inline PDF", page: 2 },
    ]);
  });

  it("numbers the PDFs in request order when there are several, as omr-mcp does", async () => {
    const [first] = await status([PDF_URL, PNG_URL, PDF_URL]);
    expect(first?.page_sources).toEqual([
      { file: "inline PDF 1", page: 1 },
      { file: "inline PDF 1", page: 2 },
      { file: "inline image", page: 1 },
      { file: "inline PDF 2", page: 1 },
      { file: "inline PDF 2", page: 2 },
    ]);
  });

  it("omits page_sources when no input was a PDF, as omr-mcp does", async () => {
    const [first] = await status([PNG_URL]);
    expect(first).not.toHaveProperty("page_sources");
    expect(first?.total).toBe(1);
  });

  it("answers UNSUPPORTED_FORMAT for a PDF it cannot read", async () => {
    const result = await call("start_recognition", { images: ["data:application/pdf;base64,AAAA"] });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("UNSUPPORTED_FORMAT");
  });
});
