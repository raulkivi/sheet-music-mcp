"""The results the Diff Viewer reads, recorded as JSON fixtures for the UI tests (UIP-2).

Each test runs the real tool in-process and compares the result with
ui/test/fixtures/contracts/comparer-mcp/. The UI's Vitest suite loads the same files. After an
intended change to a result: ``UPDATE_UI_CONTRACTS=1 pytest tests/test_ui_contract_fixtures.py``
and commit the fixtures. The viewer is packaged in these tests, so results carry ``diff_id``.
"""

import json
import re
from pathlib import Path

import pytest

from sheet_music_mcp_core.testing import check_ui_contract, volatile_ids

import comparer_mcp.server as server

from .test_server import REFERENCE_XML, TARGET_XML

FIXTURES = Path(__file__).resolve().parents[2] / "ui" / "test" / "fixtures" / "contracts" / "comparer-mcp"
PAIR = {"reference_xml": REFERENCE_XML, "target_xml": TARGET_XML}


# The version music21 stamps into the MusicXML it writes; it changes with every music21 release.
MUSIC21_VERSION = re.compile(r"music21 v\.[\d.]+")


def _stable(payload):
    """music21 numbers its parts at random, stamps today's date and its own version, and the diff
    id is random; all get stable names."""
    payload = json.loads(MUSIC21_VERSION.sub("music21 v.<VERSION>", json.dumps(payload)))
    patterns = [r"P[0-9a-f]{32}", r"(?<=<encoding-date>)\d{4}-\d{2}-\d{2}(?=</encoding-date>)"]
    diff_id = payload["structuredContent"].get("diff_id")
    if diff_id:
        patterns.append(re.escape(diff_id))
    return volatile_ids(payload, *patterns)


def contract(tool: str, result) -> None:
    check_ui_contract(FIXTURES / f"{tool}.json", result, normalize=_stable)


@pytest.fixture
def paths(tmp_path, monkeypatch):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
    reference, target = tmp_path / "reference.musicxml", tmp_path / "target.musicxml"
    reference.write_text(REFERENCE_XML, encoding="utf-8")
    target.write_text(TARGET_XML, encoding="utf-8")
    return {"reference_path": str(reference), "target_path": str(target)}


async def test_compare_scores_at_every_detail_level(packaged_ui):
    for detail in ("summary", "changes", "full"):
        result = await server.call_tool_result("compare_scores", {**PAIR, "detail": detail})
        contract(f"compare_scores_{detail}", result)


async def test_the_deprecated_comparisons(packaged_ui, paths):
    contract("compare_musicxml", await server.call_tool_result("compare_musicxml", PAIR))
    contract("compare_musicxml_files", await server.call_tool_result("compare_musicxml_files", paths))
    contract("generate_comparison_report", await server.call_tool_result("generate_comparison_report", PAIR))


async def test_the_annotated_pair(packaged_ui):
    diff_id = (await server.call_tool_result("compare_scores", {**PAIR, "detail": "changes"})).structured_content["diff_id"]
    contract("get_diff_scores", await server.call_tool_result("get_diff_scores", {"diff_id": diff_id}))


async def test_the_change_list_of_a_summary_comparison(packaged_ui):
    diff_id = (await server.call_tool_result("compare_scores", PAIR)).structured_content["diff_id"]
    contract("get_diff_changes", await server.call_tool_result("get_diff_changes", {"diff_id": diff_id}))
