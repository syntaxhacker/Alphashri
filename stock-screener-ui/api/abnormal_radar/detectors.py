"""Pure, I/O-free abnormal-market-event detectors.

Each rule consumes plain dicts/lists (as produced by lane A's
``normalize_quote_entry``) and returns a notifier-style candidate dict or
``None``. No network, DB, clock or side effects. Text never labels cash order
queues as derivative positioning, never equates a zero ask with a confirmed
circuit limit, and never issues trade recommendations.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Optional, Sequence

from .config import THRESHOLDS

PROVENANCE_KEYS = ("source", "as_of", "delayed", "latency_seconds")


def _num(value: Any) -> Optional[float]:
    """Return a finite float, or None for missing/invalid/non-finite values."""
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _provenance(row: Optional[Mapping[str, Any]]) -> dict[str, Any]:
    src = row if isinstance(row, Mapping) else {}
    return {key: src.get(key) for key in PROVENANCE_KEYS}


def _base_caveats(row: Optional[Mapping[str, Any]]) -> list[str]:
    src = row if isinstance(row, Mapping) else {}
    caveats: list[str] = []
    if src.get("delayed") is True:
        caveats.append(str(THRESHOLDS["DELAYED_FEED_CAVEAT"]))
    latency = _num(src.get("latency_seconds"))
    if latency is not None and latency > float(THRESHOLDS["MAX_LATENCY_SEC"]):
        caveats.append(str(THRESHOLDS["STALE_LATENCY_CAVEAT"]))
    if not src.get("source") or not src.get("as_of"):
        caveats.append(str(THRESHOLDS["MISSING_PROVENANCE_CAVEAT"]))
    return caveats


def _date_key(row: Optional[Mapping[str, Any]]) -> str:
    as_of = (row or {}).get("as_of")
    return str(as_of)[:10] if as_of else "unknown"


def _entity_id(row: Optional[Mapping[str, Any]]) -> str:
    src = row if isinstance(row, Mapping) else {}
    return str(src.get("instrument_key") or src.get("symbol") or "unknown")


def _candidate(
    *,
    rule_id: str,
    quote: Optional[Mapping[str, Any]],
    severity: str,
    direction: str,
    title: str,
    body: str,
    evidence: Mapping[str, Any],
    dedupe_key: str,
    caveats: Sequence[str] = (),
) -> dict[str, Any]:
    prov = _provenance(quote)
    merged_evidence = {**prov, **dict(evidence)}
    return {
        "rule_id": rule_id,
        "event_type": rule_id,
        "entity_kind": "symbol",
        "entity_id": _entity_id(quote),
        "symbol": (quote or {}).get("symbol"),
        "severity": severity,
        "direction": direction,
        "title": title,
        "body": body,
        "evidence": merged_evidence,
        "dedupe_key": dedupe_key,
        "occurred_at": prov["as_of"],
        "caveats": list(dict.fromkeys(caveats)),
    }


def _dedupe(rule_id: str, quote: Optional[Mapping[str, Any]], suffix: str = "") -> str:
    parts = (rule_id, _entity_id(quote), _date_key(quote), suffix)
    return ":".join(part for part in parts if part)


def _severity_for_score(score: float) -> str:
    if score >= float(THRESHOLDS["SCORE_CRITICAL_MIN"]):
        return "critical"
    if score >= float(THRESHOLDS["SCORE_HIGH_MIN"]):
        return "high"
    if score >= float(THRESHOLDS["SCORE_WARNING_MIN"]):
        return "warning"
    return "info"


def detect_circuit_lock(
    quote: Mapping[str, Any], prev_quote: Optional[Mapping[str, Any]] = None
) -> Optional[dict[str, Any]]:
    """Confirmed cash-equity circuit lock at the exchange limit price."""
    status = str(quote.get("circuit_status") or "none").lower()
    ltp = _num(quote.get("ltp"))
    lower = _num(quote.get("lower_circuit_limit"))
    upper = _num(quote.get("upper_circuit_limit"))
    change_pct = _num(quote.get("change_pct"))
    tolerance = float(THRESHOLDS["CIRCUIT_PRICE_TOLERANCE_PCT"]) / 100.0

    is_lower = (
        status == "lower"
        and lower is not None
        and ltp is not None
        and abs(ltp - lower) <= abs(lower) * tolerance
    )
    is_upper = (
        status == "upper"
        and upper is not None
        and ltp is not None
        and abs(ltp - upper) <= abs(upper) * tolerance
    )
    if not (is_lower or is_upper):
        return None

    limit = lower if is_lower else upper
    direction = "bearish" if is_lower else "bullish"
    abs_change = abs(change_pct) if change_pct is not None else 0.0
    if abs_change >= float(THRESHOLDS["CIRCUIT_LOCK_SEVERE_DROP_PCT"]):
        severity = "critical"
    elif abs_change >= float(THRESHOLDS["CIRCUIT_LOCK_CRITICAL_DROP_PCT"]):
        severity = "high"
    else:
        severity = "warning"

    buy_qty = _num(quote.get("total_buy_quantity")) or 0.0
    sell_qty = _num(quote.get("total_sell_quantity")) or 0.0
    side_label = "lower" if is_lower else "upper"
    symbol = quote.get("symbol") or _entity_id(quote)
    body = (
        f"{symbol} locked at the {side_label} circuit limit ₹{limit:g} "
        f"(ltp ₹{ltp:g}, {change_pct:+.2f}% vs prev close); resting cash "
        f"book shows {buy_qty:g} shares on the bid queue and {sell_qty:g} "
        f"shares on the sell queue."
    )
    evidence: dict[str, Any] = {
        "symbol": symbol,
        "circuit_status": status,
        "ltp": ltp,
        "limit_price": limit,
        "lower_circuit_limit": lower,
        "upper_circuit_limit": upper,
        "change_pct": change_pct,
        "prev_close": _num(quote.get("prev_close")),
        "total_buy_quantity": buy_qty,
        "total_sell_quantity": sell_qty,
    }
    if prev_quote:
        evidence["prev_ltp"] = _num(prev_quote.get("ltp"))
        evidence["prev_circuit_status"] = prev_quote.get("circuit_status")
    return _candidate(
        rule_id="circuit_lock",
        quote=quote,
        severity=severity,
        direction=direction,
        title=f"{symbol} {side_label} circuit lock at ₹{limit:g}",
        body=body,
        evidence=evidence,
        dedupe_key=_dedupe("circuit_lock", quote, side_label),
        caveats=[*_base_caveats(quote), str(THRESHOLDS["CASH_BOOK_CAVEAT"])],
    )


def detect_queue_imbalance(
    quote: Mapping[str, Any], avg_minute_volume: Optional[float] = None
) -> Optional[dict[str, Any]]:
    """One-sided resting cash order book (never described as shorts)."""
    buy = _num(quote.get("total_buy_quantity"))
    sell = _num(quote.get("total_sell_quantity"))
    if buy is None or sell is None:
        return None
    total = buy + sell
    if total <= 0:
        return None

    buy_share = buy / total
    sell_share = sell / total
    max_minority_share = float(THRESHOLDS["MAX_BUY_SHARE_RATIO"])
    dominant_side = "bid" if buy >= sell else "offer"
    dominant_shares = max(buy, sell)
    dominant_share = max(buy_share, sell_share)
    if dominant_share < 1.0 - max_minority_share:
        return None
    if dominant_shares < float(THRESHOLDS["MIN_QUEUE_SHARES"]):
        return None

    avg = _num(avg_minute_volume)
    ratio: Optional[float] = None
    if avg is not None and avg > 0:
        ratio = dominant_shares / avg
        if ratio < float(THRESHOLDS["MIN_QUEUE_VS_AVG_MIN_VOL"]):
            return None

    severity = (
        "critical"
        if dominant_shares >= float(THRESHOLDS["QUEUE_CRITICAL_SHARES"])
        and dominant_share >= float(THRESHOLDS["QUEUE_HIGH_SHARE_RATIO"])
        else "high"
    )
    symbol = quote.get("symbol") or _entity_id(quote)
    direction = "bullish" if dominant_side == "bid" else "bearish"
    body = (
        f"{symbol} resting cash book is one-sided: {dominant_shares:g} shares "
        f"on the {dominant_side} queue ({dominant_share * 100:.1f}% of visible "
        f"quantity, bid share {buy_share * 100:.1f}%)"
    )
    if ratio is not None:
        body += f", {ratio:.1f}x average minute volume."
    else:
        body += "; average minute volume unavailable."

    caveats = [*_base_caveats(quote), str(THRESHOLDS["CASH_BOOK_CAVEAT"])]
    if ratio is None:
        caveats.append(str(THRESHOLDS["NO_AVG_VOLUME_CAVEAT"]))
    return _candidate(
        rule_id="queue_imbalance",
        quote=quote,
        severity=severity,
        direction=direction,
        title=f"{symbol} one-sided cash book ({dominant_side} queue)",
        body=body,
        evidence={
            "symbol": symbol,
            "total_buy_quantity": buy,
            "total_sell_quantity": sell,
            "buy_share": buy_share,
            "sell_share": sell_share,
            "dominant_side": dominant_side,
            "dominant_queue_shares": dominant_shares,
            "best_bid_qty": _num(quote.get("best_bid_qty")),
            "best_ask_qty": _num(quote.get("best_ask_qty")),
            "avg_minute_volume": avg,
            "queue_vs_avg_min_vol": ratio,
            "relative_volume": ratio,
            "max_buy_share_ratio": max_minority_share,
            "min_queue_shares": float(THRESHOLDS["MIN_QUEUE_SHARES"]),
            "min_queue_vs_avg_min_vol": float(THRESHOLDS["MIN_QUEUE_VS_AVG_MIN_VOL"]),
        },
        dedupe_key=_dedupe("queue_imbalance", quote, dominant_side),
        caveats=caveats,
    )


def detect_vwap_dislocation(quote: Mapping[str, Any]) -> Optional[dict[str, Any]]:
    """Price dislocation below VWAP beyond the calibrated threshold."""
    ltp = _num(quote.get("ltp"))
    vwap = _num(quote.get("vwap"))
    if ltp is None or vwap is None or vwap <= 0:
        return None
    dislocation_pct = (ltp - vwap) / vwap * 100.0
    threshold = float(THRESHOLDS["MIN_VWAP_DISLOCATION_PCT"])
    if dislocation_pct > threshold:
        return None

    severe_threshold = threshold * float(THRESHOLDS["VWAP_CRITICAL_MULTIPLE"])
    severity = "critical" if dislocation_pct <= severe_threshold else "high"
    symbol = quote.get("symbol") or _entity_id(quote)
    change_pct = _num(quote.get("change_pct"))
    change_text = f"{change_pct:+.2f}%" if change_pct is not None else "unavailable"
    body = (
        f"{symbol} ltp ₹{ltp:g} is {dislocation_pct:.2f}% versus session VWAP "
        f"₹{vwap:g} (threshold {threshold:.1f}%), with day change "
        f"{change_text}."
    )
    return _candidate(
        rule_id="vwap_dislocation",
        quote=quote,
        severity=severity,
        direction="bearish" if dislocation_pct < 0 else "bullish",
        title=f"{symbol} {dislocation_pct:.1f}% below VWAP",
        body=body,
        evidence={
            "symbol": symbol,
            "ltp": ltp,
            "vwap": vwap,
            "dislocation_pct": dislocation_pct,
            "threshold_pct": threshold,
            "change_pct": _num(quote.get("change_pct")),
        },
        dedupe_key=_dedupe("vwap_dislocation", quote),
        caveats=_base_caveats(quote),
    )


def detect_circuit_step_sequence(
    candles_1m: Sequence[Sequence[Any]],
    prev_close: float,
    lower_band_pcts: Sequence[float] = (5, 10, 15, 20, 28),
) -> Optional[dict[str, Any]]:
    """Distinct descending flat price plateaus in 1m candles (circuit steps)."""
    base = _num(prev_close)
    if base is None or base <= 0 or not candles_1m:
        return None

    flat_tol = float(THRESHOLDS["STEP_FLAT_RANGE_PCT"])
    cluster_tol = float(THRESHOLDS["STEP_CLUSTER_TOL_PCT"])
    min_gap = float(THRESHOLDS["STEP_MIN_GAP_PCT"])
    min_drop = float(THRESHOLDS["STEP_MIN_DROP_FROM_PREV_CLOSE_PCT"])
    bands = [float(pct) for pct in lower_band_pcts]

    raw_plateaus: list[dict[str, Any]] = []
    for candle in candles_1m:
        if not isinstance(candle, (list, tuple)) or len(candle) < 6:
            continue
        ts, o, h, l, c, v = candle[:6]
        values = [_num(x) for x in (o, h, l, c)]
        if any(value is None for value in values):
            continue
        o_val, h_val, l_val, c_val = values
        if c_val <= 0 or h_val < l_val:
            continue
        drop_pct = (base - c_val) / base * 100.0
        if drop_pct < min_drop:
            continue
        if (h_val - l_val) / c_val * 100.0 > flat_tol:
            continue
        price = l_val
        volume = _num(v) or 0.0
        if (
            raw_plateaus
            and abs(price - raw_plateaus[-1]["price"])
            / raw_plateaus[-1]["price"]
            * 100.0
            <= cluster_tol
        ):
            current = raw_plateaus[-1]
            current["last_ts"] = ts
            current["bars"] += 1
            current["price"] = min(current["price"], price)
            current["volume"] += volume
            current["min_low"] = min(current["min_low"], l_val)
            current["max_high"] = max(current["max_high"], h_val)
        else:
            raw_plateaus.append(
                {
                    "price": price,
                    "first_ts": ts,
                    "last_ts": ts,
                    "bars": 1,
                    "volume": volume,
                    "min_low": l_val,
                    "max_high": h_val,
                }
            )

    steps: list[dict[str, Any]] = []
    for plateau in raw_plateaus:
        if steps:
            gap_pct = (steps[-1]["price"] - plateau["price"]) / steps[-1]["price"] * 100.0
            if gap_pct < min_gap:
                continue
        price = plateau["price"]
        nearest_band = min(bands, key=lambda band: abs(base * (1.0 - band / 100.0) - price))
        steps.append(
            {
                "price": price,
                "first_ts": plateau["first_ts"],
                "last_ts": plateau["last_ts"],
                "bars": plateau["bars"],
                "volume": plateau["volume"],
                "low": plateau["min_low"],
                "high": plateau["max_high"],
                "drop_from_prev_close_pct": (base - price) / base * 100.0,
                "nearest_band_pct": nearest_band,
            }
        )

    if len(steps) < int(THRESHOLDS["MIN_CIRCUIT_STEPS"]):
        return None
    severity = (
        "critical"
        if len(steps) >= int(THRESHOLDS["STEP_CRITICAL_COUNT"])
        else "high"
    )
    first_price = steps[0]["price"]
    last_price = steps[-1]["price"]
    body = (
        f"{len(steps)} distinct descending flat price plateaus from "
        f"prev close ₹{base:g}: ₹{first_price:g} → ₹{last_price:g} "
        f"({steps[-1]['drop_from_prev_close_pct']:.1f}% below prev close), "
        f"consistent with successive lower circuit bands."
    )
    return _candidate(
        rule_id="circuit_step_sequence",
        quote={"as_of": steps[-1]["last_ts"]},
        severity=severity,
        direction="bearish",
        title=f"{len(steps)} descending circuit-band price steps",
        body=body,
        evidence={
            "step_count": len(steps),
            "steps": steps,
            "prev_close": base,
            "lower_band_pcts": list(lower_band_pcts),
            "first_step_price": first_price,
            "last_step_price": last_price,
            "first_ts": steps[0]["first_ts"],
            "last_ts": steps[-1]["last_ts"],
        },
        dedupe_key=f"circuit_step_sequence:candles:{_date_key({'as_of': steps[-1]['last_ts']})}:{len(steps)}",
        caveats=[str(THRESHOLDS["STEP_INFERENCE_CAVEAT"])],
    )


def detect_fno_debut(
    futures_quote: Mapping[str, Any], chain_rows: Optional[Sequence[Mapping[str, Any]]] = None
) -> Optional[dict[str, Any]]:
    """Fresh F&O open interest where previous OI was exactly zero."""
    previous_oi = _num(futures_quote.get("previous_oi"))
    oi = _num(futures_quote.get("oi"))
    if previous_oi != 0.0 or oi is None or oi <= 0:
        return None

    change_pct = _num(futures_quote.get("change_pct"))
    direction = (
        "bearish"
        if change_pct is not None
        and change_pct <= -float(THRESHOLDS["MIN_ABS_CHANGE_PCT"])
        else "neutral"
    )
    instrument = futures_quote.get("symbol") or _entity_id(futures_quote)
    f_ltp = _num(futures_quote.get("ltp"))
    f_volume = _num(futures_quote.get("volume"))
    body = (
        f"{instrument} open interest debuted at {oi:g} from previous_oi=0 "
        f"(ltp {'₹' + format(f_ltp, 'g') if f_ltp is not None else 'unavailable'}, "
        f"volume {format(f_volume, 'g') if f_volume is not None else 'unavailable'}); "
        f"all OI is fresh."
    )
    return _candidate(
        rule_id="fno_debut",
        quote=futures_quote,
        severity="high",
        direction=direction,
        title=f"{instrument} F&O OI debut ({oi:g})",
        body=body,
        evidence={
            "instrument_key": futures_quote.get("instrument_key"),
            "symbol": instrument,
            "oi": oi,
            "previous_oi": previous_oi,
            "ltp": _num(futures_quote.get("ltp")),
            "prev_close": _num(futures_quote.get("prev_close")),
            "change_pct": change_pct,
            "volume": _num(futures_quote.get("volume")),
            "total_buy_quantity": _num(futures_quote.get("total_buy_quantity")),
            "total_sell_quantity": _num(futures_quote.get("total_sell_quantity")),
            "lower_circuit_limit": _num(futures_quote.get("lower_circuit_limit")),
            "chain_rows_count": len(chain_rows or []),
        },
        dedupe_key=_dedupe("fno_debut", futures_quote),
        caveats=[*_base_caveats(futures_quote), str(THRESHOLDS["DEBUT_BASELINE_CAVEAT"])],
    )


def detect_put_one_sided(
    chain_rows: Sequence[Mapping[str, Any]], lot_size: float = THRESHOLDS["LOT_SIZE_FNO"]
) -> Optional[dict[str, Any]]:
    """PE strikes with no resting ask, deep bid queues and repriced premiums."""
    lot = _num(lot_size) or float(THRESHOLDS["LOT_SIZE_FNO"])
    min_bid_qty = float(THRESHOLDS["MIN_PE_BID_LOTS"]) * lot
    min_multiple = float(THRESHOLDS["MIN_PE_LTP_MULTIPLE"])
    zero_tol = float(THRESHOLDS["PE_ZERO_ASK_TOLERANCE"])

    qualifying: list[dict[str, Any]] = []
    for row in chain_rows or []:
        if not isinstance(row, Mapping):
            continue
        pe = row.get("pe") or {}
        if not isinstance(pe, Mapping):
            continue
        ask_qty = _num(pe.get("ask_qty")) or 0.0
        bid_qty = _num(pe.get("bid_qty")) or 0.0
        ltp = _num(pe.get("ltp"))
        close_price = _num(pe.get("close_price"))
        if ask_qty > zero_tol or bid_qty < min_bid_qty:
            continue
        if ltp is None or close_price is None or close_price <= 0:
            continue
        multiple = ltp / close_price
        if multiple < min_multiple:
            continue
        qualifying.append(
            {
                "strike": _num(row.get("strike")),
                "bid_qty": bid_qty,
                "ask_qty": ask_qty,
                "bid_price": _num(pe.get("bid_price")),
                "ltp": ltp,
                "close_price": close_price,
                "ltp_multiple": multiple,
                "bid_lots": bid_qty / lot,
            }
        )

    if len(qualifying) < int(THRESHOLDS["MIN_PE_STRIKES"]):
        return None
    strikes = [item["strike"] for item in qualifying]
    strike_keys = [str(item["strike"]) for item in qualifying]
    severity = (
        "critical"
        if len(qualifying) >= int(THRESHOLDS["PE_ONESIDED_CRITICAL_STRIKES"])
        else "high"
    )
    body = (
        f"PE quotes at {len(qualifying)} strikes ({', '.join(strike_keys)}) show "
        f"no resting ask with bid queues ≥ "
        f"{float(THRESHOLDS['MIN_PE_BID_LOTS']):g} lots and LTP ≥ "
        f"{min_multiple:g}x prior close."
    )
    return _candidate(
        rule_id="put_one_sided",
        quote={},
        severity=severity,
        direction="bearish",
        title=f"One-sided PE quotes at {len(qualifying)} strikes",
        body=body,
        evidence={
            "qualifying_count": len(qualifying),
            "qualifying_strikes": qualifying,
            "strikes": strikes,
            "min_pe_bid_lots": float(THRESHOLDS["MIN_PE_BID_LOTS"]),
            "min_pe_bid_qty": min_bid_qty,
            "min_pe_ltp_multiple": min_multiple,
            "lot_size": lot,
        },
        dedupe_key=f"put_one_sided:chain:{','.join(strike_keys)}",
        caveats=[str(THRESHOLDS["ZERO_ASK_CAVEAT"])],
    )


def detect_call_write_wall(
    chain_rows: Sequence[Mapping[str, Any]], lot_size: float = THRESHOLDS["LOT_SIZE_FNO"]
) -> Optional[dict[str, Any]]:
    """CE strike whose OI dwarfs same-strike PE OI above the wall ratio."""
    lot = _num(lot_size) or float(THRESHOLDS["LOT_SIZE_FNO"])
    ratio_min = float(THRESHOLDS["CE_OI_WALL_RATIO"])
    min_oi = float(THRESHOLDS["MIN_CE_WALL_OI_LOTS"]) * lot

    walls: list[dict[str, Any]] = []
    for row in chain_rows or []:
        if not isinstance(row, Mapping):
            continue
        ce = row.get("ce") or {}
        pe = row.get("pe") or {}
        ce_oi = _num(ce.get("oi")) if isinstance(ce, Mapping) else None
        pe_oi = _num(pe.get("oi")) if isinstance(pe, Mapping) else None
        if ce_oi is None or ce_oi < min_oi:
            continue
        denom = max(pe_oi if pe_oi is not None else 0.0, lot)
        ratio = ce_oi / denom
        if ratio < ratio_min:
            continue
        ce_map = ce if isinstance(ce, Mapping) else {}
        walls.append(
            {
                "strike": _num(row.get("strike")),
                "ce_oi": ce_oi,
                "pe_oi": pe_oi,
                "oi_ratio": ratio,
                "ce_oi_lots": ce_oi / lot,
                "ce_volume": _num(ce_map.get("volume")),
                "ce_ltp": _num(ce_map.get("ltp")),
                "ce_close_price": _num(ce_map.get("close_price")),
                "ce_bid_qty": _num(ce_map.get("bid_qty")),
                "ce_ask_qty": _num(ce_map.get("ask_qty")),
            }
        )

    if not walls:
        return None
    wall = max(walls, key=lambda item: item["oi_ratio"])
    strike = wall["strike"]
    body = (
        f"CE OI wall at strike {strike:g}: {wall['ce_oi']:g} CE OI versus "
        f"{wall['pe_oi']:g} PE OI ({wall['oi_ratio']:.1f}x ≥ "
        f"{ratio_min:g}x), CE premium {wall['ce_ltp']:g} vs prior close "
        f"{wall['ce_close_price']:g}."
    )
    return _candidate(
        rule_id="call_write_wall",
        quote={},
        severity="high",
        direction="bearish",
        title=f"CE OI wall at strike {strike:g} ({wall['oi_ratio']:.1f}x PE OI)",
        body=body,
        evidence={
            "strike": strike,
            "ce_oi": wall["ce_oi"],
            "pe_oi": wall["pe_oi"],
            "oi_ratio": wall["oi_ratio"],
            "ce_oi_lots": wall["ce_oi_lots"],
            "ce_volume": wall["ce_volume"],
            "ce_ltp": wall["ce_ltp"],
            "ce_close_price": wall["ce_close_price"],
            "ce_bid_qty": wall["ce_bid_qty"],
            "ce_ask_qty": wall["ce_ask_qty"],
            "wall_count": len(walls),
            "walls": walls,
            "ce_oi_wall_ratio": ratio_min,
            "lot_size": lot,
        },
        dedupe_key=f"call_write_wall:chain:{strike:g}",
        caveats=[str(THRESHOLDS["OI_RATIO_CAVEAT"])],
    )


def detect_bearish_oi_flow(
    quote: Mapping[str, Any], positioning: Mapping[str, Any]
) -> Optional[dict[str, Any]]:
    """Bearish initiated positioning flow with debut-baseline honesty."""
    verdict = str(positioning.get("verdict") or "").strip().lower()
    initiated_cr = _num(positioning.get("initiated_cr"))
    lean_pct = _num(positioning.get("lean_pct"))
    if verdict != "bearish" or initiated_cr is None or initiated_cr >= 0:
        return None
    if lean_pct is None or lean_pct < float(THRESHOLDS["MIN_BEARISH_LEAN_PCT"]):
        return None

    symbol = quote.get("symbol") or _entity_id(quote)
    severity = (
        "critical"
        if initiated_cr <= float(THRESHOLDS["BEARISH_INITIATED_CRITICAL_CR"])
        else "high"
    )
    biggest_move = positioning.get("biggest_move")
    body = (
        f"{symbol} initiated positioning is bearish ({initiated_cr:+.2f} cr, "
        f"{lean_pct:.1f}% lean)"
    )
    if isinstance(biggest_move, Mapping) and biggest_move:
        body += (
            f"; largest move {biggest_move.get('strike')} "
            f"{biggest_move.get('side')}."
        )
    else:
        body += "."

    caveats = _base_caveats(quote)
    if _num(quote.get("previous_oi")) == 0.0:
        caveats.append(str(THRESHOLDS["DEBUT_BASELINE_CAVEAT"]))
    return _candidate(
        rule_id="bearish_oi_flow",
        quote=quote,
        severity=severity,
        direction="bearish",
        title=f"{symbol} bearish initiated flow ({initiated_cr:+.1f} cr)",
        body=body,
        evidence={
            "symbol": symbol,
            "verdict": verdict,
            "initiated_cr": initiated_cr,
            "lean_pct": lean_pct,
            "biggest_move": biggest_move,
            "oi": _num(quote.get("oi")),
            "previous_oi": _num(quote.get("previous_oi")),
            "change_pct": _num(quote.get("change_pct")),
            "ltp": _num(quote.get("ltp")),
        },
        dedupe_key=_dedupe("bearish_oi_flow", quote),
        caveats=caveats,
    )


def score_anomalies(candidates: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """Aggregate candidates into a bounded 0-100 anomaly score and tags."""
    weights = THRESHOLDS["SCORE_SEVERITY_POINTS"]
    if not isinstance(weights, Mapping):
        weights = {}
    bonus = float(THRESHOLDS["SCORE_REL_VOLUME_BONUS"])
    min_rel = float(THRESHOLDS["MIN_REL_VOLUME"])
    total = 0.0
    tags: set[str] = set()
    for candidate in candidates or []:
        rule_id = candidate.get("rule_id") or candidate.get("event_type")
        if rule_id:
            tags.add(str(rule_id))
        total += float(weights.get(candidate.get("severity", "info"), 0))
        evidence = candidate.get("evidence")
        if isinstance(evidence, Mapping):
            rel_vol = _num(evidence.get("relative_volume"))
            if rel_vol is not None and rel_vol >= min_rel:
                total += bonus
    score = min(int(round(total)), int(THRESHOLDS["SCORE_CAP"]))
    return {
        "score": score,
        "severity": _severity_for_score(score),
        "tags": sorted(tags),
    }


def detect_all(
    quote: Mapping[str, Any],
    *,
    prev_quote: Optional[Mapping[str, Any]] = None,
    avg_minute_volume: Optional[float] = None,
    candles_1m: Optional[Sequence[Sequence[Any]]] = None,
    prev_close: Optional[float] = None,
    futures_quote: Optional[Mapping[str, Any]] = None,
    chain_rows: Optional[Sequence[Mapping[str, Any]]] = None,
    positioning: Optional[Mapping[str, Any]] = None,
    benchmark_change_pct: Optional[float] = None,
) -> dict[str, Any]:
    """Run every applicable rule and attach shared provenance/context caveats."""
    candidates: list[dict[str, Any]] = []
    rules = (
        detect_circuit_lock(quote, prev_quote=prev_quote),
        detect_queue_imbalance(quote, avg_minute_volume=avg_minute_volume),
        detect_vwap_dislocation(quote),
    )
    candidates.extend(item for item in rules if item is not None)

    base_prev_close = _num(prev_close) if prev_close is not None else _num(quote.get("prev_close"))
    if candles_1m and base_prev_close is not None:
        steps = detect_circuit_step_sequence(candles_1m, base_prev_close)
        if steps is not None:
            symbol = _entity_id(quote)
            steps["symbol"] = symbol
            steps["dedupe_key"] = f"circuit_step_sequence:{symbol}:{_date_key(quote)}:{steps['evidence']['step_count']}"
            candidates.append(steps)

    if futures_quote:
        debut = detect_fno_debut(futures_quote, chain_rows)
        if debut is not None:
            candidates.append(debut)
    if chain_rows:
        for chain_candidate in (
            detect_put_one_sided(chain_rows),
            detect_call_write_wall(chain_rows),
        ):
            if chain_candidate is not None:
                candidates.append(chain_candidate)
    if positioning:
        flow = detect_bearish_oi_flow(quote, positioning)
        if flow is not None:
            candidates.append(flow)

    quote_prov = _provenance(quote)
    for candidate in candidates:
        evidence = dict(candidate["evidence"])
        for key, value in quote_prov.items():
            if evidence.get(key) is None and value is not None:
                evidence[key] = value
        candidate["evidence"] = evidence
        if candidate["occurred_at"] is None:
            candidate["occurred_at"] = quote_prov["as_of"]
        for caveat in _base_caveats(quote):
            if caveat not in candidate["caveats"]:
                candidate["caveats"].append(caveat)

    change_pct = _num(quote.get("change_pct"))
    benchmark = _num(benchmark_change_pct)
    idiosyncratic = (
        benchmark is not None
        and benchmark >= float(THRESHOLDS["BENCHMARK_STRONG_UP_PCT"])
        and change_pct is not None
        and change_pct <= -float(THRESHOLDS["MIN_ABS_CHANGE_PCT"])
    )
    market_context: Optional[dict[str, Any]] = None
    if idiosyncratic:
        caveat = (
            f"{THRESHOLDS['MARKET_CONTEXT_CAVEAT_PREFIX']} benchmark "
            f"{benchmark:+.2f}% while {quote.get('symbol') or _entity_id(quote)} "
            f"{change_pct:+.2f}%; idiosyncratic shock, not a market-wide move"
        )
        market_context = {
            "benchmark_change_pct": benchmark,
            "symbol_change_pct": change_pct,
            "idiosyncratic_shock": True,
            "caveat": caveat,
        }
        for candidate in candidates:
            if caveat not in candidate["caveats"]:
                candidate["caveats"].append(caveat)

    scored = score_anomalies(candidates)
    all_caveats: list[str] = []
    for candidate in candidates:
        for caveat in candidate["caveats"]:
            if caveat not in all_caveats:
                all_caveats.append(caveat)
    if market_context and market_context["caveat"] not in all_caveats:
        all_caveats.append(market_context["caveat"])

    return {
        "candidates": candidates,
        "by_rule": {candidate["rule_id"]: candidate for candidate in candidates},
        "score": scored["score"],
        "severity": scored["severity"],
        "tags": scored["tags"],
        "caveats": all_caveats,
        "market_context": market_context,
        **quote_prov,
    }
