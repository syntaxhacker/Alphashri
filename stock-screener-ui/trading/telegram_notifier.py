"""
Telegram Notifier - Sends trade alerts to Telegram for the multi-strategy runner.

All calls are non-blocking (fire-and-forget via thread pool) to avoid
slowing down the scan loop. Failures are logged but never crash the bot.
"""

import re
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Optional

import requests
from rich.console import Console

import config

console = Console()

_ENABLED = config.TELEGRAM_CONFIG.get("enabled", True)
_BOT_TOKEN = config.TELEGRAM_CONFIG.get("bot_token", "")
_CHAT_ID = config.TELEGRAM_CONFIG.get("chat_id", "")

_ORIGIN_TAG = "🖥️ [LOCAL]"
try:
    if config.ENVIRONMENT == "production" and getattr(config, 'RAILWAY_URL', None):
        _ORIGIN_TAG = f"🖥️ [{config.RAILWAY_URL}]"
except AttributeError:
    pass

_API_URL = f"https://api.telegram.org/bot{_BOT_TOKEN}/sendMessage"
_MAX_MSGS_PER_MINUTE = 25
_COOLDOWN_SECONDS = 60
_MAX_CAPTION_CHARS = 1024
_MAX_PHOTO_BYTES = 10 * 1024 * 1024

# Credentials can reach a log line through a requests exception (the URL
# embeds the bot token), a response body or a header echoed in an error.
_SECRET_PATTERNS = (
    (re.compile(r"access_token=\S+"), "access_token=[REDACTED]"),
    (re.compile(r"token=\S+"), "token=[REDACTED]"),
    (re.compile(r"bot\d+:[A-Za-z0-9_-]+"), "bot[REDACTED]"),
    (re.compile(r"Bearer\s+\S+", re.IGNORECASE), "Bearer [REDACTED]"),
)


def _redact(value: Any) -> str:
    """Strip credentials from anything that may be printed."""
    text = str(value)
    for pattern, replacement in _SECRET_PATTERNS:
        text = pattern.sub(replacement, text)
    return text


def _describe_exception(exc: BaseException) -> str:
    """Safe one-line exception summary: type plus status/description.

    A requests exception's ``str`` embeds the request URL, and the Telegram
    URL contains the bot token, so it is never printed raw.
    """
    parts = [type(exc).__name__]
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None)
    if status is not None:
        parts.append(f"status={status}")
    reason = getattr(response, "reason", None)
    if reason:
        parts.append(f"reason={_redact(reason)}")
    # Non-HTTP errors (and request errors without a response) keep their
    # redacted message; an attached request/response means it may carry the
    # full URL, so only the fields above are logged.
    if response is None and getattr(exc, "request", None) is None:
        detail = _redact(exc)
        if detail:
            parts.append(detail)
    return " ".join(parts)

_send_times: deque = deque()
_send_lock = threading.Lock()
_cooldown_keys: Dict[str, float] = {}
_cooldown_lock = threading.Lock()

_THREAD_POOL = ThreadPoolExecutor(max_workers=3)


def _is_available(chat_id=None) -> bool:
    if not _ENABLED:
        return False
    if not _BOT_TOKEN:
        return False
    return bool(_CHAT_ID if chat_id is None else chat_id)


def _check_rate_limit() -> bool:
    with _send_lock:
        now = time.time()
        while _send_times and _send_times[0] < now - 60:
            _send_times.popleft()
        if len(_send_times) >= _MAX_MSGS_PER_MINUTE:
            return False
        _send_times.append(now)
        return True


def _check_cooldown(key: str) -> bool:
    with _cooldown_lock:
        now = time.time()
        last = _cooldown_keys.get(key, 0)
        if now - last < _COOLDOWN_SECONDS:
            return False
        _cooldown_keys[key] = now
        return True


