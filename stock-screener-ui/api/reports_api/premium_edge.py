"""Model-free forward and Black-76 fair-value read on the NIFTY chain.

Additive block attached only by :func:`api.reports_api.nifty._attach_verdicts`
(v1 deliberately does not touch the generic options report). It answers one
question — "are calls expensive?" — with a put-call-parity synthetic forward,
a Black-76 fair premium at 30-session realised vol, and richness percentages.

The entry point is pure: it never fetches, never touches the DB, and never
raises. Every numeric field is a finite float (rounded per the payload
contract) or ``None``; a missing/dead input degrades to ``None`` plus a short
warning code rather than a partial or fabricated number.

On expiry day (``dte == 0``) the one-session ``DTE_FLOOR_DAYS`` is invalid:
the contract has hours left, not a day, so a Black-76 fair would be about
twice the market and flip the rich/cheap sign, and a sqrt(t) expected move
would publish a full session's range. The block flags ``expiry_day`` and
suppresses all fair/rich fields plus the expected move, keeping the forward,
live premiums and the IV/HV vol read intact.
"""

from __future__ import annotations

import math
import statistics
from datetime import date, datetime
from typing import Any, Optional

import config

from api.options_conventions import DTE_FLOOR_DAYS

#: Forward window around spot (±2%) and the minimum number of strikes needed
#: before the median is trusted. One stale quote cannot move a median of 11.
FORWARD_WINDOW_PCT = 0.02
MIN_FORWARD_STRIKES = 5

_WARNINGS = ("hv_unavailable", "no_forward", "dead_quote", "expired",
             "dte_missing", "atm_missing", "stale_close", "no_live_row",
              "expiry_day", "live_expiry_missing")


def _finite(value: Any) -> Optional[float]:
    """Finite float or ``None`` — NaN/inf are failures, never values."""
    try:
        out = float(value)
    except Exception:
        return None
    return out if math.isfinite(out) else None


def _add(warnings: list[str], code: str) -> None:
    if code in _WARNINGS and code not in warnings:
        warnings.append(code)


def _is_frozen_row(row: Any) -> bool:
    """A tape row stamped by the CAS/spot-freeze window (15:15-15:40 IST)."""
    return bool(isinstance(row, dict) and (row.get("spot_frozen") or row.get("cas")))


def _last_tape_row(tape_rows: Any) -> Optional[dict]:
    """Newest tape row by ``t`` (never raises)."""
    try:
        rows = [r for r in (tape_rows or []) if isinstance(r, dict)]
    except Exception:
        return None
    return max(rows, key=lambda r: str(r.get("t") or ""), default=None)


def last_live_tape_row(tape_rows: Any) -> Optional[dict]:
    """Newest tape row carrying a PRE-CAS (live) spot, or ``None``.

    The recorder flags every row from 15:15 through the 15:40 F&O close as
    ``cas``/``spot_frozen``. The first part of that window still carries the
    continuous-session print (25,971.55 through 15:29 on 2026-11-30); the CAS
    close print (26,150.55) appears at 15:30. So a row being flagged is NOT
    the test — the last live row is the newest one whose spot differs from the
    final frozen print, even when earlier live rows exist before 15:15. A tape
    with no pre-CAS print at all has no live row: a fair value derived from it
    would mix the official close with stale option marks.
    """
    try:
        clean = [r for r in (tape_rows or [])
                 if isinstance(r, dict) and r.get("t")
                 and (_finite(r.get("spot")) or 0) > 0]
    except Exception:
        return None
    if not clean:
        return None
    clean.sort(key=lambda r: str(r["t"]))
    last = clean[-1]
    if not _is_frozen_row(last):
        return last
    final_spot = _finite(last.get("spot"))
    for row in reversed(clean[:-1]):
        if _finite(row.get("spot")) != final_spot:
            return row
    return None


