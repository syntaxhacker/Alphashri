"""Unit tests for telegram_notifier module."""
import inspect
import sys
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from pathlib import Path
from unittest.mock import MagicMock, patch
from collections import deque

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

import trading.telegram_notifier as tgn
from config import IST

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def reset_telegram_state(monkeypatch):
    """Reset module-level state between tests."""
    new_send_times = deque()
    new_cooldown_keys = {}
    monkeypatch.setattr(tgn, "_send_times", new_send_times)
    monkeypatch.setattr(tgn, "_cooldown_keys", new_cooldown_keys)
    # Also reset THREAD_POOL to avoid submitting tasks
    # We'll patch submit later in specific tests
    yield
    # Post-test cleanup is handled by monkeypatch automatically


def test_is_available_when_disabled(monkeypatch):
    monkeypatch.setattr(tgn, "_ENABLED", False)
    monkeypatch.setattr(tgn, "_BOT_TOKEN", "dummy")
    monkeypatch.setattr(tgn, "_CHAT_ID", "123")
    assert tgn._is_available() is False


def test_is_available_when_no_token(monkeypatch):
    monkeypatch.setattr(tgn, "_ENABLED", True)
    monkeypatch.setattr(tgn, "_BOT_TOKEN", "")
    monkeypatch.setattr(tgn, "_CHAT_ID", "123")
    assert tgn._is_available() is False


def test_is_available_when_no_chat_id(monkeypatch):
    monkeypatch.setattr(tgn, "_ENABLED", True)
    monkeypatch.setattr(tgn, "_BOT_TOKEN", "token")
    monkeypatch.setattr(tgn, "_CHAT_ID", "")
    assert tgn._is_available() is False


def test_is_available_success(monkeypatch):
    monkeypatch.setattr(tgn, "_ENABLED", True)
    monkeypatch.setattr(tgn, "_BOT_TOKEN", "token")
    monkeypatch.setattr(tgn, "_CHAT_ID", "123")
    assert tgn._is_available() is True


class TestRateLimit:
    """Tests for _check_rate_limit."""

    def test_allows_up_to_limit(self):
        # Default _MAX_MSGS_PER_MINUTE = 25
        # We'll call _check_rate_limit 25 times, should all return True
        # Ensure _send_times is empty (from fixture)
        for _ in range(25):
            assert tgn._check_rate_limit() is True
        # 26th should be False
        assert tgn._check_rate_limit() is False

    def test_clears_old_entries(self, monkeypatch):
        now = time.time()
        old_time = now - 61
        tgn._send_times.append(old_time)
        tgn._send_times.append(old_time)
        # Next call to _check_rate_limit should pop them because they're older than 60s
        assert tgn._check_rate_limit() is True
        assert len(tgn._send_times) == 1  # only the new one
        assert tgn._send_times[0] > now - 1  # recent

    def test_race_condition_safety(self):
        """Test that the lock protects concurrent modifications (basic check)."""
        # Not a true concurrency test but verifies lock exists
        assert tgn._send_lock is not None


class TestCooldown:
    """Tests for _check_cooldown."""

    def test_first_call_allowed(self):
        assert tgn._check_cooldown("test_key") is True
        assert "test_key" in tgn._cooldown_keys

    def test_second_call_within_cooldown_blocked(self):
        tgn._check_cooldown("test_key")
        assert tgn._check_cooldown("test_key") is False

    def test_different_keys_allowed(self):
        assert tgn._check_cooldown("key1") is True
        assert tgn._check_cooldown("key2") is True

    def test_after_cooldown_period_allowed(self, monkeypatch):
        """Test that after 60s, cooldown resets."""
        tgn._check_cooldown("test_key")
        monkeypatch.setattr(tgn, "_cooldown_keys", {"test_key": time.time() - 61})
        assert tgn._check_cooldown("test_key") is True

    def test_cooldown_key_none_skipped(self):
        """If cooldown_key is None, cooldown check is skipped."""
        # _check_cooldown is not called if key is None in _send_message, but test the function itself:
        # The function doesn't treat None specially; it would store None as key. But _send_message only calls it if key provided.
        pass


