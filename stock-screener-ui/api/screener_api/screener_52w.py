"""
52w high screener using precomputed 52w ranges (from DB/Redis, populated via Upstox or TV bulk).
Symbols + 52w high/low/close come from the ranges (accurate historical).
Volume, change, sector, market_cap, RSI and other live params are enriched via targeted
TradingView scanner query (set_tickers on the exact candidate symbols) so the screener output
has rich columns like the other TV-based screeners.
"""
from datetime import datetime, timedelta
from pathlib import Path

import pandas as pd

import config
from api.tv import get_scanner_data
from api.upstox_token import get_upstox_token
from chart_patterns._ist_date import ist_session_date
from db.database import SessionLocal

from . import screener_52w_swing as swing
from trading.week52.config import (
    LEGACY_NEAR_HIGH_BAND_MULTIPLIER,
    enrich_top_n,
    touch_band_gap_pct,
    touch_lookback_top,
)
from trading.week52.math import calendar_days_between
from trading.week52.ranges import load_all_52w_ranges

from .screener_models import (
    _to_float,
    approach_rank,
    classify_approach,
    exclude_etfs_from_screener,
    gap_pct_to_52w_high,
    has_live_data,
    is_likely_etf,
    is_plausible_52w_gap,
    is_within_52w_touch_gap,
    min_52w_turnover_cr,
    min_52w_volume_m,
    touched_52w_gap_threshold_pct,
)
from .screener_results import _profile_meta, _build_rationale, _summary_items_for
from .screener_scan import (
    _build_stock_data,
    _fetch_90d_daily,
    _passes_profile_filters,
    _enrich_with_touch_history,
    _touch_stats_from_df,
)


#: Gates that cannot run on the cold-start skeleton: both need live volume,
#: which the stored 52W range snapshot does not carry. Reported to the client
#: rather than applied against an assumed zero (which would empty the list).
SKELETON_WARNING = (
    'Live prices, volume and turnover are still loading — showing the stored '
    '52-week closes. Volume filters (min_volume_m, min_turnover_cr) are pending, '
    'so this list can shrink on the next refresh.'
)

#: Bounded per-request 1D candle enrichment through the existing CachedUpstoxClient
#: disk cache; symbols beyond the cap are reported as unverified, never as zeros.
SWING_ENRICH_CAP = 120
SWING_LOOKBACK_CALENDAR_DAYS = 480
STALE_AFTER_CALENDAR_DAYS = 7
_DELAY_LABEL = 'EOD daily bars (delayed; not live quotes)'


def _load_nse_eq_universe() -> set[str] | None:
    """Full NSE_EQ / instrument_type=EQ cash-equity universe, no price cap.

    Uses the canonical instrument master (same source as the 52W range batch),
    falling back to the DB ``Instrument`` table's ``INE%`` ISIN filter. Returns
    None when neither source exists so the stored full-universe range snapshot
    stays usable instead of silently emptying the screener.
    """
    path = Path(__file__).resolve().parents[3] / 'upstox_trader' / 'config_and_utils' / 'nse_instruments.json'
    if path.exists():
        try:
            import json

            with open(path, encoding='utf-8') as fh:
                data = json.load(fh)
            symbols = {
                str(item.get('trading_symbol') or '').strip().upper()
                for item in data
                if item.get('segment') == 'NSE_EQ' and item.get('instrument_type') == 'EQ'
            }
            symbols.discard('')
            if symbols:
                return symbols
        except Exception:
            pass
    try:
        from db.models.instrument import Instrument

        db = SessionLocal()
        try:
            rows = (
                db.query(Instrument.trading_symbol)
                .filter(Instrument.segment == 'NSE_EQ', Instrument.isin.like('INE%'))
                .all()
            )
            symbols = {str(r[0]).strip().upper() for r in rows if r[0]}
            if symbols:
                return symbols
        finally:
            db.close()
    except Exception:
        pass
    return None


def _swing_1d_frame(symbol: str, api=None):
    """One causal 1D Upstox candle frame via the existing CachedUpstoxClient disk cache."""
    try:
        from backtest.utils import CachedUpstoxClient, get_upstox_client_from_db
        from market_feed import frame as feed_frame

        if api is None:
            client, _err = get_upstox_client_from_db(quiet=True)
            if client is None:
                return None
            api = client
        elif not isinstance(api, CachedUpstoxClient):
            api = CachedUpstoxClient(api)
        today = datetime.now(config.IST).date()
        return feed_frame(
            symbol,
            '1D',
            from_date=(today - timedelta(days=SWING_LOOKBACK_CALENDAR_DAYS)).isoformat(),
            to_date=today.isoformat(),
            daily_only=True,
            max_lag_sessions=0,
            api_client=api,
        )
    except Exception:
        return None


def _range_updated_at(ranges: dict | None, symbols: list[str]) -> str | None:
    stamps = []
    for sym in symbols:
        info = ranges.get(sym) if ranges else None
        ts = info.get('updated_at') if isinstance(info, dict) else None
        if isinstance(ts, str) and ts:
            stamps.append(ts)
        elif hasattr(ts, 'isoformat'):
            stamps.append(ts.isoformat())
    return max(stamps) if stamps else None


def _honesty_meta(ranges: dict | None, symbols: list[str], as_of: str | None,
                  enriched: int, stale_reason: str | None = None) -> dict:
    range_updated_at = _range_updated_at(ranges, symbols)
    stale = as_of is None or stale_reason is not None
    if not stale:
        try:
            lag = (datetime.now(config.IST).date() - datetime.strptime(as_of, '%Y-%m-%d').date()).days
            stale = lag > STALE_AFTER_CALENDAR_DAYS
        except (TypeError, ValueError):
            stale = True
    return {
        'source': 'upstox',
        'feed': 'stock_level_book:1D',
        'as_of': as_of,
        'range_updated_at': range_updated_at,
        'delay_label': _DELAY_LABEL,
        'latency_seconds': None,
        'delayed': True,
        'quotes_live': False,
        'update_mode': 'delayed',
        'available': bool(ranges) and not (stale_reason and enriched == 0),
        'stale': stale,
        'stale_reason': stale_reason,
    }