def rows_from_tape_chain(chain: Any) -> list[dict]:
    """Tape ``chain`` cell -> the ``{strike, ce, pe}`` rows this block reads.

    A tape cell is ``[ce_ltp, pe_ltp, ce_oi, pe_oi, ce_vol, pe_vol]``. Only the
    premiums are needed here; a missing quote stays ``None`` so a dead leg can
    never become a real price. Never raises.
    """
    if not isinstance(chain, dict):
        return []
    out: list[dict] = []
    try:
        for key, cell in chain.items():
            strike = _finite(key)
            if strike is None or strike <= 0:
                continue
            if not isinstance(cell, (list, tuple)) or len(cell) < 2:
                continue
            out.append({
                "strike": strike,
                "ce": {"ltp": _finite(cell[0]), "bid_price": None, "ask_price": None},
                "pe": {"ltp": _finite(cell[1]), "bid_price": None, "ask_price": None},
            })
    except Exception:
        return []
    out.sort(key=lambda r: r["strike"])
    return out


def _quote(leg: Any) -> Optional[float]:
    """Usable premium: two-sided mid when available, else LTP.

    A one-sided book is not a mid, and a zero is never substituted for a
    missing price — a dead quote must stay absent so it cannot leak into the
    forward or the straddle.
    """
    if not isinstance(leg, dict):
        return None
    bid = _finite(leg.get("bid_price"))
    ask = _finite(leg.get("ask_price"))
    if bid is not None and ask is not None and bid > 0 and ask > 0:
        return (bid + ask) / 2.0
    ltp = _finite(leg.get("ltp"))
    return ltp if ltp is not None and ltp > 0 else None


def _leg_iv(leg: Any) -> Optional[float]:
    """IV from a chain leg, whichever shape the source exposed it in.

    The report's normalised chain flattens Upstox ``option_greeks.iv`` into a
    top-level ``iv``, but raw/fixture rows keep it nested. Read the flat field
    first, then the nested snake_case and camelCase spellings, so a chain that
    actually carries IV never leaves ``vol.atm_iv`` null. A non-positive or
    non-finite reading is absent, never a fabricated number.
    """
    if not isinstance(leg, dict):
        return None
    iv = _finite(leg.get("iv"))
    if iv is not None and iv > 0:
        return iv
    for key in ("option_greeks", "optionGreeks"):
        greeks = leg.get(key)
        if isinstance(greeks, dict):
            iv = _finite(greeks.get("iv"))
            if iv is not None and iv > 0:
                return iv
    return None