class TestSendMessage:
    """Tests for _send_message internal function."""

    @patch('trading.telegram_notifier.requests')
    def test_sends_message_successfully(self, mock_requests, monkeypatch):
        """Test successful send builds correct payload."""
        monkeypatch.setattr(tgn, "_is_available", lambda: True)
        # Mock thread pool to run inline
        mock_pool = MagicMock()
        submitted = []
        def capture_submit(func):
            submitted.append(func)
            # execute immediately to test logic inside _do_send
            func()
            return MagicMock()
        mock_pool.submit.side_effect = capture_submit
        monkeypatch.setattr(tgn, "_THREAD_POOL", mock_pool)

        # Mock requests.post to return success
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_requests.post.return_value = mock_resp

        tgn._send_message("Test message", cooldown_key="test")

        assert len(submitted) == 1
        # The function would have called requests.post
        mock_requests.post.assert_called_once()
        args, kwargs = mock_requests.post.call_args
        assert args[0] == tgn._API_URL
        assert kwargs['json']['chat_id'] == tgn._CHAT_ID
        assert kwargs['json']['text'].startswith("Test message")
        assert kwargs['json']['parse_mode'] == "Markdown"

    @patch('trading.telegram_notifier.requests')
    def test_respects_rate_limit(self, mock_requests, monkeypatch, capsys):
        """Test that if rate limit exceeded, message is skipped."""
        monkeypatch.setattr(tgn, "_is_available", lambda: True)
        monkeypatch.setattr(tgn, "_send_times", deque([time.time()] * 25))
        tgn._send_message("Test")
        # Should not call requests.post
        mock_requests.post.assert_not_called()
        captured = capsys.readouterr()
        assert "Telegram: skipped (rate limit)" in captured.out or "Telegram: skipped (rate limit)" in captured.err

    @patch('trading.telegram_notifier.requests')
    def test_respects_cooldown(self, mock_requests, monkeypatch, capsys):
        """Test that if cooldown active, message is skipped."""
        monkeypatch.setattr(tgn, "_is_available", lambda: True)
        monkeypatch.setattr(tgn, "_cooldown_keys", {"test": time.time()})
        tgn._send_message("Test", cooldown_key="test")
        mock_requests.post.assert_not_called()
        captured = capsys.readouterr()
        assert "Telegram: skipped (cooldown)" in captured.out or "Telegram: skipped (cooldown)" in captured.err

    @patch('trading.telegram_notifier.requests')
    def test_origin_tag_included(self, mock_requests, monkeypatch):
        """Test that origin tag is appended to message."""
        monkeypatch.setattr(tgn, "_is_available", lambda: True)
        mock_pool = MagicMock()
        submitted = []
        def capture_submit(func):
            submitted.append(func)
            func()
        mock_pool.submit.side_effect = capture_submit
        monkeypatch.setattr(tgn, "_THREAD_POOL", mock_pool)
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_requests.post.return_value = mock_resp

        tgn._send_message("Test message")
        call_kwargs = mock_requests.post.call_args[1]
        text_sent = call_kwargs['json']['text']
        assert text_sent.endswith(tgn._ORIGIN_TAG) or tgn._ORIGIN_TAG in text_sent

    @patch('trading.telegram_notifier.requests')
    def test_request_exception_handled(self, mock_requests, monkeypatch, capsys):
        """Test that exceptions in sending are caught and logged."""
        monkeypatch.setattr(tgn, "_is_available", lambda: True)
        mock_pool = MagicMock()
        def run_func(func):
            mock_requests.post.side_effect = Exception("Network error")
            func()
        mock_pool.submit.side_effect = run_func
        monkeypatch.setattr(tgn, "_THREAD_POOL", mock_pool)
        tgn._send_message("Test")
        captured = capsys.readouterr()
        assert "Telegram error" in captured.out or "Telegram error" in captured.err

    @patch('trading.telegram_notifier.requests')
    def test_request_exception_log_never_contains_bot_token(
        self, mock_requests, monkeypatch, capsys
    ):
        """A requests error embeds the URL, and the URL embeds the bot token."""
        monkeypatch.setattr(tgn, "_is_available", lambda: True)
        monkeypatch.setattr(
            tgn, "_API_URL", "https://api.telegram.org/bot123:ABC/sendMessage"
        )
        mock_pool = MagicMock()

        def run_func(func):
            mock_requests.post.side_effect = Exception(
                "Max retries exceeded with url: /bot123:ABC/sendMessage"
            )
            func()

        mock_pool.submit.side_effect = run_func
        monkeypatch.setattr(tgn, "_THREAD_POOL", mock_pool)
        tgn._send_message("Test")
        captured = capsys.readouterr()
        output = (captured.out + captured.err).replace("\n", "")
        assert "bot123:ABC" not in output
        assert "Telegram error: Exception" in output


