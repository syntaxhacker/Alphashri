"""Session "verdict" blocks for ``GET /api/reports/nifty/live``.

Four small blocks answer "who is in control of today's Nifty tape?":

  - ``control``  — net call/put OI added today + ATM IV skew + GEX regime
  - ``regime``   — intraday range vs a multi-session baseline + realised vol
  - ``vix``      — India VIX level / change / day range
  - ``strength`` — EMA20/50, RSI(14) and position-in-range on today's 1-min spot

Design notes
------------
* Pure computation lives in the ``compute_*`` / ``*_verdict`` / indicator
  helpers and never touches the network (directly unit-testable).
* The only network calls are :func:`get_baseline_range` (one historical
  1-minute fetch of the last ~25 calendar days, cached once per process day),
  :func:`get_intraday_candles` (today's 1-minute spot, cached ~60s) and
  :func:`get_vix_block` (market quote, cached ~60s). All are wrapped so a
  failure degrades to ``null`` and can never break ``/live``.
* Upstox access goes through :func:`api.options.fetch_upstox` (which resolves
  the DB/file token via ``get_upstox_token``); this keeps the module
  import-light and cycle-free.
* Timestamps are always interpreted in IST via :data:`config.IST`.
* The realised vol is a **full-day** figure when the previous session's close
  is known (the overnight gap's variance is added to the session's), so it can
  be compared with a 24h implied vol directly. Without it the ratio is
  flagged ``rv_like_for_like: false`` and the regime verdict refuses to use
  it — a session-only realised vol is biased low and reads as "sell premium"
  on a perfectly normal session.
"""

from __future__ import annotations

import math
import statistics
import time
import urllib.parse
from datetime import datetime, timedelta
from typing import Any, Optional

import config

from api.reports_api._numeric import safe_int as _i
from api.reports_api._numeric import safe_opt_float as _f

# NSE index (never gate market data behind broker OAuth — the historical and
# market-quote endpoints only need the shared Upstox app credentials/token).
NIFTY_KEY = "NSE_INDEX|Nifty 50"
VIX_KEY = "NSE_INDEX|India VIX"

BASELINE_LOOKBACK_DAYS = 25
SESSION_START = "09:15"
SESSION_END = "12:30"
MIN_SESSION_BARS = 60

# Per-process-day / short-TTL caches (kept module-level so the 30s /live poll
# stays cheap even though it recomputes the report envelope every 30s).
_BASELINE_CACHE: dict[str, Any] = {"date": None, "value": None}
_INTRADAY_CACHE: dict[str, Any] = {"date": None, "ts": 0.0, "value": None}
_VIX_CACHE: dict[str, Any] = {"ts": 0.0, "value": None}
_HV30_CACHE: dict[str, Any] = {"date": None, "value": None}

VIX_TTL_SEC = 60
INTRADAY_TTL_SEC = 60


def _null_vix() -> dict:
    return {"ltp": None, "prev_close": None, "change_pct": None,
            "day_high": None, "day_low": None}


#: Signed premium-flow magnitude (₹ Cr) below which the flow carries no
#: direction. Matches the absolute floor in ``nifty_positioning``: 50 Cr is
#: ~0.1 % of a 58,000 Cr book, so anything smaller is noise, not a bias.
from api.reports_api.nifty_positioning import FLOW_EPS_CR as FLOW_BIAS_EPS_CR

#: Spot window used by the report's SESSION/15m/5m strip. A writer label is a
#: DIRECTIONAL claim ("put writers" = index supported / up), so the index has to
#: agree over the same window before the claim is published.
SPOT_CONFIRM_MINUTES = 15


def spot_change_from_tape(tape_rows: Optional[list[dict]],
                          minutes: int = SPOT_CONFIRM_MINUTES) -> Optional[float]:
    """Spot points gained over the tape's trailing ``minutes`` window.

    Anchored exactly like the strip's 15m OI leg (``nifty._rolling_oi``): the
    newest tape row is the endpoint and the base row is the one nearest
    ``last - minutes``. ``None`` when either end lacks a usable timestamp or
    spot — an unknown move is never read as a flat one.
    """
    clean = [r for r in tape_rows or []
             if isinstance(r, dict) and r.get("t")]
    if not clean:
        return None
    try:
        stamps = [datetime.fromisoformat(str(r["t"])) for r in clean]
        cut = stamps[-1] - timedelta(minutes=minutes)
        idx = min(range(len(clean)),
                  key=lambda i: abs((stamps[i] - cut).total_seconds()))
    except (TypeError, ValueError):
        return None
    base = _f(clean[idx].get("spot"))
    last = _f(clean[-1].get("spot"))
    if (base is None or last is None
            or not math.isfinite(base) or not math.isfinite(last)
            or base <= 0 or last <= 0):
        return None
    return round(last - base, 2)


def control_verdict(ce_doi: float, pe_doi: float,
                    flow_bias: Optional[float] = None,
                    spot_change: Optional[float] = None) -> str:
    """Who is in control: read OI *build* together with the signed flow bias.

    ``flow_bias`` is the session's signed directional premium flow in **₹ Cr**
    (positive = net bullish / premium being bought on calls or sold on puts,
    negative = net bearish / put buying). It is the raw signed-delta
    ``positioning.flow`` — NOT the class-weighted ``positioning.initiated`` /
    ``flow_class``, which read 99.8% bullish on 2026-11-02 while the index
    broke 23,300. The caller must pass that existing figure, never recompute a
    second one.

    Raw OI change alone cannot tell a writer from a buyer: on a falling day
    added put OI is usually put **buyers** (bearish), yet the old OI-share rule
    called it ``put_writers`` (bullish by convention). So a writer label now
    also needs flow evidence:

    * puts dominant + flow **not clearly negative** → ``put_writers``
    * puts dominant + flow **clearly negative** → ``put_buyers`` (bearish)
    * calls dominant + flow **not clearly positive** → ``call_writers``
    * calls dominant + flow **clearly positive** → ``call_buyers`` (bullish)

    "Clearly" is :data:`FLOW_BIAS_EPS_CR` — a bias within ±50 Cr is treated as
    neutral, so a noise-level print cannot flip a label. Without a flow block
    (``flow_bias is None``) the rule refuses to assert writers and returns the
    neutral ``net_put_build`` / ``net_call_build`` instead.

    Thresholds are asymmetric by design (25 % OI dominance), so a mild skew
    stays ``balanced``.

    Both sides must be **net adding** (``ce_doi > 0`` and ``pe_doi > 0``)
    before either side may be named. A negative side means the tape is
    UNWINDING on that leg, and the old rule still named a writer there: with
    ce_doi = −5M and pe_doi = +1M the comparison ``pe_doi > ce_doi * 1.25``
    was true (1M > −6.25M) and the panel printed "PUT WRITERS IN CONTROL" on
    a day the calls were being shed.

    ``spot_change`` (points over the 15-minute tape window, see
    :func:`spot_change_from_tape`) applies the same strict sign gate as
    ``verify_burst_flow`` to WRITER labels: ``put_writers`` claims support (up)
    and ``call_writers`` claims resistance (down). When the index moved the
    other way the label is demoted to the neutral ``net_put_build`` /
    ``net_call_build``. A flat or unknown move cannot contradict a claim, and
    buyer labels are left alone — this fixes the 2026-11-26 tape where falling
    put premium manufactured a bullish bias while spot fell 25 points in 15m.
    """
    if ce_doi <= 0 or pe_doi <= 0:
        return "balanced"
    put_dominant = pe_doi > ce_doi * 1.25
    call_dominant = ce_doi > pe_doi * 1.25
    if not put_dominant and not call_dominant:
        return "balanced"
    bias = _f(flow_bias)
    if bias is None:
        # Old snapshot / no flow block: OI build is real, but WHO built it is
        # unknown — never assert a writer without flow evidence.
        return "net_put_build" if put_dominant else "net_call_build"
    move = _f(spot_change)
    if put_dominant:
        verdict = "put_buyers" if bias < -FLOW_BIAS_EPS_CR else "put_writers"
        if verdict == "put_writers" and move is not None and move < 0:
            return "net_put_build"
        return verdict
    verdict = "call_buyers" if bias > FLOW_BIAS_EPS_CR else "call_writers"
    if verdict == "call_writers" and move is not None and move > 0:
        return "net_call_build"
    return verdict


