import { describe, expect, it } from "vitest";
import { NoSuchTool } from "./tool-backends.ts";
import { scoreXmlTools } from "./score-xml-mock.ts";

const tools = scoreXmlTools(async (name) => `<score-partwise><!-- ${name} --></score-partwise>`);

describe("scoreXmlTools", () => {
  it("answers a known score_id with the fixture it names", async () => {
    const result = await tools.callTool({ name: "get_score_xml", arguments: { score_id: "mock-score-satb-long-bars-5-8" } });
    expect(result.structuredContent).toEqual({
      score_id: "mock-score-satb-long-bars-5-8",
      musicxml: "<score-partwise><!-- satb-long-bars-5-8.musicxml --></score-partwise>",
    });
  });

  it("answers an unknown id with the server's INVALID_PARAMETER envelope", async () => {
    const result = await tools.callTool({ name: "get_score_xml", arguments: { score_id: "gone" } });
    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({ error_code: "INVALID_PARAMETER" });
  });

  it("has no other tool", async () => {
    await expect(tools.callTool({ name: "render_page_svg" })).rejects.toBeInstanceOf(NoSuchTool);
  });
});
