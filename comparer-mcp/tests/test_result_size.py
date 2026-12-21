"""CMP-13: a compare_scores result stays bounded and says when it was cut."""

import json

import jsonschema
import pytest

from comparer_mcp.comparison_view import MAX_CHANGES, MAX_FULL_TEXT_BYTES
from comparer_mcp.server import call_tool_result, list_tools

from .xmlbuild import bar, part, score

BARS = 150
VOICES = ("Soprano", "Alto", "Tenor", "Bass")


def _big(octave: int) -> str:
    """Every note of the other octave differs from every note of this one."""
    names = [f"{step}{octave}" for step in "CDEFGAB"]
    parts = []
    for index, voice in enumerate(VOICES, 1):
        measures = [
            bar(str(m + 1), *(names[(m + k) % 7] for k in range(4)), **({"time": "4/4"} if m == 0 else {}))
            for m in range(BARS)
        ]
        parts.append(part(f"P{index}", voice, *measures))
    return score(*parts)


@pytest.fixture(scope="module")
def big_pair():
    return {"reference_xml": _big(4), "target_xml": _big(3)}


async def _schema():
    return next(tool for tool in await list_tools() if tool.name == "compare_scores").output_schema


class TestFullDetailSize:
    async def test_a_large_pair_in_full_detail_stays_under_the_documented_size(self, big_pair):
        result = await call_tool_result("compare_scores", {**big_pair, "detail": "full"})

        text = result.content[0].text
        assert len(text.encode("utf-8")) <= MAX_FULL_TEXT_BYTES
        data = result.structured_content
        assert data["truncated"] is True
        assert data["count"] == len(data["changes"]) == MAX_CHANGES
        assert data["total_changes"] == data["summary"]["total_notes_compared"] > MAX_CHANGES
        assert any("first 500 of" in warning for warning in data["warnings"])
        jsonschema.validate(data, await _schema())

    async def test_full_part_diffs_carry_only_the_returned_changes(self, big_pair):
        data = (await call_tool_result("compare_scores", {**big_pair, "detail": "full"})).structured_content

        listed = [ndiff for pd in data["part_diffs"] for md in pd["measure_diffs"] for ndiff in md["note_diffs"]]
        assert len(listed) == MAX_CHANGES
        assert all(ndiff["operation"] != "MATCH" for ndiff in listed)

    async def test_changes_detail_is_cut_the_same_way(self, big_pair):
        data = (await call_tool_result("compare_scores", {**big_pair, "detail": "changes"})).structured_content

        assert data["truncated"] is True and data["count"] == MAX_CHANGES

    async def test_a_small_result_is_not_cut(self):
        small = score(part("P1", "Soprano", bar("1", "C4", "D4", "E4", "F4", time="4/4")))
        other = score(part("P1", "Soprano", bar("1", "C4", "D4", "E4", "G4", time="4/4")))

        data = (
            await call_tool_result("compare_scores", {"reference_xml": small, "target_xml": other, "detail": "full"})
        ).structured_content

        assert data["truncated"] is False
        assert data["total_changes"] == data["count"] == 1
        assert "warnings" not in data
        assert json.dumps(data)