def premium_flow_bias(rows: list[dict], spot: float) -> Optional[float]:
    """Price-confirmed premium-flow notional in ₹ Cr.

    Raw signed-delta ``positioning.flow`` assumes every added put is a long put
    (bearish). That is wrong on a rally: puts can add OI while their premium
    falls because writers are selling them. Use the leg's actual premium change
    to classify the OI build:

    * call OI up + call premium up = call buying (bullish)
    * call OI up + call premium down = call writing (bearish)
    * put OI up + put premium down = put writing (bullish)
    * put OI up + put premium up = put buying (bearish)

    The figure is the premium actually paid/received, not a delta-weighted OI
    notional: ``Σ(call_ΔOI × call_price_change − put_ΔOI × put_price_change)
    / 1e7``. OI is in units and ``price_change`` is the per-unit premium move,
    so the product is already rupees — multiplying by spot again (as the old
    formula did) reported a delta-OI notional and inflated the strip into the
    tens of thousands of crore. ``spot`` stays in the signature for callers but
    is deliberately unused.

    Returns ``None`` when no leg has both ΔOI and a non-zero premium change;
    callers then fall back to the old raw signed flow.
    """
    total = 0.0
    seen = False
    for r in rows or []:
        if not isinstance(r, dict):
            continue
        ce = r.get("ce") or {}
        pe = r.get("pe") or {}
        ce_doi = _i(ce.get("oi")) - _i(ce.get("prev_oi"))
        pe_doi = _i(pe.get("oi")) - _i(pe.get("prev_oi"))
        ce_pc = _f(ce.get("price_change"))
        pe_pc = _f(pe.get("price_change"))
        if ce_doi and ce_pc is not None and ce_pc != 0:
            total += ce_doi * ce_pc
            seen = True
        if pe_doi and pe_pc is not None and pe_pc != 0:
            total -= pe_doi * pe_pc
            seen = True
    if not seen:
        return None
    return total / 1e7


def atm_ivs(rows: list[dict], spot: float) -> tuple[Optional[float], Optional[float]]:
    """``(ce_iv, pe_iv)`` for the strike nearest ``spot``; ``None`` per dead leg.

    The pick and the OI / 1..100 IV gates come from
    :func:`api.reports_api.iv_surface.atm_block`, so the verdict cannot drift
    from the ATM block published in ``report.iv_surface``. A dead strike's
    greek (2026-11-03: 281%, and 226% at the ATM after the close) is not a
    market-implied vol and must not feed the RV/IV verdict.
    """
    from api.reports_api.iv_surface import atm_block

    block = atm_block(rows, spot)
    ce_iv = round(block["ce_iv"], 2) if block["ce_iv"] is not None else None
    pe_iv = round(block["pe_iv"], 2) if block["pe_iv"] is not None else None
    return ce_iv, pe_iv


def compute_control(rows: list[dict], spot: float,
                    gex_regime: Optional[str] = None,
                    flow_bias: Optional[float] = None,
                    spot_change: Optional[float] = None) -> dict:
    """Sum today's net OI change per side, tag who is writing, add IV skew.

    ``flow_bias`` (₹ Cr, positive = bullish) is threaded into
    :func:`control_verdict` so a writer label needs flow evidence, not just the
    OI share (see that function). When the chain carries price changes, the
    price-confirmed :func:`premium_flow_bias` overrides the raw signed-delta
    flow; the emitted ``flow_bias`` is the value actually used. ``spot_change``
    is the tape's 15m spot move, which gates the writer label itself (the flow
    number is left untouched so the panel still shows what the chain said).

    Alongside the verdict the block explains WHY a neutral build label was
    emitted: ``flow_reason`` is ``no_flow`` when no bias was available and
    ``price_conflict`` when a present bias's writer label was demoted by the
    spot move. ``build_side`` names the dominant adding side (``call``/``put``)
    and ``spot_change`` echoes the 15m move, so the UI can distinguish a
    missing flow frame from a contradiction without re-deriving either.
    """
    ce_doi = 0
    pe_doi = 0
    for r in rows or []:
        ce = (r or {}).get("ce") or {}
        pe = (r or {}).get("pe") or {}
        ce_doi += _i(ce.get("oi")) - _i(ce.get("prev_oi"))
        pe_doi += _i(pe.get("oi")) - _i(pe.get("prev_oi"))
    atm_ce_iv, atm_pe_iv = atm_ivs(rows or [], _f(spot, 0.0) or 0.0)
    # Sign is PE − CE: a positive number means puts are richer (downside hedging
    # is bid). That is the OPPOSITE sign of the 25-delta RR published in
    # ``iv_surface.skew.skew_25d`` (CE − PE), so name it explicitly. ``skew`` is
    # kept as a legacy alias for old payload consumers.
    put_skew = None
    if atm_ce_iv is not None and atm_pe_iv is not None:
        put_skew = round(atm_pe_iv - atm_ce_iv, 2)
    regime = gex_regime if gex_regime in ("long", "short", "flat") else "flat"
    bias = _f(flow_bias)
    # Prefer the price-confirmed OI flow. Raw signed-delta flow calls added
    # puts "long puts" even when their premium is falling (put writing).
    confirmed = premium_flow_bias(rows or [], _f(spot, 0.0) or 0.0)
    if confirmed is not None:
        bias = confirmed
    verdict = control_verdict(ce_doi, pe_doi, bias, spot_change=spot_change)
    # The neutral OI-build labels are reached two ways, and the panel needs to
    # tell them apart: no flow frame at all, or a writer label demoted because
    # the 15m spot move contradicted its implied direction.
    flow_reason = None
    if verdict in ("net_call_build", "net_put_build"):
        flow_reason = "no_flow" if bias is None else "price_conflict"
    build_side = None
    if ce_doi > 0 and pe_doi > 0:
        if ce_doi > pe_doi * 1.25:
            build_side = "call"
        elif pe_doi > ce_doi * 1.25:
            build_side = "put"
    move = _f(spot_change)
    emitted_move = (round(move, 2) if move is not None and math.isfinite(move)
                    else None)
    return {
        "verdict": verdict,
        "ce_doi": ce_doi,
        "pe_doi": pe_doi,
        "flow_bias": round(bias, 2) if bias is not None else None,
        "flow_reason": flow_reason,
        "build_side": build_side,
        "spot_change": emitted_move,
        "atm_ce_iv": atm_ce_iv,
        "atm_pe_iv": atm_pe_iv,
        "put_skew": put_skew,
        "skew": put_skew,  # legacy alias; same PE − CE sign
        "gex_regime": regime,
    }


