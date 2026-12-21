"""check_ui_contract: a tool's real result is compared with the fixture the UI tests read."""

import json
from types import SimpleNamespace

import pytest

from sheet_music_mcp_core.testing import UiContractDrift, check_ui_contract, volatile_ids


class Block:
    def __init__(self, text):
        self.text = text

    def model_dump(self, **_):
        return {"type": "text", "text": self.text}


def result(structured, *, is_error=False):
    return SimpleNamespace(content=[Block("hi")], structured_content=structured, is_error=is_error)


def test_writes_the_fixture_on_request_and_then_matches(tmp_path, monkeypatch):
    path = tmp_path / "pitch-mcp" / "tool.json"
    monkeypatch.setenv("UPDATE_UI_CONTRACTS", "1")
    check_ui_contract(path, result({"a": 1}))
    assert json.loads(path.read_text()) == {
        "content": [{"type": "text", "text": "hi"}],
        "structuredContent": {"a": 1},
    }
    monkeypatch.delenv("UPDATE_UI_CONTRACTS")
    check_ui_contract(path, result({"a": 1}))


def test_a_changed_result_fails_and_says_how_to_update(tmp_path, monkeypatch):
    path = tmp_path / "tool.json"
    monkeypatch.setenv("UPDATE_UI_CONTRACTS", "1")
    check_ui_contract(path, result({"a": 1}))
    monkeypatch.delenv("UPDATE_UI_CONTRACTS")
    with pytest.raises(UiContractDrift, match="UPDATE_UI_CONTRACTS=1"):
        check_ui_contract(path, result({"a": 2}))


def test_a_missing_fixture_fails(tmp_path, monkeypatch):
    monkeypatch.delenv("UPDATE_UI_CONTRACTS", raising=False)
    with pytest.raises(UiContractDrift, match="missing"):
        check_ui_contract(tmp_path / "none.json", result({}))


def test_an_error_result_is_not_a_contract(tmp_path):
    with pytest.raises(UiContractDrift, match="error"):
        check_ui_contract(tmp_path / "x.json", result({}, is_error=True))


def test_volatile_ids_become_stable_names():
    data = {"id": "0b0a5f1e-2c53-4d6a-9d1e-0a1b2c3d4e5f", "again": "0b0a5f1e-2c53-4d6a-9d1e-0a1b2c3d4e5f", "other": "11111111-2222-3333-4444-555555555555"}
    assert volatile_ids(data) == {"id": "<id-1>", "again": "<id-1>", "other": "<id-2>"}


def test_volatile_ids_take_extra_patterns():
    data = {"a": "P0123456789abcdef0123456789abcdef", "b": "keep"}
    assert volatile_ids(data, r"P[0-9a-f]{32}") == {"a": "<id-1>", "b": "keep"}
