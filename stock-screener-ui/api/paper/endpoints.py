"""
Additional endpoints: signals, risk, health, chart, config.
"""

import logging
import math
import re

from trading.indicators import ema as _ema
import sys
from pathlib import Path
from datetime import datetime, timedelta
from typing import Optional

from fastapi import HTTPException, Depends, Query
from trading.paper_trader import get_paper_trader
from trading.risk_manager import get_risk_manager
from trading.orb_signals import create_entry_signal
from api.auth import get_current_user
from api.upstox_token import get_upstox_token
from db.models import User
from db.database import SessionLocal
from db.models import StrategyConfig
import config
from rich.console import Console

from .requests import StrategyConfigUpdate
from .paper_api import router, _get_user_id, _get_symbol_trades_from_db
from .chart_cache import get_cached_candles, save_cached_candles, validate_date_param
from chart_patterns._ist_date import ist_session_dates
from chart_patterns.candles import frame_last_date
from trading.timeframe_utils import parse_timeframe_minutes, calculate_or_candle_count
from trading.week52.config import WEEK52_LOOKBACK_DAYS
from trading.week52.keys import PAPER_52W_CACHE_DIR, PAPER_52W_FILE_TTL_MINUTES

console = Console()
logger = logging.getLogger(__name__)


def _entry_costs_est(entry_price, quantity, side) -> float:
    """Entry-leg cost estimate from the existing schedule (amounts unchanged)."""
    try:
        from backtest.costs import calculate_trading_costs
        is_sell = str(getattr(side, 'value', side) or '').upper() in ('SELL', 'SHORT')
        costs = calculate_trading_costs(
            float(entry_price), float(entry_price), int(quantity),
            'SHORT' if is_sell else 'LONG',
        )
        return float(costs['sell_costs'] if is_sell else costs['buy_costs'])
    except Exception:
        return 0.0


def _position_pnl_dict(gross, pct, costs_est_entry, lot_size, qty_units) -> dict:
    gross_val = float(gross) if gross is not None else 0.0
    pct_val = float(pct) if pct is not None else 0.0
    return {
        "unrealized_pnl": gross_val,
        "unrealized_pnl_pct": pct_val,
        "pnl": gross_val,
        "pnl_pct": pct_val,
        "pnl_gross": gross_val,
        "costs_est_entry": round(float(costs_est_entry or 0), 2),
        "pnl_net_unrealized": round(gross_val - float(costs_est_entry or 0), 2),
        "lot_size": lot_size,
        "qty_units": qty_units,
    }


def _read_open_position(trader, symbol):
    """Read one open position through a locked accessor (None if closed).

    ``PaperTrader.get_position`` takes the portfolio lock, so a close landing
    concurrently either happens before (we see None) or after (we see the
    position). Test doubles that predate it fall back to the mapping read
    under the trader's lock when it has one - never a membership check
    followed by an index, which a close can turn into a KeyError.
    """
    accessor = getattr(type(trader), "get_position", None)
    if accessor is not None:
        return accessor(trader, symbol)
    positions = getattr(trader, "positions", {})
    if not hasattr(positions, "get"):
        return None
    lock = getattr(trader, "_lock", None)
    if lock is None:
        return positions.get(symbol)
    with lock:
        return positions.get(symbol)


from .orb_utils import compute_orb_score
from trading.pivot_utils import calculate_pivot_points as _classic_pivot_points
from .chart_utils import format_candles_for_chart, calc_hold_duration

# Handlers in this module are sync `def` on purpose: FastAPI runs them on the
# anyio worker pool, so the SQLite reads and the Upstox HTTP fetches never block
# the event loop (and do not queue behind the default executor that the TV scans
# saturate).
@router.get("/signals")
def get_signals(user: "User" = Depends(get_current_user)):
    """Get current ORB signals from screener."""
    try:
        sys.path.insert(0, str(Path(__file__).parent.parent.parent / 'scanners'))
        from orb_stock_screener import ORBStockScreener

        screener = ORBStockScreener(use_relaxed=True)
        df = screener.screen(limit=100, verify_nse=True)

        signals = []
        for row in df.head(20).itertuples():
            signals.append({
                "symbol": row.name,
                "price": row.close,
                "rsi": round(row.RSI, 1),
                "adx": round(row.ADX, 1),
                "atr_pct": round(getattr(row, 'atr_pct', 0), 2),
                "score": round(getattr(row, 'orb_score', 0), 1),
            })

        return {
            "count": len(signals),
            "signals": signals,
            "timestamp": datetime.now(config.IST).isoformat(),
        }
    except Exception:
        logger.exception("failed to load paper signals")
        raise HTTPException(
            status_code=500,
            detail={"code": "signals_unavailable", "message": "Failed to load signals"},
        )


@router.post("/signal/create")
def create_signal(
    symbol: str,
    price: float,
    or_high: float,
    or_low: float,
    side: str = "LONG",
    sl_pct: float = 0.4,
    tp_pct: float = 1.2,
    user: "User" = Depends(get_current_user),
):
    """Create a manual ORB signal."""
    signal = create_entry_signal(
        symbol=symbol.upper(),
        price=price,
        or_high=or_high,
        or_low=or_low,
        sl_pct=sl_pct,
        tp_pct=tp_pct,
        side=side.upper(),
    )

    return {
        "symbol": signal.symbol,
        "signal_type": signal.signal_type.value,
        "price": signal.price,
        "stop_loss": signal.stop_loss,
        "take_profit": signal.take_profit,
        "or_high": signal.or_high,
        "or_low": signal.or_low,
        "or_range_pct": signal.or_range_pct,
        "timestamp": signal.timestamp.isoformat(),
    }


@router.get("/risk/config")
def get_risk_config(user: "User" = Depends(get_current_user)):
    """Get risk management configuration."""
    risk_manager = get_risk_manager()
    return risk_manager.get_config()


@router.post("/risk/validate")
def validate_trade(
    entry_price: float,
    stop_loss: float,
    take_profit: float,
    side: str = "BUY",
    user: "User" = Depends(get_current_user),
):
    """Validate a potential trade."""
    trader = get_paper_trader(_get_user_id(user))
    risk_manager = get_risk_manager()
    portfolio = trader.get_portfolio_status()

    validation = risk_manager.validate_trade(
        capital=portfolio['total_value'],
        cash=portfolio['cash'],
        current_positions=len(trader.positions),
        current_exposure=portfolio['margin_used'],
        entry_price=entry_price,
        stop_loss=stop_loss,
        take_profit=take_profit,
        side=side.upper(),
    )

    return validation