def _avg_iv(control: dict) -> Optional[float]:
    """Mean of the available ATM IVs (used as the regime block's ``iv``)."""
    vals = [control.get("atm_ce_iv"), control.get("atm_pe_iv")]
    vals = [v for v in vals if v is not None]
    if not vals:
        return None
    return round(sum(vals) / len(vals), 2)


def ema(values: list[float], period: int) -> Optional[float]:
    """Exponential moving average seeded with the first ``period`` mean."""
    if period <= 0 or len(values) < period:
        return None
    # Lazy import: this report module stays free of pandas/pandas-ta at load.
    from trading.indicators import ema_sma_seed

    return ema_sma_seed(values, period)


def ema_series(values: list, period: int) -> list[Optional[float]]:
    """Per-bar EMA aligned index-wise to ``values`` (same length).

    Same seeding as :func:`ema` (first value = mean of the first ``period``
    valid closes, then recursive). Entries before the seed — and any gap
    where the close is missing/``None`` — are ``None``; the tail equals
    ``ema(values, period)`` when every close is present.
    """
    from trading.indicators import ema_sma_seed

    return ema_sma_seed(values, period, full=True)


#: Report timeframes the backend resamples for (``?tf=`` on the nifty and
#: generic options reports). The panel used to resample 1m candles and
#: recompute EMA9/20 client-side on the displayed grid while ignoring the
#: backend ``emas`` block (pinned to 1m); the backend now owns both, so the
#: served candles and overlays always share one grid.
REPORT_TF_MINUTES = {"1m": 1, "5m": 5, "15m": 15}
#: NSE session open, minutes-of-day. Resample bins anchor here — bucket
#: index = ``(minutes - SESSION_OPEN_MINUTES) // tf`` — not at midnight, so
#: the first bin is the session-open bin (partial when the feed starts
#: late) instead of a stub of a midnight bin. For 5m/15m this coincides
#: with the old frontend midnight grid (555 is divisible by both), which is
#: what the panel's client-side resample produced.
SESSION_OPEN_MINUTES = 9 * 60 + 15


def resolve_report_tf(tf: Any = None) -> str:
    """Canonical report timeframe for ``?tf=`` (absent -> ``"1m"``).

    Raises ``HTTPException(400)`` on anything outside 1m/5m/15m — endpoints
    validate before any upstream/cache work so a bad grid fails fast.

    Non-string values are unwrapped via their ``default`` attribute: tests
    (and any direct callers) invoke handlers outside FastAPI, where a
    ``Query(None)``/``Query("5m")`` Param object reaches this resolver
    unresolved instead of its default — ``None`` default means ``"1m"``.
    A bare non-string without a usable ``default`` is a 400, not ``"1m"``.
    """
    from fastapi import HTTPException

    def _unsupported(value: Any) -> HTTPException:
        # repr() itself can raise on an exotic object; formatting the
        # 400 must never leak that as a raw exception.
        try:
            rendered = repr(value)
        except Exception:
            rendered = "<unformattable>"
        return HTTPException(
            status_code=400,
            detail=f"unsupported timeframe {rendered}: want 1m, 5m or 15m",
        )

    if tf is None:
        return "1m"
    try:
        if not isinstance(tf, str):
            try:
                default = tf.default
            except Exception:
                raise _unsupported(tf) from None
            if default is None:
                return "1m"
            tf = default
            if not isinstance(tf, str):
                tf = str(tf)
        key = tf.strip().lower()
    except HTTPException:
        raise
    except Exception:
        raise _unsupported(tf) from None
    if key in REPORT_TF_MINUTES:
        return key
    raise _unsupported(tf)


def _finite_num(value: Any) -> Optional[float]:
    """Finite ``float`` or ``None`` (``_f`` keeps inf/nan; candles must not)."""
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def _candle_dt(candle: Any) -> Optional[datetime]:
    """Parsed candle ``time`` (``Z`` tolerated), or ``None``."""
    raw = (candle or {}).get("time") if isinstance(candle, dict) else None
    if raw is None:
        return None
    try:
        return datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None


def resample_candles(candles: Optional[list[dict]], minutes: int) -> list[dict]:
    """Fold 1m OHLCV candles into session-anchored ``minutes`` bins.

    ``minutes <= 1`` passes the input through unchanged (same dicts), so
    the default 1m report stays byte-identical. Larger grids fold
    first-open / max-high / min-low / last-close / summed-volume per bin
    (the fold the frontend used to do), label each bin at its
    session-open-anchored start, and drop bins with no finite close —
    mirroring ``chart_patterns.candles._resample``'s dropna-close rule
    without its DataFrame/tz machinery (dict candles are already
    IST-stamped; a naive timestamp is read as wall-clock, never
    converted). Candles whose time cannot be parsed have no bucket and
    are skipped; bins never span calendar days. Never raises — a failure
    returns the 1m input so the report degrades instead of breaking.
    """
    src = [c for c in (candles or []) if isinstance(c, dict)]
    if minutes <= 1 or not src:
        return list(src)
    bins: dict[tuple[str, int], dict] = {}
    order: list[tuple[str, int]] = []
    try:
        for candle in src:
            dt = _candle_dt(candle)
            if dt is None:
                continue
            idx = (dt.hour * 60 + dt.minute - SESSION_OPEN_MINUTES) // minutes
            key = (dt.date().isoformat(), idx)
            acc = bins.get(key)
            if acc is None:
                start = (dt.replace(hour=0, minute=0, second=0, microsecond=0)
                         + timedelta(minutes=SESSION_OPEN_MINUTES + idx * minutes))
                acc = bins[key] = {"time": start.isoformat(), "open": None,
                                   "high": None, "low": None, "close": None,
                                   "volume": 0}
                order.append(key)
            o = _finite_num(candle.get("open"))
            h = _finite_num(candle.get("high"))
            lo = _finite_num(candle.get("low"))
            c = _finite_num(candle.get("close"))
            if acc["open"] is None and o is not None:
                acc["open"] = o
            if h is not None:
                acc["high"] = h if acc["high"] is None else max(acc["high"], h)
            if lo is not None:
                acc["low"] = lo if acc["low"] is None else min(acc["low"], lo)
            if c is not None:
                acc["close"] = c
            acc["volume"] += _i(candle.get("volume"))
    except Exception:
        return list(src)
    out: list[dict] = []
    for key in order:
        acc = bins[key]
        if acc["close"] is None:
            continue
        if acc["open"] is None:
            acc["open"] = acc["close"]
        if acc["high"] is None:
            acc["high"] = acc["close"]
        if acc["low"] is None:
            acc["low"] = acc["close"]
        out.append(acc)
    return out


