"""P3: the deprecated aliases quick_similarity and list_changes honor options like the others."""

import json

import pytest

from comparer_mcp.server import call_tool, list_tools

from .xmlbuild import bar, measure, n, part, score

REFERENCE = score(
    part("P1", "Soprano", bar("1", "C4", "D4", "E4", "F4", time="4/4")),
    part("P2", "Alto", measure("1", n("A3"), n("B3", articulations=("staccato",)), n("C4"), n("D4"), time="4/4")),
)
TARGET = score(
    part("P1", "Soprano", bar("1", "C4", "D4", "E4", "F4", time="4/4")),
    part("P2", "Alto", measure("1", n("A3"), n("B3"), n("C4"), n("D4"), time="4/4")),
)
PAIR = {"reference_xml": REFERENCE, "target_xml": TARGET}


async def _json(name, arguments):
    return json.loads((await call_tool(name, arguments))[0].text)


@pytest.mark.parametrize("name", ["quick_similarity", "list_changes"])
async def test_schema_takes_options(name):
    tool = next(t for t in await list_tools() if t.name == name)

    assert "options" in tool.input_schema["properties"]


async def test_quick_similarity_honors_options_parts():
    data = await _json("quick_similarity", {**PAIR, "options": {"parts": ["Soprano"]}})

    assert data["similarity_score"] == pytest.approx(1.0)
    assert data["summary"]["parts_matched"] == 1


async def test_list_changes_honors_ignore_articulations():
    plain = await _json("list_changes", PAIR)
    ignoring = await _json("list_changes", {**PAIR, "options": {"ignore_articulations": True}})

    assert plain["count"] == 1
    assert ignoring["count"] == 0