def _swing_candidate_order(rows: list[dict], screener: str, cap: int) -> list[str]:
    """Closest-to-extreme rows first so bounded enrichment covers the strongest setups."""
    key = 'to_52w_high' if screener == '52w_high' else 'from_52w_low_pct'
    ordered = sorted(
        rows,
        key=lambda r: _to_float(r.get(key), 999.0),
    )
    return [str(r['symbol']) for r in ordered[:cap] if r.get('symbol')][:cap]


def _attach_swing_data(data: dict, screener: str, ranges: dict | None,
                       api=None, frame_loader=None) -> None:
    """Attach causal indicators, gates, section labels and honesty fields in place."""
    is_high = screener == '52w_high'
    section = swing.HIGH_SECTION if is_high else swing.LOW_SECTION
    trade_expression = swing.HIGH_TRADE_EXPRESSION if is_high else swing.LOW_TRADE_EXPRESSION
    evaluator = swing.evaluate_high_gate if is_high else swing.evaluate_low_gate
    thresholds = {
        'dist_high_pct_max': swing.HIGH_DIST_HIGH_PCT_MAX,
        'dist_low_pct_min': swing.HIGH_DIST_LOW_PCT_MIN,
        'vol_ratio20_min': swing.HIGH_VOL_RATIO20_MIN,
        'gap_pct_min': swing.HIGH_GAP_PCT_MIN,
        'low_dist_low_pct_max': swing.LOW_DIST_LOW_PCT_MAX,
        'low_rsi14_max': swing.LOW_RSI14_MAX,
        'low_vol_ratio20_min': swing.LOW_VOL_RATIO20_MIN,
        'turnover20_min_inr': swing.MIN_TURNOVER20_INR,
    } if is_high else {
        'dist_low_pct_max': swing.LOW_DIST_LOW_PCT_MAX,
        'rsi14_max': swing.LOW_RSI14_MAX,
        'vol_ratio20_min': swing.LOW_VOL_RATIO20_MIN,
        'mom5_min': 0.0,
        'turnover20_min_inr': swing.MIN_TURNOVER20_INR,
    }
    rule = swing.HIGH_RULE if is_high else swing.LOW_RULE
    universe = _load_nse_eq_universe()
    rows = data.get('approaching', []) + data.get('touched', [])
    universe_excluded = (
        [str(r['symbol']) for r in rows if r.get('symbol') and r['symbol'] not in universe]
        if universe is not None else []
    )
    in_universe = [r for r in rows if universe is None or r.get('symbol') in universe]
    loader = frame_loader or _swing_1d_frame
    symbols = _swing_candidate_order(in_universe, screener, SWING_ENRICH_CAP)
    frames: dict[str, object] = {}
    for sym in symbols:
        try:
            df = loader(sym, api)
        except Exception:
            df = None
        if df is not None and not getattr(df, 'empty', True):
            frames[sym] = df

    session_dates = [
        d for df in frames.values()
        if isinstance(getattr(df, 'index', None), pd.DatetimeIndex)
        and (d := ist_session_date(df.index[-1])) is not None
    ]
    as_of = max(session_dates) if session_dates else None
    stale_reason = None
    if not frames:
        stale_reason = 'Causal 1D candle enrichment unavailable; indicators are null, not zero.'
    elif as_of is None:
        stale_reason = 'Session date could not be derived from 1D bar timestamps.'
    honesty = _honesty_meta(ranges, [str(r.get('symbol') or '') for r in rows], as_of,
                            len(frames), stale_reason)
    data.update(honesty)
    data['section'] = section
    data['trade_expression'] = trade_expression
    data['instrument'] = 'CASH_EQ_LONG' if is_high else 'OPTIONS_ONLY'
    data['cash_long_signal'] = is_high
    data['signal_side'] = 'LONG_CASH_EQ' if is_high else 'LONG_ATM_CE'
    data['allowed_instruments'] = ['NSE_EQ_EQ_CASH'] if is_high else ['ATM_CE']
    if not is_high:
        data['forbidden_instruments'] = ['CASH_EQ_LONG', 'SHORT_STOCK', 'LONG_PE_CONTINUATION']
    data['expectancy_evidence'] = (
        swing.high_expectancy_evidence() if is_high else swing.low_expectancy_evidence()
    )
    data['swing_enriched_count'] = len(frames)
    data['swing_enrich_cap'] = SWING_ENRICH_CAP
    data['liquidity_excluded_count'] = 0
    data['universe'] = {
        'segment': 'NSE_EQ',
        'instrument_type': 'EQ',
        'price_cap': None,
        'filter_available': universe is not None,
        'universe_size': len(universe) if universe is not None else None,
        'universe_excluded_count': len(universe_excluded),
        'universe_excluded_symbols': universe_excluded[:50],
    }

    qualified = []
    gates = []
    for row in rows:
        sym = str(row.get('symbol') or '')
        df = frames.get(sym)
        if df is not None:
            indicators = swing.compute_swing_indicators(df, as_of=as_of)
            gate = evaluator(indicators, swing.compute_swing_signals(df, as_of=as_of))
            row['price_as_of'] = as_of
        else:
            indicators = {key: None for key in swing.INDICATOR_KEYS}
            gate = {
                'passed': False,
                'rule': rule,
                'thresholds': dict(thresholds),
                'reasons': ['causal_1d_frame_unavailable'],
                'signals': {'new_high': None, 'close_up': None, 'rsi_rising': None,
                            'adx_display_only': True},
            }
            if not is_high:
                gate['rejected_alternative'] = 'LONG_PE_BREAKDOWN_CONTINUATION'
                gate['instrument'] = 'OPTIONS_ONLY_LONG_ATM_CE'
        turnover = indicators.get('turnover20')
        tradable = turnover is not None and turnover >= swing.MIN_TURNOVER20_INR
        if not tradable:
            data['liquidity_excluded_count'] += 1
            gate['passed'] = False
            if turnover is not None:
                gate['reasons'].append(
                    f'turnover20_inr={turnover:.2f} fails >= {swing.MIN_TURNOVER20_INR:g}'
                )
        row['indicators'] = indicators
        row['swing_gate'] = gate
        row['section'] = section
        row['trade_expression'] = trade_expression
        row['tradable'] = tradable
        gates.append(gate)
        if gate['passed'] and tradable:
            qualified.append(row)

    qualified.sort(
        key=lambda r: (_to_float(r.get('to_52w_high'), 999.0) if is_high
                       else _to_float(r.get('from_52w_low_pct'), 999.0))
    )
    data['qualified'] = qualified
    data['swing_gate'] = {
        'passed': bool(qualified),
        'rule': rule,
        'thresholds': dict(thresholds),
        'reasons': [
            f'{len(qualified)} qualified out of {len(rows)} candidates '
            f'({len(frames)} causal 1D frames enriched, '
            f"{data['liquidity_excluded_count']} below turnover20 floor)"
        ],
    }