def build_emas_block(candles: Optional[list[dict]],
                     tf: Optional[str] = "1m") -> tuple[list[dict], list[dict]]:
    """``(display_candles, emas)`` for ``tf``, aligned index-wise.

    ``tf="1m"`` (default) is the pre-existing behaviour: candles pass
    through untouched and EMA9/20 come from :func:`ema_series` over their
    closes (valid-close SMA seeding via ``ema_sma_seed``, missing closes
    stay as aligned ``None`` gaps). Wider grids resample first and run
    the same seeding over the resampled closes, so ``emas[i]["data"]``
    always lines up with ``display_candles[i]``. The ``strength.ema9`` /
    ``strength.ema20`` scalars are NOT part of this block: they stay
    1m-based in :func:`compute_strength` (the verdict gate) whatever grid
    the chart is served on.
    """
    canonical = resolve_report_tf(tf)
    display = resample_candles(candles, REPORT_TF_MINUTES[canonical])
    if not display:
        return display, []
    closes = [_finite_num((c or {}).get("close")) for c in display]
    return display, [{"period": 9, "data": ema_series(closes, 9)},
                     {"period": 20, "data": ema_series(closes, 20)}]


def rsi_wilder(closes: list[float], period: int = 14) -> Optional[float]:
    """Wilder's RSI over ``closes``; ``None`` until ``period + 1`` bars exist.

    A flat/rising series with zero average loss pins RSI at 100.
    """
    from trading.indicators import rsi_wilder as _rsi_wilder

    return _rsi_wilder(closes, period)


def _closes(candles: Optional[list[dict]]) -> list[float]:
    out: list[float] = []
    for c in candles or []:
        v = _f((c or {}).get("close"))
        if v is not None and v > 0:
            out.append(v)
    return out


def _day_high_low(candles: Optional[list[dict]]) -> tuple[Optional[float], Optional[float]]:
    highs = [h for h in (_f((c or {}).get("high")) for c in candles or []) if h is not None]
    lows = [l for l in (_f((c or {}).get("low")) for c in candles or []) if l is not None]
    if not highs or not lows:
        return None, None
    return max(highs), min(lows)


def _hhmm(candle: Optional[dict]) -> Optional[str]:
    """``"HH:MM"`` of a candle's ISO timestamp, or ``None`` when absent."""
    t = (candle or {}).get("time")
    if not t:
        return None
    s = str(t)
    if len(s) >= 16 and s[10] in ("T", " "):
        return s[11:16]
    return None


def intraday_range_pts(candles: Optional[list[dict]],
                       start: str = SESSION_START,
                       end: str = SESSION_END) -> Optional[float]:
    """Today's spot high-low over the **baseline window** (09:15-12:30).

    The baseline is the median of prior sessions' 09:15-12:30 range, so today's
    range must be measured over the SAME window. Comparing a full session
    (to 15:30) against a morning baseline overstated the ratio: on 2026-10-21
    the full session read 199.5% of the baseline where the like-for-like
    morning window read 177.1%.

    Candles without a usable timestamp are kept (they cannot be placed in the
    window); when NO candle carries a timestamp the whole set is used, so a
    series without times still produces a range.
    """
    usable = [c for c in (candles or []) if isinstance(c, dict)]
    if not usable:
        return None
    stamped = [c for c in usable if _hhmm(c) is not None]
    if stamped:
        in_window = [c for c in stamped
                     if start <= (_hhmm(c) or "") <= end]
    else:
        in_window = usable
    if not in_window:
        return None
    hi, lo = _day_high_low(in_window)
    if hi is None or lo is None:
        return None
    return round(hi - lo, 2)


def session_range_pts(candles: Optional[list[dict]]) -> Optional[float]:
    """Today's FULL-session high-low so far (no window cut) — or ``None``."""
    hi, lo = _day_high_low(candles or [])
    if hi is None or lo is None:
        return None
    return round(hi - lo, 2)


def _infer_bar_minutes(candles: Optional[list[dict]], default: float = 1.0) -> float:
    """Median spacing (minutes) of candle timestamps, for RV annualisation."""
    times = []
    for c in candles or []:
        t = (c or {}).get("time")
        if not t:
            continue
        try:
            times.append(datetime.fromisoformat(str(t).replace("Z", "+00:00")))
        except (TypeError, ValueError):
            continue
    if len(times) < 3:
        return default
    times.sort()
    deltas = [d for d in ((times[i] - times[i - 1]).total_seconds() / 60.0
                          for i in range(1, len(times))) if d > 0]
    if not deltas:
        return default
    return max(1.0, float(statistics.median(deltas)))


#: Minutes in one NSE session (09:15-15:30).
SESSION_MINUTES = 375.0
#: Trading days per year — the annualisation factor for a daily variance.
TRADING_DAYS = 252.0


def _first_open(candles: Optional[list[dict]]) -> Optional[float]:
    """The first candle's OPEN (the session's opening print), or ``None``."""
    for c in candles or []:
        if not isinstance(c, dict):
            continue
        v = _f(c.get("open"))
        if v is not None and v > 0:
            return v
    return None


def overnight_gap_pct(candles: Optional[list[dict]],
                      prev_close: Optional[float]) -> Optional[float]:
    """Overnight gap % (previous close → today's opening print), or ``None``.

    ``None`` when the previous close is unknown or the candles carry no open —
    the caller then knows the realised vol it computed is **session-only** and
    therefore NOT comparable with a 24h implied vol.
    """
    pc = _f(prev_close)
    if pc is None or pc <= 0:
        return None
    op = _first_open(candles)
    if op is None or op <= 0:
        return None
    try:
        return round((op / pc - 1.0) * 100.0, 3)
    except (TypeError, ValueError, ZeroDivisionError):
        return None