def _send_message(
    text: str,
    cooldown_key: Optional[str] = None,
    chat_id: Optional[str] = None,
) -> bool:
    # chat_id=None keeps the historic global-chat path byte-identical; an
    # explicitly empty chat_id never falls back to the global chat.
    if chat_id is None:
        target_chat_id = _CHAT_ID
    elif isinstance(chat_id, bool):
        return False
    elif isinstance(chat_id, int):
        target_chat_id = str(chat_id)
    elif isinstance(chat_id, str):
        target_chat_id = chat_id.strip()
        if not target_chat_id:
            return False
    else:
        target_chat_id = str(chat_id).strip()
        if not target_chat_id:
            return False

    try:
        available = _is_available(target_chat_id)
    except TypeError:
        # Legacy doubles patch _is_available with a zero-arg callable.
        available = _is_available()
    if not available:
        return False

    if cooldown_key:
        # Prefix only an explicit chat so the same key cannot collide
        # across chats; global callers keep their historic keys unchanged.
        effective_key = (
            f"{target_chat_id}:{cooldown_key}" if chat_id is not None else cooldown_key
        )
        if not _check_cooldown(effective_key):
            console.print("[dim]Telegram: skipped (cooldown)[/dim]")
            return False

    if not _check_rate_limit():
        console.print("[dim]Telegram: skipped (rate limit)[/dim]")
        return False

    def _do_send():
        try:
            text_with_origin = f"{text}\n\n{_ORIGIN_TAG}"
            resp = requests.post(
                _API_URL,
                json={"chat_id": target_chat_id, "text": text_with_origin, "parse_mode": "Markdown"},
                timeout=10,
            )
            if resp.status_code == 200:
                console.print("[green]✅ Telegram sent[/green]")
            else:
                console.print(
                    f"[yellow]Telegram {resp.status_code}: {_redact(resp.text[:100])}[/yellow]"
                )
        except Exception as e:
            console.print(f"[red]Telegram error: {_describe_exception(e)}[/red]")

    try:
        _THREAD_POOL.submit(_do_send)
    except Exception:
        return False
    return True


def send_alert(
    text: str,
    cooldown_key: Optional[str] = None,
    chat_id: Optional[str] = None,
) -> bool:
    """Generic alert sender for non-trading surfaces (e.g. the UW dashboard)."""
    return _send_message(text, cooldown_key=cooldown_key, chat_id=chat_id)


def send_chart_photo(
    photo_path: Any,
    caption: str,
    cooldown_key: Optional[str] = None,
    chat_id: Optional[str] = None,
    *,
    wait: bool = False,
    reply_to_message_id: Optional[int] = None,
    on_message_id: Optional[Callable[[int], None]] = None,
) -> bool:
    """Dispatch a PNG chart with a Markdown caption via Telegram sendPhoto.

    Non-blocking by default; ``wait=True`` posts inline so latency-critical
    callers can record true delivery time and avoid thread-pool queueing.
    ``reply_to_message_id`` threads a confirmation under its PRE watch;
    ``on_message_id`` receives the delivered Telegram message_id for storage.
    The bot token is assembled inside the worker so a patched ``_BOT_TOKEN``
    is honoured and never logged.
    """
    if chat_id is None:
        target_chat_id = _CHAT_ID
    elif isinstance(chat_id, bool):
        return False
    elif isinstance(chat_id, int):
        target_chat_id = str(chat_id)
    elif isinstance(chat_id, str):
        target_chat_id = chat_id.strip()
        if not target_chat_id:
            return False
    else:
        target_chat_id = str(chat_id).strip()
        if not target_chat_id:
            return False

    try:
        available = _is_available(target_chat_id)
    except TypeError:
        available = _is_available()
    if not available:
        return False

    try:
        path = Path(photo_path)
        if not path.is_file() or path.stat().st_size > _MAX_PHOTO_BYTES:
            console.print("[dim]Telegram: photo unavailable[/dim]")
            return False
    except Exception as exc:
        console.print(f"[red]Telegram photo error: {type(exc).__name__}[/red]")
        return False

    if cooldown_key:
        effective_key = (
            f"{target_chat_id}:{cooldown_key}" if chat_id is not None else cooldown_key
        )
        if not _check_cooldown(effective_key):
            console.print("[dim]Telegram: photo skipped (cooldown)[/dim]")
            return False

    if not _check_rate_limit():
        console.print("[dim]Telegram: photo skipped (rate limit)[/dim]")
        return False

    safe_caption = ("" if caption is None else str(caption))[:_MAX_CAPTION_CHARS].rstrip("\\")

    def _do_send() -> bool:
        try:
            url = f"https://api.telegram.org/bot{_BOT_TOKEN}/sendPhoto"
            with path.open("rb") as fh:
                data = {
                    "chat_id": target_chat_id,
                    "caption": safe_caption,
                    "parse_mode": "Markdown",
                }
                if reply_to_message_id is not None:
                    data["reply_to_message_id"] = int(reply_to_message_id)
                resp = requests.post(
                    url,
                    data=data,
                    files={"photo": (path.name, fh, "image/png")},
                    timeout=8,
                )
            if resp.status_code == 200:
                console.print("[green]✅ Telegram photo sent[/green]")
                if on_message_id is not None:
                    try:
                        mid = resp.json().get("result", {}).get("message_id")
                        if isinstance(mid, int):
                            on_message_id(mid)
                    except Exception:
                        pass
                return True
            console.print(
                f"[yellow]Telegram photo {resp.status_code}: "
                f"{_redact(resp.reason or '')}[/yellow]"
            )
        except Exception as exc:
            console.print(f"[red]Telegram photo error: {type(exc).__name__}[/red]")
        return False

    if wait:
        return bool(_do_send())
    try:
        _THREAD_POOL.submit(_do_send)
    except Exception as exc:
        console.print(f"[red]Telegram photo error: {type(exc).__name__}[/red]")
        return False
    return True


