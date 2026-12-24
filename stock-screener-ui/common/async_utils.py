"""Loop-aware thread offload for async request handlers.

``asyncio.to_thread`` submits to the event loop's default executor. Event-loop
teardown shuts that executor down (``asyncio.Runner.close`` ->
``loop.shutdown_default_executor``; a ``TestClient`` portal does the same when
its last thread leaves it) while a request can still be running: a request
task created from another thread during the cancellation sweep is not in the
snapshot Runner cancels, so it keeps running into executor shutdown. Its next
``asyncio.to_thread`` then raises ``RuntimeError`` ("cannot schedule new
futures after shutdown" from the executor, "Executor shutdown has been called"
from the loop on 3.12+) and the in-flight request dies during teardown.

The fallback runs the work inline: once the executor is gone the loop is no
longer serving anything else, and the offloaded work is bounded, so finishing
it on the loop is preferable to failing the request during shutdown. The
lifespan cannot fix this by itself - the executor shutdown happens in the loop
teardown after the lifespan returns - so the guard lives at the call site.
"""

import asyncio
from typing import Any, Callable, TypeVar

T = TypeVar("T")

# concurrent.futures.ThreadPoolExecutor.submit and asyncio's
# BaseEventLoop.run_in_executor respectively.
_EXECUTOR_SHUTDOWN_ERRORS = (
    "cannot schedule new futures after shutdown",
    "Executor shutdown has been called",
)


def _executor_is_shut_down(loop: asyncio.AbstractEventLoop) -> bool:
    """True when the loop's default executor can no longer accept work.

    asyncio exposes no public API for this; both attributes are CPython
    internals, read defensively so an implementation without them simply
    relies on the exception fallback in :func:`to_thread_guarded`.
    """
    if getattr(loop, "_executor_shutdown_called", False):
        return True
    executor = getattr(loop, "_default_executor", None)
    return bool(getattr(executor, "_shutdown", False))


def _is_executor_shutdown_error(exc: RuntimeError) -> bool:
    message = str(exc)
    return any(text in message for text in _EXECUTOR_SHUTDOWN_ERRORS)


async def to_thread_guarded(
    func: Callable[..., T], /, *args: Any, **kwargs: Any
) -> T:
    """``asyncio.to_thread`` that finishes inline once the loop is shutting down.

    Behaviour is identical while the loop is healthy; during teardown it never
    raises the executor-shutdown ``RuntimeError``.
    """
    loop = asyncio.get_running_loop()
    if _executor_is_shut_down(loop):
        return func(*args, **kwargs)
    try:
        return await asyncio.to_thread(func, *args, **kwargs)
    except RuntimeError as exc:
        # The executor can shut down between the check above and the submit.
        # Only treat it as a scheduling failure when the loop really is
        # shutting down, so a RuntimeError raised by func itself propagates.
        if not _is_executor_shutdown_error(exc) or not _executor_is_shut_down(loop):
            raise
        return func(*args, **kwargs)