@router.get("/health")
def health_check(user: "User" = Depends(get_current_user)):
    """Health check endpoint."""
    trader = get_paper_trader()
    return {
        "status": "healthy",
        "portfolio_value": trader.get_portfolio_status()['total_value'],
        "open_positions": len(trader.positions),
        "total_trades": len(trader.trades),
        "timestamp": datetime.now(config.IST).isoformat(),
    }


def _find_last_trading_day(upstox_api, symbol: str, from_date: str, max_days: int = 10) -> str:
    """Find the last trading day with data, going back up to max_days."""
    from datetime import timedelta
    
    # Always try to fetch data - Upstox returns last available trading day
    # regardless of the date we request
    for i in range(max_days):
        check_date = (datetime.strptime(from_date, '%Y-%m-%d') - timedelta(days=i)).strftime('%Y-%m-%d')
        try:
            df = upstox_api.fetch_historical_data_v3(
                symbol=symbol,
                unit='minutes',
                interval=1,
                to_date=check_date,
            )
            if df is not None and not df.empty:
                df.index = pd.to_datetime(df.index)
                if len(df.index) > 0:
                    # This is the ACTUAL last trading day in the data (IST
                    # session date, not the raw UTC stamp's calendar date)
                    actual_date = frame_last_date(df)
                    if actual_date is not None:
                        console.print(f"[dim]Requested {check_date}, got data from {actual_date}[/dim]")
                        # Keep the successful probe: the caller looks this date
                        # up in the chart cache right after, and without the
                        # save it re-fetched the same session from upstream.
                        try:
                            sessions = ist_session_dates(df.index)
                            keep = [s == actual_date for s in sessions]
                            if any(keep):
                                save_cached_candles(symbol, actual_date, df[keep])
                        except Exception:
                            pass
                        return actual_date
        except Exception:
            continue
    # Fallback: try fetching from today
    try:
        df = upstox_api.fetch_historical_data_v3(symbol=symbol, unit='minutes', interval=1, to_date=from_date)
        if df is not None and not df.empty:
            df.index = pd.to_datetime(df.index)
            return frame_last_date(df) or from_date
    except Exception:
        pass
    return from_date



def _fetch_candles_at_tf(upstox_api, symbol: str, timeframe: str, from_date: str = None, to_date: str = None):
    """Fetch candles at the requested timeframe directly from Upstox."""
    tf_map = {
        '1min': 1,
        '5min': 5,
        '15min': 15,
        '30min': 30,
        '1hour': 60,
        '2hour': 120,
        '4hour': 240,
        '12hour': 720,
        '1day': 'D'
    }
    interval = tf_map.get(timeframe)
    if not interval:
        interval = 5  # default
    
    if from_date is None:
        if interval in ['D', 720, 120, 240]:
            from_date = (datetime.now(config.IST) - timedelta(days=45)).strftime('%Y-%m-%d')
        else:
            from_date = (datetime.now(config.IST) - timedelta(days=5)).strftime('%Y-%m-%d')
    
    return upstox_api.fetch_historical_data_v3(
        symbol=symbol,
        unit='minutes',
        interval=interval,
        from_date=from_date,
        to_date=to_date or datetime.now(config.IST).strftime('%Y-%m-%d')
    )


_US_PAPER_TIMEFRAMES = {
    "1min": "1m", "1m": "1m",
    "5min": "5m", "5m": "5m",
    "15min": "15m", "15m": "15m",
    "60min": "1h", "1h": "1h",
    "1D": "1D", "1d": "1D",
}
_US_PAPER_SYMBOL = re.compile(r"[A-Z0-9](?:[A-Z0-9.\-]{0,18}[A-Z0-9])?")


def _us_paper_chart(symbol: str, timeframe: str):
    """US paper chart via the USA market-data provider (yfinance by default).

    Upstox has no US listings; this path never touches the NSE/Upstox stack.
    """
    symbol_u = str(symbol).strip().upper()
    tf = _US_PAPER_TIMEFRAMES.get(str(timeframe).strip())
    if ".." in symbol_u or _US_PAPER_SYMBOL.fullmatch(symbol_u) is None:
        raise HTTPException(status_code=400, detail="Invalid US chart symbol")
    if tf is None:
        raise HTTPException(status_code=422, detail=f"unknown US timeframe {timeframe!r}")

    try:
        from market_data.providers.base import ProviderNoData
        from market_data.providers.registry import provider_for
        provider = provider_for("usa")
        df = provider.candles(symbol_u, tf)
    except ProviderNoData as exc:
        raise HTTPException(status_code=404, detail=f"No US chart data for {symbol_u}") from exc
    except Exception as exc:
        logger.warning("US paper chart fetch failed for %s: %s", symbol_u, exc)
        raise HTTPException(status_code=502, detail="US market data temporarily unavailable") from exc

    candles = []
    for row in df.itertuples():
        o, h, l, c = float(row.open), float(row.high), float(row.low), float(row.close)
        if any(math.isnan(v) or math.isinf(v) for v in (o, h, l, c)):
            continue
        candles.append({
            "time": row.Index.isoformat() if hasattr(row.Index, "isoformat") else str(row.Index),
            "open": o,
            "high": h,
            "low": l,
            "close": c,
            "volume": int(getattr(row, "volume", 0) or 0),
        })
    return {
        "symbol": symbol_u,
        "date": None,
        "actual_date": None,
        "timeframe": timeframe,
        "candles": candles,
        "trades": [],
        "orb_levels": [],
        "week52_levels": {},
        "pivot_levels": {},
        "ema_series": {},
        "current_position": None,
        "cached": False,
        "market": "usa",
        "data_source": getattr(provider, "feed", "yahoo"),
    }