def _event_field(event: Any, name: str) -> Any:
    if isinstance(event, dict):
        return event.get(name)
    return getattr(event, name, None)


def _format_notifier_event(event: Any) -> str:
    title = (
        _event_field(event, "title")
        or _event_field(event, "event_type")
        or _event_field(event, "type")
        or "Notifier alert"
    )
    body = _event_field(event, "body")
    entity = (
        _event_field(event, "entity_id")
        or _event_field(event, "symbol")
        or _event_field(event, "sector")
    )
    severity = _event_field(event, "severity") or "info"
    occurred = _event_field(event, "occurred_at")
    occurred_dt = None
    if isinstance(occurred, datetime):
        occurred_dt = occurred
    elif isinstance(occurred, str) and occurred:
        try:
            occurred_dt = datetime.fromisoformat(occurred)
        except ValueError:
            occurred_dt = None
    if occurred_dt is None:
        occurred_ist = datetime.now(config.IST)
    elif occurred_dt.tzinfo is None or occurred_dt.utcoffset() is None:
        # DB-reloaded occurred_at is naive IST wallclock (SQLite strips the
        # IST-aware value written by detectors/service); anchoring naive to
        # UTC would shift the displayed time +5:30.
        occurred_ist = occurred_dt.replace(tzinfo=config.IST)
    else:
        occurred_ist = occurred_dt.astimezone(config.IST)

    lines = [f"[{str(severity).upper()}] {title}"]
    if body:
        lines.append(str(body))
    if entity:
        lines.append(f"Entity: {entity}")
    lines.append(f"Severity: {severity}")
    lines.append(f"Time: {occurred_ist.strftime('%d %b %Y %H:%M:%S IST')}")
    return "\n".join(lines)


def send_notifier_alert(
    chat_id,
    text=None,
    *,
    cooldown_key=None,
    event=None,
) -> bool:
    """Send one notifier alert to an explicit per-user chat (PLAN §3.3).

    ``text`` is the primary form (formatted by ``api.notifier.telegram``);
    an event object/dict passed positionally or as ``event=`` (the PLAN
    ``(chat_id, event)`` form) is formatted locally, with no top-level
    import of the notifier fan-out module. Returns True only when the
    transport accepted the message for dispatch.
    """
    if chat_id is None or isinstance(chat_id, bool):
        return False
    if isinstance(chat_id, str):
        if not chat_id.strip():
            return False
    elif isinstance(chat_id, int):
        chat_id = str(chat_id)
    else:
        chat_id = str(chat_id).strip()
        if not chat_id:
            return False

    if text is None and event is not None:
        resolved_text = _format_notifier_event(event)
    elif text is None:
        return False
    elif isinstance(text, str):
        resolved_text = text
    elif event is not None:
        resolved_text = _format_notifier_event(event)
    else:
        resolved_text = _format_notifier_event(text)

    if not resolved_text or not str(resolved_text).strip():
        return False
    return bool(_send_message(resolved_text, cooldown_key=cooldown_key, chat_id=chat_id))