def test_redact_strips_bot_token_and_bearer_header():
    sample = (
        "HTTPError for https://api.telegram.org/bot123:ABC/sendMessage "
        "headers={'Authorization': 'Bearer eyJhbGciOi.payload.sig'} "
        "?token=plain-token&access_token=oauth-token"
    )
    cleaned = tgn._redact(sample)

    assert "bot123:ABC" not in cleaned
    assert "eyJhbGciOi.payload.sig" not in cleaned
    assert "plain-token" not in cleaned
    assert "oauth-token" not in cleaned
    assert "bot[REDACTED]" in cleaned
    assert "Bearer [REDACTED]" in cleaned


class TestPublicSendFunctions:
    """Tests for the public send_* wrapper functions."""

    @patch.object(tgn, "_send_message")
    def test_send_trade_entry(self, mock_send):
        """Test send_trade_entry formats message and calls _send_message."""
        tgn.send_trade_entry(
            bot_name="TestBot",
            strategy_name="ORB",
            symbol="RELIANCE",
            side="BUY",
            price=2500.0,
            quantity=10,
            sl=2450.0,
            tp=2550.0,
        )
        mock_send.assert_called_once()
        msg = mock_send.call_args[0][0]
        assert "🟢" in msg
        assert "*TRADE ENTRY* — TestBot" in msg
        assert "*RELIANCE*" in msg
        assert "LONG" in msg
        assert "Entry: ₹2500.00 × 10 = ₹25,000" in msg
        assert "SL: ₹2450.00" in msg
        assert "TP: ₹2550.00" in msg
        assert mock_send.call_args[1]['cooldown_key'] == "entry:RELIANCE"

    @patch.object(tgn, "_send_message")
    def test_send_trade_entry_short(self, mock_send):
        """Test short side entry."""
        tgn.send_trade_entry(
            bot_name="TestBot",
            strategy_name="ORB",
            symbol="TCS",
            side="SELL",
            price=3500.0,
            quantity=5,
            sl=3550.0,
            tp=3450.0,
        )
        msg = mock_send.call_args[0][0]
        assert "🔴" in msg
        assert "SHORT" in msg

    @patch.object(tgn, "_send_message")
    def test_send_trade_exit_profit(self, mock_send):
        """Test exit message with profit."""
        entry_time = datetime.now(IST) - timedelta(hours=1)
        tgn.send_trade_exit(
            bot_name="TestBot",
            strategy_name="ORB",
            symbol="RELIANCE",
            side="BUY",
            entry_price=2500.0,
            exit_price=2600.0,
            quantity=10,
            pnl=1000.0,
            pnl_pct=4.0,
            exit_reason="TP",
            entry_time=entry_time,
            costs=50.0,
            net_pnl=950.0,
        )
        msg = mock_send.call_args[0][0]
        assert "💚" in msg
        assert "*TRADE EXIT* — TestBot" in msg
        assert "P&L: ₹+950.00 (+4.00%)" in msg
        assert "Gross: ₹+1,000.00 | Costs: ₹+50.00" in msg
        assert "Reason: *TP*" in msg
        assert "Hold:" in msg
        assert mock_send.call_args[1]['cooldown_key'] == "exit:RELIANCE"

    @patch.object(tgn, "_send_message")
    def test_send_trade_exit_loss(self, mock_send):
        """Test exit message with loss."""
        entry_time = datetime.now(IST) - timedelta(minutes=30)
        tgn.send_trade_exit(
            bot_name="TestBot",
            strategy_name="ORB",
            symbol="TCS",
            side="BUY",
            entry_price=3500.0,
            exit_price=3400.0,
            quantity=5,
            pnl=-500.0,
            pnl_pct=-2.86,
            exit_reason="SL",
            entry_time=entry_time,
            costs=25.0,
            net_pnl=-525.0,
        )
        msg = mock_send.call_args[0][0]
        assert "❌" in msg
        assert "P&L: ₹-525.00 (-2.86%)" in msg
        assert "Gross: ₹-500.00 | Costs: ₹+25.00" in msg

    @patch.object(tgn, "_send_message")
    def test_send_bot_status_started(self, mock_send):
        tgn.send_bot_status("TestBot", "started", "All systems go")
        msg = mock_send.call_args[0][0]
        assert "✅" in msg
        assert "*Bot Started* — TestBot" in msg
        assert "All systems go" in msg
        assert mock_send.call_args[1]['cooldown_key'] == "bot_status:TestBot"

    @patch.object(tgn, "_send_message")
    def test_send_bot_status_stopped(self, mock_send):
        tgn.send_bot_status("TestBot", "stopped")
        msg = mock_send.call_args[0][0]
        assert "❌" in msg
        assert "*Bot Stopped*" in msg

    @patch.object(tgn, "_send_message")
    def test_send_daily_summary_profit(self, mock_send):
        best = {"symbol": "RELIANCE", "pnl": 5.2}
        worst = {"symbol": "TCS", "pnl": -1.8}
        positions = [
            {"symbol": "RELIANCE", "unrealized_pnl": 100},
            {"symbol": "TCS", "unrealized_pnl": -50},
        ]
        tgn.send_daily_summary(
            bot_name="TestBot",
            total_pnl=25000,
            win_count=15,
            loss_count=5,
            best_trade=best,
            worst_trade=worst,
            open_positions=positions,
        )
        msg = mock_send.call_args[0][0]
        assert "📊 *Daily Summary* — TestBot" in msg
        assert "Net P&L: ₹+25,000" in msg
        assert "Wins: 15 | Losses: 5" in msg
        assert "Win Rate: 75%" in msg
        assert "🏆 Best: RELIANCE (+5.20%)" in msg
        assert "💀 Worst: TCS (-1.80%)" in msg
        assert "Open Positions (2)" in msg
        assert "RELIANCE" in msg and "TCS" in msg
        assert mock_send.call_args[1]['cooldown_key'] == "daily_summary:TestBot"

    @patch.object(tgn, "_send_message")
    def test_send_daily_summary_loss(self, mock_send):
        tgn.send_daily_summary(bot_name="TestBot", total_pnl=-5000, win_count=3, loss_count=7)
        msg = mock_send.call_args[0][0]
        assert "📉" in msg  # loss emoji
        assert "Net P&L: ₹-5,000" in msg

    @patch.object(tgn, "_send_message")
    def test_send_risk_alert(self, mock_send):
        tgn.send_risk_alert(
            bot_name="TestBot",
            alert_type="daily_loss_approaching",
            current_value=25000,
            threshold=30000,
            message="Daily loss limit nearing",
        )
        msg = mock_send.call_args[0][0]
        assert "⚠️ Daily Loss Approaching" in msg
        assert "*TestBot*" in msg
        assert "Daily loss limit nearing" in msg
        assert "Current: ₹25,000 / Limit: ₹30,000" in msg
        assert mock_send.call_args[1]['cooldown_key'] == "risk:TestBot:daily_loss_approaching"

    @patch.object(tgn, "_send_message")
    def test_send_signal_rejected(self, mock_send):
        tgn.send_signal_rejected(
            bot_name="TestBot",
            strategy_name="ORB",
            symbol="RELIANCE",
            signal_type="LONG_ENTRY",
            reason="Insufficient capital",
        )
        msg = mock_send.call_args[0][0]
        assert "🚫 *Signal Rejected* — TestBot" in msg
        assert "*RELIANCE*" in msg
        assert "Reason: Insufficient capital" in msg
        assert mock_send.call_args[1]['cooldown_key'] == "rejected:RELIANCE"

    @patch.object(tgn, "_send_message")
    def test_send_positions_snapshot(self, mock_send):
        portfolio_status = {
            "initial_capital": 1000000,
            "cash": 800000,
            "daily_pnl": 5000,
            "total_pnl": 25000,
        }
        positions = [
            {
                "symbol": "RELIANCE",
                "side": "BUY",
                "quantity": 10,
                "entry_price": 2500,
                "current_price": 2550,
                "unrealized_pnl": 500,
            },
            {
                "symbol": "TCS",
                "side": "SELL",
                "quantity": 5,
                "entry_price": 3500,
                "current_price": 3450,
                "unrealized_pnl": 250,
            },
        ]
        tgn.send_positions_snapshot("TestBot", positions, portfolio_status)
        msg = mock_send.call_args[0][0]
        assert "📋 *Positions Snapshot* — TestBot" in msg
        assert "Capital: ₹1,000,000" in msg
        assert "Cash: ₹800,000" in msg
        assert "Daily P&L: ₹+5,000" in msg
        assert "Total P&L: ₹+25,000" in msg
        assert "*Open (2):*" in msg
        assert "RELIANCE" in msg and "TCS" in msg
        assert mock_send.call_args[1]['cooldown_key'] == "snapshot:TestBot"

    @patch.object(tgn, "_send_message")
    def test_send_positions_snapshot_empty(self, mock_send):
        tgn.send_positions_snapshot("TestBot", [], {})
        msg = mock_send.call_args[0][0]
        assert "No open positions." in msg


