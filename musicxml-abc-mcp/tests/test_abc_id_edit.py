"""An export's abc_id carried into the edit (APP-10).

The model sees the abc_id of a musicxml_to_abc export, passes it with its edited ABC, and the
ABC Workbench applies the accepted edit to the bars it came from with apply_abc_edit, instead of
turning an excerpt into a standalone score.
"""

import json

import jsonschema
import pytest

from musicxml_abc_mcp.abc_store import AbcStore
from musicxml_abc_mcp.presenter import ABC_OUTPUT_SCHEMA
from musicxml_abc_mcp.server import call_tool_result, list_tools

from .edit_fixtures import QUARTERS_ABC, SCORE, part_text


@pytest.fixture
def root(tmp_path, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(out))
    for name in ("SHEET_MUSIC_INPUT_ROOTS", "SHEET_MUSIC_INLINE_MAX_BYTES", "SHEET_MUSIC_MAX_SCORE_BYTES"):
        monkeypatch.delenv(name, raising=False)
    return out.resolve()


async def _export(**arguments) -> dict:
    result = await call_tool_result("musicxml_to_abc", {"musicxml": SCORE, **arguments})
    assert not result.is_error, result.content[0].text
    return result


async def _tool(name: str):
    return next(t for t in await list_tools() if t.name == name)


class TestExportId:
    async def test_the_model_reads_the_abc_id(self, root):
        result = await _export(part="Alto", measures=[2, 3])

        assert json.loads(result.content[0].text)["abc_id"] == result.structured_content["abc_id"]

    async def test_an_export_of_one_part_and_a_range_applies_to_its_score(self, root):
        result = await _export(part="Alto", measures=[2, 3])

        jsonschema.validate(result.structured_content, ABC_OUTPUT_SCHEMA)
        assert result.structured_content["applies_to_score"] is True

    @pytest.mark.parametrize("arguments", [{}, {"part": "Alto"}, {"measures": [2, 3]}])
    async def test_other_exports_do_not_apply(self, root, arguments):
        result = await _export(**arguments)

        assert result.structured_content["applies_to_score"] is False

    async def test_get_abc_reports_whether_it_applies(self, root):
        abc_id = (await _export(part="Alto", measures=[2, 3])).structured_content["abc_id"]

        fetched = await call_tool_result("get_abc", {"abc_id": abc_id})

        assert fetched.structured_content["applies_to_score"] is True
        assert "musicxml" not in fetched.structured_content

    async def test_abc_to_musicxml_accepts_the_id(self, root):
        tool = await _tool("abc_to_musicxml")
        abc_id = (await _export(part="Alto", measures=[2, 3])).structured_content["abc_id"]

        result = await call_tool_result("abc_to_musicxml", {"abc": QUARTERS_ABC, "abc_id": abc_id})

        assert "abc_id" in tool.input_schema["properties"]
        assert not result.is_error


class TestApplyByExportId:
    async def test_schema_offers_the_id_as_the_score_source(self):
        schema = (await _tool("apply_abc_edit")).input_schema

        assert "abc_id" in schema["properties"]
        assert {"required": ["abc_id"]} in schema["oneOf"]
        assert schema["required"] == ["abc"]

    async def test_edits_the_exported_bars_of_the_exported_score(self, root):
        abc_id = (await _export(part="Alto", measures=[2, 3])).structured_content["abc_id"]

        by_id = await call_tool_result(
            "apply_abc_edit", {"abc_id": abc_id, "abc": QUARTERS_ABC, "return": "inline"}
        )
        direct = await call_tool_result(
            "apply_abc_edit",
            {"musicxml": SCORE, "part": "Alto", "measures": [2, 3], "abc": QUARTERS_ABC, "return": "inline"},
        )

        assert not by_id.is_error, by_id.content[0].text
        payload = json.loads(by_id.content[0].text)
        assert payload["musicxml"] == json.loads(direct.content[0].text)["musicxml"]
        assert payload["part"] == "P2" and payload["measures"] == [2, 3]
        assert part_text(SCORE, "P1") in payload["musicxml"]

    async def test_an_export_without_a_range_cannot_be_applied(self, root):
        abc_id = (await _export(part="Alto")).structured_content["abc_id"]

        result = await call_tool_result("apply_abc_edit", {"abc_id": abc_id, "abc": QUARTERS_ABC})

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "INVALID_PARAMETER"

    @pytest.mark.parametrize("extra", [{"part": "Alto"}, {"measures": [2, 3]}])
    async def test_part_or_measures_with_an_id_is_rejected(self, root, extra):
        abc_id = (await _export(part="Alto", measures=[2, 3])).structured_content["abc_id"]

        result = await call_tool_result("apply_abc_edit", {"abc_id": abc_id, "abc": QUARTERS_ABC, **extra})

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "INVALID_PARAMETER"

    @pytest.mark.parametrize("missing", ["part", "measures"])
    async def test_a_score_still_needs_part_and_measures(self, root, missing):
        arguments = {"musicxml": SCORE, "part": "Alto", "measures": [2, 3], "abc": QUARTERS_ABC}
        del arguments[missing]

        result = await call_tool_result("apply_abc_edit", arguments)

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "INVALID_PARAMETER"

    async def test_an_unknown_id_is_invalid_parameter(self, root):
        result = await call_tool_result("apply_abc_edit", {"abc_id": "nope", "abc": QUARTERS_ABC})

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "INVALID_PARAMETER"


class TestStoreSource:
    def test_the_source_is_kept_apart_from_the_export(self):
        store = AbcStore()
        abc_id = store.put({"abc": "X:1", "parts_included": ["P2"], "warnings": []}, source=("<score/>", "P2", [2, 3]))

        assert store.get(abc_id) == {"abc": "X:1", "parts_included": ["P2"], "warnings": []}
        assert store.source(abc_id) == ("<score/>", "P2", [2, 3])

    def test_no_source_is_invalid_parameter(self):
        store = AbcStore()
        abc_id = store.put({"abc": "X:1", "parts_included": ["P1"], "warnings": []})

        with pytest.raises(Exception) as caught:
            store.source(abc_id)
        assert caught.value.error_code == "INVALID_PARAMETER"