def _pending_skeleton_filters(profile_filters) -> list[str]:
    """Volume gates whose threshold is active but unverifiable before enrichment."""
    pf = profile_filters or {}
    pending = []
    if _to_float(pf.get('min_volume_m'), min_52w_volume_m()) > 0:
        pending.append('min_volume_m')
    if _to_float(pf.get('min_turnover_cr'), min_52w_turnover_cr()) > 0:
        pending.append('min_turnover_cr')
    return pending


def _last_bar_date(df) -> str | None:
    """ISO IST session date of the newest daily bar, used as the price as-of.

    Daily bars stamp 18:30 UTC of the prior day, so the raw UTC date names
    the wrong session; convert through the canonical IST session date.
    """
    try:
        if getattr(df.index.dtype, 'kind', '') in 'iuf':
            return None
        from chart_patterns._ist_date import ist_date

        session = ist_date(df.index[-1])
        return session.isoformat() if session is not None else None
    except Exception:
        return None


def _price_is_today(stock: dict) -> bool:
    """True only when the displayed price is a live tick from today's session.

    ``price_as_of`` alone is not proof: on the cold path it is the snapshot's
    verification time, and the close inside it can be an older session's bar.
    Daily-bar prices get their recency from bar statistics, not from this flag.
    """
    return bool(stock.get('ltp_fresh'))


def _coerce_days_ago(value) -> int | None:
    """Stored calendar days_ago as a non-negative int, or None when unusable."""
    if value is None or isinstance(value, bool):
        return None
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return None


def _days_ago_is_zero(value) -> bool:
    """True only for a genuine stored 0 (today), never for None/bool/junk."""
    if value is None or isinstance(value, bool):
        return False
    try:
        return float(value) == 0.0
    except (TypeError, ValueError):
        return False


def _sort_touched(touched: list[dict]) -> None:
    """Most recent touch first, then smallest gap; unknown days sink to the end."""
    touched.sort(
        key=lambda s: (
            s.get('days_ago') is None,
            _to_float(s.get('days_ago'), 0),
            _to_float(s.get('to_52w_high'), 999),
        )
    )


def _sync_stock_metrics(stock: dict, touched_gap_pct: float) -> None:
    """Recompute gap% and touched flag from high_52w vs LTP (upstox_price).

    Touched = within the touch gap at close OR Days Ago == 0 (touched today,
    even when the close faded >gap% below an intraday touch).
    """
    gap = gap_pct_to_52w_high(
        _to_float(stock.get('high_52w'), 0),
        _to_float(stock.get('upstox_price'), 0),
    )
    if gap is None:
        if _days_ago_is_zero(stock.get('days_ago')):
            stock['touched_52w'] = True
        return
    stock['to_52w_high'] = gap
    stock['touched_52w'] = (
        is_within_52w_touch_gap(gap, touched_gap_pct)
        or _days_ago_is_zero(stock.get('days_ago'))
    )
    # "Today" may only be claimed from a price we know is from today's session;
    # a stored close from an older session must not be relabelled as 0 days ago.
    if stock['touched_52w'] and stock.get('days_ago') is None and _price_is_today(stock):
        stock['days_ago'] = 0


def _resplit_52w_buckets(data: dict, touched_gap_pct: float) -> None:
    """Re-bucket after LTP/touch-history updates using shared gap rules.

    Days Ago == 0 always lands in touched, even when the refreshed close
    sits more than the touch gap below the high.
    """
    all_stocks = data.get('approaching', []) + data.get('touched', [])
    approaching = []
    touched = []
    for stock in all_stocks:
        _sync_stock_metrics(stock, touched_gap_pct)
        if _days_ago_is_zero(stock.get('days_ago')):
            stock['touched_52w'] = True
        if stock.get('touched_52w'):
            touched.append(stock)
        else:
            approaching.append(stock)
    data['approaching'] = approaching
    data['touched'] = touched


def _create_upstox_api(provider: str):
    """Return (api, use_api) with the single analytics token attached to the client."""
    if provider != 'upstox':
        return None, False
    try:
        from upstox_trader.config_and_utils.free_indian_apis import TradingAPIFactory
        api = TradingAPIFactory.create_from_config(provider, quiet=True)
        return api, True
    except (ValueError, ImportError):
        pass
    try:
        from upstox_trader.config_and_utils.upstox_api import UpstoxAPI

        api_key = getattr(config, 'UPSTOX_API_KEY', None)
        api_secret = getattr(config, 'UPSTOX_API_SECRET', None)
        # Token-only deployments may leave key/secret empty.
        token = get_upstox_token()
        api = UpstoxAPI(api_key=api_key or "", api_secret=api_secret or "", quiet=True)
        api.auth_handler.access_token = token
        return api, True
    except Exception:
        pass
    return None, False