@router.get("/chart/{symbol}")
def get_paper_chart(
    symbol: str,
    date: Optional[str] = None,
    from_date: Optional[str] = None,
    timeframe: str = "5min",
    intraday_only: bool = False,
    strategy_id: Optional[int] = None,
    trade_id: Optional[str] = None,
    market: str = Query("india", pattern="^(india|usa)$"),
    user: "User" = Depends(get_current_user),
):
    """
    Get intraday chart data with paper trade markers.
    """
    if market == "usa":
        return _us_paper_chart(symbol, timeframe)
    # Upstox has no US listings: a well-formed ticker absent from NSE_EQ is a
    # US symbol and must use the yfinance provider, never the Upstox stack.
    symbol_u = str(symbol).strip().upper()
    if _US_PAPER_SYMBOL.fullmatch(symbol_u) is None or ".." in symbol_u:
        raise HTTPException(status_code=400, detail="Invalid chart symbol")
    try:
        from api.symbols import _load_instruments

        instruments = _load_instruments() or []
        nse_symbols = {
            str(i.get("trading_symbol", "")).strip().upper()
            for i in instruments
            if i.get("segment") == "NSE_EQ" and i.get("trading_symbol")
        }
        if nse_symbols and symbol_u not in nse_symbols:
            try:
                return _us_paper_chart(symbol_u, timeframe)
            except HTTPException as exc:
                # Yahoo has no candles for this ticker: fall through to the
                # India/Upstox path so the canonical chart error contract
                # (no_candles / chart_data_unavailable) still applies.
                if exc.status_code != 404:
                    raise
    except HTTPException:
        raise
    except Exception:
        logger.debug("NSE instrument cache unavailable for %s", symbol_u, exc_info=True)
    # Reject malformed dates before anything (cache path, DB, Upstox) sees them.
    for _field, _value in (("date", date), ("from_date", from_date)):
        if _value:
            try:
                validate_date_param(_value, _field)
            except ValueError:
                raise HTTPException(
                    status_code=422,
                    detail={
                        "code": "invalid_date",
                        "message": f"Invalid {_field}: expected YYYY-MM-DD.",
                        "details": {"field": _field},
                    },
                )
    try:
        import pandas as pd
        from upstox_trader.config_and_utils.upstox_api import UpstoxAPI
        upstox_api = UpstoxAPI(
            api_key=config.UPSTOX_API_KEY or "",
            api_secret=config.UPSTOX_API_SECRET or "",
            quiet=True,
        )
        try:
            upstox_api.auth_handler.access_token = get_upstox_token()
        except Exception:
            upstox_api.auth_handler.access_token = None

        def _resample_session_binned_paper(df_work, tf_minutes, columns):
            # Mirrors chart_patterns.candles._resample_session_binned.
            orig_tz = df_work.index.tz
            if orig_tz is None:
                ist_index = df_work.index.tz_localize("UTC").tz_convert(config.IST)
            else:
                ist_index = df_work.index.tz_convert(config.IST)
            diffs = pd.Series(ist_index).diff().dropna()
            diffs = diffs[diffs > pd.Timedelta(0)]
            step = diffs.median() if not diffs.empty else None
            if step is not None and not (pd.notna(step) and step > pd.Timedelta(0)):
                step = None
            work = df_work.copy()
            work.index = ist_index
            width = pd.Timedelta(minutes=int(tf_minutes))
            timestamps = []
            rows = []
            for _session_date, group in work.groupby(ist_index.date):
                group = group.sort_index()
                if group.empty:
                    continue
                first = group.index[0]
                last = group.index[-1]
                bins = [int(delta // width) for delta in (group.index - first)]
                bin_ids = sorted(set(bins))
                merge_last = False
                if len(bin_ids) > 1:
                    final_start = first + width * bin_ids[-1]
                    end = last + (step or width)
                    session_close = None
                    if 9 * 60 <= first.hour * 60 + first.minute <= 9 * 60 + 30:
                        try:
                            from trading.utils import MARKET_CLOSE

                            close_hour, close_minute = MARKET_CLOSE
                        except Exception:
                            close_hour, close_minute = 15, 30
                        close = first.normalize() + pd.Timedelta(
                            hours=close_hour, minutes=close_minute
                        )
                        if last <= close + (step or pd.Timedelta(0)):
                            session_close = close
                    if session_close is not None and end >= session_close:
                        end = session_close
                    merge_last = (end - final_start) < width * 0.25
                for position, bin_id in enumerate(bin_ids):
                    if merge_last and position >= len(bin_ids) - 2:
                        continue
                    chunk = group[[b == bin_id for b in bins]]
                    timestamps.append(first + width * bin_id)
                    row = {}
                    for name in columns:
                        values = chunk[name]
                        if name == 'open':
                            row[name] = values.iloc[0]
                        elif name == 'high':
                            row[name] = values.max()
                        elif name == 'low':
                            row[name] = values.min()
                        elif name == 'volume':
                            row[name] = values.sum()
                        else:
                            row[name] = values.iloc[-1]
                    rows.append(row)
                if merge_last:
                    chunk = group[[b >= bin_ids[-2] for b in bins]]
                    timestamps.append(first + width * bin_ids[-2])
                    row = {}
                    for name in columns:
                        values = chunk[name]
                        if name == 'open':
                            row[name] = values.iloc[0]
                        elif name == 'high':
                            row[name] = values.max()
                        elif name == 'low':
                            row[name] = values.min()
                        elif name == 'volume':
                            row[name] = values.sum()
                        else:
                            row[name] = values.iloc[-1]
                    rows.append(row)
            if not rows:
                return None
            out = pd.DataFrame(rows, index=pd.DatetimeIndex(timestamps), columns=columns)
            out = out.dropna(subset=['open', 'high', 'low', 'close'])
            try:
                if orig_tz is None:
                    out.index = out.index.tz_convert("UTC").tz_localize(None)
                else:
                    out.index = out.index.tz_convert(orig_tz)
            except Exception:
                pass
            return out if not out.empty else None

        def _resample_to_timeframe(df_1m, tf: str):
            if df_1m is None or df_1m.empty:
                return None

            tf_map = {
                '1min': '1min',
                '5min': '5min',
                '15min': '15min',
                '30min': '30min',
                '1hour': '1h',
                '2hour': '2h',
                '4hour': '4h',
                '12hour': '12h',
                '1day': '1D',
            }
            resample_str = tf_map.get(tf, '5min')
            tf_minutes_map = {
                '1min': 1, '5min': 5, '15min': 15, '30min': 30,
                '1hour': 60, '2hour': 120, '4hour': 240, '12hour': 720, '1day': 1440,
            }
            tf_minutes = tf_minutes_map.get(tf, 5)

            df_work = df_1m.copy()

            if not isinstance(df_work.index, pd.DatetimeIndex):
                df_work.index = pd.to_datetime(df_work.index)

            df_work = df_work.sort_index()

            agg_map = {
                'open': 'first',
                'high': 'max',
                'low': 'min',
                'close': 'last',
                'volume': 'sum',
            }
            available_agg = {k: v for k, v in agg_map.items() if k in df_work.columns}
            if {'open', 'high', 'low', 'close'} - set(available_agg.keys()):
                return None

            if tf_minutes < 1440:
                try:
                    return _resample_session_binned_paper(df_work, tf_minutes, list(available_agg))
                except Exception:
                    pass

            resampled = (
                df_work
                .resample(resample_str, label='left', closed='left')
                .agg(available_agg)
                .dropna(subset=['open', 'high', 'low', 'close'])
            )

            return resampled if not resampled.empty else None

        today = datetime.now(config.IST).strftime('%Y-%m-%d')
        if date is None:
            date = today

        def _filter_to_date_or_recent(df_full, target_date_str):
            if df_full is None or df_full.empty:
                return df_full
            df_full.index = pd.to_datetime(df_full.index)
            if df_full.index.tz is None:
                df_full.index = df_full.index.tz_localize(config.IST)
            df_full.index = df_full.index.tz_convert(config.IST)
            date_start = pd.Timestamp(target_date_str, tz=config.IST)
            date_end = date_start + pd.Timedelta(days=1) - pd.Timedelta(seconds=1)
            filtered = df_full[(df_full.index >= date_start) & (df_full.index <= date_end)]
            if filtered.empty:
                last_date = df_full.index[-1].date()
                last_start = pd.Timestamp(last_date, tz=config.IST)
                last_end = last_start + pd.Timedelta(days=1) - pd.Timedelta(seconds=1)
                last_day = df_full[(df_full.index >= last_start) & (df_full.index <= last_end)]
                if not last_day.empty:
                    return last_day
                return df_full
            return filtered

        # Timeframes that should be fetched directly (not resampled from 1min)
        direct_tf_timeframes = {'12hour', '1day', '2hour', '4hour'}
        
        fetched_at_tf = False  # Track if we got data at the requested TF
        
        def _candles_from_recorded(index_symbol, day):
            """1-min OHLC for an index from our own logs.

            Upstox's intraday endpoint returns no rows for the NSE index, which is
            why a NIFTY option trade's chart came back empty. The snapshot log
            carries true 1-min OHLC in ``report.intraday``; the light tape is the
            fallback (flat bars from the recorded spot).
            """
            import json as _json
            from pathlib import Path as _Path
            root = _Path(config.BASE_DIR)
            rows = []
            snap = root / "experiments" / "data" / "nifty_snapshots" / f"{day}.jsonl"
            if snap.exists():
                with open(snap, "rb") as fh:
                    fh.seek(0, 2)
                    size = fh.tell()
                    fh.seek(max(0, size - 4_000_000))
                    data = fh.read().decode("utf-8", "ignore")
                for line in reversed(data.splitlines()):
                    line = line.strip()
                    if not line.startswith("{"):
                        continue
                    try:
                        rep = _json.loads(line).get("report") or {}
                    except Exception:
                        continue
                    intr = rep.get("intraday") or []
                    if intr:
                        rows = intr
                        break
            if not rows:
                tape = root / "experiments" / "data" / "nifty_tape" / f"{day}.jsonl"
                if tape.exists():
                    with open(tape) as fh:
                        for line in fh:
                            try:
                                r = _json.loads(line)
                            except Exception:
                                continue
                            s = r.get("spot")
                            if s:
                                rows.append({"time": r.get("t"), "open": s, "high": s,
                                             "low": s, "close": s})
            if not rows:
                return None
            df_idx = pd.DataFrame(rows)
            df_idx["time"] = pd.to_datetime(df_idx["time"])
            df_idx = df_idx.set_index("time").sort_index()
            for c in ("open", "high", "low", "close"):
                df_idx[c] = pd.to_numeric(df_idx[c], errors="coerce")
            df_idx["volume"] = 0
            df_idx = df_idx.dropna(subset=["open", "high", "low", "close"])
            return df_idx if not df_idx.empty else None

        def _fetch_chart_data():
            nonlocal fetched_at_tf
            sym = symbol.upper()

            # Index symbols have no equity candle series on Upstox -> use our logs.
            if sym in ("NIFTY", "NIFTY50", "NIFTY 50", "BANKNIFTY", "FINNIFTY"):
                cached_df, cached = get_cached_candles(sym, date)
                if cached_df is not None and not cached_df.empty:
                    return cached_df, True
                df_idx = _candles_from_recorded(sym, date)
                if df_idx is not None and not df_idx.empty:
                    save_cached_candles(sym, date, df_idx)
                    return df_idx, False

            # For longer TFs, try direct fetch first, fallback to resampling
            if timeframe in direct_tf_timeframes:
                cached_df, cached = get_cached_candles(sym, date, timeframe, from_date)
                if cached_df is not None and not cached_df.empty:
                    fetched_at_tf = True
                    return cached_df, True
                
                try:
                    df_tf = _fetch_candles_at_tf(
                        upstox_api, sym, timeframe, 
                        from_date=from_date, to_date=date,
                    )
                    if df_tf is not None and not df_tf.empty:
                        fetched_at_tf = True
                        save_cached_candles(sym, date, df_tf, timeframe, from_date)
                        return df_tf, False
                except Exception as e:
                    print(f"[chart] Direct TF fetch error: {e}", flush=True)

            if timeframe == '1day':
                cached_df, cached = get_cached_candles(sym, date, timeframe, from_date)
                if cached_df is not None:
                    return cached_df, True
                lookback = from_date or (datetime.strptime(date, '%Y-%m-%d') - timedelta(days=10)).strftime('%Y-%m-%d')
                df_1m = upstox_api.fetch_historical_data_v3(
                    sym, unit='days', interval=1,
                    to_date=date, from_date=lookback,
                )
                if not from_date:
                    df_1m = _filter_to_date_or_recent(df_1m, date)
                save_cached_candles(sym, date, df_1m, timeframe, from_date)
                return df_1m, False

            cached_df, cached = get_cached_candles(sym, date, from_date=from_date)
            if cached_df is not None:
                return cached_df, True

            if from_date:
                df_1m = upstox_api.fetch_historical_data_v3(
                    sym, unit='minutes', interval=1, to_date=date, from_date=from_date,
                )
                if date == today:
                    df_today = upstox_api.fetch_intraday_data_v3(sym, interval='1')
                    if df_today is not None and not df_today.empty:
                        if df_1m is not None and not df_1m.empty:
                            df_1m = pd.concat([df_1m, df_today])
                        else:
                            df_1m = df_today
                if df_1m is not None and not df_1m.empty:
                    df_1m = df_1m[~df_1m.index.duplicated(keep='last')].sort_index()
                    save_cached_candles(sym, date, df_1m, from_date=from_date)
                return df_1m, False

            if date == today:
                # Try intraday first, but on weekends it may return None
                df_1m = upstox_api.fetch_intraday_data_v3(sym, interval='1')
                if df_1m is None or df_1m.empty:
                    df_1m = upstox_api.fetch_historical_data_v3(
                        sym, unit='minutes', interval=1, to_date=date,
                    )
                if df_1m is not None and not df_1m.empty:
                    save_cached_candles(sym, date, df_1m)
                return df_1m, False

            df_1m = upstox_api.fetch_historical_data_v3(
                sym, unit='minutes', interval=1, to_date=date,
            )
            df_1m = _filter_to_date_or_recent(df_1m, date)
            save_cached_candles(sym, date, df_1m)
            return df_1m, False

        df_1m, cached = _fetch_chart_data()

        # Resample only if direct fetch didn't succeed at the requested TF
        if fetched_at_tf:
            df = df_1m  # Already at correct TF
            # When no explicit from_date, filter to just the requested date (or recent fallback)
            if not from_date and date:
                df = _filter_to_date_or_recent(df, date)
        elif timeframe in direct_tf_timeframes:
            df = _resample_to_timeframe(df_1m, timeframe)
        else:
            df = _resample_to_timeframe(df_1m, timeframe) if timeframe != '1day' else df_1m

        # Auto-fallback: if no data, find last trading day
        actual_date = date
        if df is None or df.empty:
            # Try to find last trading day
            try:
                actual_date = _find_last_trading_day(upstox_api, symbol.upper(), date, max_days=10)
                if actual_date != date:
                    console.print(f"[dim]No data for {date}, using last trading day: {actual_date}[/dim]")
                    # Re-fetch for the actual trading date (need inline, can't reuse _fetch_chart_data closure)
                    sym = symbol.upper()
                    cached_df, cached = get_cached_candles(sym, actual_date)
                    if cached_df is not None and not cached_df.empty:
                        df_1m = cached_df
                    else:
                        if actual_date == today:
                            df_1m = upstox_api.fetch_intraday_data_v3(sym, interval='1')
                            if df_1m is not None and not df_1m.empty:
                                save_cached_candles(sym, actual_date, df_1m)
                        else:
                            df_1m = upstox_api.fetch_historical_data_v3(sym, unit='minutes', interval=1, to_date=actual_date)
                            df_1m = _filter_to_date_or_recent(df_1m, actual_date)
                            if df_1m is not None and not df_1m.empty:
                                save_cached_candles(sym, actual_date, df_1m)
                    # Re-fetch at the correct timeframe (always resample since direct fetch failed)
                    if timeframe in direct_tf_timeframes:
                        df = _resample_to_timeframe(df_1m, timeframe)
                    else:
                        df = _resample_to_timeframe(df_1m, timeframe) if timeframe != '1day' else df_1m
            except Exception as e:
                console.print(f"[yellow]Auto-fallback failed: {e}[/yellow]")

        if df is None or df.empty:
            raise HTTPException(
                status_code=404,
                detail={
                    "code": "no_candles",
                    "message": (
                        f"No price data for {symbol} on {date}. "
                        "Check the symbol or pick another trading day."
                    ),
                    "details": {"symbol": symbol, "date": date},
                },
            )

        # Filter to last single trading day if intraday_only=True. Grouping
        # is by IST session date (canonical frame_last_date), not raw index
        # calendar date; a None session (non-datetime index) skips the filter
        # instead of raising AttributeError on .date().
        if intraday_only and len(df.index) > 1:
            df.index = pd.to_datetime(df.index)
            session = frame_last_date(df)
            if session is not None:
                df = df[[d == session for d in ist_session_dates(df.index)]]

        # Extract actual date from returned data (may differ from requested on weekends).
        # IST session dates, not raw stamp dates: daily bars stamped 18:30Z
        # belong to the NEXT IST session.
        actual_date = date
        if len(df.index) > 0:
            sessions = ist_session_dates(df.index)
            actual_date = sessions[-1]
            # Verify all data is from same day
            if sessions[0] != actual_date:
                # Multi-day data (e.g., 12h candles spanning multiple days)
                actual_date = f"{sessions[0]} to {sessions[-1]}"

        candles = []
        for row in df.itertuples():
            o, h, l, c = float(row.open), float(row.high), float(row.low), float(row.close)
            if any(math.isnan(v) or math.isinf(v) for v in [o, h, l, c]):
                continue
            time_str = row.Index.isoformat() if hasattr(row.Index, 'isoformat') else str(row.Index)
            candles.append({
                "time": time_str,
                "open": o,
                "high": h,
                "low": l,
                "close": c,
                "volume": int(getattr(row, 'volume', 0)),
            })

        or_minutes = 45
        if strategy_id:
            try:
                with SessionLocal() as db:
                    cfg = db.query(StrategyConfig).filter(StrategyConfig.id == strategy_id).first()
                    if cfg:
                        or_minutes = cfg.or_minutes
            except Exception:
                pass

        tf_minutes = parse_timeframe_minutes(timeframe)
        or_candle_count = calculate_or_candle_count(or_minutes, tf_minutes)
        or_candles = candles[:or_candle_count] if len(candles) >= or_candle_count else candles
        orb_levels = None
        if or_candles:
            or_high = max(c['high'] for c in or_candles)
            or_low = min(c['low'] for c in or_candles)
            or_open = or_candles[0]['open'] if or_candles else 0
            orb_levels = {
                "or_high": or_high,
                "or_low": or_low,
                "or_open": or_open,
                "or_range": or_high - or_low,
                "or_range_pct": ((or_high - or_low) / or_open * 100) if or_open > 0 else 0,
                "or_minutes": or_minutes,
                "or_candle_count": or_candle_count,
            }

        ema_series = None
        try:
            with SessionLocal() as db:
                strategy_config = db.query(StrategyConfig).filter(
                    StrategyConfig.is_active == True,
                    StrategyConfig.strategy_type == "EMA_CROSS"
                ).first()
            ema_fast_period = strategy_config.ema_fast_period if strategy_config else 9
            ema_slow_period = strategy_config.ema_slow_period if strategy_config else 21
            closes = df['close'].tolist()
            ema_fast_raw = _ema(closes, ema_fast_period, full=True)
            ema_slow_raw = _ema(closes, ema_slow_period, full=True)
            ema_fast = [0.0 if (v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v)))) else v for v in ema_fast_raw]
            ema_slow = [0.0 if (v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v)))) else v for v in ema_slow_raw]
            ema_series = {
                'ema_fast': {'label': f'EMA {ema_fast_period}', 'color': '#10ac84', 'data': ema_fast},
                'ema_slow': {'label': f'EMA {ema_slow_period}', 'color': '#ee5253', 'data': ema_slow},
            }
        except Exception as e:
            console.print(f"[yellow]EMA series computation failed: {e}[/yellow]")

        week52_levels = None
        pivot_levels = None
        try:
            to_date = datetime.now(config.IST).strftime('%Y-%m-%d')
            from_date = (datetime.now(config.IST) - timedelta(days=WEEK52_LOOKBACK_DAYS)).strftime('%Y-%m-%d')
            df_52w = upstox_api.fetch_historical_data_v3(
                symbol=symbol.upper(),
                unit='days',
                interval=1,
                to_date=to_date,
                from_date=from_date,
            )
            if df_52w is not None and not df_52w.empty:
                highs = df_52w['high'].tolist()
                lows = df_52w['low'].tolist()
                window = highs[-252:] if len(highs) >= 252 else highs
                high_52w = max(window) if window else 0
                low_window = lows[-252:] if len(lows) >= 252 else lows
                low_52w = min(low_window) if low_window else 0
                if high_52w > 0:
                    current_price = candles[-1]['close'] if candles else 0
                    week52_levels = {
                        "high_52w": float(high_52w),
                        "low_52w": float(low_52w) if low_52w > 0 else 0,
                        "distance_to_high_pct": ((high_52w - current_price) / high_52w * 100) if high_52w > 0 and current_price > 0 else 0,
                        "distance_from_low_pct": ((current_price - low_52w) / low_52w * 100) if low_52w > 0 and current_price > 0 else 0,
                        "near_high": ((high_52w - current_price) / high_52w * 100) <= 3.0 if high_52w > 0 and current_price > 0 else False,
                    }

                    date_ts = pd.Timestamp(date + " 00:00:00", tz=config.IST)
                    prev_days = df_52w[df_52w.index < date_ts]
                    if not prev_days.empty:
                        last = prev_days.iloc[-1]
                        prev_h, prev_l, prev_c = float(last['high']), float(last['low']), float(last['close'])
                        pivots = _classic_pivot_points(prev_h, prev_l, prev_c, "classic")
                        pivot_levels = {
                            "pp": round(pivots.pp, 2),
                            "r1": round(pivots.r1, 2),
                            "r2": round(pivots.r2, 2),
                            "s1": round(pivots.s1, 2),
                            "s2": round(pivots.s2, 2),
                        }
        except Exception as e:
            console.print(f"[yellow]Could not fetch 52W levels for {symbol}: {e}[/yellow]")

        uid = _get_user_id(user)
        symbol_trades = _get_symbol_trades_from_db(uid, symbol, date)

        # Journal fallback removed — DB is the primary data source

        def _trade_to_dict(t):
            if isinstance(t, dict):
                return {
                    "trade_id": t.get("trade_id", ""),
                    "symbol": t.get("symbol", ""),
                    "side": t.get("side", ""),
                    "quantity": t.get("quantity", 0),
                    "entry_price": t.get("entry_price", 0),
                    "exit_price": t.get("exit_price"),
                    "entry_time": t.get("entry_time", ""),
                    "exit_time": t.get("exit_time", ""),
                    "pnl": t.get("pnl", 0),
                    "pnl_pct": t.get("pnl_pct", 0),
                    "exit_reason": t.get("exit_reason", ""),
                    "costs": t.get("costs", 0),
                    "net_pnl": t.get("net_pnl", 0),
                    "stop_loss": t.get("stop_loss", 0),
                    "take_profit": t.get("take_profit", 0),
                    "peak_price": t.get("peak_price", 0),
                    "low_price": t.get("low_price", 0),
                    "hold_duration_minutes": calc_hold_duration(t.get("entry_time"), t.get("exit_time")),
                    "strategy_id": t.get("strategy_id", 0),
                    "strategy_name": t.get("strategy_name", ""),
                    "reason": t.get("reason", ""),
                    "notes": t.get("notes", ""),
                    "bot_id": t.get("bot_id"),
                    "bot_name": t.get("bot_name"),
                    "strategy_type": t.get("strategy_type", ""),
                }
            return {
                "trade_id": t.trade_id,
                "symbol": t.symbol,
                "side": t.side,
                "quantity": t.quantity,
                "entry_price": t.entry_price,
                "exit_price": t.exit_price,
                "entry_time": t.entry_time,
                "exit_time": t.exit_time,
                "pnl": t.pnl,
                "pnl_pct": t.pnl_pct,
                "exit_reason": t.exit_reason,
                "costs": t.costs,
                "net_pnl": t.net_pnl,
                "stop_loss": t.sl_price,
                "take_profit": t.tp_price,
                "peak_price": getattr(t, 'peak_price', 0),
                "low_price": getattr(t, 'low_price', 0),
                "hold_duration_minutes": calc_hold_duration(t.entry_time, t.exit_time),
                "strategy_id": t.strategy_id,
                "strategy_name": t.strategy_name,
                "reason": getattr(t, 'reason', ''),
                "notes": getattr(t, 'notes', ''),
                "bot_id": getattr(t, 'bot_id', None),
                "bot_name": getattr(t, 'bot_name', None),
                "strategy_type": getattr(t, 'strategy_type', ''),
            }

        trades_data = [_trade_to_dict(t) for t in symbol_trades]
        from api.paper.history import _resolve_trade_bot_ids
        trades_data = _resolve_trade_bot_ids(trades_data)

        # A selected option trade is not on the underlying's trade list, but its
        # entry/exit times belong on the chart. Include it when explicitly asked.
        if trade_id and all(str(d.get("trade_id")) != str(trade_id) for d in trades_data):
            try:
                from db.models import Trade as TradeModel
                _t = None
                with SessionLocal() as _db:
                    if str(trade_id).upper().startswith("TRADE-"):
                        try:
                            _pk = int(str(trade_id).split("-")[-1])
                        except ValueError:
                            _pk = None
                        if _pk is not None:
                            _t = _db.query(TradeModel).filter(
                                TradeModel.id == _pk, TradeModel.user_id == uid
                            ).first()
                    else:
                        _t = _db.query(TradeModel).filter(
                            TradeModel.uuid == str(trade_id), TradeModel.user_id == uid
                        ).first()
                if _t is not None:
                    _row = _t.to_dict() if hasattr(_t, "to_dict") else _trade_to_dict(_t)
                    _row = _resolve_trade_bot_ids([_row])[0]
                    trades_data.append(_row)
            except Exception as e:
                console.print(f"[yellow]trade_id include failed: {e}[/yellow]")

        current_position = None

        if not current_position:
            trader = get_paper_trader()
            pos = _read_open_position(trader, symbol.upper())
            if pos is not None:
                _gross = getattr(pos, 'unrealized_pnl', None)
                _pct = getattr(pos, 'unrealized_pnl_pct', None)
                try:
                    _costs_est = float(trader.calculate_costs(
                        pos.entry_price, pos.quantity, pos.side,
                    )['total'])
                except Exception:
                    _costs_est = _entry_costs_est(pos.entry_price, pos.quantity, pos.side)
                _lot_size = getattr(pos, 'lot_size', None)
                if _lot_size is None:
                    _meta = getattr(pos, 'metadata', None) or {}
                    if isinstance(_meta, dict):
                        _lot_size = _meta.get('lot_size')
                current_position = {
                    "symbol": pos.symbol,
                    "side": pos.side.value if hasattr(pos.side, 'value') else str(pos.side),
                    "quantity": pos.quantity,
                    "entry_price": pos.entry_price,
                    "current_price": pos.current_price,
                    "entry_time": pos.entry_time.isoformat(),
                    "stop_loss": pos.stop_loss,
                    "take_profit": pos.take_profit,
                    **_position_pnl_dict(_gross, _pct, _costs_est, _lot_size, pos.quantity),
                    "margin_used": getattr(pos, 'margin_used', 0) or 0,
                    "order_id": getattr(pos, 'order_id', ''),
                }

        if not current_position:
            try:
                from db.models import Position

                db = SessionLocal()
                try:
                    q = db.query(Position).filter(
                        Position.user_id == user.id,
                        Position.symbol == symbol.upper(),
                    )
                    if strategy_id:
                        q = q.filter(Position.strategy_id == strategy_id)
                    db_pos = q.first()
                    if not db_pos and strategy_id:
                        db_pos = (
                            db.query(Position)
                            .filter(
                                Position.user_id == user.id,
                                Position.symbol == symbol.upper(),
                            )
                            .first()
                        )
                    if db_pos:
                        entry_time = db_pos.entry_time
                        if entry_time and hasattr(entry_time, "isoformat"):
                            entry_time_str = entry_time.isoformat()
                        else:
                            entry_time_str = str(entry_time) if entry_time else ""
                        _db_gross = db_pos.unrealized_pnl if db_pos.unrealized_pnl is not None else 0
                        _db_pct = db_pos.unrealized_pnl_pct if db_pos.unrealized_pnl_pct is not None else 0
                        _db_costs_est = _entry_costs_est(
                            db_pos.entry_price, db_pos.quantity, db_pos.side,
                        ) if db_pos.entry_price and db_pos.quantity else 0.0
                        _db_lot_size = getattr(db_pos, 'lot_size', None)
                        current_position = {
                            "symbol": db_pos.symbol,
                            "side": db_pos.side,
                            "quantity": db_pos.quantity,
                            "entry_price": db_pos.entry_price,
                            "current_price": db_pos.current_price or db_pos.entry_price,
                            "entry_time": entry_time_str,
                            "stop_loss": db_pos.stop_loss or 0,
                            "take_profit": db_pos.take_profit or 0,
                            **_position_pnl_dict(
                                _db_gross, _db_pct, _db_costs_est,
                                _db_lot_size, db_pos.quantity,
                            ),
                        }
                except Exception as e:
                    console.print(f"[red]Position query error: {e}[/red]")
                finally:
                    db.close()
            except Exception as e:
                console.print(f"[red]Position DB error: {e}[/red]")

        return {
            "symbol": symbol.upper(),
            "date": date,
            "actual_date": actual_date if actual_date != date else None,  # Show if different from requested
            "timeframe": timeframe,
            "candles": candles,
            "trades": trades_data,
            "orb_levels": orb_levels,
            "week52_levels": week52_levels,
            "pivot_levels": pivot_levels,
            "ema_series": ema_series,
            "current_position": current_position,
            "cached": cached,
        }

    except HTTPException:
        raise
    except Exception:
        logger.exception("failed to build paper chart for %s on %s", symbol, date)
        raise HTTPException(
            status_code=500,
            detail={
                "code": "chart_data_unavailable",
                "message": "Failed to load chart data. Retry shortly.",
                "symbol": symbol,
                "date": date,
            },
        )


