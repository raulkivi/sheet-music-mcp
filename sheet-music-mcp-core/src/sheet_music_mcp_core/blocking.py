"""Blocking work off the event loop, on one bounded executor (remediation C6).

Parsing, rendering, synthesis, analysis and file reads block for up to minutes. A tool handler
awaits ``run_blocking(function, *args, **kwargs)`` instead of calling them inline, so the server
keeps answering other requests meanwhile. Every caller in the process shares one thread pool of
``DEFAULT_MAX_WORKERS`` threads, the size of the event loop's default executor that
``asyncio.to_thread`` used before, so the bound is explicit and the same everywhere; calls beyond
it wait for a free thread. Like ``asyncio.to_thread``, the function runs in a copy of the caller's
context (``contextvars``), and canceling the await does not stop a call that already started.

``submit_background`` starts work nobody awaits (the artifact store's retention sweep) on the same
pool.

No MCP imports: engines may use it.
"""

from __future__ import annotations

import asyncio
import contextvars
import functools
import os
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any, Callable, TypeVar

__all__ = ["DEFAULT_MAX_WORKERS", "THREAD_NAME_PREFIX", "run_blocking", "submit_background"]

T = TypeVar("T")

DEFAULT_MAX_WORKERS = min(32, (os.cpu_count() or 1) + 4)
THREAD_NAME_PREFIX = "sheet-music-blocking"

_executor: ThreadPoolExecutor | None = None
_executor_lock = threading.Lock()


def _shared_executor() -> ThreadPoolExecutor:
    global _executor
    with _executor_lock:
        if _executor is None:
            _executor = ThreadPoolExecutor(
                max_workers=DEFAULT_MAX_WORKERS, thread_name_prefix=THREAD_NAME_PREFIX
            )
        return _executor


async def run_blocking(function: Callable[..., T], /, *args: Any, **kwargs: Any) -> T:
    """``function(*args, **kwargs)`` in a worker thread of the shared pool; its result or exception."""
    loop = asyncio.get_running_loop()
    call = functools.partial(contextvars.copy_context().run, function, *args, **kwargs)
    return await loop.run_in_executor(_shared_executor(), call)


def submit_background(function: Callable[..., Any], /, *args: Any, **kwargs: Any) -> Future:
    """Start ``function(*args, **kwargs)`` on the shared pool without waiting; return its Future.

    Raises RuntimeError once the interpreter is shutting down.
    """
    return _shared_executor().submit(function, *args, **kwargs)
