"""CMP-12: comparisons run off the event loop, so the server keeps answering during a slow one."""

import asyncio
import time

import pytest

import comparer_mcp.server as server
from comparer_mcp.engine import compare as real_compare

from .xmlbuild import bar, part, score

XML = score(part("P1", "Soprano", bar("1", "C4", "D4", "E4", "F4", time="4/4")))
PAIR = {"reference_xml": XML, "target_xml": XML}
SLOW_SECONDS = 0.3


@pytest.fixture
def slow_engine(monkeypatch, tmp_path):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
    result = real_compare(XML, XML)
    annotated = server.annotate(XML, XML)

    def slow_compare(*_args, **_kwargs):
        time.sleep(SLOW_SECONDS)
        return result

    def slow_annotate(*_args, **_kwargs):
        time.sleep(SLOW_SECONDS)
        return annotated

    monkeypatch.setattr(server, "compare", slow_compare)
    monkeypatch.setattr(server, "annotate", slow_annotate)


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
        await server.call_tool_result(name, arguments)
    finally:
        done.set()
        await task
    return ticks


@pytest.mark.parametrize(
    "name, arguments",
    [
        ("compare_scores", PAIR),
        ("compare_musicxml", PAIR),
        ("quick_similarity", PAIR),
        ("list_changes", PAIR),
        ("generate_comparison_report", PAIR),
        ("export_annotated_musicxml", {**PAIR, "return": "inline"}),
    ],
)
async def test_a_ticker_keeps_running_during_a_slow_comparison(slow_engine, name, arguments):
    ticks = await _ticks_during(name, arguments)

    assert ticks >= 10, f"{name} blocked the event loop ({ticks} ticks in {SLOW_SECONDS} s)"


async def test_compare_musicxml_files_runs_off_the_loop(slow_engine, tmp_path):
    reference = tmp_path / "a.musicxml"
    reference.write_text(XML, encoding="utf-8")

    ticks = await _ticks_during(
        "compare_musicxml_files", {"reference_path": str(reference), "target_path": str(reference)}
    )

    assert ticks >= 10