@router.get("/config")
def get_strategy_config_endpoint(
    name: Optional[str] = None,
    strategy_id: Optional[int] = None,
    user: "User" = Depends(get_current_user),
):
    """Get strategy configuration from database."""
    try:
        from trading.config_loader import get_strategy_config, get_strategy_by_id

        if strategy_id:
            config_data = get_strategy_by_id(strategy_id)
            if not config_data:
                raise HTTPException(status_code=404, detail=f"Strategy {strategy_id} not found")
        else:
            config_data = get_strategy_config(name)

        return {
            "status": "success",
            "config": config_data.to_dict(),
        }
    except HTTPException:
        raise
    except Exception:
        logger.exception("failed to load strategy config")
        raise HTTPException(
            status_code=500,
            detail={
                "code": "strategy_config_load_failed",
                "message": "Failed to load config",
            },
        )


@router.put("/config")
def update_strategy_config_endpoint(
    request: StrategyConfigUpdate,
    name: str = "orb_default",
    user: "User" = Depends(get_current_user),
):
    """Update strategy configuration in database."""
    try:
        with SessionLocal() as db:
            config_data = db.query(StrategyConfig).filter(
                StrategyConfig.name == name
            ).first()

            if not config_data:
                config_data = StrategyConfig(name=name, strategy_type="ORB", is_default=(name == "orb_default"))
                db.add(config_data)

            update_data = request.model_dump(exclude_unset=True)
            for key, value in update_data.items():
                if value is not None and hasattr(config_data, key):
                    setattr(config_data, key, value)

            db.commit()
            db.refresh(config_data)

            return {
                "status": "success",
                "message": f"Config '{name}' updated",
                "config": config_data.to_dict(),
            }
    except Exception:
        logger.exception("failed to update strategy config")
        raise HTTPException(
            status_code=500,
            detail={
                "code": "strategy_config_update_failed",
                "message": "Failed to update config",
            },
        )


