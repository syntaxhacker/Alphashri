"""Sanitize generic strategy.run exceptions in handle_run_backtest (E5).

The broad ``except Exception`` around ``strategy.run`` must not leak the
internal exception message to the caller (the route converts the handler
``error`` into an HTTP 400 detail). Server-side logging keeps the traceback
via ``logger.exception``; the log *message* carries only redacted
identifiers. No network/token: the strategy seam is faked.
"""

import logging

import pytest

from backtest.api import handle_run_backtest

pytestmark = pytest.mark.unit

_SECRET = "secret-internal-detail-xyz"


def _install_fake_strategy(monkeypatch, run_side_effect):
    class _FakeStrategy:
        def validate_params(self, params):
            return []

        def run(self, symbols, days, params, progress_callback):
            raise run_side_effect

    monkeypatch.setattr(
        "backtest.strategies.get_strategy", lambda strategy_id: _FakeStrategy)


def _body(strategy="orb"):
    return {"strategy": strategy, "symbols": ["RELIANCE"], "params": {}, "days": 30}


def _error_records(caplog):
    return [r for r in caplog.records
            if r.name == "backtest.api" and r.levelno >= logging.ERROR]


def test_run_exception_returns_generic_error_and_logs_exception(monkeypatch, caplog):
    _install_fake_strategy(monkeypatch, RuntimeError(_SECRET))

    with caplog.at_level(logging.ERROR, logger="backtest.api"):
        result = handle_run_backtest(_body())

    # Wire/handler dict is clean: generic message only, no internal detail.
    assert result == {"error": "Backtest execution failed"}
    assert _SECRET not in str(result)

    # Server-side log carries the exception (traceback via exc_info)...
    errors = _error_records(caplog)
    assert len(errors) == 1
    record = errors[0]
    assert record.exc_info is not None
    assert record.exc_info[0] is RuntimeError
    assert str(record.exc_info[1]) == _SECRET
    # ...but the log message itself carries only redacted identifiers.
    message = record.getMessage()
    assert "Backtest execution failed" in message
    assert "strategy=orb" in message
    assert _SECRET not in message


def test_run_exception_log_message_redacts_identifier(monkeypatch, caplog):
    token = "super-secret-token-value"
    _install_fake_strategy(monkeypatch, RuntimeError(_SECRET))

    with caplog.at_level(logging.ERROR, logger="backtest.api"):
        result = handle_run_backtest(_body(strategy=f"orb Bearer {token}"))

    assert result == {"error": "Backtest execution failed"}
    assert token not in str(result)

    errors = _error_records(caplog)
    assert len(errors) == 1
    message = errors[0].getMessage()
    assert token not in message
    assert "[redacted]" in message


@pytest.mark.parametrize("exc_type", [KeyboardInterrupt, SystemExit])
def test_fatal_exceptions_pass_through(monkeypatch, exc_type):
    # ``except Exception`` must not swallow BaseException subclasses.
    _install_fake_strategy(monkeypatch, exc_type("stop"))

    with pytest.raises(exc_type):
        handle_run_backtest(_body())