def send_trade_entry(
    bot_name: str,
    strategy_name: str,
    symbol: str,
    side: str,
    price: float,
    quantity: int,
    sl: float,
    tp: float,
) -> None:
    emoji = "🟢" if side.upper() == "BUY" else "🔴"
    direction = "LONG" if side.upper() == "BUY" else "SHORT"
    value = price * quantity

    msg = (
        f"{emoji} *TRADE ENTRY* — {bot_name}\n\n"
        f"*{symbol}* | {direction} | `{strategy_name}`\n"
        f"Entry: ₹{price:.2f} × {quantity} = ₹{value:,.0f}\n"
        f"SL: ₹{sl:.2f} ({abs((sl - price) / price * 100):.2f}%)\n"
        f"TP: ₹{tp:.2f} ({abs((tp - price) / price * 100):.2f}%)\n"
        f"⏰ {datetime.now(config.IST).strftime('%H:%M:%S IST')}"
    )

    _send_message(msg, cooldown_key=f"entry:{symbol}")


def send_trade_exit(
    bot_name: str,
    strategy_name: str,
    symbol: str,
    side: str,
    entry_price: float,
    exit_price: float,
    quantity: int,
    pnl: float,
    pnl_pct: float,
    exit_reason: str,
    entry_time: datetime,
    costs: float = 0.0,
    net_pnl: float = 0.0,
) -> None:
    display_pnl = net_pnl if net_pnl else pnl
    emoji = "💚" if display_pnl >= 0 else "❌"
    direction = "LONG" if side.upper() == "BUY" else "SHORT"
    now_ist = datetime.now(config.IST).replace(tzinfo=None)
    entry_naive = entry_time.astimezone(config.IST).replace(tzinfo=None) if entry_time.tzinfo else entry_time
    hold = (now_ist - entry_naive).total_seconds() / 60

    costs_line = f"\nGross: ₹{pnl:+,.2f} | Costs: ₹{costs:+,.2f}" if costs else ""
    msg = (
        f"{emoji} *TRADE EXIT* — {bot_name}\n\n"
        f"*{symbol}* | {direction} | `{strategy_name}`\n"
        f"Entry: ₹{entry_price:.2f} → Exit: ₹{exit_price:.2f}\n"
        f"P&L: ₹{display_pnl:+,.2f} ({pnl_pct:+.2f}%){costs_line}\n"
        f"Reason: *{exit_reason}*\n"
        f"Hold: {hold:.0f}m\n"
        f"⏰ {datetime.now(config.IST).strftime('%H:%M:%S IST')}"
    )

    _send_message(msg, cooldown_key=f"exit:{symbol}")


def send_bot_status(bot_name: str, status: str, details: str = "") -> None:
    icons = {"started": "✅", "stopped": "❌", "error": "⚠️"}
    icon = icons.get(status, "ℹ️")

    msg = f"{icon} *Bot {status.title()}* — {bot_name}"
    if details:
        msg += f"\n{details}"

    _send_message(msg, cooldown_key=f"bot_status:{bot_name}")