def realized_vol_pct(candles: Optional[list[dict]],
                     prev_close: Optional[float] = None) -> Optional[float]:
    """Annualised realised vol % from the log returns of the candle closes.

    Bar size is inferred from the timestamps so the same function works on
    1-minute and 15-minute series (NSE session = 375 minutes, 252 sessions).

    ``prev_close`` (the previous session's close) makes the figure
    **like-for-like with an implied vol**. An ATM IV prices the whole
    1440-minute day, while a session-only realised vol only sees the 375
    traded minutes, so the raw ratio is biased low and the two numbers are not
    the same measure. With the previous close known, the overnight gap's
    variance is added to the session's:

        daily_var = session_var + gap_var
        rv_ann    = sqrt(daily_var * 252)

    Measured on the 2026-10-21 tape (373 one-minute bars, ATM IV 14.25):
    the session-only figure was **11.45 %** (ratio 0.80 — a session that
    looked 20 % CHEAP against its own implied vol), while the full-day figure
    with the overnight gap is **14.43 %** (ratio **1.01** — parity, which is
    what an implied vol actually prices). Scaling the session figure by
    ``sqrt(1440 / 375)`` instead would read 1.57: it assumes the 16 closed
    hours move as much per minute as the open session, and they do not (a
    Nifty overnight gap is ~0.6 % against a ~0.9 % daily move).

    Without ``prev_close`` the session-only figure is returned and the caller
    must treat the RV/IV comparison as unreliable (see
    :func:`regime_verdict`'s ``rv_like_for_like``).
    """
    closes = _closes(candles)
    if len(closes) < 3:
        return None
    rets = [math.log(closes[i] / closes[i - 1]) for i in range(1, len(closes))]
    if not rets:
        return None
    mean = sum(rets) / len(rets)
    var = sum((r - mean) ** 2 for r in rets) / (len(rets) - 1)
    bar_min = _infer_bar_minutes(candles)
    # Variance of the session's cumulative move (the per-bar variance scaled
    # to the number of bars in a session).
    daily_var = var * (SESSION_MINUTES / bar_min)
    gap = overnight_gap_pct(candles, prev_close)
    if gap is not None:
        try:
            daily_var += (math.log(1.0 + gap / 100.0)) ** 2
        except (TypeError, ValueError):
            pass
    if daily_var <= 0:
        return 0.0
    return round(math.sqrt(daily_var) * math.sqrt(TRADING_DAYS) * 100.0, 2)


#: Below this share of a normal session range the tape is compressing.
RANGE_SELL_BELOW_PCT = 75.0
#: Above this it is expanding unambiguously — a trend, whatever the vol ratio.
RANGE_TREND_ABOVE_PCT = 130.0
#: Realised/implied vol ratios that are far enough from 1.0 to mean something.
#:
#: Re-checked against the like-for-like ratio (both sides now a full-day
#: measure, so parity sits at ~1.0 again — 1.01 on the 2026-10-21 tape):
#:
#: * ``RV_IV_TREND`` 1.15 → realised vol at least 15 % ABOVE implied → the
#:   long-premium (buy vol) side.
#: * ``RV_IV_SELL`` 0.60 → realised vol at least 40 % BELOW implied → the
#:   short-premium (sell vol) side.
#:
#: Both keep their original meaning ("far enough from 1.0 to mean
#: something"), which is only true again because the ratio is now
#: like-for-like — before the overnight gap was added the parity point of the
#: raw ratio was ~0.96 and every verdict was shifted towards "sell premium".
RV_IV_TREND = 1.15
RV_IV_SELL = 0.60
#: An ATM straddle down this much says long premium paid for nothing today.
STRADDLE_BLEED_PCT = -15.0
#: The open premium a straddle read needs to be a percentage at all. Below
#: this the "straddle" is two dead contracts and any pct is division noise.
MIN_STRADDLE_OPEN_PTS = 20.0
#: A single leg quoting below this is dead (Nifty ATM legs trade in the tens
#: to hundreds of points). On 2026-11-03 the pinned reference held a 0.05 PE
#: and printed +97.2% — the strike had rolled 260 pts, the "move" was the
#: other leg going in-the-money.
MIN_LEG_PREMIUM_PTS = 1.0
#: Hard cap on the DISPLAYED straddle move. A wider print is a measurement
#: artefact (dead leg, stale reference), not a day-long premium move.
STRADDLE_MAX_PCT = 100.0
#: The pinned reference is only a straddle while its strike is still the ATM.
#: Once spot has walked away from it, one leg is ITM and the other is dead;
#: the honest answer is "no reference" (the tape fallback still runs).
REFERENCE_MAX_ATM_DIST_PCT = 0.005
#: Floor for the ATM-distance test so a low-priced index is not clipped.
REFERENCE_MIN_ATM_DIST_PTS = 50.0
#: Annualising fewer than this many intraday bars makes RV unreliable — a
#: 12-bar sample at the open routinely prints 2-3x the day's true RV, which
#: fired a false "buy premium" at 09:27 on 2026-10-16. Below it the RV/IV ratio
#: is ignored and the verdict falls back to range / straddle / neutral.
REGIME_MIN_BARS = 30


def rv_iv_ratio(rv: Optional[float], iv: Optional[float]) -> Optional[float]:
    """Realised/implied vol ratio, both sides on a full-day (24h) basis.

    ``rv`` must be the **full-day** realised vol (see
    :func:`realized_vol_pct` with ``prev_close``) for this to be meaningful —
    a session-only realised vol is not comparable with an implied vol and is
    systematically low. ``None`` when either side is missing.
    """
    if rv is None or not iv:
        return None
    try:
        return rv / iv
    except (TypeError, ValueError, ZeroDivisionError):
        return None


def regime_verdict(range_pct: Optional[float], rv: Optional[float],
                   iv: Optional[float],
                   straddle_pct: Optional[float] = None,
                   bars: Optional[int] = None,
                   rv_like_for_like: bool = True) -> str:
    """Is this a tape worth BUYING premium on? First match wins.

    These are VOL regimes, not direction: ``trend_buy`` means "long premium"
    (realised > implied) and it is only ever returned on **RV/IV evidence** —
    a wide range alone is not enough. The range branch returns ``trend``
    (the tape is expanding; direction-agnostic) so a 199%-range day with a
    dead vol ratio can never be read as "buy premium" again.

    ``bars`` is the number of intraday candles backing ``rv``. When it is below
    :data:`REGIME_MIN_BARS` the RV/IV ratio is not trusted (early-session RV is
    inflated by the tiny sample); ``None`` skips the guard so the pure function
    stays easy to unit-test.

    ``rv_like_for_like`` says whether ``rv`` already includes the overnight
    gap (i.e. it is a full-day figure comparable with a 24h implied vol). When
    it is ``False`` the RV branch is skipped entirely: a session-only realised
    vol is biased low and would read as "sell premium" on a perfectly normal
    session.
    """
    if range_pct is not None and range_pct < RANGE_SELL_BELOW_PCT:
        return "range_sell_premium"

    # A bleeding ATM straddle is direct evidence that long premium LOST money
    # today, so it vetoes "buy premium" BEFORE the range-expansion rule. On
    # 2026-10-16 a 157%-range tape with a −22.65% straddle was labelled
    # "BUY PREMIUM" by the range branch even though premium buyers were down
    # 22% — the bleed is the stronger signal.
    if straddle_pct is not None and straddle_pct <= STRADDLE_BLEED_PCT:
        return "range_sell_premium"

    ratio = rv_iv_ratio(rv, iv)
    trusted = (ratio is not None and rv_like_for_like
               and (bars is None or bars >= REGIME_MIN_BARS))
    if trusted:
        if ratio >= RV_IV_TREND:
            return "trend_buy"
        if ratio <= RV_IV_SELL:
            return "range_sell_premium"
    # Range expansion WITHOUT vol confirmation: a trend, not a premium verdict.
    if range_pct is not None and range_pct > RANGE_TREND_ABOVE_PCT:
        return "trend"
    return "neutral"