@router.post("/config/reset")
def reset_strategy_config_endpoint(name: str = "orb_default", user: "User" = Depends(get_current_user)):
    """Reset strategy configuration to defaults."""
    # backtest.__init__ imports .api eagerly, so a module-level import cycles.
    from backtest import costs

    try:
        with SessionLocal() as db:
            config_data = db.query(StrategyConfig).filter(
                StrategyConfig.name == name
            ).first()

            if not config_data:
                raise HTTPException(status_code=404, detail=f"Config '{name}' not found")

            config_data.or_minutes = 45
            config_data.sl_pct = 0.4
            config_data.tp_pct = 1.2
            config_data.min_or_range_pct = 0.5
            config_data.max_or_range_pct = 3.0
            config_data.max_positions = 5
            config_data.max_capital_per_trade_pct = 0.10
            config_data.max_daily_loss_pct = 0.02
            config_data.max_total_exposure_pct = 0.50
            config_data.risk_per_trade_pct = 0.01
            config_data.min_trade_value = 5000
            config_data.max_trade_value = 100000
            config_data.cooldown_minutes = 30
            config_data.max_distance_from_or_pct = 1.5
            config_data.brokerage_pct = costs.BROKERAGE_PCT
            config_data.min_brokerage = costs.MIN_BROKERAGE
            config_data.stt_pct = costs.STT_PCT
            config_data.exchange_pct = costs.EXCHANGE_CHARGES_PCT
            config_data.sebi_pct = costs.SEBI_FEE_PCT
            config_data.stamp_pct = costs.STAMP_DUTY_PCT
            config_data.gst_pct = costs.GST_PCT

            db.commit()
            db.refresh(config_data)

            return {
                "status": "success",
                "message": f"Config '{name}' reset to defaults",
                "config": config_data.to_dict(),
            }
    except HTTPException:
        raise
    except Exception:
        logger.exception("failed to reset strategy config")
        raise HTTPException(
            status_code=500,
            detail={
                "code": "strategy_config_reset_failed",
                "message": "Failed to reset config",
            },
        )