def _enrich_top_with_ltp(stocks: list[dict], api, top_n: int, touched_gap_pct: float) -> None:
    """Refresh LTP for top-N stocks by score (intraday 1m close)."""
    if not api or not stocks:
        return
    ranked = sorted(stocks, key=lambda s: _to_float(s.get('score'), 0), reverse=True)[:top_n]
    for stock in ranked:
        symbol = stock.get('symbol')
        if not symbol:
            continue
        high_52w = _to_float(stock.get('high_52w'), 0)
        if high_52w <= 0:
            continue
        try:
            from market_feed import frame as feed_frame

            today = datetime.now(config.IST).strftime("%Y-%m-%d")
            df = feed_frame(
                symbol,
                "1m",
                from_date=today,
                to_date=today,
                api_client=api,
            )
            if df is None or df.empty:
                continue
            ltp = float(df['close'].iloc[-1])
            recent_high = float(df['high'].max())
            tv_price = _to_float(stock.get('tv_price'), ltp)
            broker_diff = round(((ltp - tv_price) / tv_price) * 100, 2) if tv_price > 0 else 0.0
            stock['upstox_price'] = round(ltp, 2)
            stock['broker_diff'] = broker_diff
            stock['ltp_fresh'] = True
            # A live tick supersedes the stored-close as-of stamp.
            stock.pop('price_as_of', None)
            near_high = (high_52w - recent_high) / high_52w < touched_gap_pct / 100
            if recent_high >= high_52w or near_high:
                stock['touched_52w'] = True
            _sync_stock_metrics(stock, touched_gap_pct)
        except Exception:
            continue


def _fill_days_ago_from_upstox(stocks: list[dict], api, use_api: bool, touched_gap_pct: float) -> None:
    """Days since price last reached ~98% of Upstox 52W high (90d daily bars).

    Single 90d-daily fetch per symbol also refreshes the price from the latest
    daily close (range-DB closes can be sessions old), recomputes gap/touched,
    and stamps bar-verified days_since_touch + approach_type (fresh/retest).
    Rows with a live intraday LTP (ltp_fresh) keep it.
    """
    if not use_api or not api:
        return
    for stock in stocks:
        if stock.get('days_ago') is not None and stock.get('approach_type') is not None:
            continue
        symbol = stock.get('symbol')
        if not symbol:
            continue
        high_52w = _to_float(stock.get('high_52w'), 0)
        if high_52w <= 0:
            continue
        try:
            df = _fetch_90d_daily(api, symbol)
            if df is None:
                continue
            if not stock.get('ltp_fresh'):
                last_close = float(df['close'].iloc[-1])
                if last_close > 0:
                    stock['upstox_price'] = round(last_close, 2)
                    # Price came from a daily bar, not a live tick. Stamp the bar
                    # date so the price's as-of is never implied to be now.
                    stock['price_as_of'] = _last_bar_date(df)
                    _sync_stock_metrics(stock, touched_gap_pct)
            ltp = _to_float(stock.get('upstox_price'), 0)
            today_high = ltp if high_52w > 0 and ltp >= high_52w * LEGACY_NEAR_HIGH_BAND_MULTIPLIER else None
            if _to_float(stock.get('to_52w_high'), 100) < touched_gap_pct:
                today_high = today_high or ltp or high_52w
            near, touch = _touch_stats_from_df(df, high_52w, today_high)
            if stock.get('days_ago') is None:
                stock['days_ago'] = near
            stock['days_since_touch'] = touch
            # Days Ago == 0 is touched-by-recency: align the bucket flag and
            # the classification with _sync_stock_metrics/_resplit_52w_buckets
            # so a today-touch that faded >touch-gap below the high
            # classifies 'touched', not 'retest'.
            if _days_ago_is_zero(stock.get('days_ago')):
                stock['touched_52w'] = True
            stock['approach_type'] = classify_approach(bool(stock.get('touched_52w')), touch)
            stock['approach_rank'] = approach_rank(stock['approach_type'])
        except Exception:
            continue


def _load_range_price_as_of_from_db(symbols: list[str]) -> dict[str, str]:
    """DB fallback for range-row timestamps, scoped to the given symbols only."""
    wanted = [s for s in dict.fromkeys(symbols) if s]
    if not wanted:
        return {}
    out: dict[str, str] = {}
    try:
        from db.models.level_book import StockLevelBook

        db = SessionLocal()
        try:
            rows = (
                db.query(
                    StockLevelBook.symbol,
                    StockLevelBook.computed_at,
                    StockLevelBook.updated_at,
                )
                .filter(
                    StockLevelBook.symbol.in_(wanted),
                    StockLevelBook.timeframe == "1D",
                )
                .all()
            )
            for sym, computed_at, ts in rows:
                stamp = computed_at or ts
                if stamp is not None:
                    out[sym] = stamp.isoformat()
        finally:
            db.close()
    except Exception:
        pass
    return out


def _load_range_price_as_of(symbols: list[str], ranges: dict | None = None) -> dict[str, str]:
    """Verification timestamp of each stored range row, for the price's as-of.

    The bulk payload now carries ``updated_at``, so the common case is a dict
    lookup with no DB round-trip. Caches written before that field existed fall
    back to a primary-key-scoped query for just the missing symbols (never a
    full LevelBook 52W scan per screener call). Output stays
    ``{symbol: iso_timestamp}``.
    """
    wanted = set(symbols)
    if not wanted:
        return {}
    out: dict[str, str] = {}
    missing = set(wanted)

    for sym in wanted:
        info = ranges.get(sym) if ranges else None
        if not isinstance(info, dict):
            continue
        ts = info.get("updated_at")
        if isinstance(ts, str) and ts:
            out[sym] = ts
            missing.discard(sym)
        elif hasattr(ts, "isoformat"):
            out[sym] = ts.isoformat()
            missing.discard(sym)

    if not missing:
        return out

    out.update(_load_range_price_as_of_from_db(list(missing)))
    return out


