"""Core C6: conversions and edits run off the event loop, so the server keeps answering."""

import asyncio
import time

import pytest

import musicxml_abc_mcp.server as server
from musicxml_abc_mcp.engine import abc_to_musicxml as real_abc_to_musicxml
from musicxml_abc_mcp.engine import musicxml_to_abc as real_musicxml_to_abc
from musicxml_abc_mcp.engine import validate_abc as real_validate_abc

from .edit_fixtures import SCORE
from .test_server import MINIMAL_ABC, MINIMAL_MUSICXML

SLOW_SECONDS = 0.3


def _slow(function):
    def slow(*args, **kwargs):
        time.sleep(SLOW_SECONDS)
        return function(*args, **kwargs)

    return slow


@pytest.fixture
def slow_engine(monkeypatch, tmp_path):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
    for name, real in [
        ("musicxml_to_abc", real_musicxml_to_abc),
        ("abc_to_musicxml", real_abc_to_musicxml),
        ("validate_abc", real_validate_abc),
        ("apply_abc_edit", server.apply_abc_edit),
        ("health_check", server.health_check),
    ]:
        monkeypatch.setattr(server, name, _slow(real))


async def _ticks_during(name: str, arguments: dict) -> int:
    ticks = 0
    done = asyncio.Event()

    async def ticker():
        nonlocal ticks
        while not done.is_set():
            ticks += 1
            await asyncio.sleep(0.01)

    task = asyncio.create_task(ticker())
    try:
        result = await server.call_tool_result(name, arguments)
    finally:
        done.set()
        await task
    assert not result.is_error, result.content[0].text
    return ticks


@pytest.mark.parametrize(
    "name, arguments",
    [
        ("musicxml_to_abc", {"musicxml": MINIMAL_MUSICXML}),
        ("abc_to_musicxml", {"abc": MINIMAL_ABC, "return": "inline"}),
        ("validate_abc", {"abc": MINIMAL_ABC}),
        ("health_check", {}),
    ],
)
async def test_a_ticker_keeps_running_during_slow_engine_work(slow_engine, name, arguments):
    ticks = await _ticks_during(name, arguments)

    assert ticks >= 10, f"{name} blocked the event loop ({ticks} ticks in {SLOW_SECONDS} s)"


async def test_a_ticker_keeps_running_during_a_slow_edit(slow_engine):
    abc = (await server.call_tool_result("musicxml_to_abc", {"musicxml": SCORE, "part": "P1", "measures": [1, 1]}))
    text = abc.structured_content["abc"]
    ticks = await _ticks_during(
        "apply_abc_edit",
        {"musicxml": SCORE, "part": "P1", "measures": [1, 1], "abc": text, "return": "inline"},
    )

    assert ticks >= 10, f"apply_abc_edit blocked the event loop ({ticks} ticks in {SLOW_SECONDS} s)"