def send_daily_summary(
    bot_name: str,
    total_pnl: float,
    win_count: int,
    loss_count: int,
    best_trade: Optional[Dict[str, Any]] = None,
    worst_trade: Optional[Dict[str, Any]] = None,
    open_positions: Optional[list] = None,
) -> None:
    pnl_emoji = "📈" if total_pnl >= 0 else "📉"
    total_trades = win_count + loss_count
    win_rate = (win_count / total_trades * 100) if total_trades > 0 else 0

    msg = (
        f"📊 *Daily Summary* — {bot_name}\n\n"
        f"{pnl_emoji} Net P&L: ₹{total_pnl:+,.0f}\n"
        f"Trades: {total_trades} | Wins: {win_count} | Losses: {loss_count}\n"
        f"Win Rate: {win_rate:.0f}%\n"
    )

    if best_trade:
        msg += f"🏆 Best: {best_trade.get('symbol', '?')} ({best_trade.get('pnl', 0):+.2f}%)\n"
    if worst_trade:
        msg += f"💀 Worst: {worst_trade.get('symbol', '?')} ({worst_trade.get('pnl', 0):+.2f}%)\n"

    if open_positions:
        msg += f"\n📌 *Open Positions ({len(open_positions)})*\n"
        for p in open_positions[:5]:
            unrealized = p.get("unrealized_pnl", 0)
            p_emoji = "📈" if unrealized >= 0 else "📉"
            msg += f"  {p_emoji} {p.get('symbol', '?')}: ₹{unrealized:+,.0f}\n"
        if len(open_positions) > 5:
            msg += f"  ... +{len(open_positions) - 5} more\n"

    msg += f"\n⏰ {datetime.now(config.IST).strftime('%d %b %Y %H:%M IST')}"
    _send_message(msg, cooldown_key=f"daily_summary:{bot_name}")


def send_risk_alert(
    bot_name: str,
    alert_type: str,
    current_value: float,
    threshold: float,
    message: str,
) -> None:
    labels = {
        "daily_loss_approaching": "⚠️ Daily Loss Approaching",
        "max_drawdown_breach": "🚨 Max Drawdown Breach",
        "max_positions_reached": "⚠️ Max Positions Reached",
    }
    title = labels.get(alert_type, f"⚠️ Risk Alert: {alert_type}")

    msg = (
        f"{title}\n"
        f"*{bot_name}*\n\n"
        f"{message}\n"
        f"Current: ₹{current_value:,.0f} / Limit: ₹{threshold:,.0f}\n"
        f"⏰ {datetime.now(config.IST).strftime('%H:%M:%S IST')}"
    )

    _send_message(msg, cooldown_key=f"risk:{bot_name}:{alert_type}")


def send_signal_rejected(
    bot_name: str,
    strategy_name: str,
    symbol: str,
    signal_type: str,
    reason: str,
) -> None:
    msg = (
        f"🚫 *Signal Rejected* — {bot_name}\n\n"
        f"*{symbol}* | {signal_type} | `{strategy_name}`\n"
        f"Reason: {reason}\n"
        f"⏰ {datetime.now(config.IST).strftime('%H:%M:%S IST')}"
    )

    _send_message(msg, cooldown_key=f"rejected:{symbol}")


def send_positions_snapshot(
    bot_name: str,
    positions: list,
    portfolio_status: Dict[str, Any],
) -> None:
    cash = portfolio_status.get("cash", 0)
    capital = portfolio_status.get("initial_capital", 0)
    daily_pnl = portfolio_status.get("daily_pnl", 0)
    total_pnl = portfolio_status.get("total_pnl", 0)

    msg = (
        f"📋 *Positions Snapshot* — {bot_name}\n\n"
        f"Capital: ₹{capital:,.0f}\n"
        f"Cash: ₹{cash:,.0f}\n"
        f"Daily P&L: ₹{daily_pnl:+,.0f}\n"
        f"Total P&L: ₹{total_pnl:+,.0f}\n"
    )

    if positions:
        msg += f"\n*Open ({len(positions)}):*\n"
        for p in positions:
            unrealized = p.get("unrealized_pnl", 0)
            p_emoji = "📈" if unrealized >= 0 else "📉"
            msg += (
                f"  {p_emoji} {p.get('symbol', '?')} {p.get('side', '?')} "
                f"×{p.get('quantity', 0)} @ ₹{p.get('entry_price', 0):.2f} "
                f"→ ₹{p.get('current_price', 0):.2f} ({unrealized:+,.0f})\n"
            )
    else:
        msg += "\nNo open positions."

    msg += f"\n⏰ {datetime.now(config.IST).strftime('%H:%M:%S IST')}"
    _send_message(msg, cooldown_key=f"snapshot:{bot_name}")