def _capped_straddle_pct(start: float, now: float) -> Optional[float]:
    """Straddle move in %, or ``None`` when the anchor premium is unusable.

    ``None`` when the open premium is below :data:`MIN_STRADDLE_OPEN_PTS`
    (two dead contracts cannot define a percentage). A move wider than
    :data:`STRADDLE_MAX_PCT` is a measurement artefact, so the displayed value
    is clamped to the cap rather than published as a 200% "move".
    """
    if not start or start < MIN_STRADDLE_OPEN_PTS:
        return None
    pct = (now / start - 1.0) * 100.0
    return round(max(-STRADDLE_MAX_PCT, min(STRADDLE_MAX_PCT, pct)), 2)


def straddle_from_tape(tape_rows: Optional[list[dict]]) -> tuple[
        Optional[float], Optional[float], Optional[float]]:
    """``(open, now, pct)`` ATM straddle premium change, within ONE instrument.

    The ATM strike rolls as spot moves, so a naive first-row/last-row diff
    compares two DIFFERENT contracts: on 2026-10-21 the tape's first row was
    the 23,000 straddle at 346.75 and the last row the 22,650 straddle at
    334.05 — a −4.41% "straddle change" that described nothing. Rows are
    therefore grouped by ``atm_strike`` and only rows of the SAME strike are
    ever compared.

    The group used is the one the LAST row belongs to (the strike that is ATM
    now). When that group holds a single observation the strike has just
    rolled and there is nothing to compare against → ``(None, None, None)``.

    Rows without an ``atm_strike`` share one group (old tapes recorded before
    the field existed), so the classic first/last read still works for them.
    """
    groups: dict[Optional[float], list[float]] = {}
    order: list[Optional[float]] = []
    for r in tape_rows or []:
        if not isinstance(r, dict):
            continue
        ce = _f((r or {}).get("atm_ce_ltp"))
        pe = _f((r or {}).get("atm_pe_ltp"))
        if ce is None or pe is None or ce <= 0 or pe <= 0:
            continue
        strike = _f((r or {}).get("atm_strike"))
        if strike is None or strike <= 0:
            strike = None
        if strike not in groups:
            groups[strike] = []
            order.append(strike)
        groups[strike].append(ce + pe)
    if not order:
        return None, None, None
    series = groups[order[-1]]
    if len(series) < 2:
        # The ATM strike just rolled — a single observation is not a change.
        return None, None, None
    start = series[0]
    now = series[-1]
    pct = _capped_straddle_pct(start, now)
    return round(start, 2), round(now, 2), pct


def straddle_from_reference(reference: Optional[dict], spot: Optional[float] = None,
                            ) -> tuple[
        Optional[float], Optional[float], Optional[float]]:
    """``(open, now, pct)`` for the PINNED ATM strike (see ``compute_reference``).

    The pinned strike is the day's FIRST ATM strike, so the comparison is
    always one contract against itself: its open premium (from the tape's
    first row) against its current price (from the chain). This is the only
    day-level straddle read that survives a strike roll — on 2026-10-21 it
    reads +16.86% where the naive first/last diff read −4.41%.

    ``(None, None, None)`` when the reference is stale or incomplete:

    * a premium is missing or effectively zero (a dead leg cannot anchor a
      move — 2026-11-03 pinned 23,550, held a PE at ₹0.05 and printed +97.2%
      purely because the CALL had gone ITM);
    * ``spot`` is supplied and the pinned strike is no longer the ATM (the
      strike rolled away, so one leg is deep ITM and the read is an artefact);
    * the open premium is below :data:`MIN_STRADDLE_OPEN_PTS`.

    A usable read is clamped to ±:data:`STRADDLE_MAX_PCT`.
    """
    if not isinstance(reference, dict):
        return None, None, None
    ce_open = _f(reference.get("ce_open"))
    pe_open = _f(reference.get("pe_open"))
    ce_ltp = _f(reference.get("ce_ltp"))
    pe_ltp = _f(reference.get("pe_ltp"))
    if None in (ce_open, pe_open, ce_ltp, pe_ltp):
        return None, None, None
    if min(ce_open, pe_open, ce_ltp, pe_ltp) < MIN_LEG_PREMIUM_PTS:
        return None, None, None
    if spot is not None:
        pinned = _f(reference.get("strike"))
        now_spot = _f(spot)
        if pinned is None or not pinned or not now_spot:
            return None, None, None
        max_dist = max(REFERENCE_MIN_ATM_DIST_PTS,
                       now_spot * REFERENCE_MAX_ATM_DIST_PCT)
        if abs(pinned - now_spot) > max_dist:
            return None, None, None
    start = ce_open + pe_open
    now = ce_ltp + pe_ltp
    pct = _capped_straddle_pct(start, now)
    if pct is None:
        return None, None, None
    return round(start, 2), round(now, 2), pct


def compute_regime(candles: Optional[list[dict]], baseline: Optional[float],
                   iv: Optional[float] = None,
                   tape_rows: Optional[list[dict]] = None,
                   reference: Optional[dict] = None,
                   prev_close: Optional[float] = None,
                   spot: Optional[float] = None) -> dict:
    """Range-vs-trend read from today's spot candles + baseline + ATM straddle.

    ``range_pts`` is measured over the SAME window as the baseline
    (09:15-12:30) so the ratio is like-for-like; the full-session range is
    emitted alongside as ``session_range_pts``.

    The straddle read prefers the PINNED-strike reference (one contract
    against itself, and only while that strike is still the ATM — see
    :func:`straddle_from_reference`) and falls back to the tape's ATM groups.

    ``prev_close`` (the previous session's close) makes the realised vol a
    full-day figure, so the RV/IV comparison is like-for-like with a 24h
    implied vol (see :func:`realized_vol_pct`). Without it the realised vol is
    session-only, the ratio is flagged ``rv_like_for_like: false`` and the
    verdict refuses to use it.
    """
    range_pts = intraday_range_pts(candles)
    full_range_pts = session_range_pts(candles)
    range_pct = None
    if range_pts is not None and baseline:
        range_pct = round(range_pts / baseline * 100.0, 2)
    rv = realized_vol_pct(candles, prev_close)
    bars = len(_closes(candles))
    gap_pct = overnight_gap_pct(candles, prev_close)
    like_for_like = gap_pct is not None
    straddle_open, straddle_now, straddle_pct = straddle_from_reference(
        reference, spot=spot)
    if straddle_pct is None:
        straddle_open, straddle_now, straddle_pct = straddle_from_tape(tape_rows)
    ratio = rv_iv_ratio(rv, iv)
    return {
        "verdict": regime_verdict(range_pct, rv, iv, straddle_pct, bars=bars,
                                   rv_like_for_like=like_for_like),
        "range_pts": range_pts,
        "range_baseline_pts": baseline,
        "range_pct": range_pct,
        "session_range_pts": full_range_pts,
        "rv": rv,
        "iv": iv,
        "rv_iv_ratio": (round(ratio, 3) if ratio is not None else None),
        # False when the overnight gap could not be added, i.e. the realised
        # vol is a session-only figure and NOT comparable with a 24h IV.
        "rv_like_for_like": like_for_like,
        "overnight_gap_pct": gap_pct,
        "bars": bars,
        "warmup": bars < REGIME_MIN_BARS,
        "straddle_open": straddle_open,
        "straddle_now": straddle_now,
        "straddle_pct": straddle_pct,
    }


