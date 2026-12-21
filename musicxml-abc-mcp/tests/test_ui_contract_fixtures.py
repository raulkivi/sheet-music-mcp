"""The results the ABC Workbench reads, recorded as JSON fixtures for the UI tests (UIP-2).

Each test runs the real tool in-process and compares the result with
ui/test/fixtures/contracts/musicxml-abc-mcp/. The UI's Vitest suite loads the same files. After an
intended change to a result: ``UPDATE_UI_CONTRACTS=1 pytest tests/test_ui_contract_fixtures.py``
and commit the fixtures.
"""

import json
import re
from pathlib import Path

from sheet_music_mcp_core.testing import check_ui_contract, volatile_ids

from musicxml_abc_mcp.server import call_tool_result

from .test_server import MINIMAL_ABC, MINIMAL_MUSICXML

FIXTURES = Path(__file__).resolve().parents[2] / "ui" / "test" / "fixtures" / "contracts" / "musicxml-abc-mcp"
# music21 writes the date and its version into the MusicXML and gives parsed parts random ids.
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
MUSIC21_VERSION = re.compile(r"music21 v\.[\d.]+")


def _stable(payload):
    text = MUSIC21_VERSION.sub("music21 v.<VERSION>", DATE.sub("<DATE>", json.dumps(payload)))
    payload = json.loads(text)
    patterns = [r"P[0-9a-f]{32}"]
    abc_id = payload["structuredContent"].get("abc_id")
    if abc_id:
        patterns.append(re.escape(abc_id))
    return volatile_ids(payload, *patterns)


def contract(tool: str, result) -> None:
    check_ui_contract(FIXTURES / f"{tool}.json", result, normalize=_stable)


async def test_the_conversions_and_the_stored_text(packaged_ui):
    to_abc = await call_tool_result("musicxml_to_abc", {"musicxml": MINIMAL_MUSICXML})
    contract("musicxml_to_abc", to_abc)
    contract("abc_to_musicxml", await call_tool_result("abc_to_musicxml", {"abc": MINIMAL_ABC}))
    abc_id = to_abc.structured_content["abc_id"]
    contract("get_abc", await call_tool_result("get_abc", {"abc_id": abc_id}))