CACHE_52W_DIR = Path(__file__).parent.parent.parent / PAPER_52W_CACHE_DIR
_52W_TTL_MINUTES = PAPER_52W_FILE_TTL_MINUTES

#: Characters a symbol may carry in a cache file name. The route takes one path
#: segment today, but the name is built from the raw symbol: a backslash
#: (Windows), a NUL or a future `{symbol:path}` route would traverse.
_52W_SYMBOL_RE = re.compile(r"^[A-Z0-9&._-]+$")


def _52w_cache_file(symbol: str) -> Path | None:
    """Cache path for one symbol, or None for a name that could escape the dir."""
    name = str(symbol or "").strip().upper()
    if not name or not _52W_SYMBOL_RE.match(name) or set(name) <= {".", "_", "-"}:
        return None
    return CACHE_52W_DIR / f"{name}.json"


def _read_52w_cache(symbol: str) -> dict | None:
    cache_file = _52w_cache_file(symbol)
    if cache_file is None or not cache_file.exists():
        return None
    try:
        import json
        data = json.loads(cache_file.read_text())
        now = datetime.now(config.IST)
        cached_at = datetime.fromisoformat(data.get("cached_at", ""))
        today = now.strftime('%Y-%m-%d')
        if data.get("date") != today:
            return data  # past dates are immutable
        if (now - cached_at).total_seconds() < _52W_TTL_MINUTES * 60:
            return data  # today, within TTL
        return None  # today, TTL expired
    except Exception:
        return None