def _build_52w_candidates(ranges: dict, touched_gap_pct: float, max_gap: float, screener: str, api=None,
                          price_as_of: dict | None = None, skeleton: bool = False) -> list[dict]:
    """Shape stored 52W range rows into candidate rows.

    ``api`` is optional and only used to drop unmappable symbols. Passing None
    keeps this path free of broker/Upstox work (used by the cold-start skeleton).

    ``price_as_of`` maps symbol -> stored-range verification time; it is reported
    as the price's as-of, never used to claim a touch recency it cannot prove.
    When omitted (None), the timestamp is resolved from the range entry itself
    and, for legacy entries missing it, via one batched DB lookup scoped to the
    surviving candidates only (not the whole ranges map).

    ``skeleton`` nulls the live-only metrics instead of emitting 0.0: the snapshot
    carries no tape, and a real 0.0 renders as a genuine zero volume / 0.00% day.
    """
    explicit_as_of = price_as_of is not None
    price_as_of = price_as_of or {}
    candidates = []
    for symbol, info in ranges.items():
        high = _to_float(info.get('high'), 0)
        low = _to_float(info.get('low'), 0)
        close = _to_float(info.get('close'), 0)
        if high <= 0 or close <= 0:
            continue
        # No price cap: high-priced names (e.g. BOSCHLTD) can legitimately
        # make new 52W highs. ETF exclusion stays env-gated for other
        # screeners using this builder, but never hides 52w_high/52w_low —
        # those buckets are exactly where qualifying ETFs belong.
        screener_id = str(screener or '').replace('builtin:', '')
        if (
            screener_id not in ('52w_high', '52w_low')
            and exclude_etfs_from_screener()
            and is_likely_etf(symbol)
        ):
            continue
        if api is not None and not api.get_instrument_key(symbol):
            # Unmappable symbols can never get live prices or bar verification.
            continue

        to_52w_high = gap_pct_to_52w_high(high, close)
        if to_52w_high is None:
            continue
        if not is_plausible_52w_gap(to_52w_high):
            # Stored high is stale (price far above it) — skip rather than
            # emit an impossible gap (e.g. −10%/−20%).
            continue
        # Only a stored days_ago (or a real touch-history row, added later) may
        # speak for recency. The snapshot timestamp proves when the row was
        # verified, not which session its close came from, so it cannot claim 0.
        days_ago = _coerce_days_ago(info.get('days_ago'))
        # Touched-by-recency: a stored Days Ago of 0 means the high was
        # touched today, even when the close faded >touch-gap below it.
        touched_52w = (
            is_within_52w_touch_gap(to_52w_high, touched_gap_pct)
            or days_ago == 0
        )
        if explicit_as_of:
            as_of = price_as_of.get(symbol)
        else:
            ts = info.get("updated_at") if isinstance(info, dict) else None
            if isinstance(ts, str) and ts:
                as_of = ts
            elif hasattr(ts, "isoformat"):
                as_of = ts.isoformat()
            else:
                as_of = None

        if to_52w_high > max_gap and not touched_52w:
            continue

        volume_m = 0.0
        turnover_cr = 0.0
        proximity_score = max(0.0, min(99.0, 100.0 - to_52w_high))
        score = min(99, int(proximity_score + volume_m * 2))

        stock_data = _build_stock_data(
            symbol,
            close,
            close,
            high,
            to_52w_high,
            0.0,
            0.0,
            '-',
            touched_52w,
            days_ago,
            0.0,
            0.0,
            0.0,
            50.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            volume_m,
            turnover_cr,
            '',
            False,
            'neutral',
            score,
            0.0,
        )
        # The snapshot carries no tape. These are placeholders in _build_stock_data
        # and a real 0.0 renders as a genuine zero volume / 0.00% day change, so
        # null them out: the UI dashes nulls and sorts them last.
        if skeleton:
            for key in ('volume_m', 'turnover_cr', 'rsi', 'adx', 'day_change'):
                stock_data[key] = None
        stock_data['low_52w'] = round(low, 2)
        stock_data['source'] = 'upstox'
        # Rationale is attached only to rows that survive the profile gate.
        # Keep the candidate-stage gap so the string matches the original
        # computation even after a live LTP refresh rewrites to_52w_high; the
        # placeholder holds the field's position in the payload.
        stock_data['rationale'] = None
        stock_data['_rationale_gap52'] = stock_data['to_52w_high']
        # The displayed price is a stored close, never a live tick: say so, and
        # say when it was captured, so the UI can label it instead of implying LTP.
        stock_data['ltp_fresh'] = False
        if as_of:
            stock_data['price_as_of'] = as_of

        candidates.append(stock_data)

    # Legacy fallback: only when no explicit map was supplied and some surviving
    # candidates still lack a timestamp. Scoped to candidates, not all ranges.
    if not explicit_as_of:
        missing = [c['symbol'] for c in candidates if 'price_as_of' not in c]
        if missing:
            fetched = _load_range_price_as_of_from_db(missing)
            if fetched:
                for c in candidates:
                    if 'price_as_of' not in c and c['symbol'] in fetched:
                        c['price_as_of'] = fetched[c['symbol']]
    return candidates


def _attach_rationales(screener: str, rows: list[dict]) -> None:
    """Build rationale only for rows actually returned, with their original gap."""
    for stock in rows:
        gap52 = stock.pop('_rationale_gap52', None)
        if gap52 is None:
            continue
        seed = dict(stock)
        seed['to_52w_high'] = gap52
        stock['rationale'] = _build_rationale(screener, seed)


def build_52w_skeleton_data(profile_filters=None, provider='upstox', mode='historical'):
    """Cheap cold-start payload built only from the stored 52W range snapshot.

    No Upstox/TV calls: live LTP, day_change and volume are null until the full
    compute (scheduled in the background by the endpoint) fills the cache. Volume
    gates are therefore reported as ``pending_filters`` instead of being applied
    against an assumed zero, which would silently shrink the list.
    Returns None when there is no usable snapshot, so the caller can fall back to
    a bounded wait instead of serving an empty screener.
    """
    screener = '52w_high'
    touched_gap_pct = touched_52w_gap_threshold_pct()
    ranges = load_all_52w_ranges()
    if not ranges:
        return None
    max_gap = _to_float(
        profile_filters.get('max_52w_gap') if profile_filters else None,
        10,
    )
    candidates = _build_52w_candidates(
        ranges, touched_gap_pct, max_gap, screener, api=None,
        skeleton=True,
    )
    if not candidates:
        return None

    data = {'approaching': [], 'touched': []}
    for sd in candidates:
        data['touched' if sd.get('touched_52w') else 'approaching'].append(sd)
    # Touched history is DB-only (two indexed queries), so the skeleton gets the
    # same last_touched/days_ago memory as the full path at no network cost.
    _enrich_with_touch_history(data, screener)

    approaching = data['approaching']
    touched = data['touched']
    approaching.sort(key=lambda s: _to_float(s.get('to_52w_high'), 999))
    _sort_touched(touched)
    _attach_rationales(screener, approaching + touched)

    data = {
        'approaching': approaching,
        'touched': touched,
        'qualified': [],
        'last_updated': datetime.now(config.IST).isoformat(),
        'provider': provider,
        'mode': mode,
        'screener': screener,
        'profile_meta': _profile_meta(screener),
        'summary': _summary_items_for(screener, approaching, touched),
        'warning': SKELETON_WARNING,
        'pending_filters': _pending_skeleton_filters(profile_filters),
        'touched_gap_pct': touched_gap_pct,
    }
    data.update(_honesty_meta(ranges, [r['symbol'] for r in approaching + touched], None, 0,
                              'Cold-start skeleton: causal 1D indicators not yet computed.'))
    data.update({
        'section': swing.HIGH_SECTION,
        'trade_expression': swing.HIGH_TRADE_EXPRESSION,
        'instrument': 'CASH_EQ_LONG',
        'cash_long_signal': True,
        'signal_side': 'LONG_CASH_EQ',
        'allowed_instruments': ['NSE_EQ_EQ_CASH'],
        'expectancy_evidence': swing.high_expectancy_evidence(),
        'swing_enriched_count': 0,
        'swing_enrich_cap': SWING_ENRICH_CAP,
        'liquidity_excluded_count': 0,
    })
    _attach_swing_data(data, screener, ranges, frame_loader=lambda *_a, **_kw: None)
    return data


