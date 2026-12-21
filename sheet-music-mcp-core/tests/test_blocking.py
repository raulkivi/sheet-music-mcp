"""Blocking work off the event loop on one bounded executor (core C6, docs/conventions.md)."""

from __future__ import annotations

import asyncio
import contextvars
import threading
import time

import pytest

from sheet_music_mcp_core import blocking, wiring
from sheet_music_mcp_core.blocking import DEFAULT_MAX_WORKERS, run_blocking, submit_background


async def _ticks_during(awaitable, *, interval=0.01) -> tuple[object, int]:
    """Await ``awaitable`` while a ticker runs; return its result and how often the ticker ran."""
    ticks = 0
    stop = asyncio.Event()

    async def ticker():
        nonlocal ticks
        while not stop.is_set():
            ticks += 1
            await asyncio.sleep(interval)

    task = asyncio.create_task(ticker())
    try:
        result = await awaitable
    finally:
        stop.set()
        await task
    return result, ticks


class TestRunBlocking:
    async def test_a_ticker_keeps_running_during_a_slow_call(self):
        result, ticks = await _ticks_during(run_blocking(time.sleep, 0.3))

        assert result is None
        assert ticks >= 5

    async def test_passes_arguments_and_returns_the_result(self):
        assert await run_blocking(lambda a, *, b: a + b, 2, b=3) == 5

    async def test_exceptions_propagate(self):
        def boom():
            raise ValueError("boom")

        with pytest.raises(ValueError, match="boom"):
            await run_blocking(boom)

    async def test_runs_in_a_worker_thread(self):
        assert await run_blocking(threading.get_ident) != threading.get_ident()

    async def test_context_variables_are_copied(self):
        # As asyncio.to_thread does: the worker sees the caller's context.
        var = contextvars.ContextVar("var", default="unset")
        var.set("caller")

        assert await run_blocking(var.get) == "caller"

    async def test_concurrent_calls_are_bounded(self):
        running = 0
        peak = 0
        lock = threading.Lock()

        def work():
            nonlocal running, peak
            with lock:
                running += 1
                peak = max(peak, running)
            time.sleep(0.05)
            with lock:
                running -= 1

        await asyncio.gather(*(run_blocking(work) for _ in range(DEFAULT_MAX_WORKERS + 4)))

        assert peak == DEFAULT_MAX_WORKERS

    def test_the_bound_is_the_former_default_executor_size(self):
        # asyncio.to_thread used the loop's default executor: min(32, CPUs + 4) threads.
        import os

        assert DEFAULT_MAX_WORKERS == min(32, (os.cpu_count() or 1) + 4)

    def test_is_available_from_the_wiring(self):
        assert wiring.run_blocking is run_blocking


class TestSubmitBackground:
    def test_runs_on_the_shared_executor_without_waiting(self):
        release = threading.Event()
        seen = []

        def work():
            release.wait(5)
            seen.append(threading.current_thread().name)

        future = submit_background(work)
        assert not future.done()
        release.set()
        future.result(5)

        assert seen and seen[0].startswith(blocking.THREAD_NAME_PREFIX)