def _write_52w_cache(symbol: str, high_52w: float, low_52w: float) -> None:
    import json
    now = datetime.now(config.IST)
    data = {
        "symbol": symbol.upper(),
        "high_52w": high_52w,
        "low_52w": low_52w,
        "date": now.strftime('%Y-%m-%d'),
        "cached_at": now.isoformat(),
    }
    CACHE_52W_DIR.mkdir(parents=True, exist_ok=True)
    cache_file = _52w_cache_file(symbol)
    if cache_file is None:
        return
    cache_file.write_text(json.dumps(data))


@router.get("/52w/{symbol}")
def get_52w_levels(symbol: str, user: "User" = Depends(get_current_user)):
    """Get 52-week high/low for a symbol (cached with 5min TTL for today, infinite for past)."""
    if _52w_cache_file(symbol) is None:
        raise HTTPException(
            status_code=422,
            detail={"code": "invalid_symbol", "message": "Symbol must be alphanumeric."},
        )
    cached = _read_52w_cache(symbol)
    if cached is not None:
        return cached

    from market_feed import frame as feed_frame

    try:
        to_date = datetime.now(config.IST).strftime('%Y-%m-%d')
        from_date = (datetime.now(config.IST) - timedelta(days=WEEK52_LOOKBACK_DAYS)).strftime('%Y-%m-%d')
        df = feed_frame(
            symbol,
            "1D",
            from_date=from_date,
            to_date=to_date,
            daily_only=True,
            # The 52W high/low is cached under today's date and used as the
            # current level; never derive it from a completed session behind.
            max_lag_sessions=0,
        )
        if df is not None and not df.empty:
            highs = df['high'].tolist()
            lows = df['low'].tolist()
            window = highs[-252:] if len(highs) >= 252 else highs
            low_window = lows[-252:] if len(lows) >= 252 else lows
            high_52w = round(float(max(window) if window else 0), 2)
            low_52w = round(float(min(low_window) if low_window else 0), 2)
            _write_52w_cache(symbol, high_52w, low_52w)
            return {"symbol": symbol.upper(), "high_52w": high_52w, "low_52w": low_52w}
        _write_52w_cache(symbol, 0, 0)
        return {"symbol": symbol.upper(), "high_52w": 0, "low_52w": 0}
    except HTTPException:
        raise
    except Exception:
        logger.exception("failed to fetch 52W data for %s", symbol)
        raise HTTPException(
            status_code=500,
            detail={
                "code": "week52_unavailable",
                "message": "Failed to fetch 52W data",
            },
        )