def fetch_52w_high_data(provider='upstox', mode='historical', profile_filters=None):
    screener = '52w_high'
    warning = None
    touched_gap_pct = touched_52w_gap_threshold_pct()
    profile_meta = _profile_meta(screener)

    ranges = load_all_52w_ranges()
    if not ranges:
        reason = 'No 52-week range data. Run scripts/compute_52w_ranges_upstox.py --redis.'
        data = {
            'approaching': [],
            'touched': [],
            'qualified': [],
            'last_updated': datetime.now(config.IST).isoformat(),
            'provider': provider,
            'mode': mode,
            'screener': screener,
            'profile_meta': profile_meta,
            'summary': [],
            'warning': reason,
        }
        data.update(_honesty_meta(ranges, [], None, 0, reason))
        data.update({
            'section': swing.HIGH_SECTION,
            'trade_expression': swing.HIGH_TRADE_EXPRESSION,
            'instrument': 'CASH_EQ_LONG',
            'cash_long_signal': True,
            'signal_side': 'LONG_CASH_EQ',
            'allowed_instruments': ['NSE_EQ_EQ_CASH'],
            'expectancy_evidence': swing.high_expectancy_evidence(),
            'swing_enriched_count': 0,
            'swing_enrich_cap': SWING_ENRICH_CAP,
            'liquidity_excluded_count': 0,
        })
        return data

    max_gap = _to_float(
        profile_filters.get('max_52w_gap') if profile_filters else None,
        10,
    )

    api, use_api = _create_upstox_api(provider)

    candidates = _build_52w_candidates(
        ranges, touched_gap_pct, max_gap, screener, api,
    )

    # Enrich candidates with real TV data (volume etc) BEFORE the vol filter,
    # so that min_volume_m etc in 52w profile work with actual volume from TV.
    _enrich_with_tv_scanner_data(candidates)

    # re-apply passes now that volume_m etc are real (for 52w_high this mainly checks vol/turnover if min set >0)
    filtered_candidates = []
    for sd in candidates:
        if _passes_profile_filters(screener, sd, profile_filters):
            filtered_candidates.append(sd)
    candidates = filtered_candidates

    approaching = []
    touched = []
    for stock_data in candidates:
        _sync_stock_metrics(stock_data, touched_gap_pct)
        if stock_data.get('touched_52w'):
            touched.append(stock_data)
        else:
            approaching.append(stock_data)

    if not use_api:
        warning = (
            "Upstox credentials not configured. Set UPSTOX_API_KEY/UPSTOX_API_SECRET "
            "and UPSTOX_ANALYTICS_TOKEN in the environment for live LTP and Days Ago (from daily bars). "
            "Days Ago uses batch OHLC when stored, else touch history in DB."
        )
    else:
        try:
            has_upstox = getattr(api, '_IS_BROKER_BACKED', False)
        except ImportError:
            has_upstox = False
        if has_upstox:
            top_n = enrich_top_n()
            all_rows = approaching + touched
            _enrich_top_with_ltp(all_rows, api, top_n, touched_gap_pct)

    data = {
        'approaching': approaching,
        'touched': touched,
        'last_updated': datetime.now(config.IST).isoformat(),
        'provider': provider,
        'mode': mode,
        'screener': screener,
        'profile_meta': profile_meta,
        'summary': [],
        'warning': warning,
        'touched_gap_pct': touched_gap_pct,
    }
    _enrich_with_touch_history(data, screener)

    # Drop rows whose LTP refresh left them far above the stored high
    # (stale range) instead of emitting an impossible −10%/−20% gap.
    data['approaching'] = [
        s for s in data['approaching']
        if is_plausible_52w_gap(_to_float(s.get('to_52w_high'), None))
    ]
    data['touched'] = [
        s for s in data['touched']
        if is_plausible_52w_gap(_to_float(s.get('to_52w_high'), None))
    ]

    _fill_days_ago_from_upstox(data['touched'], api, use_api, touched_gap_pct)
    if use_api:
        band = touch_band_gap_pct()
        top_n = touch_lookback_top()
        near = sorted(
            (s for s in data['approaching'] if _to_float(s.get('to_52w_high'), 100) <= band),
            key=lambda s: _to_float(s.get('to_52w_high'), 100),
        )
        _fill_days_ago_from_upstox(near[:top_n], api, use_api, touched_gap_pct)

    # Prices may have refreshed from daily closes above: re-bucket on live gaps.
    _resplit_52w_buckets(data, touched_gap_pct)

    # Thin-data rows (TV enrichment missed: RSI/ADX/volume all zero) sink below
    # instrumented ones so unverifiable rows never outrank real setups.
    for s in data['approaching'] + data['touched']:
        s['has_live_data'] = has_live_data(s)
    data['approaching'].sort(
        key=lambda s: (not s.get('has_live_data', True), _to_float(s.get('to_52w_high'), 999))
    )
    _sort_touched(data['touched'])

    _attach_rationales(screener, data['approaching'] + data['touched'])
    data['summary'] = _summary_items_for(screener, data['approaching'], data['touched'])
    _attach_swing_data(data, screener, ranges, api=api)
    return data


