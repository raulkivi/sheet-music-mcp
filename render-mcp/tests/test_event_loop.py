"""Render tools keep the event loop free while they render (REN-4, core C6).

A 27-page score blocked the server for 15.7 s: render_to_pdf and render_to_image ran on the
event loop. A slow fake render must not stop a ticker task from running.
"""

import asyncio
import threading
import time
from unittest.mock import patch

import pytest

from render_mcp import server
from render_mcp.server import call_tool_result

from .test_server import VALID_MUSICXML

SLOW_SECONDS = 0.3


def _slow_pdf(text, path, **kwargs):
    time.sleep(SLOW_SECONDS)
    return path, 1


def _slow_image(text, page, fmt, dpi, path, **kwargs):
    time.sleep(SLOW_SECONDS)
    return {"image_path": path, "format": fmt, "page": page, "total_pages": 1, "backend": "verovio"}


async def _ticks_during(call) -> int:
    ticks = 0
    stop = asyncio.Event()

    async def ticker():
        nonlocal ticks
        while not stop.is_set():
            ticks += 1
            await asyncio.sleep(0.01)

    task = asyncio.create_task(ticker())
    await asyncio.sleep(0)
    try:
        result = await call
    finally:
        stop.set()
        await task
    assert not result.is_error, result.content
    return ticks


@pytest.mark.parametrize("tool, fake, target", [
    ("render_to_pdf", _slow_pdf, "render_to_pdf"),
    ("render_to_image", _slow_image, "render_to_image"),
])
async def test_ticker_runs_while_a_render_is_in_progress(tool, fake, target):
    with patch.object(server, target, side_effect=fake):
        ticks = await _ticks_during(call_tool_result(tool, {"musicxml": VALID_MUSICXML}))
    assert ticks >= 10


async def test_render_runs_off_the_event_loop_thread():
    seen = []

    def record(text, path, **kwargs):
        seen.append(threading.current_thread() is threading.main_thread())
        return path, 1

    with patch.object(server, "render_to_pdf", side_effect=record):
        await call_tool_result("render_to_pdf", {"musicxml": VALID_MUSICXML})
    assert seen == [False]
