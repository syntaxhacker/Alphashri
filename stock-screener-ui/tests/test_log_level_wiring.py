"""BACKEND_LOG_LEVEL / LOG_LEVEL wiring (api_server_fastapi._configure_app_logging).

The core helper is guard-free and directly callable; these tests reset its
process-lifetime once-guard and snapshot/restore all logging state they touch
(levels, root handlers, helper globals) so nothing leaks into other tests.
"""

import logging
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import api_server_fastapi  # noqa: E402

pytestmark = pytest.mark.unit

_TRACKED_LOGGERS = (
    *api_server_fastapi._APP_LOGGER_NAMES,
    "requests",
    "urllib3",
    "uvicorn.error",
)


@pytest.fixture
def clean_logging_state(monkeypatch):
    root = logging.getLogger()
    saved_root_level = root.level
    saved_levels = {name: logging.getLogger(name).level for name in _TRACKED_LOGGERS}
    saved_configured = api_server_fastapi._app_logging_configured
    saved_applied = api_server_fastapi._app_log_level_applied

    monkeypatch.setattr(api_server_fastapi, "_app_logging_configured", False)
    monkeypatch.setattr(api_server_fastapi, "_app_log_level_applied", None)
    try:
        yield
    finally:
        # Drop only the marked handler the helper added. Pytest's own capture
        # handlers are phase-scoped (added/removed per setup/call/teardown);
        # restoring a setup-phase snapshot here would resurrect stale ones,
        # so leave whatever else pytest currently owns untouched.
        root.handlers = [
            h for h in root.handlers if not getattr(h, "_alphashri_app_handler", False)
        ]
        root.setLevel(saved_root_level)
        for name, level in saved_levels.items():
            logging.getLogger(name).setLevel(level)
        api_server_fastapi._app_logging_configured = saved_configured
        api_server_fastapi._app_log_level_applied = saved_applied


def _clear_root_handlers():
    # Production shape (uvicorn configures only uvicorn.*): root has no
    # handlers. Cleared immediately before each helper call because pytest
    # attaches its capture handlers per phase, after fixture setup.
    logging.getLogger().handlers = []


def _levels():
    return {name: logging.getLogger(name).level for name in _TRACKED_LOGGERS}


def test_unset_env_is_noop(clean_logging_state, monkeypatch):
    monkeypatch.delenv("BACKEND_LOG_LEVEL", raising=False)
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    before = _levels()
    _clear_root_handlers()

    assert api_server_fastapi._configure_app_logging() is None

    assert _levels() == before
    assert logging.getLogger().handlers == []


def test_debug_sets_targeted_loggers_and_adds_one_root_handler(
    clean_logging_state, monkeypatch
):
    monkeypatch.setenv("BACKEND_LOG_LEVEL", "DEBUG")
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    requests_level_before = logging.getLogger("requests").level
    _clear_root_handlers()

    assert api_server_fastapi._configure_app_logging() == logging.DEBUG

    for name in api_server_fastapi._APP_LOGGER_NAMES:
        assert logging.getLogger(name).level == logging.DEBUG
    # Children inherit from the targeted parent (lazy loggers).
    chaser = logging.getLogger("backtest.strategies.week52_chaser")
    assert chaser.getEffectiveLevel() == logging.DEBUG

    root = logging.getLogger()
    assert len(root.handlers) == 1
    handler = root.handlers[0]
    assert isinstance(handler, logging.StreamHandler)
    assert handler.level == logging.NOTSET
    assert getattr(handler, "_alphashri_app_handler", False) is True

    # Third-party loggers are untouched: effective level stays root WARNING.
    requests = logging.getLogger("requests")
    assert requests.level == requests_level_before
    assert requests.getEffectiveLevel() == logging.WARNING

    # Idempotent: a second call neither re-applies nor duplicates the handler.
    assert api_server_fastapi._configure_app_logging() == logging.DEBUG
    assert len(root.handlers) == 1


def test_invalid_value_warns_once_and_falls_back_to_noop(
    clean_logging_state, monkeypatch
):
    monkeypatch.setenv("BACKEND_LOG_LEVEL", "NOTALEVEL")
    monkeypatch.delenv("LOG_LEVEL", raising=False)

    records = []

    class _Capture(logging.Handler):
        def emit(self, record):
            records.append(record)

    logger = logging.getLogger("api_server_fastapi")
    capture = _Capture(level=logging.WARNING)
    logger.addHandler(capture)
    logger.setLevel(logging.WARNING)
    before = _levels()
    _clear_root_handlers()
    try:
        result = api_server_fastapi._configure_app_logging()
        result_again = api_server_fastapi._configure_app_logging()
    finally:
        logger.removeHandler(capture)

    assert result is None
    assert result_again is None
    assert len(records) == 1
    assert records[0].levelno == logging.WARNING
    message = records[0].getMessage()
    assert "Ignoring invalid" in message
    assert "BACKEND_LOG_LEVEL='NOTALEVEL'" in message
    assert _levels() == before
    assert logging.getLogger().handlers == []


def test_log_level_fallback_when_backend_unset(clean_logging_state, monkeypatch):
    monkeypatch.delenv("BACKEND_LOG_LEVEL", raising=False)
    monkeypatch.setenv("LOG_LEVEL", "DEBUG")
    _clear_root_handlers()

    assert api_server_fastapi._configure_app_logging() == logging.DEBUG
    assert logging.getLogger("api_server_fastapi").level == logging.DEBUG
    assert len(logging.getLogger().handlers) == 1


def test_backend_log_level_precedence_over_log_level(clean_logging_state, monkeypatch):
    monkeypatch.setenv("BACKEND_LOG_LEVEL", "ERROR")
    monkeypatch.setenv("LOG_LEVEL", "DEBUG")
    requests_level_before = logging.getLogger("requests").level
    _clear_root_handlers()

    assert api_server_fastapi._configure_app_logging() == logging.ERROR
    for name in api_server_fastapi._APP_LOGGER_NAMES:
        assert logging.getLogger(name).level == logging.ERROR
    assert logging.getLogger("requests").level == requests_level_before
    # ERROR >= WARNING: no root handler needed.
    assert logging.getLogger().handlers == []


def test_ci_mode_guard_blocks_configuration(clean_logging_state, monkeypatch):
    monkeypatch.setenv("BACKEND_LOG_LEVEL", "DEBUG")
    backtest_level_before = logging.getLogger("backtest").level

    # Isolate CI_MODE from the guard's pytest checks so CI_MODE is the
    # decisive factor (monkeypatch restores sys.modules/env afterwards).
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.delitem(sys.modules, "pytest", raising=False)
    monkeypatch.setenv("CI_MODE", "1")
    _clear_root_handlers()
    assert api_server_fastapi._app_logging_should_configure() is False

    # Mirror the lifespan call site.
    if api_server_fastapi._app_logging_should_configure():
        api_server_fastapi._configure_app_logging()
    assert logging.getLogger("backtest").level == backtest_level_before
    assert logging.getLogger().handlers == []

    monkeypatch.delenv("CI_MODE", raising=False)
    assert api_server_fastapi._app_logging_should_configure() is True