def _range_metric(info: dict, key: str, digits: int = 2):
    """Optional numeric carried on a range entry, else None (skeleton style)."""
    raw = info.get(key) if isinstance(info, dict) else None
    if raw is None or isinstance(raw, bool):
        return None
    num = _to_float(raw, None)
    return round(num, digits) if num is not None else None


def _load_low_days_ago(symbols: list[str]) -> dict[str, int]:
    """DB fallback for 52W-low recency: {symbol: calendar days ago}.

    ``load_all_52w_ranges``/``sanitize_entry`` carry only the high-side
    ``days_ago``, so low recency comes from ``StockLevelBook``
    ``low_days_ago_52w`` (1D rows), falling back to deriving it from
    ``low_last_touch_52w``. Read-only, one scoped query; {} on any failure.
    """
    wanted = [s for s in dict.fromkeys(symbols) if s]
    if not wanted:
        return {}
    try:
        from db.models.level_book import StockLevelBook

        db = SessionLocal()
        try:
            rows = (
                db.query(
                    StockLevelBook.symbol,
                    StockLevelBook.low_days_ago_52w,
                    StockLevelBook.low_last_touch_52w,
                )
                .filter(
                    StockLevelBook.symbol.in_(wanted),
                    StockLevelBook.timeframe == "1D",
                )
                .all()
            )
        finally:
            db.close()
    except Exception:
        return {}

    today = datetime.now(config.IST).date().isoformat()
    out: dict[str, int] = {}
    for symbol, low_days, low_last_touch in rows:
        days = _coerce_days_ago(low_days)
        if days is None and low_last_touch:
            days = calendar_days_between(str(low_last_touch)[:10], today)
        if days is not None:
            out[symbol] = days
    return out


def _enrich_with_low_touch_history(rows: list[dict], touched_gap_pct: float = 1.0) -> None:
    """Fill missing low days_ago from DB and promote Days Ago == 0 to touched.

    Low analogue of ``_enrich_with_touch_history`` for the high side: after
    this pass, ``touched_52w`` is from-low < touch gap OR days_ago == 0.
    """
    missing = [
        row['symbol'] for row in rows
        if row.get('symbol') and row.get('days_ago') is None
    ]
    if missing:
        db_days = _load_low_days_ago(missing)
        for row in rows:
            if row.get('days_ago') is None and row.get('symbol') in db_days:
                row['days_ago'] = db_days[row['symbol']]
    for row in rows:
        if (
            _days_ago_is_zero(row.get('days_ago'))
            or _to_float(row.get('from_52w_low_pct'), 999) < touched_gap_pct
        ):
            row['touched_52w'] = True


def fetch_52w_low_data(provider='upstox', mode='historical', profile_filters=None):
    """Cheap 52W-low screener from the stored range snapshot (no TV/LTP).

    Mirrors ``fetch_52w_high_data``'s response shape with low-side fields:
    approaching sorted by from-low % asc, touched (from-low < 1% at close OR
    low Days Ago == 0) by days_ago asc then from-low asc. No price cap and
    no ETF exclusion. Volume gates apply only when the snapshot actually
    carries the metric; nulls are kept rather than treated as a real zero
    (the skeleton rule), so defaults of 0 hide nothing.
    """
    screener = '52w_low'
    touched_gap_pct = 1.0
    profile_meta = _profile_meta(screener)
    pf = profile_filters or {}
    max_low_gap = _to_float(pf.get('max_52w_low_gap'), 10)
    min_volume = _to_float(pf.get('min_volume_m'), 0)
    min_turnover = _to_float(pf.get('min_turnover_cr'), 0)

    ranges = load_all_52w_ranges()
    if not ranges:
        reason = 'No 52-week range data. Run scripts/compute_52w_ranges_upstox.py --redis.'
        data = {
            'approaching': [],
            'touched': [],
            'qualified': [],
            'last_updated': datetime.now(config.IST).isoformat(),
            'provider': provider,
            'mode': mode,
            'screener': screener,
            'profile_meta': profile_meta,
            'summary': [],
            'warning': reason,
            'touched_gap_pct': touched_gap_pct,
        }
        data.update(_honesty_meta(ranges, [], None, 0, reason))
        data.update({
            'section': swing.LOW_SECTION,
            'trade_expression': swing.LOW_TRADE_EXPRESSION,
            'instrument': 'OPTIONS_ONLY',
            'cash_long_signal': False,
            'signal_side': 'LONG_ATM_CE',
            'allowed_instruments': ['ATM_CE'],
            'forbidden_instruments': ['CASH_EQ_LONG', 'SHORT_STOCK', 'LONG_PE_CONTINUATION'],
            'expectancy_evidence': swing.low_expectancy_evidence(),
            'swing_enriched_count': 0,
            'swing_enrich_cap': SWING_ENRICH_CAP,
            'liquidity_excluded_count': 0,
        })
        return data

    candidates = []
    for symbol, info in ranges.items():
        if not isinstance(info, dict):
            continue
        high = _to_float(info.get('high'), 0)
        low = _to_float(info.get('low'), 0)
        close = _to_float(info.get('close'), 0)
        if high <= 0 or low <= 0 or close <= 0:
            continue
        from_low = round((close - low) / low * 100, 2)
        # sanitize_entry does not carry low_days_ago, so this is normally
        # None here and filled from StockLevelBook by the enrich pass below.
        days_ago = _coerce_days_ago(info.get('low_days_ago'))
        if days_ago is None:
            days_ago = _coerce_days_ago(info.get('low_days_ago_52w'))
        volume_m = _range_metric(info, 'volume_m')
        turnover_cr = _range_metric(info, 'turnover_cr')
        proximity_score = max(0.0, min(99.0, 100.0 - from_low))
        score = min(99, int(proximity_score + (volume_m or 0.0) * 2))
        candidates.append({
            'symbol': symbol,
            'score': score,
            'from_52w_low_pct': from_low,
            'low_52w': round(low, 2),
            'high_52w': round(high, 2),
            'close_52w': round(close, 2),
            'ltp': round(close, 2),
            'upstox_price': round(close, 2),
            'days_ago': days_ago,
            'touched_52w': from_low < touched_gap_pct or days_ago == 0,
            'volume_m': volume_m,
            'turnover_cr': turnover_cr,
            'day_change': _range_metric(info, 'day_change'),
            'rsi': _range_metric(info, 'rsi', 1),
            'adx': _range_metric(info, 'adx', 1),
        })

    # DB recency must land before the gap drop: a Days Ago=0 row is touched
    # (and kept) even when its close sits beyond max_52w_low_gap.
    _enrich_with_low_touch_history(candidates, touched_gap_pct)

    approaching = []
    touched = []
    for row in candidates:
        if min_volume > 0 and row.get('volume_m') is not None and row['volume_m'] < min_volume:
            continue
        if min_turnover > 0 and row.get('turnover_cr') is not None and row['turnover_cr'] < min_turnover:
            continue
        if row['from_52w_low_pct'] > max_low_gap and not row.get('touched_52w'):
            continue
        if row.get('touched_52w'):
            touched.append(row)
        else:
            approaching.append(row)

    approaching.sort(key=lambda s: _to_float(s.get('from_52w_low_pct'), 999))
    touched.sort(
        key=lambda s: (
            s.get('days_ago') is None,
            _to_float(s.get('days_ago'), 0),
            _to_float(s.get('from_52w_low_pct'), 999),
        )
    )

    data = {
        'approaching': approaching,
        'touched': touched,
        'last_updated': datetime.now(config.IST).isoformat(),
        'provider': provider,
        'mode': mode,
        'screener': screener,
        'profile_meta': profile_meta,
        'summary': [],
        'warning': None,
        'touched_gap_pct': touched_gap_pct,
    }
    _attach_swing_data(data, screener, ranges)
    return data