def strength_verdict(score: int) -> str:
    if score >= 65:
        return "strong"
    if score <= 35:
        return "weak"
    return "neutral"


def compute_strength(candles: Optional[list[dict]],
                     spot: Optional[float] = None) -> dict:
    """EMA9/20/50 + Wilder RSI(14) + position-in-range, blended into a 0-100 score."""
    closes = _closes(candles)
    ema9 = ema(closes, 9) if len(closes) >= 9 else None
    ema20 = ema(closes, 20) if len(closes) >= 20 else None
    ema50 = ema(closes, 50) if len(closes) >= 50 else None
    rsi = rsi_wilder(closes, 14)
    hi, lo = _day_high_low(candles)
    spot_f = _f(spot)
    last = spot_f if spot_f is not None else (closes[-1] if closes else None)
    pos = None
    if last is not None and hi is not None and lo is not None and hi > lo:
        pos = min(1.0, max(0.0, (last - lo) / (hi - lo)))

    b1 = 1 if (last is not None and ema20 is not None and last > ema20) else 0
    b2 = 1 if (ema20 is not None and ema50 is not None and ema20 > ema50) else 0
    b3 = 1 if (rsi is not None and rsi > 55) else 0
    score = int(round(35 * b1 + 25 * b2 + 20 * b3 + 20 * (pos or 0.0)))
    score = max(0, min(100, score))
    return {
        "verdict": strength_verdict(score),
        "score": score,
        "ema9": round(ema9, 2) if ema9 is not None else None,
        "ema20": round(ema20, 2) if ema20 is not None else None,
        "ema50": round(ema50, 2) if ema50 is not None else None,
        "rsi": round(rsi, 2) if rsi is not None else None,
        "pos_in_range": round(pos, 4) if pos is not None else None,
    }


def median_session_range(candles: Optional[list[dict]], exclude_date: str,
                         start: str = SESSION_START, end: str = SESSION_END,
                         min_bars: int = MIN_SESSION_BARS) -> Optional[float]:
    """Median 09:15-12:30 high-low across qualifying prior sessions.

    Raw Upstox candles are ``[ts, open, high, low, close, volume, oi]``; only
    sessions with at least ``min_bars`` in-window bars are kept so half-days /
    sparse fetches do not poison the median. ``exclude_date`` (today) is
    always dropped.
    """
    by_day: dict[str, list[tuple[float, float]]] = {}
    for row in candles or []:
        try:
            ts = str(row[0])
            day, hhmm = ts[:10], ts[11:16]
            if not (start <= hhmm <= end):
                continue
            hi = _f(row[2])
            lo = _f(row[3])
        except (IndexError, TypeError, ValueError):
            continue
        if hi is None or lo is None:
            continue
        by_day.setdefault(day, []).append((hi, lo))
    ranges: list[float] = []
    for day, bars in by_day.items():
        if day == exclude_date or len(bars) < min_bars:
            continue
        ranges.append(max(b[0] for b in bars) - min(b[1] for b in bars))
    if not ranges:
        return None
    return round(float(statistics.median(ranges)), 2)


def normalize_candles(raw: Optional[list]) -> list[dict]:
    """Map raw Upstox candle rows to ``{time, open, high, low, close}``, ascending."""
    out: list[dict] = []
    for row in raw or []:
        try:
            out.append({
                "time": str(row[0]),
                "open": _f(row[1]),
                "high": _f(row[2]),
                "low": _f(row[3]),
                "close": _f(row[4]),
            })
        except (IndexError, TypeError):
            continue
    out.sort(key=lambda c: c["time"])
    return out


async def _fetch(path: str, params: Optional[dict] = None) -> dict:
    from api.options import fetch_upstox
    return await fetch_upstox(path, params)


def _extract_candles(payload: Any) -> list:
    try:
        data = (payload or {}).get("data") or {}
        candles = data.get("candles") or []
        return candles if isinstance(candles, list) else []
    except Exception:
        return []


async def get_baseline_range(today_str: str) -> Optional[float]:
    """Median prior-session 09:15-12:30 range; fetched once per process day.

    One historical call covers ``BASELINE_LOOKBACK_DAYS`` calendar days. The
    result (including a ``None`` failure) is memoised per date so the 30s
    ``/live`` poll never re-fetches history.
    """
    if _BASELINE_CACHE["date"] == today_str:
        return _BASELINE_CACHE["value"]
    value: Optional[float] = None
    try:
        value = await _fetch_baseline(today_str)
    except Exception:
        value = None
    _BASELINE_CACHE["date"] = today_str
    _BASELINE_CACHE["value"] = value
    return value


async def _fetch_baseline(today_str: str) -> Optional[float]:
    try:
        today = datetime.strptime(today_str, "%Y-%m-%d")
    except ValueError:
        return None
    from_date = (today - timedelta(days=BASELINE_LOOKBACK_DAYS)).strftime("%Y-%m-%d")
    enc = urllib.parse.quote(NIFTY_KEY, safe="")
    payload = await _fetch(
        f"/historical-candle/{enc}/1minute/{today_str}/{from_date}")
    return median_session_range(_extract_candles(payload), exclude_date=today_str)


async def get_hv30(today_str: str) -> Optional[float]:
    """30-session realised vol (vol points) from daily NIFTY closes.

    Memoised per date including failure — a missing upstream answer must not
    turn into a fresh HTTP call on every 30-second ``/live`` poll. The cone is
    built from the raw closes because ``realized_vol_cone("NIFTY")`` cannot
    resolve an index symbol to an instrument key (it returns ``empty_series``).
    """
    if _HV30_CACHE["date"] == today_str:
        return _HV30_CACHE["value"]
    value: Optional[float] = None
    try:
        value = await _fetch_hv30(today_str)
    except Exception:
        value = None
    _HV30_CACHE["date"] = today_str
    _HV30_CACHE["value"] = value
    return value


async def _fetch_hv30(today_str: str) -> Optional[float]:
    try:
        today = datetime.strptime(today_str, "%Y-%m-%d")
    except (ValueError, TypeError):
        return None
    from_date = (today - timedelta(days=90)).strftime("%Y-%m-%d")
    enc = urllib.parse.quote(NIFTY_KEY, safe="")
    from api.options_rv import rv_cone_from_closes

    for interval in ("day", "days/1", "day/1"):
        try:
            payload = await _fetch(
                f"/historical-candle/{enc}/{interval}/{today_str}/{from_date}")
        except Exception:
            continue
        candles = _extract_candles(payload)
        closes: list[float] = []
        for candle in candles:
            try:
                stamp = str(candle[0])
            except (IndexError, TypeError):
                continue
            # Daily candles are newest-first and the live session is partial —
            # including it would understate a 30-day standard deviation.
            if stamp[:10] == today_str:
                continue
            close = _f(candle[4])
            if close is not None and math.isfinite(close) and close > 0:
                closes.append(close)
        if len(closes) < 2:
            continue
        closes.reverse()  # rv_cone_from_closes expects oldest-first
        try:
            cone = rv_cone_from_closes(closes, tenors=(30,))
            buckets = cone.get("tenors") or []
            current = _f(buckets[0].get("current")) if buckets else None
        except Exception:
            current = None
        if current is not None and math.isfinite(current) and current > 0:
            return float(current)
    return None