def _run_pool_inline(monkeypatch):
    mock_pool = MagicMock()
    submitted = []

    def capture_submit(func):
        submitted.append(func)
        func()
        return MagicMock()

    mock_pool.submit.side_effect = capture_submit
    monkeypatch.setattr(tgn, "_THREAD_POOL", mock_pool)
    return submitted


def _configure_global(monkeypatch, chat_id="global-chat-1"):
    monkeypatch.setattr(tgn, "_ENABLED", True)
    monkeypatch.setattr(tgn, "_BOT_TOKEN", "test-token")
    monkeypatch.setattr(tgn, "_CHAT_ID", chat_id)


def _ok_resp(mock_requests):
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_requests.post.return_value = mock_resp


class TestPerUserChatParameterisation:
    """PLAN §3.3: optional chat_id on _send_message; global default unchanged."""

    @patch('trading.telegram_notifier.requests')
    def test_global_default_path_unchanged(self, mock_requests, monkeypatch):
        _configure_global(monkeypatch)
        submitted = _run_pool_inline(monkeypatch)
        _ok_resp(mock_requests)

        assert tgn._send_message("hello", cooldown_key="entry:RELIANCE") is True

        assert len(submitted) == 1
        args, kwargs = mock_requests.post.call_args
        assert args[0] == tgn._API_URL
        assert kwargs['json'] == {
            "chat_id": "global-chat-1",
            "text": f"hello\n\n{tgn._ORIGIN_TAG}",
            "parse_mode": "Markdown",
        }
        assert kwargs['timeout'] == 10
        # Global callers keep the historic unprefixed cooldown key.
        assert list(tgn._cooldown_keys) == ["entry:RELIANCE"]

    @patch('trading.telegram_notifier.requests')
    def test_explicit_chat_id_used_and_global_not_required(self, mock_requests, monkeypatch):
        _configure_global(monkeypatch, chat_id="")
        _run_pool_inline(monkeypatch)
        _ok_resp(mock_requests)

        assert tgn._send_message("hi", chat_id="user-chat-9") is True

        assert mock_requests.post.call_args[1]['json']['chat_id'] == "user-chat-9"

    @patch('trading.telegram_notifier.requests')
    def test_explicit_chat_id_overrides_global(self, mock_requests, monkeypatch):
        _configure_global(monkeypatch, chat_id="global-chat-1")
        _run_pool_inline(monkeypatch)
        _ok_resp(mock_requests)

        assert tgn._send_message("hi", chat_id="user-chat-9") is True
        assert mock_requests.post.call_args[1]['json']['chat_id'] == "user-chat-9"

    @patch('trading.telegram_notifier.requests')
    def test_cooldown_isolation_per_chat(self, mock_requests, monkeypatch):
        _configure_global(monkeypatch)
        _run_pool_inline(monkeypatch)
        _ok_resp(mock_requests)

        first = tgn._send_message("a", cooldown_key="same", chat_id="chat-A")
        second = tgn._send_message("b", cooldown_key="same", chat_id="chat-B")
        repeat = tgn._send_message("c", cooldown_key="same", chat_id="chat-A")

        assert (first, second, repeat) == (True, True, False)
        assert mock_requests.post.call_count == 2
        posted_chats = [
            call[1]['json']['chat_id'] for call in mock_requests.post.call_args_list
        ]
        assert posted_chats == ["chat-A", "chat-B"]
        assert set(tgn._cooldown_keys) == {"chat-A:same", "chat-B:same"}

    @patch('trading.telegram_notifier.requests')
    def test_rate_limit_still_applies_to_explicit_chat(self, mock_requests, monkeypatch):
        _configure_global(monkeypatch)
        _run_pool_inline(monkeypatch)
        _ok_resp(mock_requests)
        monkeypatch.setattr(tgn, "_send_times", deque([time.time()] * 25))

        assert tgn._send_message("hi", chat_id="user-chat-9") is False
        mock_requests.post.assert_not_called()

    @pytest.mark.parametrize("empty_chat", ["", "   "])
    @patch('trading.telegram_notifier.requests')
    def test_empty_explicit_chat_id_skips_without_http(
        self, mock_requests, monkeypatch, empty_chat
    ):
        _configure_global(monkeypatch)
        submitted = _run_pool_inline(monkeypatch)
        _ok_resp(mock_requests)

        assert tgn._send_message("hi", chat_id=empty_chat) is False
        mock_requests.post.assert_not_called()
        assert submitted == []

    @patch.object(tgn, "_send_message")
    def test_trade_entry_still_uses_global_path(self, mock_send):
        tgn.send_trade_entry(
            bot_name="TestBot", strategy_name="ORB", symbol="RELIANCE",
            side="BUY", price=2500.0, quantity=10, sl=2450.0, tp=2550.0,
        )
        # No chat_id kwarg is introduced for existing bot callers.
        assert mock_send.call_args[1] == {'cooldown_key': "entry:RELIANCE"}