def _enrich_with_tv_scanner_data(stocks: list[dict]) -> None:
    """Targeted TV enrichment for volume + other params for 52w high screener candidates.

    We already have the right symbols (from 52w ranges -- "getting symbols fine").
    Now query TV scanner directly (using set_tickers on the exact list) for live volume,
    change, sector, market_cap etc. "from this tv search only".

    Normalized symbol matching (via helpers) ensures TV names/tickers line up with our
    local trading_symbols (handles NSE: prefix, BAJAJ_AUTO vs BAJAJ-AUTO, etc).
    """
    if not stocks:
        return
    seen: set[str] = set()
    syms: list[str] = []
    for s in stocks:
        sym = s.get('symbol')
        if sym and sym not in seen:
            seen.add(sym)
            syms.append(sym)
    if not syms:
        return

    # Lazy imports: keeps surface small, works when tradingview_screener is stubbed in tests.
    try:
        from api.symbols import normalize_tv_symbol, to_tv_ticker
        from tradingview_screener import Query
    except Exception:
        return

    BATCH_SIZE = 80  # safer batch size for set_tickers to avoid empty responses or limits on large 52w candidate lists
    tv_by_sym: dict[str, dict] = {}

    for i in range(0, len(syms), BATCH_SIZE):
        batch = syms[i : i + BATCH_SIZE]
        tickers = [to_tv_ticker(sym) for sym in batch]
        if not tickers:
            continue
        try:
            q = (
                Query()
                .set_tickers(*tickers)
                .select(
                    'name', 'ticker', 'close', 'volume', 'change',
                    'sector', 'market_cap_basic', 'relative_volume_10d_calc',
                    'RSI', 'ADX', 'Perf.W'
                )
            )
            _, df = get_scanner_data(q)
            if df is None or df.empty:
                continue
            for _, row in df.iterrows():
                # Robust extraction: use iloc preferentially because set_tickers / scanner df
                # often has duplicate column names ('ticker' twice), making .get('ticker') return
                # a pandas Series (which str() makes messy). iloc[0] is typically the full ticker.
                try:
                    tkr = str(row.iloc[0]).strip() if len(row) > 0 else ''
                    nm = str(row.iloc[1]).strip() if len(row) > 1 else ''
                except Exception:
                    tkr = str(row.get('ticker', '')).strip()
                    nm = str(row.get('name', '')).strip()
                raw = tkr or nm
                bare = normalize_tv_symbol(raw)
                if bare:
                    tv_by_sym[bare] = row.to_dict() if hasattr(row, 'to_dict') else dict(row)
        except Exception:
            continue

    if not tv_by_sym:
        return

    for stock in stocks:
        sym = stock.get('symbol')
        if not sym or sym not in tv_by_sym:
            continue
        r = tv_by_sym[sym]
        vol = _to_float(r.get('volume'), 0)
        stock['volume_m'] = round(vol / 1_000_000, 2)
        price_for_turn = _to_float(
            stock.get('upstox_price') or stock.get('tv_price') or r.get('close'), 0
        )
        stock['turnover_cr'] = round(vol * price_for_turn / 10_000_000, 2) if price_for_turn > 0 else 0.0

        stock['day_change'] = round(_to_float(r.get('change'), 0), 2)
        stock['sector'] = r.get('sector') or stock.get('sector', '-')
        mc = _to_float(r.get('market_cap_basic'), 0)
        if mc:
            stock['market_cap_b'] = round(mc / 1_000_000_000, 2)

        tv_close = _to_float(r.get('close'), 0)
        if tv_close > 0:
            stock['tv_price'] = round(tv_close, 2)

        stock['rsi'] = round(_to_float(r.get('RSI'), stock.get('rsi', 0)), 1)
        stock['adx'] = round(_to_float(r.get('ADX'), stock.get('adx', 0)), 1)
        rel_vol = _to_float(r.get('relative_volume_10d_calc'), 0)
        if rel_vol:
            stock['volume_surge'] = round(rel_vol, 2)
        # also provide raw 'volume' in addition to volume_m so it's visible as "vlumn"
        stock['volume'] = vol