def _parse_date(value: Any) -> Optional[date]:
    """Accept ISO date/datetime strings, ``date`` and ``datetime`` objects."""
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        pass
    for fmt in ("%Y-%m-%d", "%Y%m%d"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


def _norm_cdf(x: float) -> float:
    """Standard normal CDF via ``math.erf`` — no scipy dependency."""
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _black76(forward: float, strike: float, sigma: float, t: float,
             is_call: bool) -> Optional[float]:
    """Black-76 premium on a forward (no r/q — they cancel into ``F``)."""
    try:
        if forward <= 0 or strike <= 0 or sigma <= 0 or t <= 0:
            return None
        vol_t = sigma * math.sqrt(t)
        d1 = (math.log(forward / strike) + 0.5 * sigma * sigma * t) / vol_t
        d2 = d1 - vol_t
        value = (forward * _norm_cdf(d1) - strike * _norm_cdf(d2)
                 if is_call else
                 strike * _norm_cdf(-d2) - forward * _norm_cdf(-d1))
        return value if math.isfinite(value) and value >= 0 else None
    except (ValueError, ZeroDivisionError, OverflowError):
        return None


def compute_premium_edge(rows: Any, spot: Any, expiry: Any,
                         session_date: Any, hv30: Any, *,
                         tape_rows: Any = None,
                         market_open: Optional[bool] = None,
                         regime_verdict: Any = None,
                         call_wall: Any = None,
                         put_wall: Any = None,
                         conflict_spot: Any = None) -> dict:
    """Derive the ``premium_edge`` block. Never raises; never partial-writes.

    After the close the report's spot is the official CAS print while the
    chain marks are from the last live read. Pricing those two together
    invents a large parity basis, so when ``tape_rows`` shows a frozen/CAS
    tail the block re-anchors itself to the last live tape row (spot, chain
    rows, ``as_of`` AND the row's own ``expiry``/date) and flags itself
    ``stale``. The expiry re-anchor matters after a weekly roll: pricing the
    old row's 0-DTE marks against the report's new 7-day expiry invents a
    huge fake "cheap". A tape row with no usable contract suppresses the
    time-dependent fields instead of mixing expiries. The UI decides how to
    label it; this function only makes the numbers internally consistent.

    ``conflict_spot`` is the spot used for the trend-conflict test: the
    REPORT's resolved spot (official close post-close), not the stale fair
    block's anchor. Defaults to the caller's ``spot`` argument so a caller
    that already passes the close keeps working without change. All new
    arguments are keyword-only and optional.
    """
    warnings: list[str] = []
    # Capture before re-anchoring the fair block to the last live tape row.
    report_spot = _finite(conflict_spot if conflict_spot is not None else spot)

    stale = (market_open is False
             or _is_frozen_row(_last_tape_row(tape_rows)))
    live_row: Optional[dict] = None
    no_live = False
    #: The stale tape row is written for the contract that was live then. If
    #: it cannot name that contract, no time-dependent number may be published
    #: against the report's (possibly rolled) expiry.
    suppress_fair = False
    #: ``(tape ATM strike, [IVs])`` from the last live row. The tape chain
    #: carries premiums but no greeks, so the row's own ATM IVs are the only
    #: vol read available on the stale path — and only valid for its strike.
    tape_ivs: Optional[tuple[Optional[float], list[float]]] = None
    as_of = datetime.now(config.IST).isoformat()
    as_of_mode = "live"
    if stale:
        _add(warnings, "stale_close")
        live_row = last_live_tape_row(tape_rows)
        if live_row is None:
            no_live = True
            _add(warnings, "no_live_row")
        else:
            tape_spot = _finite(live_row.get("spot"))
            if tape_spot is not None and tape_spot > 0:
                spot = tape_spot
            stamp = str(live_row.get("t") or "")
            if stamp:
                as_of = stamp
            as_of_mode = "stale_close"
            # The report's expiry may already have rolled to the next weekly
            # while this tape row still marks the contract that was live at
            # 15:27. Price the marks against THEIR OWN expiry/session — never
            # a 7-day T against 0-DTE premiums, which prints an absurd "cheap".
            live_expiry = _parse_date(live_row.get("expiry"))
            live_session = _parse_date(live_row.get("t"))
            if live_expiry is not None and live_session is not None:
                expiry = live_expiry.isoformat()
                session_date = live_session.isoformat()
            else:
                # No usable contract on the tape row: do not invent one, and
                # do not mix the report's expiry with these marks.
                suppress_fair = True
                _add(warnings, "live_expiry_missing")
            tape_chain = rows_from_tape_chain(live_row.get("chain"))
            if tape_chain:
                rows = tape_chain
            ivs_on_tape: list[float] = []
            for key in ("atm_ce_iv", "atm_pe_iv"):
                iv = _finite(live_row.get(key))
                if iv is not None and iv > 0:
                    ivs_on_tape.append(iv)
            if ivs_on_tape:
                tape_ivs = (_finite(live_row.get("atm_strike")), ivs_on_tape)

    spot_f = _finite(spot)
    conflict: Optional[str] = None
    if regime_verdict == "range_sell_premium" and report_spot is not None:
        cw = _finite(call_wall)
        pw = _finite(put_wall)
        if cw is not None and report_spot > cw:
            conflict = "spot_above_call_wall"
        elif pw is not None and report_spot < pw:
            conflict = "spot_below_put_wall"

    out: dict[str, Any] = {
        "as_of": as_of,
        "as_of_mode": as_of_mode,
        "spot": round(spot_f, 2) if spot_f is not None else None,
        "stale": stale,
        "trend_conflict": conflict is not None,
        "conflict": conflict,
        "expiry": str(expiry) if expiry is not None else None,
        "dte": None,
        "forward": {"value": None, "basis_pts": None, "basis_pct": None,
                    "strikes_used": 0},
        "vol": {"atm_iv": None, "hv30": None, "iv_hv": None,
                "expected_move_pts": None, "expected_move_pct": None,
                "source": None, "degraded": True},
        "atm": {"strike": None, "ce_ltp": None, "pe_ltp": None,
                "ce_fair": None, "pe_fair": None,
                "ce_rich_pct": None, "pe_rich_pct": None,
                "straddle_mkt": None, "straddle_fair": None,
                "straddle_rich_pct": None},
        "warnings": warnings,
    }
    vol = out["vol"]
    atm = out["atm"]

    # --- realised vol -------------------------------------------------------
    hv = _finite(hv30)
    if hv is None or hv <= 0:
        hv = None
        _add(warnings, "hv_unavailable")
    else:
        vol["hv30"] = round(hv, 2)
        vol["source"] = "rv_cone_30"
    vol["degraded"] = hv is None

    # --- time to expiry -----------------------------------------------------
    t: Optional[float] = None
    expiry_day = False
    try:
        exp_day = _parse_date(expiry)
        session_day = _parse_date(session_date)
        if exp_day is None or session_day is None:
            _add(warnings, "dte_missing")
        else:
            dte = (exp_day - session_day).days
            out["dte"] = dte
            if dte < 0:
                _add(warnings, "expired")
            else:
                if dte == 0:
                    # A one-day floor pretends an expiry a few hours away is a
                    # full session: Black-76 then roughly doubles the straddle
                    # and labels the live market "cheap". Flag the day and let
                    # the fair block suppress the comparison below.
                    expiry_day = True
                    _add(warnings, "expiry_day")
                t = max(dte, DTE_FLOOR_DAYS) / 365.0
    except Exception:
        _add(warnings, "dte_missing")

    clean: list[tuple[float, dict]] = []
    try:
        for row in rows or []:
            if not isinstance(row, dict):
                continue
            strike = _finite(row.get("strike"))
            if strike is not None and strike > 0:
                clean.append((strike, row))
    except Exception:
        clean = []

    if spot_f is None or spot_f <= 0:
        _add(warnings, "no_forward")
        _add(warnings, "atm_missing")
        return out
    if no_live:
        # No pre-CAS print means every mark in hand is post-close: publishing a
        # parity forward or a Black-76 fair against them would invent a number.
        return out

    # --- parity forward (median of near-ATM C+P-K) --------------------------
    forward_value: Optional[float] = None
    try:
        implied: list[float] = []
        for strike, row in clean:
            if abs(strike / spot_f - 1.0) > FORWARD_WINDOW_PCT:
                continue
            call = _quote(row.get("ce"))
            put = _quote(row.get("pe"))
            if call is None or put is None:
                continue
            implied.append(strike + call - put)
        if len(implied) >= MIN_FORWARD_STRIKES:
            candidate = float(statistics.median(implied))
            if math.isfinite(candidate) and candidate > 0:
                forward_value = candidate
                basis_pts = candidate - spot_f
                out["forward"] = {
                    "value": round(candidate, 2),
                    "basis_pts": round(basis_pts, 2),
                    "basis_pct": round(basis_pts / spot_f * 100.0, 3),
                    "strikes_used": len(implied),
                }
            else:
                _add(warnings, "no_forward")
        else:
            _add(warnings, "no_forward")
    except Exception:
        _add(warnings, "no_forward")

    # --- ATM selection ------------------------------------------------------
    try:
        best_both: Optional[tuple] = None
        best_one: Optional[tuple] = None
        for strike, row in clean:
            call = _quote(row.get("ce"))
            put = _quote(row.get("pe"))
            cand = (abs(strike - spot_f), strike, call, put, row)
            if call is not None and put is not None:
                if best_both is None or cand[0] < best_both[0]:
                    best_both = cand
            elif call is not None or put is not None:
                if best_one is None or cand[0] < best_one[0]:
                    best_one = cand
        chosen = best_both or best_one
        if chosen is None:
            _add(warnings, "atm_missing")
            return out

        _, strike, call, put, row = chosen
        if call is None or put is None:
            _add(warnings, "dead_quote")
        atm["strike"] = round(strike, 2)
        if call is not None:
            atm["ce_ltp"] = round(call, 2)
        if put is not None:
            atm["pe_ltp"] = round(put, 2)
        if call is not None and put is not None:
            atm["straddle_mkt"] = round(call + put, 2)

        # ATM IV is a points reading from the greeks, independent of the quote.
        ivs: list[float] = []
        for side in ("ce", "pe"):
            iv = _leg_iv(row.get(side))
            if iv is not None and iv > 0:
                ivs.append(iv)
        atm_iv = sum(ivs) / len(ivs) if ivs else None
        # The stale tape chain has premiums but no greeks. Its row-level ATM
        # IVs are usable ONLY when they belong to this strike — attributing a
        # rolled strike's IV here would fabricate the whole vol section.
        # A live chain reading always wins; never overwrite it.
        if atm_iv is None and tape_ivs is not None:
            tape_strike, tape_values = tape_ivs
            if tape_strike is None or round(tape_strike, 2) == round(strike, 2):
                atm_iv = sum(tape_values) / len(tape_values)
        if atm_iv is not None:
            vol["atm_iv"] = round(atm_iv, 2)
            if hv is not None:
                vol["iv_hv"] = round(atm_iv / hv, 3)
            # The expected move is sqrt(t) scaled, so it inherits the same
            # time fiction as the fair on expiry day or when the tape row's
            # contract is unknown. Keep the IV/HV reads but omit the move.
            if t is not None and not expiry_day and not suppress_fair:
                expected_move = spot_f * (atm_iv / 100.0) * math.sqrt(t)
                if math.isfinite(expected_move):
                    vol["expected_move_pts"] = round(expected_move, 2)
                    vol["expected_move_pct"] = round(
                        expected_move / spot_f * 100.0, 2)

        # --- Black-76 fairs on the parity forward ---------------------------
        # On expiry day the one-day time floor is a fiction: the option expires
        # in hours, so a full-session fair is ~2x the market and the richness
        # % would print "cheap" while IV/HV says rich. Suppress every fair and
        # rich field (they stay None) but keep the forward, the live premiums
        # and the vol read above — the UI labels this "expiry day — fair
        # comparison off". Never change the non-expiry path.
        if expiry_day or suppress_fair:
            return out
        if forward_value is None or hv is None or t is None:
            return out
        sigma = hv / 100.0
        ce_raw = _black76(forward_value, strike, sigma, t, True) if call is not None else None
        pe_raw = _black76(forward_value, strike, sigma, t, False) if put is not None else None
        if ce_raw is not None:
            atm["ce_fair"] = round(ce_raw, 2)
            if call is not None and ce_raw > 0:
                atm["ce_rich_pct"] = round((call / ce_raw - 1.0) * 100.0, 2)
        if pe_raw is not None:
            atm["pe_fair"] = round(pe_raw, 2)
            if put is not None and pe_raw > 0:
                atm["pe_rich_pct"] = round((put / pe_raw - 1.0) * 100.0, 2)
        if ce_raw is not None and pe_raw is not None:
            straddle_fair = ce_raw + pe_raw
            if math.isfinite(straddle_fair) and straddle_fair > 0:
                atm["straddle_fair"] = round(straddle_fair, 2)
                if atm["straddle_mkt"] is not None:
                    atm["straddle_rich_pct"] = round(
                        (atm["straddle_mkt"] / straddle_fair - 1.0) * 100.0, 2)
    except Exception:
        # The block is additive: a bad leg shape must never break /live.
        _add(warnings, "atm_missing")
    return out