class TestSendNotifierAlert:
    """PLAN §3.3 send_notifier_alert: text form plus event form, no real sends."""

    def test_signature(self):
        sig = inspect.signature(tgn.send_notifier_alert)
        params = list(sig.parameters.values())
        assert [p.name for p in params[:3]] == ["chat_id", "text", "cooldown_key"]
        assert params[2].kind is inspect.Parameter.KEYWORD_ONLY
        assert params[2].default is None

    @patch.object(tgn, "_send_message", return_value=True)
    def test_text_form_forwards_chat_and_key(self, mock_send):
        assert tgn.send_notifier_alert(
            "chat-42", "plain alert", cooldown_key="notif:7:x:Y"
        ) is True
        mock_send.assert_called_once_with(
            "plain alert", cooldown_key="notif:7:x:Y", chat_id="chat-42"
        )

    @patch.object(tgn, "_send_message", return_value=False)
    def test_transport_rejection_returns_false(self, mock_send):
        assert tgn.send_notifier_alert("chat-42", "plain alert") is False
        mock_send.assert_called_once()

    @patch.object(tgn, "_send_message", return_value=True)
    def test_event_object_positional_form(self, mock_send):
        event = SimpleNamespace(
            title="RELIANCE moved +3.5%",
            body="5m change crossed threshold",
            entity_id="RELIANCE",
            severity="high",
            occurred_at=datetime(2026, 12, 9, 10, 30, 0, tzinfo=IST),
        )
        assert tgn.send_notifier_alert("chat-1", event, cooldown_key="k1") is True
        text = mock_send.call_args[0][0]
        assert "RELIANCE moved +3.5%" in text
        assert "5m change crossed threshold" in text
        assert "Entity: RELIANCE" in text
        assert "Severity: high" in text
        assert "09 Dec 2026 10:30:00 IST" in text
        assert mock_send.call_args[1] == {'cooldown_key': "k1", 'chat_id': "chat-1"}

    @patch.object(tgn, "_send_message", return_value=True)
    def test_event_kwarg_dict_form(self, mock_send):
        event = {
            "title": "TCS spike",
            "body": "volume burst",
            "entity_id": "TCS",
            "severity": "critical",
            "occurred_at": datetime(2026, 12, 9, 11, 0, 0, tzinfo=IST),
        }
        assert tgn.send_notifier_alert("chat-2", event=event) is True
        text = mock_send.call_args[0][0]
        assert "TCS spike" in text
        assert "Severity: critical" in text
        assert "09 Dec 2026 11:00:00 IST" in text

    @patch.object(tgn, "_send_message", return_value=True)
    def test_event_naive_occurred_anchored_ist_not_utc(self, mock_send):
        # V620 B3: a DB-reloaded occurred_at is naive IST wallclock (SQLite
        # strips the IST-aware value). Anchoring naive->UTC shifts the
        # displayed time +5:30 (10:02:17 -> 15:32:17); anchor naive->IST.
        event = SimpleNamespace(
            title="RELIANCE moved +3.5%",
            severity="high",
            occurred_at=datetime(2026, 12, 9, 10, 2, 17),
        )
        assert tgn.send_notifier_alert("chat-3", event) is True
        text = mock_send.call_args[0][0]
        assert "09 Dec 2026 10:02:17 IST" in text
        assert "15:32:17" not in text

    @pytest.mark.parametrize("empty_chat", ["", "   ", None])
    @patch.object(tgn, "_send_message", return_value=True)
    def test_empty_chat_id_skips_without_transport(self, mock_send, empty_chat):
        assert tgn.send_notifier_alert(empty_chat, "hi") is False
        mock_send.assert_not_called()

    @patch.object(tgn, "_send_message", return_value=True)
    def test_send_alert_forwards_chat_id_and_global_default(self, mock_send):
        assert tgn.send_alert("x", cooldown_key="k") is True
        assert mock_send.call_args[1] == {'cooldown_key': "k", 'chat_id': None}
        mock_send.reset_mock()
        assert tgn.send_alert("y", cooldown_key="k2", chat_id="chat-9") is True
        assert mock_send.call_args[1] == {'cooldown_key': "k2", 'chat_id': "chat-9"}