async def get_intraday_candles(today_str: str,
                               ttl: int = INTRADAY_TTL_SEC) -> Optional[list[dict]]:
    """Today's 1-minute Nifty spot candles, cached ~``ttl`` seconds.

    The yfinance candles already in the report are 15-minute; the strength and
    regime blocks call for 1-minute granularity, which the Upstox intraday
    endpoint provides for the NSE index. Failure returns ``None`` (the caller
    falls back to the report's own candles).
    """
    now = time.time()
    if (_INTRADAY_CACHE["date"] == today_str
            and now - _INTRADAY_CACHE["ts"] < ttl
            and _INTRADAY_CACHE["value"]):
        return _INTRADAY_CACHE["value"]
    value: Optional[list[dict]] = None
    try:
        enc = urllib.parse.quote(NIFTY_KEY, safe="")
        payload = await _fetch(f"/historical-candle/intraday/{enc}/1minute")
        rows = normalize_candles(_extract_candles(payload))
        value = rows or None
    except Exception:
        value = None
    if value:
        _INTRADAY_CACHE.update(date=today_str, ts=now, value=value)
    return value


async def get_vix_block() -> Optional[dict]:
    """India VIX OHLC + change; cached ~``VIX_TTL_SEC`` seconds."""
    now = time.time()
    if _VIX_CACHE["value"] is not None and now - _VIX_CACHE["ts"] < VIX_TTL_SEC:
        return _VIX_CACHE["value"]
    value: Optional[dict] = None
    try:
        value = await _fetch_vix()
    except Exception:
        value = None
    if value is not None:
        _VIX_CACHE["ts"] = now
        _VIX_CACHE["value"] = value
    return value


async def _fetch_vix() -> Optional[dict]:
    payload = await _fetch("/market-quote/ohlc",
                           {"instrument_key": VIX_KEY, "interval": "1d"})
    data = (payload or {}).get("data")
    if not isinstance(data, dict) or not data:
        return None
    row = data.get("NSE_INDEX:India VIX")
    if row is None:
        row = next(iter(data.values()), None)
    if not isinstance(row, dict):
        return None
    ohlc = row.get("ohlc") or {}
    ltp = _f(row.get("last_price"))
    # `ohlc.close` is the CURRENT day's close — intraday it equals last_price, so
    # using it as the previous close made change_pct a structural 0.00%. Take the
    # prior session's close from the daily series instead, and if we still end up
    # with "prev == ltp" report no change at all rather than a fake flat 0.00%.
    close = await _fetch_vix_prev_close(ltp)
    if close is None:
        candidate = _f(ohlc.get("close"))
        close = candidate if (candidate and ltp and candidate != ltp) else None
    change = round((ltp / close - 1.0) * 100.0, 2) if ltp and close else None
    return {
        "ltp": round(ltp, 2) if ltp is not None else None,
        "prev_close": round(close, 2) if close is not None else None,
        "change_pct": change,
        "day_high": round(h, 2) if (h := _f(ohlc.get("high"))) is not None else None,
        "day_low": round(l, 2) if (l := _f(ohlc.get("low"))) is not None else None,
    }


async def _fetch_vix_prev_close(ltp: Optional[float] = None) -> Optional[float]:
    """Previous session's India VIX close.

    The market-quote OHLC endpoint cannot supply it (its ``close`` is today's).
    Daily candles come newest-first, and **the live session is not in the series
    until it closes**. So:
      * quote differs from the newest daily close → that candle *is* the
        previous session (intraday case);
      * quote equals the newest daily close → the quote is that completed
        session, and the previous close is the next older candle.
    """
    enc = urllib.parse.quote(VIX_KEY, safe="")
    today = datetime.now(config.IST).strftime("%Y-%m-%d")
    from_date = (datetime.now(config.IST) - timedelta(days=10)).strftime("%Y-%m-%d")
    # Upstox v2 daily is `/historical-candle/{key}/day/{to}/{from}` — no unit
    # segment (the `day/1` and `days/1` spellings both 404 with UDAPI100060).
    for interval in ("day", "days/1", "day/1"):
        try:
            payload = await _fetch(
                f"/historical-candle/{enc}/{interval}/{today}/{from_date}")
        except Exception:
            continue
        candles = _extract_candles(payload)
        if len(candles) >= 2:
            newest = _f(candles[0][4])
            live_session_missing = bool(
                ltp is not None and newest is not None and abs(ltp - newest) > 0.005
            )
            index = 0 if live_session_missing else 1
            try:
                value = _f(candles[index][4])
            except (IndexError, TypeError):
                value = None
            if value:
                return value
    return None


def clear_caches() -> None:
    """Reset the module-level caches (used by tests)."""
    _BASELINE_CACHE.update(date=None, value=None)
    _INTRADAY_CACHE.update(date=None, ts=0.0, value=None)
    _VIX_CACHE.update(ts=0.0, value=None)
    _HV30_CACHE.update(date=None, value=None)


def build_verdicts(*, rows: list[dict], spot: float, gex: Optional[dict],
                   candles: Optional[list[dict]],
                   tape_rows: Optional[list[dict]] = None,
                   baseline: Optional[float] = None,
                   vix: Optional[dict] = None,
                   reference: Optional[dict] = None,
                   prev_close: Optional[float] = None,
                   flow_bias: Optional[float] = None,
                   spot_change: Optional[float] = None) -> dict:
    """Return the four frozen blocks. Pure — all I/O happens in the fetchers.

    ``flow_bias`` is the signed session premium flow (₹ Cr, positive =
    bullish) — ``positioning.flow``, the raw signed-delta figure, not the
    class-weighted ``initiated``; it is threaded into the control block so
    writer labels require flow evidence. ``spot_change`` is the tape's 15m
    spot move from :func:`spot_change_from_tape` and gates the writer label's
    implied direction. Callers that do not supply it fall back to deriving it
    from ``tape_rows`` so no report path can skip the gate by omission.
    """
    if spot_change is None:
        spot_change = spot_change_from_tape(tape_rows)
    control = compute_control(rows or [], _f(spot, 0.0) or 0.0,
                              gex_regime=(gex or {}).get("regime"),
                              flow_bias=flow_bias, spot_change=spot_change)
    regime = compute_regime(candles=candles, baseline=baseline,
                            iv=_avg_iv(control), tape_rows=tape_rows,
                            reference=reference, prev_close=prev_close,
                            spot=_f(spot))
    strength = compute_strength(candles, spot=_f(spot))
    return {
        "control": control,
        "regime": regime,
        "vix": vix if vix is not None else _null_vix(),
        "strength": strength,
    }
