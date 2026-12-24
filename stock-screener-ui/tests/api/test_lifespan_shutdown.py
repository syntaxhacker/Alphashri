"""Regression: every background task started by the API lifespan must be
cancelled on shutdown. Four recorder tasks were started but never cancelled,
leaving threads running past ``asyncio.run`` shutdown and hanging lifespans
in a single pytest file.
"""

import ast
import asyncio
from pathlib import Path

import pytest

import api_server_fastapi as mod

pytestmark = pytest.mark.unit

MISSED_TASKS = (
    "_nifty_futures_task",
    "_sensex_futures_task",
    "_options_recorder_task",
    "_tick_tape_task",
)


class _FakeTask:
    """Awaitable task double that records cancel() calls without real work."""

    def __init__(self):
        self.cancel_calls = 0
        self._done = False

    def cancel(self):
        self.cancel_calls += 1
        self._done = True
        return True

    def done(self):
        return self._done

    def __await__(self):
        async def _resolve():
            return None

        return _resolve().__await__()


def test_shutdown_helper_cancels_every_task():
    fakes = [_FakeTask() for _ in MISSED_TASKS]
    asyncio.run(mod._shutdown_cancel_and_wait(*fakes, timeout=1))
    assert all(f.cancel_calls == 1 for f in fakes)


def test_lifespan_shutdown_references_all_missed_tasks():
    source = Path(mod.__file__).read_text()
    tree = ast.parse(source)
    lifespan = next(
        node
        for node in tree.body
        if isinstance(node, ast.AsyncFunctionDef) and node.name == "lifespan"
    )
    yield_line = next(node.lineno for node in ast.walk(lifespan) if isinstance(node, ast.Yield))
    shutdown_source = "\n".join(source.splitlines()[yield_line:])
    for name in MISSED_TASKS:
        assert name in shutdown_source, f"{name} is not referenced in lifespan shutdown"


def test_lifespan_shutdown_waits_for_live_patterns_task():
    # A bare cancel() schedules cancellation but does not await the task, so a
    # reference in shutdown is not enough: _live_patterns_task must be passed
    # to _shutdown_cancel_and_wait, which cancels and awaits within a budget.
    source = Path(mod.__file__).read_text()
    tree = ast.parse(source)
    lifespan = next(
        node
        for node in tree.body
        if isinstance(node, ast.AsyncFunctionDef) and node.name == "lifespan"
    )
    yield_line = next(node.lineno for node in ast.walk(lifespan) if isinstance(node, ast.Yield))
    helper_arg_ids = {
        arg.id
        for node in ast.walk(lifespan)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "_shutdown_cancel_and_wait"
        and node.lineno > yield_line
        for arg in node.args
        if isinstance(arg, ast.Name)
    }
    assert "_live_patterns_task" in helper_arg_ids, (
        "_live_patterns_task is not passed to _shutdown_cancel_and_wait in "
        f"lifespan shutdown (positional args: {sorted(helper_arg_ids)}); "
        "its bare cancel() in shutdown is never awaited"
    )


ALL_BACKGROUND_TASKS = MISSED_TASKS + (
    "_live_patterns_task",
    "_patterns_task",
    "_watch_task",
    "_dashboard_task",
    "_market_snapshot_task",
    "_orderflow_auto_task",
    "_fyers_refresh_task",
    "_resource_task",
    "_touch_task",
    "_nifty_tape_task",
    "_nifty_snapshot_task",
    "_chain10s_task",
    "_nifty_stream_task",
    "_nifty_spot_task",
    "_nifty_oi_task",
)


def test_lifespan_shutdown_awaits_every_background_task():
    """No task may be left on a bare cancel(): all go through the bounded wait."""
    source = Path(mod.__file__).read_text()
    tree = ast.parse(source)
    lifespan = next(
        node
        for node in tree.body
        if isinstance(node, ast.AsyncFunctionDef) and node.name == "lifespan"
    )
    yield_line = next(node.lineno for node in ast.walk(lifespan) if isinstance(node, ast.Yield))
    helper_arg_ids = {
        arg.id
        for node in ast.walk(lifespan)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "_shutdown_cancel_and_wait"
        and node.lineno > yield_line
        for arg in node.args
        if isinstance(arg, ast.Name)
    }
    missing = sorted(set(ALL_BACKGROUND_TASKS) - helper_arg_ids)
    assert not missing, f"cancelled without await: {missing}"


def test_spawn_task_logs_a_crashed_task(caplog):
    """The done-callback retrieves and labels the exception instead of letting
    asyncio report 'Task exception was never retrieved' at GC."""
    import logging

    async def scenario():
        async def boom():
            raise RuntimeError("recorder exploded")

        with caplog.at_level(logging.ERROR, logger="api_server_fastapi"):
            task = mod._spawn_task("Touch recorder", boom)
            with pytest.raises(RuntimeError, match="recorder exploded"):
                await task

    asyncio.run(scenario())

    assert "Background task Touch recorder crashed" in caplog.text
    assert "recorder exploded" in caplog.text