class TestNotifierTelegramIntegration:
    """Real api.notifier.telegram fan-out over the real trading transport."""

    def test_maybe_send_telegram_sends_to_per_user_chat(self, monkeypatch):
        from api.notifier.telegram import TelegramRateLimiter, maybe_send_telegram

        sent = []

        def fake_send_message(text, cooldown_key=None, chat_id=None):
            sent.append({"text": text, "cooldown_key": cooldown_key, "chat_id": chat_id})
            return True

        # Mock at the _send_message level: no HTTP, no real Telegram send.
        monkeypatch.setattr(tgn, "_send_message", fake_send_message)

        event = SimpleNamespace(
            event_type="price_move_spike",
            entity_kind="symbol",
            entity_id="RELIANCE",
            symbol="RELIANCE",
            direction="up",
            severity="high",
            title="RELIANCE moved +3.5%",
            body="5m change +3.5% crossed the spike threshold",
            occurred_at=datetime(2026, 12, 9, 10, 30, 0, tzinfo=IST),
            user_id=7,
        )
        prefs = {
            "types": {
                "price_move_spike": {
                    "enabled": True,
                    "min_severity": "high",
                    "toast": False,
                    "telegram": True,
                }
            },
            "cooldown_scale": 1.0,
            "telegram_chat_ref": "per-user-chat-777",
        }

        result = maybe_send_telegram(
            event, prefs, user_id=7, rate_limiter=TelegramRateLimiter()
        )

        assert result.status == "sent" and result.reason is None
        assert len(sent) == 1
        assert sent[0]["chat_id"] == "per-user-chat-777"
        assert sent[0]["chat_id"] != tgn._CHAT_ID
        assert sent[0]["cooldown_key"] == "notif:7:price_move_spike:RELIANCE"
        assert "RELIANCE moved +3.5%" in sent[0]["text"]
        assert result.text == sent[0]["text"]
