#!/usr/bin/env python3
"""Causal pre-move edge research: which features actually precede a spot move?

Offline study only. At sampled times ``t`` (default every 30 s on the
``api.reports_api.nifty_arming.points_for_date`` grid, 09:15-15:30 IST) it
computes binary features using only data at or before ``t`` (rolling points
given the derived points series, tape prefixes at/before ``t``, pressure
prefixes cached per tape count), then measures forward outcomes from the
raw recorded spot series (``nifty_chain10s/<date>.jsonl`` spot, tape
fallback), mirroring ``arming_outcomes.load_spot_series``.

Caveat (must be read with every number): ``points_for_date`` summarises the
whole day via ``chain10s.summarise_snapshots`` — newest-snapshot reference
strike and a per-strike median-of-3 that peeks at ``i+1``. That summary is
mildly non-causal. Features here are still rolling ``<= t`` *given those
points*, and labels use the raw recorded spot series, but a live
implementation would need a causal summariser to reproduce them exactly.

Labels (directional, per sample): ``race15_up`` spot touches +30 before
-15 within 15m (down mirror), symmetric ``race20`` (+/-20), ``excursion5``
(+/-40 within 5m), signed endpoint returns at 5/15/30m, MFE/MAE over 15m.
Samples whose 15m forward window is stale (>60s gap / beyond series end /
stale endpoint) are excluded and counted.

Splits: DISCOVERY = first 70% of chain dates chronologically, HOLDOUT =
last 30%. Every feature's lift (P(label|flag)/P(label)), n, 15m endpoint
mean/median and race win% are reported in both splits; a lift flipping
across 1.0 between splits is flagged ``sign_flip`` (noise). Headline
combos (top discovery singles paired with flat-spot and with each other,
max 10) get greedy >=15m-apart episode-deduped stats, because overlapping
30s samples inflate n heavily.

Phase 2 (same labels/splits/reporting, added per user redirect): a data
inventory of ``experiments/data`` (``summary["inventory"]``) plus features
from untouched data — (A) strike-level raw chain rows by moneyness,
(B) unused tape fields, (C) greeks (14d subset), (D) futures term/basis
(14d subset), (E) spot-only structure from ticks, (F) breadth (subset) —
and a separate ``nifty_hist`` extension (340d, 2024-09..2026-03) for the
tape-like fields hist actually carries. Subset-coverage families
(greeks/futures/breadth) are split 70/30 over *their own* available dates
and pooled only over samples where the dataset was actually fresh at t;
their base rates are computed within that pool.

Read-only except its own summary at ``reports/premove-edge-research/summary.json``
(that path is ``reports/``-ignored, see ``summary["gitignore"]``).

Run:
    .venv/bin/python scripts/market/premove_edge_research.py
"""
from __future__ import annotations

import argparse
import bisect
import datetime as dt
import json
import pathlib
import statistics
import sys
import time
from collections import Counter, defaultdict

ROOT = pathlib.Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

DATA_ROOT = ROOT / "experiments" / "data"
CHAIN_DIR = DATA_ROOT / "nifty_chain10s"
TAPE_DIR = DATA_ROOT / "nifty_tape"
GREEKS_DIR = DATA_ROOT / "nifty_chain10s_greeks"
FUTURES_DIR = DATA_ROOT / "nifty_futures"
TICKS_DIR = DATA_ROOT / "nifty_ticks"
BREADTH_DIR = DATA_ROOT / "nifty_breadth"
HIST_DIR = DATA_ROOT / "nifty_hist"
OUT_DIR = ROOT / "reports" / "premove-edge-research"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30), "IST")

SAMPLE_SEC_DEFAULT = 30
SESSION_START_MIN = 9 * 60 + 15
SESSION_END_MIN = 15 * 60 + 30
GAP_MAX_S = 60.0
LABEL_KEYS = (
    "race15_up", "race15_down", "race20_up", "race20_down",
    "excursion5_up40", "excursion5_down40",
)
OI_HORIZONS = (60, 120, 300)
OI_THRESHOLDS = (250_000, 500_000, 1_000_000)
_THR_LABEL = {250_000: "250k", 500_000: "500k", 1_000_000: "1M"}
STREAK_SAMPLES = 30
STREAK_MIN = 8
EPISODE_SEP_S = 900.0

FLOW_FEATURES = (
    "flow_calls_covered", "flow_calls_bought", "flow_calls_sold",
    "flow_calls_unwound", "flow_puts_unwound", "flow_puts_sold",
    "flow_puts_bought", "flow_puts_covered",
)
RESIDUAL_FEATURES = (
    "ce_prem_resid_gt1pct_120", "ce_prem_resid_lt_m1pct_120",
    "pe_prem_resid_gt1pct_120", "pe_prem_resid_lt_m1pct_120",
)
VELOCITY_FEATURES = (
    "spot_flat_abs_lt5", "spot_notflat_abs_ge5_avail",
    "spot_vel_up_moving_5_15", "spot_vel_up_extended_ge15",
    "spot_vel_down_moving_m15_m5", "spot_vel_down_extended_le_m15",
    "spot_vel_counter_lt0",
)
GEX_FEATURES = (
    "gex_net_pos", "gex_net_neg", "gex_flip_pos_last6", "gex_flip_neg_last6",
    "gex_slope6_pos", "gex_slope6_neg",
)
WALL_FEATURES = (
    "spot_below_cw_0_25", "spot_below_cw_25_50", "spot_above_cw",
    "spot_above_pw_0_25", "spot_above_pw_25_50", "spot_below_pw",
    "wall_erosion_call_120", "wall_erosion_put_120",
)
PRESSURE_FEATURE = "pressure_rvol_ge1p8"
STREAK_FEATURES = ("put_sold_streak_ge8_last30", "put_bought_streak_ge8_last30")
HOUR_FEATURES = tuple(f"hour_{h:02d}" for h in range(9, 16))
INTERACTION_FEATURES = tuple(
    f"{f}_and_{suffix}" for f in FLOW_FEATURES for suffix in ("flat", "notflat")
)

# --- Phase 2 feature names ---------------------------------------------------
# A. strike-level raw chain (120s, moneyness buckets vs spot at t)
STRIKE_FEATURES = tuple(
    [f"stk_{side}_{mny}_{kind}120_{tail}"
     for side in ("ce", "pe") for mny in ("itm", "atm", "otm")
     for kind, tail in (("doi", "ge500k"), ("doi", "le_m500k"),
                        ("doi", "ge2M"), ("doi", "le_m2M"),
                        ("dvol", "ge5M"), ("dprem", "ge2"), ("dprem", "le_m2"))]
    + ["stk_doi_conc_top1_ge50pct", "stk_doi_conc_top1_ge30pct",
       "stk_top_doi_atm_ge30pct",
       "wallstk_call_ce_doi120_le_m150k", "wallstk_call_ce_doi120_ge500k",
       "wallstk_call_ce_erosion_dist40",
       "wallstk_put_pe_doi120_le_m150k", "wallstk_put_pe_doi120_ge500k",
       "wallstk_put_pe_erosion_dist40"]
)
# B. unused tape fields (prefix <= t)
TAPE_UNUSED_FEATURES = (
    "tape_skew_ge1p0", "tape_skew_le_m1p0",
    "tape_skew_chg5m_ge1p0", "tape_skew_chg5m_le_m1p0",
    "flip_0_50_below_spot", "flip_0_50_above_spot",
    "flip_far_below_spot_gt100", "flip_far_above_spot_lt_m100",
    "mp_0_25_above", "mp_0_25_below", "mp_above_gt50", "mp_below_lt_m50",
    "mp_mig15m_ge50", "mp_mig15m_le_m50",
    "pcr_oi_ge1p2", "pcr_oi_le0p8", "pcr_oi_chg5m_ge0p1", "pcr_oi_chg5m_le_m0p1",
    "pcr_vol_ge1p2", "pcr_vol_le0p8", "pcr_vol_chg5m_ge0p1", "pcr_vol_chg5m_le_m0p1",
    "ce_chgday_ge25M", "ce_chgday_le_m25M", "ce_chgday_ge75M", "ce_chgday_le_m75M",
    "pe_chgday_ge25M", "pe_chgday_le_m25M", "pe_chgday_ge75M", "pe_chgday_le_m75M",
)
# C. greeks subset / D. futures subsets / F. breadth subset
GREEKS_FEATURES = (
    "greeks_atm_iv_ge20", "greeks_atm_iv_le15",
    "greeks_ce_iv_chg5m_ge2", "greeks_ce_iv_chg5m_le_m2",
    "greeks_pe_iv_chg5m_ge2", "greeks_pe_iv_chg5m_le_m2",
    "greeks_skew_ge1", "greeks_skew_le_m1",
    "greeks_skew_chg5m_ge1", "greeks_skew_chg5m_le_m1",
    "greeks_gamma_near_ge0p02",
    "greeks_gamma_chg5m_ge30pct", "greeks_gamma_chg5m_le_m30pct",
    "greeks_gamma_vs60m_ge50pct", "greeks_gamma_vs60m_le_m33pct",
)
FUTURES_BASIS_FEATURES = (
    "fut_basis_gt200", "fut_basis_100_200", "fut_basis_0_100",
    "fut_basis_lt0", "fut_basis_lt_m50",
    "fut_basis_chg3m_ge20", "fut_basis_chg3m_le_m20",
)
FUTURES_TERM_FEATURES = (
    "fut_term_slope_ge1", "fut_term_slope_le_m1",
    "fut_pcr_near_ge1p2", "fut_pcr_near_le0p8",
    "fut_pcr_near_chg_ge0p1", "fut_pcr_near_chg_le_m0p1",
    "fut_mpnear_0_50_above", "fut_mpnear_0_50_below", "fut_mpnear_far_above_gt100",
)
BREADTH_FEATURES = (
    "breadth_adv_ge60", "breadth_adv_le40", "breadth_adv_ge55", "breadth_adv_le45",
    "breadth_adv_chg5m_ge10", "breadth_adv_chg5m_le_m10",
    "breadth_adv_chg5m_ge5", "breadth_adv_chg5m_le_m5",
    "breadth_adv_ge60_and_flat", "breadth_adv_le40_and_flat",
)
SUBSET_FEATURE_FAMILY = {
    **{f: "greeks" for f in GREEKS_FEATURES},
    **{f: "futures_basis" for f in FUTURES_BASIS_FEATURES},
    **{f: "futures_term" for f in FUTURES_TERM_FEATURES},
    **{f: "breadth" for f in BREADTH_FEATURES},
}
# E. spot-only structure from ticks (chain-spot fallback per day)
TICKS_FEATURES = (
    "tick_rangecomp_lt0p5", "tick_rangecomp_0p5_0p8", "tick_rangecomp_gt1p2",
    "tick_quiet_ge10min", "tick_quiet_ge20min", "tick_quiet_5_10min",
    "tick_eff15_ge0p6", "tick_eff15_le0p2",
    "tick_touches30_ge6", "tick_touches30_ge10", "tick_touches30_le2",
    "or_pos_above_high", "or_pos_below_low",
    "or_pos_inside_near_high", "or_pos_inside_near_low",
)
PHASE2_FEATURE_NAMES = (
    list(STRIKE_FEATURES) + list(TAPE_UNUSED_FEATURES) + list(GREEKS_FEATURES)
    + list(FUTURES_BASIS_FEATURES) + list(FUTURES_TERM_FEATURES)
    + list(TICKS_FEATURES) + list(BREADTH_FEATURES)
)
FEATURE_FAMILY = {**SUBSET_FEATURE_FAMILY}  # default family is "global"


def build_feature_names() -> list[str]:
    names: list[str] = []
    for h in OI_HORIZONS:
        for side in ("dce", "dpe", "dnet"):
            for thr in OI_THRESHOLDS:
                lab = _THR_LABEL[thr]
                names.append(f"{side}{h}_ge{lab}")
                names.append(f"{side}{h}_le_m{lab}")
    names += list(FLOW_FEATURES) + list(RESIDUAL_FEATURES)
    names += list(VELOCITY_FEATURES) + list(GEX_FEATURES) + list(WALL_FEATURES)
    names += [PRESSURE_FEATURE] + list(STREAK_FEATURES) + list(HOUR_FEATURES)
    names += list(INTERACTION_FEATURES)
    names += PHASE2_FEATURE_NAMES
    return names


FEATURE_NAMES = build_feature_names()


# ---------------------------------------------------------------------------
# small pure helpers (unit-tested in tests/test_premove_edge_research.py)
# ---------------------------------------------------------------------------

def parse_epoch(raw) -> float | None:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        return dt.datetime.fromisoformat(raw).timestamp()
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def finite(value) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    return v if v == v and abs(v) != float("inf") else None


def safe_num_value(value) -> float:
    v = finite(value)
    return 0.0 if v is None else v


def in_session(epoch: float) -> bool:
    when = dt.datetime.fromtimestamp(epoch, tz=IST)
    minutes = when.hour * 60 + when.minute
    return SESSION_START_MIN <= minutes <= SESSION_END_MIN


def hour_bucket(epoch: float) -> str:
    return f"{dt.datetime.fromtimestamp(epoch, tz=IST).hour:02d}"


def split_dates(dates: list[str], frac: float = 0.7) -> tuple[list[str], list[str]]:
    """(discovery, holdout) = first ceil? no: floor(frac*n) dates, rest holdout.

    At least one date lands in each side when n >= 2.
    """
    ordered = sorted(dates)
    if len(ordered) < 2:
        return ordered, []
    cut = max(1, min(len(ordered) - 1, int(len(ordered) * frac)))
    return ordered[:cut], ordered[cut:]


def sample_indices(epochs: list[float], sample_sec: float) -> list[int]:
    """First index, then first index >= previous sampled epoch + sample_sec."""
    out: list[int] = []
    next_target: float | None = None
    for i, epoch in enumerate(epochs):
        if next_target is None or epoch >= next_target:
            out.append(i)
            next_target = epoch + sample_sec
    return out


def index_ago_bisect(epochs: list[float], i: int, sec: float) -> int:
    """Bisect equivalent of ``nifty_arming.index_ago`` (epochs sorted)."""
    target = epochs[i] - sec
    j = bisect.bisect_right(epochs, target) - 1
    return max(0, j)


def oi_delta_flags(deltas: dict[int, tuple[float, float] | None]) -> set[str]:
    """OI-delta bucket flags. ``deltas[h] = (dCE, dPE)`` over h seconds.

    Names: ``dce120_ge500k`` = dCE >= +500k, ``dce120_le_m500k`` = dCE <= -500k,
    ``dnet120_*`` uses dNet = dPE - dCE (net put-minus-call OI change).
    """
    flags: set[str] = set()
    for h, pair in deltas.items():
        if pair is None:
            continue
        d_ce, d_pe = pair
        for side, value in (("dce", d_ce), ("dpe", d_pe), ("dnet", d_pe - d_ce)):
            for thr in OI_THRESHOLDS:
                lab = _THR_LABEL[thr]
                if value >= thr:
                    flags.add(f"{side}{h}_ge{lab}")
                if value <= -thr:
                    flags.add(f"{side}{h}_le_m{lab}")
    return flags


def lookback_ok(span_s, horizon_s: float, max_extra_s: float = GAP_MAX_S) -> bool:
    """True when a lookback point really is ~horizon_s behind (not series
    start, not stretched by a recorder hole)."""
    span = finite(span_s)
    if span is None:
        return False
    return horizon_s - 1e-9 <= span <= horizon_s + max_extra_s


def flow_flags(d_ce, d_pe, d_ce_prem, d_pe_prem) -> dict[str, bool]:
    """Signed 120s flow flags (spec definitions); None premium delta -> False."""
    ce_p, pe_p = finite(d_ce_prem), finite(d_pe_prem)
    dce, dpe = finite(d_ce), finite(d_pe)
    return {
        "flow_calls_covered": bool(dce is not None and dce <= -500_000
                                   and ce_p is not None and ce_p >= 1),
        "flow_calls_bought": bool(dce is not None and dce >= 500_000
                                  and ce_p is not None and ce_p > 0),
        "flow_calls_sold": bool(dce is not None and dce >= 500_000
                                and ce_p is not None and ce_p < 0),
        "flow_calls_unwound": bool(dce is not None and dce <= -500_000
                                   and ce_p is not None and ce_p < 0),
        "flow_puts_unwound": bool(dpe is not None and dpe <= -500_000
                                  and pe_p is not None and pe_p <= -1),
        "flow_puts_sold": bool(dpe is not None and dpe >= 500_000
                               and pe_p is not None and pe_p < 0),
        "flow_puts_bought": bool(dpe is not None and dpe >= 500_000
                                 and pe_p is not None and pe_p > 0),
        "flow_puts_covered": bool(dpe is not None and dpe <= -500_000
                                  and pe_p is not None and pe_p > 0),
    }


def velocity_flags(vel180) -> dict[str, bool]:
    """Signed 180s spot velocity -> state flags. None -> all False."""
    v = finite(vel180)
    out = {name: False for name in VELOCITY_FEATURES}
    if v is None:
        return out
    out["spot_flat_abs_lt5"] = abs(v) < 5.0
    out["spot_notflat_abs_ge5_avail"] = abs(v) >= 5.0
    out["spot_vel_up_moving_5_15"] = 5.0 <= v < 15.0
    out["spot_vel_up_extended_ge15"] = v >= 15.0
    out["spot_vel_down_moving_m15_m5"] = -15.0 < v <= -5.0
    out["spot_vel_down_extended_le_m15"] = v <= -15.0
    out["spot_vel_counter_lt0"] = v < 0.0
    return out


def gex_flags(last6_finite: list[float]) -> dict[str, bool]:
    """GEX flags from the last <=6 finite net_gex values, chronological."""
    vals = [v for v in (last6_finite or []) if finite(v) is not None]
    out = {name: False for name in GEX_FEATURES}
    if not vals:
        return out
    last = vals[-1]
    out["gex_net_pos"] = last > 0
    out["gex_net_neg"] = last < 0
    out["gex_flip_pos_last6"] = last > 0 and any(v < 0 for v in vals)
    out["gex_flip_neg_last6"] = last < 0 and any(v > 0 for v in vals)
    if len(vals) >= 6:
        slope = last - vals[-6]
        out["gex_slope6_pos"] = slope > 0
        out["gex_slope6_neg"] = slope < 0
    return out


def wall_distance_flags(cw_dist, pw_dist) -> dict[str, bool]:
    """cw_dist = call_wall - spot; pw_dist = spot - put_wall."""
    cw, pw = finite(cw_dist), finite(pw_dist)
    out = {name: False for name in WALL_FEATURES[:6]}
    if cw is not None:
        out["spot_below_cw_0_25"] = 0 <= cw <= 25
        out["spot_below_cw_25_50"] = 25 < cw <= 50
        out["spot_above_cw"] = cw < 0
    if pw is not None:
        out["spot_above_pw_0_25"] = 0 <= pw <= 25
        out["spot_above_pw_25_50"] = 25 < pw <= 50
        out["spot_below_pw"] = pw < 0
    return out


def nearest_wall(walls, side: str, spot=None):
    """(distance, strike) of nearest call wall at/above spot, or put wall
    at/below spot (presqueeze-v2 style). Distance = strike - spot."""
    if not isinstance(walls, list):
        return None
    spot_v = finite(spot)
    best = None
    for w in walls:
        if not isinstance(w, dict):
            continue
        strike = finite(w.get("strike"))
        if strike is None:
            continue
        dist = finite(w.get("distance"))
        if dist is None and spot_v is not None:
            dist = strike - spot_v
        if dist is None:
            continue
        if side == "call":
            if dist < 0:
                continue
            if best is None or dist < best[0]:
                best = (dist, strike)
        else:
            if dist > 0:
                continue
            if best is None or dist > best[0]:
                best = (dist, strike)
    return best


def first_barrier(moves, hi: float, lo: float) -> str:
    """'up' if move >= hi touches first, 'down' if move <= lo first, else 'neither'."""
    for move in moves:
        if move >= hi:
            return "up"
        if move <= lo:
            return "down"
    return "neither"


def labels_from_moves(moves15, moves5) -> dict:
    """All forward labels + MFE/MAE from raw spot moves (spot - spot(t))."""
    m15 = list(moves15 or [])
    m5 = list(moves5 or [])
    return {
        "race15_up": first_barrier(m15, 30.0, -15.0) == "up",
        "race15_down": first_barrier(m15, 15.0, -30.0) == "down",
        "race20_up": first_barrier(m15, 20.0, -20.0) == "up",
        "race20_down": first_barrier(m15, 20.0, -20.0) == "down",
        "excursion5_up40": bool(m5) and max(m5) >= 40.0,
        "excursion5_down40": bool(m5) and min(m5) <= -40.0,
        "mfe15_pts": max(m15) if m15 else None,
        "mae15_pts": min(m15) if m15 else None,
    }


def greedy_episodes(samples, min_sep_s: float = EPISODE_SEP_S) -> list[dict]:
    """Greedy >=min_sep_s-apart episodes within each date, chronological."""
    selected: list[dict] = []
    last_by_date: dict[str, float] = {}
    for s in samples:
        date = str(s.get("date") or "")
        epoch = finite(s.get("epoch"))
        if epoch is None:
            continue
        last = last_by_date.get(date)
        if last is None or epoch - last >= min_sep_s:
            selected.append(s)
            last_by_date[date] = epoch
    return selected


def value_stats(values) -> dict:
    vals = [v for v in values if finite(v) is not None]
    if not vals:
        return {"n": 0, "mean": None, "median": None}
    return {
        "n": len(vals),
        "mean": round(statistics.fmean(vals), 4),
        "median": round(statistics.median(vals), 4),
    }


def group_stats(samples, base_rates: dict | None = None) -> dict:
    """Per-label rates/lifts + 15m endpoint stats for an already-filtered group.

    ``base_rates`` maps label -> base rate fraction (or None for the base itself).
    """
    samples = list(samples)
    ret = value_stats([s.get("ret15") for s in samples])
    labels: dict[str, dict] = {}
    for key in LABEL_KEYS:
        hits = sum(1 for s in samples if (s.get("labels") or {}).get(key))
        rate = (hits / len(samples)) if samples else None
        base = (base_rates or {}).get(key)
        lift = (rate / base) if (rate is not None and base) else None
        labels[key] = {
            "n": len(samples),
            "hits": hits,
            "rate_pct": round(100.0 * rate, 2) if rate is not None else None,
            "lift": round(lift, 4) if lift is not None else None,
        }
    return {"n": len(samples), "ret15_mean": ret["mean"],
            "ret15_median": ret["median"], "labels": labels}


def base_rate_map(group: dict) -> dict:
    return {
        key: ((info["rate_pct"] / 100.0) if info["rate_pct"] is not None else None)
        for key, info in group["labels"].items()
    }


def sign_flip(lift_disc, lift_hold) -> bool:
    if lift_disc is None or lift_hold is None:
        return False
    return (lift_disc - 1.0) * (lift_hold - 1.0) < 0


def strike_oi_in_tape_row(row, strike, side: str):
    """CE/PE OI at ``strike`` in a tape row: walls list, then strikes_top,
    then the raw chain dict. None when unavailable (never fabricated)."""
    if not isinstance(row, dict) or finite(strike) is None:
        return None
    strike_v = float(strike)
    walls = row.get("walls")
    if isinstance(walls, dict):
        lst = walls.get("calls" if side == "ce" else "puts") or []
        for w in lst:
            if isinstance(w, dict) and finite(w.get("strike")) is not None \
                    and abs(float(w["strike"]) - strike_v) < 0.5:
                return finite(w.get("oi"))
    top = row.get("strikes_top")
    if isinstance(top, list):
        for item in top:
            if isinstance(item, dict) and finite(item.get("strike")) is not None \
                    and abs(float(item["strike"]) - strike_v) < 0.5:
                return finite(item.get("ce_oi" if side == "ce" else "pe_oi"))
    chain = row.get("chain")
    if isinstance(chain, dict):
        for key in (str(int(strike_v)) if float(strike_v).is_integer()
                    else str(strike_v), str(strike_v)):
            cell = chain.get(key)
            if isinstance(cell, (list, tuple)) and len(cell) > (3 if side == "ce" else 4):
                return finite(cell[2] if side == "ce" else 3)
    return None


def maxpain_flags(mp_dist, mp_mig15=None) -> dict[str, bool]:
    """mp_dist = spot - max_pain; mp_mig15 = max_pain now - 15m ago."""
    d, mig = finite(mp_dist), finite(mp_mig15)
    return {
        "mp_0_25_above": bool(d is not None and 0 <= d <= 25),
        "mp_0_25_below": bool(d is not None and -25 <= d < 0),
        "mp_above_gt50": bool(d is not None and d > 50),
        "mp_below_lt_m50": bool(d is not None and d < -50),
        "mp_mig15m_ge50": bool(mig is not None and mig >= 50),
        "mp_mig15m_le_m50": bool(mig is not None and mig <= -50),
    }


def strike_level_flags(now_rows, prev_rows, spot_now, wall_call=None,
                       wall_put=None) -> set[str]:
    """120s strike-level flags from raw chain rows (common strikes only).

    Rows map strike -> (ce_ltp, ce_oi, ce_vol, pe_ltp, pe_oi, pe_vol).
    Moneyness vs spot_now: ATM |strike-spot|<=100; CE ITM strike<spot-100,
    CE OTM strike>spot+100; PE mirrored.
    """
    flags: set[str] = set()
    spot_v = finite(spot_now)
    if spot_v is None or not isinstance(now_rows, dict) \
            or not isinstance(prev_rows, dict):
        return flags
    # bucket -> [doi, dvol, dprem_sum, count] per (side, moneyness)
    agg: dict[tuple[str, str], list[float]] = {}
    total_abs = 0.0
    top_abs, top_strike = -1.0, None
    wall_dce = wall_dpe = None
    for strike in sorted(set(now_rows) & set(prev_rows)):
        now, prev = now_rows[strike], prev_rows[strike]
        if not (isinstance(now, (list, tuple)) and isinstance(prev, (list, tuple))
                and len(now) >= 6 and len(prev) >= 6):
            continue
        # Cells drop the strike column in load_raw_chain:
        # ce_ltp=0, ce_oi=1, ce_vol=2, pe_ltp=3, pe_oi=4, pe_vol=5.
        if any(finite(now[i]) is None or finite(prev[i]) is None for i in range(6)):
            continue
        dce_oi = float(now[1]) - float(prev[1])
        dpe_oi = float(now[4]) - float(prev[4])
        dce_vol = float(now[2]) - float(prev[2])
        dpe_vol = float(now[5]) - float(prev[5])
        dce_prem = float(now[0]) - float(prev[0])
        dpe_prem = float(now[3]) - float(prev[3])
        if wall_call is not None and finite(wall_call) is not None \
                and abs(strike - float(wall_call)) < 0.5:
            wall_dce = dce_oi
        if wall_put is not None and finite(wall_put) is not None \
                and abs(strike - float(wall_put)) < 0.5:
            wall_dpe = dpe_oi
        dist = abs(strike - spot_v)
        if dist <= 100:
            mny_ce = mny_pe = "atm"
        elif strike < spot_v:
            mny_ce, mny_pe = "itm", "otm"
        else:
            mny_ce, mny_pe = "otm", "itm"
        for side, mny, doi, dvol, dprem in (
                ("ce", mny_ce, dce_oi, dce_vol, dce_prem),
                ("pe", mny_pe, dpe_oi, dpe_vol, dpe_prem)):
            bucket = agg.setdefault((side, mny), [0.0, 0.0, 0.0, 0.0])
            bucket[0] += doi
            bucket[1] += dvol
            bucket[2] += dprem
            bucket[3] += 1
        strike_abs = abs(dce_oi) + abs(dpe_oi)
        total_abs += strike_abs
        if strike_abs > top_abs:
            top_abs, top_strike = strike_abs, strike
    if not agg or total_abs <= 0:
        return flags
    for (side, mny), (doi, dvol, dprem_sum, count) in agg.items():
        if count <= 0:
            continue
        if doi >= 500_000:
            flags.add(f"stk_{side}_{mny}_doi120_ge500k")
        if doi <= -500_000:
            flags.add(f"stk_{side}_{mny}_doi120_le_m500k")
        if doi >= 2_000_000:
            flags.add(f"stk_{side}_{mny}_doi120_ge2M")
        if doi <= -2_000_000:
            flags.add(f"stk_{side}_{mny}_doi120_le_m2M")
        if dvol >= 5_000_000:
            flags.add(f"stk_{side}_{mny}_dvol120_ge5M")
        avg_prem = dprem_sum / count
        if avg_prem >= 2:
            flags.add(f"stk_{side}_{mny}_dprem120_ge2")
        if avg_prem <= -2:
            flags.add(f"stk_{side}_{mny}_dprem120_le_m2")
    share = top_abs / total_abs if total_abs > 0 else 0.0
    if share >= 0.5:
        flags.add("stk_doi_conc_top1_ge50pct")
    if share >= 0.3:
        flags.add("stk_doi_conc_top1_ge30pct")
        if top_strike is not None and abs(top_strike - spot_v) <= 100:
            flags.add("stk_top_doi_atm_ge30pct")
    if wall_dce is not None:
        if wall_dce <= -150_000:
            flags.add("wallstk_call_ce_doi120_le_m150k")
            cw = finite(wall_call)
            if cw is not None and 0 <= cw - spot_v <= 40:
                flags.add("wallstk_call_ce_erosion_dist40")
        if wall_dce >= 500_000:
            flags.add("wallstk_call_ce_doi120_ge500k")
    if wall_dpe is not None:
        if wall_dpe <= -150_000:
            flags.add("wallstk_put_pe_doi120_le_m150k")
            pw = finite(wall_put)
            if pw is not None and 0 <= spot_v - pw <= 40:
                flags.add("wallstk_put_pe_erosion_dist40")
        if wall_dpe >= 500_000:
            flags.add("wallstk_put_pe_doi120_ge500k")
    return flags


def greeks_row_aggregates(rows, spot) -> dict | None:
    """ATM CE/PE IV (nearest strike) + gamma sum within +/-100pts of spot."""
    spot_v = finite(spot)
    if spot_v is None or not isinstance(rows, list) or not rows:
        return None
    atm = None
    gamma_near = 0.0
    seen_gamma = False
    for row in rows:
        if not isinstance(row, dict):
            continue
        strike = finite(row.get("strike"))
        if strike is None:
            continue
        if atm is None or abs(strike - spot_v) < abs(atm[0] - spot_v) \
                or (abs(strike - spot_v) == abs(atm[0] - spot_v) and strike < atm[0]):
            atm = (strike, row)
        if abs(strike - spot_v) <= 100:
            for side in ("ce", "pe"):
                leg = row.get(side) or {}
                g = finite(leg.get("gamma")) if isinstance(leg, dict) else None
                if g is not None:
                    gamma_near += g
                    seen_gamma = True
    if atm is None:
        return None
    ce_leg = atm[1].get("ce") or {}
    pe_leg = atm[1].get("pe") or {}
    return {
        "atm_strike": atm[0],
        "atm_ce_iv": finite(ce_leg.get("iv")) if isinstance(ce_leg, dict) else None,
        "atm_pe_iv": finite(pe_leg.get("iv")) if isinstance(pe_leg, dict) else None,
        "gamma_near": gamma_near if seen_gamma else None,
    }


def greeks_flags(atm_ce_iv, atm_pe_iv, ce_iv_chg5, pe_iv_chg5, skew_chg5,
                 gamma_now, gamma_5ago=None, gamma_60ago=None) -> dict[str, bool]:
    ce_iv, pe_iv = finite(atm_ce_iv), finite(atm_pe_iv)
    chg_ce, chg_pe, chg_skew = finite(ce_iv_chg5), finite(pe_iv_chg5), finite(skew_chg5)
    skew = (ce_iv - pe_iv) if ce_iv is not None and pe_iv is not None else None
    atm_avg = ((ce_iv + pe_iv) / 2) if ce_iv is not None and pe_iv is not None else None
    g_now, g5, g60 = finite(gamma_now), finite(gamma_5ago), finite(gamma_60ago)
    return {
        "greeks_atm_iv_ge20": bool(atm_avg is not None and atm_avg >= 20),
        "greeks_atm_iv_le15": bool(atm_avg is not None and atm_avg <= 15),
        "greeks_ce_iv_chg5m_ge2": bool(chg_ce is not None and chg_ce >= 2),
        "greeks_ce_iv_chg5m_le_m2": bool(chg_ce is not None and chg_ce <= -2),
        "greeks_pe_iv_chg5m_ge2": bool(chg_pe is not None and chg_pe >= 2),
        "greeks_pe_iv_chg5m_le_m2": bool(chg_pe is not None and chg_pe <= -2),
        "greeks_skew_ge1": bool(skew is not None and skew >= 1),
        "greeks_skew_le_m1": bool(skew is not None and skew <= -1),
        "greeks_skew_chg5m_ge1": bool(chg_skew is not None and chg_skew >= 1),
        "greeks_skew_chg5m_le_m1": bool(chg_skew is not None and chg_skew <= -1),
        "greeks_gamma_near_ge0p02": bool(g_now is not None and g_now >= 0.02),
        "greeks_gamma_chg5m_ge30pct": bool(
            g_now is not None and g5 is not None and g5 > 0 and g_now >= 1.3 * g5),
        "greeks_gamma_chg5m_le_m30pct": bool(
            g_now is not None and g5 is not None and g5 > 0 and g_now <= 0.7 * g5),
        "greeks_gamma_vs60m_ge50pct": bool(
            g_now is not None and g60 is not None and g60 > 0 and g_now >= 1.5 * g60),
        "greeks_gamma_vs60m_le_m33pct": bool(
            g_now is not None and g60 is not None and g60 > 0 and g_now <= 0.67 * g60),
    }


def futures_basis_flags(basis, basis_chg3m) -> dict[str, bool]:
    b, chg = finite(basis), finite(basis_chg3m)
    return {
        "fut_basis_gt200": bool(b is not None and b > 200),
        "fut_basis_100_200": bool(b is not None and 100 <= b <= 200),
        "fut_basis_0_100": bool(b is not None and 0 <= b < 100),
        "fut_basis_lt0": bool(b is not None and b < 0),
        "fut_basis_lt_m50": bool(b is not None and b < -50),
        "fut_basis_chg3m_ge20": bool(chg is not None and chg >= 20),
        "fut_basis_chg3m_le_m20": bool(chg is not None and chg <= -20),
    }


def term_pair_features(pair, prev_pair=None) -> dict[str, bool]:
    """pair/prev_pair: {"near": leg|None, "next": leg|None}; leg keys
    atm_iv/pcr/max_pain/spot. All False when the near leg is missing."""
    out = {name: False for name in FUTURES_TERM_FEATURES}
    if not isinstance(pair, dict):
        return out
    near = pair.get("near") or {}
    nxt = pair.get("next") or {}
    if not isinstance(near, dict) or not near:
        return out
    near_iv, next_iv = finite(near.get("atm_iv")), finite(nxt.get("atm_iv"))
    if near_iv is not None and next_iv is not None:
        slope = near_iv - next_iv
        out["fut_term_slope_ge1"] = slope >= 1
        out["fut_term_slope_le_m1"] = slope <= -1
    pcr = finite(near.get("pcr"))
    out["fut_pcr_near_ge1p2"] = bool(pcr is not None and pcr >= 1.2)
    out["fut_pcr_near_le0p8"] = bool(pcr is not None and pcr <= 0.8)
    if isinstance(prev_pair, dict):
        prev_near = prev_pair.get("near") or {}
        prev_pcr = finite(prev_near.get("pcr")) if isinstance(prev_near, dict) else None
        if pcr is not None and prev_pcr is not None:
            out["fut_pcr_near_chg_ge0p1"] = (pcr - prev_pcr) >= 0.1
            out["fut_pcr_near_chg_le_m0p1"] = (pcr - prev_pcr) <= -0.1
    spot_v, mp = finite(near.get("spot")), finite(near.get("max_pain"))
    if spot_v is not None and mp is not None:
        dist = spot_v - mp
        out["fut_mpnear_0_50_above"] = 0 <= dist <= 50
        out["fut_mpnear_0_50_below"] = -50 <= dist < 0
        out["fut_mpnear_far_above_gt100"] = dist > 100
    return out


def breadth_flags(adv_now, adv_chg5m, flat: bool = False) -> dict[str, bool]:
    adv, chg = finite(adv_now), finite(adv_chg5m)
    return {
        "breadth_adv_ge60": bool(adv is not None and adv >= 60),
        "breadth_adv_le40": bool(adv is not None and adv <= 40),
        "breadth_adv_ge55": bool(adv is not None and adv >= 55),
        "breadth_adv_le45": bool(adv is not None and adv <= 45),
        "breadth_adv_chg5m_ge10": bool(chg is not None and chg >= 10),
        "breadth_adv_chg5m_le_m10": bool(chg is not None and chg <= -10),
        "breadth_adv_chg5m_ge5": bool(chg is not None and chg >= 5),
        "breadth_adv_chg5m_le_m5": bool(chg is not None and chg <= -5),
        "breadth_adv_ge60_and_flat": bool(flat and adv is not None and adv >= 60),
        "breadth_adv_le40_and_flat": bool(flat and adv is not None and adv <= 40),
    }


def quiet_minutes_array(epochs, spots) -> list[float | None]:
    """Per-index minutes since trailing-3m |move| last exceeded 15pts.

    None until 180s of history exists. If never exceeded, minutes since the
    first tick (a censored lower bound, by construction)."""
    out: list[float | None] = []
    last_exceed: float | None = None
    lo = 0
    for i, epoch in enumerate(epochs):
        while lo < i and epochs[lo] < epoch - 180.0:
            lo += 1
        if epoch - epochs[0] < 180.0 or i == 0:
            out.append(None)
            continue
        # lo is first index >= epoch-180 (bisect-left equivalent, monotonic).
        move = abs(spots[i] - spots[lo])
        if move > 15.0:
            last_exceed = epoch
        anchor = last_exceed if last_exceed is not None else epochs[0]
        out.append((epoch - anchor) / 60.0)
    return out


def crossing_count(spots_window, level) -> int:
    """Sign-change crossings of a fixed level (zero diffs skipped)."""
    lvl = finite(level)
    if lvl is None:
        return 0
    count = 0
    prev_sign = 0
    for spot in spots_window or []:
        diff = finite(spot)
        if diff is None:
            continue
        diff -= lvl
        sign = 1 if diff > 0 else -1 if diff < 0 else 0
        if sign:
            if prev_sign and sign != prev_sign:
                count += 1
            prev_sign = sign
    return count


def range_compression_flags(ratio) -> dict[str, bool]:
    r = finite(ratio)
    return {
        "tick_rangecomp_lt0p5": bool(r is not None and r < 0.5),
        "tick_rangecomp_0p5_0p8": bool(r is not None and 0.5 <= r <= 0.8),
        "tick_rangecomp_gt1p2": bool(r is not None and r > 1.2),
    }


def efficiency_flags(eff) -> dict[str, bool]:
    e = finite(eff)
    return {
        "tick_eff15_ge0p6": bool(e is not None and e >= 0.6),
        "tick_eff15_le0p2": bool(e is not None and e <= 0.2),
    }


def opening_range_flags(spot, or_high, or_low, eligible: bool) -> dict[str, bool]:
    out = {name: False for name in (
        "or_pos_above_high", "or_pos_below_low",
        "or_pos_inside_near_high", "or_pos_inside_near_low")}
    s, hi, lo = finite(spot), finite(or_high), finite(or_low)
    if not eligible or s is None or hi is None or lo is None:
        return out
    out["or_pos_above_high"] = s > hi
    out["or_pos_below_low"] = s < lo
    if hi > lo:
        pos = (s - lo) / (hi - lo)
        out["or_pos_inside_near_high"] = 0.8 <= pos <= 1.0
        out["or_pos_inside_near_low"] = 0.0 <= pos <= 0.2
    return out


def tape_prefix_features(tape_rows, tape_epochs, k: int) -> dict:
    """GEX / wall-distance / wall-erosion flags from tape prefix ending at k.

    Wall distances use the scalar ``call_wall``/``put_wall`` when finite,
    else the top (max-OI) entry of ``walls.calls``/``walls.puts``.
    Erosion: nearest call wall (dist>=0) OI <=-150k vs the tape row at
    <= t_k-120s with dist<=40 (put mirror likewise). Unavailable -> False.
    """
    out: dict = {}
    out.update(gex_flags([]))
    out.update(wall_distance_flags(None, None))
    out.update({name: False for name in TAPE_UNUSED_FEATURES})
    out["wall_erosion_call_120"] = False
    out["wall_erosion_put_120"] = False
    out["tape_available"] = False
    out["call_wall_strike"] = None
    out["put_wall_strike"] = None
    if k < 0 or k >= len(tape_rows):
        return out
    row = tape_rows[k]
    out["tape_available"] = True

    gex_vals: list[float] = []
    j = k
    while j >= 0 and len(gex_vals) < 6:
        v = finite(tape_rows[j].get("net_gex"))
        if v is not None:
            gex_vals.append(v)
        j -= 1
    gex_vals.reverse()
    out.update(gex_flags(gex_vals))

    spot_v = finite(row.get("spot"))
    walls = row.get("walls") if isinstance(row.get("walls"), dict) else {}

    def wall_strike(scalar_key, walls_key):
        v = finite(row.get(scalar_key))
        if v is not None:
            return v
        lst = (walls.get(walls_key) or []) if isinstance(walls, dict) else []
        if lst and isinstance(lst[0], dict):
            return finite(lst[0].get("strike"))
        return None

    cw = wall_strike("call_wall", "calls")
    pw = wall_strike("put_wall", "puts")
    cw_dist = (cw - spot_v) if (cw is not None and spot_v is not None) else None
    pw_dist = (spot_v - pw) if (pw is not None and spot_v is not None) else None
    out.update(wall_distance_flags(cw_dist, pw_dist))
    out["call_wall_strike"] = cw
    out["put_wall_strike"] = pw

    # --- Phase 2B: unused tape fields (all from rows <= k) -------------------
    def row_at_seconds_ago(seconds: float, max_extra: float = 120.0):
        idx = bisect.bisect_right(tape_epochs, tape_epochs[k] - seconds) - 1
        if idx < 0 or idx >= k:
            return None
        if not lookback_ok(tape_epochs[k] - tape_epochs[idx], seconds, max_extra):
            return None
        return tape_rows[idx]

    row_5m = row_at_seconds_ago(300.0)
    row_15m = row_at_seconds_ago(900.0)

    def skew_of(r):
        if not isinstance(r, dict):
            return None
        ce_iv, pe_iv = finite(r.get("atm_ce_iv")), finite(r.get("atm_pe_iv"))
        return (ce_iv - pe_iv) if ce_iv is not None and pe_iv is not None else None

    skew_now = skew_of(row)
    skew_5m = skew_of(row_5m)
    out["tape_skew_ge1p0"] = bool(skew_now is not None and skew_now >= 1)
    out["tape_skew_le_m1p0"] = bool(skew_now is not None and skew_now <= -1)
    if skew_now is not None and skew_5m is not None:
        out["tape_skew_chg5m_ge1p0"] = (skew_now - skew_5m) >= 1
        out["tape_skew_chg5m_le_m1p0"] = (skew_now - skew_5m) <= -1

    flip_v = finite(row.get("flip"))
    if spot_v is not None and flip_v is not None:
        flip_dist = spot_v - flip_v
        out["flip_0_50_below_spot"] = 0 <= flip_dist <= 50
        out["flip_0_50_above_spot"] = -50 <= flip_dist < 0
        out["flip_far_below_spot_gt100"] = flip_dist > 100
        out["flip_far_above_spot_lt_m100"] = flip_dist < -100

    mp_now = finite(row.get("max_pain"))
    if mp_now is None:
        mp_now = finite(row.get("max_pain_computed"))
    mp_15m = None
    if isinstance(row_15m, dict):
        mp_15m = finite(row_15m.get("max_pain"))
        if mp_15m is None:
            mp_15m = finite(row_15m.get("max_pain_computed"))
    mp_dist = (spot_v - mp_now) if spot_v is not None and mp_now is not None else None
    mp_mig = (mp_now - mp_15m) if mp_now is not None and mp_15m is not None else None
    out.update(maxpain_flags(mp_dist, mp_mig))

    for prefix, field in (("pcr_oi", "pcr_oi"), ("pcr_vol", "pcr_vol")):
        now_v = finite(row.get(field))
        out[f"{prefix}_ge1p2"] = bool(now_v is not None and now_v >= 1.2)
        out[f"{prefix}_le0p8"] = bool(now_v is not None and now_v <= 0.8)
        prev_v = finite(row_5m.get(field)) if isinstance(row_5m, dict) else None
        if now_v is not None and prev_v is not None:
            out[f"{prefix}_chg5m_ge0p1"] = (now_v - prev_v) >= 0.1
            out[f"{prefix}_chg5m_le_m0p1"] = (now_v - prev_v) <= -0.1

    for prefix, field in (("ce", "ce_oi_change_day"), ("pe", "pe_oi_change_day")):
        v = finite(row.get(field))
        out[f"{prefix}_chgday_ge25M"] = bool(v is not None and v >= 25_000_000)
        out[f"{prefix}_chgday_le_m25M"] = bool(v is not None and v <= -25_000_000)
        out[f"{prefix}_chgday_ge75M"] = bool(v is not None and v >= 75_000_000)
        out[f"{prefix}_chgday_le_m75M"] = bool(v is not None and v <= -75_000_000)

    # Wall erosion vs row at <= t_k - 120s (reject if that row is >180s old).
    prev_idx = bisect.bisect_right(tape_epochs, tape_epochs[k] - 120.0) - 1
    prev_ok = (0 <= prev_idx < k
               and lookback_ok(tape_epochs[k] - tape_epochs[prev_idx], 120.0))
    if prev_ok:
        prev_row = tape_rows[prev_idx]
        near_call = nearest_wall(walls.get("calls"), "call", spot_v)
        if near_call is not None and near_call[0] <= 40.0:
            oi_now = strike_oi_in_tape_row(row, near_call[1], "ce")
            oi_prev = strike_oi_in_tape_row(prev_row, near_call[1], "ce")
            out["wall_erosion_call_120"] = bool(
                oi_now is not None and oi_prev is not None
                and oi_now - oi_prev <= -150_000)
        near_put = nearest_wall(walls.get("puts"), "put", spot_v)
        if near_put is not None and abs(near_put[0]) <= 40.0:
            oi_now = strike_oi_in_tape_row(row, near_put[1], "pe")
            oi_prev = strike_oi_in_tape_row(prev_row, near_put[1], "pe")
            out["wall_erosion_put_120"] = bool(
                oi_now is not None and oi_prev is not None
                and oi_now - oi_prev <= -150_000)
    return out


def prefix_counts(values, target) -> list[int]:
    """prefix[i] = count of ``target`` in values[:i]."""
    out = [0]
    for v in values:
        out.append(out[-1] + (1 if v == target else 0))
    return out


def gitignore_status() -> dict:
    """Whether reports/premove-edge-research/ is ignored, from .gitignore text."""
    gi = ROOT / ".gitignore"
    lines: list[str] = []
    try:
        lines = [ln.strip() for ln in gi.read_text().splitlines()]
    except OSError:
        pass
    ignored = any(ln in ("reports/", "reports/**", "/reports/", "/reports/**")
                  for ln in lines)
    return {
        "path": "reports/premove-edge-research/summary.json",
        "ignored_by_reports_rule": ignored,
        "gitignore_file": ".gitignore",
        "note": "reports/ in stock-screener-ui/.gitignore ignores this output; "
                "it is a generated local artifact, not a tracked deliverable.",
    }


# ---------------------------------------------------------------------------
# recorded-data loading (main only; api imports are lazy so unit tests stay light)
# ---------------------------------------------------------------------------

def load_raw_chain(date: str):
    """(epochs, spots, strike_rows) from raw chain10s (tape spot fallback).

    ``strike_rows[i]`` maps strike -> (ce_ltp, ce_oi, ce_vol, pe_ltp, pe_oi,
    pe_vol) for that snapshot (empty dicts on the tape fallback). Last row
    per epoch wins, mirroring ``arming_outcomes.load_spot_series``.
    """
    chain_path = CHAIN_DIR / f"{date}.jsonl"
    if chain_path.exists():
        by_epoch: dict[float, tuple[float, dict]] = {}
        with open(chain_path) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                epoch = parse_epoch(row.get("t")) if isinstance(row, dict) else None
                spot = finite(row.get("spot")) if isinstance(row, dict) else None
                if epoch is None or spot is None or spot <= 0:
                    continue
                strikes: dict[float, tuple] = {}
                for cell in row.get("rows") or []:
                    if isinstance(cell, (list, tuple)) and len(cell) >= 7:
                        k = finite(cell[0])
                        if k is not None:
                            strikes[float(k)] = tuple(cell[1:7])
                by_epoch[float(epoch)] = (float(spot), strikes)
        if by_epoch:
            epochs = sorted(by_epoch)
            return epochs, [by_epoch[e][0] for e in epochs], \
                [by_epoch[e][1] for e in epochs]
    epochs_spots = load_raw_spot_series(date)
    epochs, spots = epochs_spots
    return epochs, spots, [{} for _ in epochs]


def load_raw_spot_series(date: str):
    """(epochs, spots) from raw chain10s (tape fallback), last per epoch wins."""
    for path in (CHAIN_DIR / f"{date}.jsonl", TAPE_DIR / f"{date}.jsonl"):
        if not path.exists():
            continue
        points: dict[float, float] = {}
        with open(path) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                    epoch = parse_epoch(row.get("t"))
                    spot = finite(row.get("spot"))
                except (TypeError, ValueError):
                    continue
                if epoch is not None and spot is not None and spot > 0:
                    points[epoch] = spot
        if points:
            epochs = sorted(points)
            return epochs, [points[e] for e in epochs]
    return [], []


def session_start_epoch(date: str) -> float | None:
    return parse_epoch(f"{date}T09:15:00+05:30")


def load_greeks_day(date: str):
    """Per-row greeks aggregates for one date (empty lists when absent).

    Returns (epochs, atm_ce_iv, atm_pe_iv, gamma_near) aligned arrays.
    """
    path = GREEKS_DIR / f"{date}.jsonl"
    epochs: list[float] = []
    ce_ivs: list = []
    pe_ivs: list = []
    gammas: list = []
    if not path.exists():
        return epochs, ce_ivs, pe_ivs, gammas
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict):
                continue
            epoch = parse_epoch(row.get("t"))
            if epoch is None:
                continue
            agg = greeks_row_aggregates(row.get("rows"), row.get("spot"))
            if agg is None:
                continue
            epochs.append(float(epoch))
            ce_ivs.append(agg["atm_ce_iv"])
            pe_ivs.append(agg["atm_pe_iv"])
            gammas.append(agg["gamma_near"])
    order = sorted(range(len(epochs)), key=lambda i: epochs[i])
    return ([epochs[i] for i in order], [ce_ivs[i] for i in order],
            [pe_ivs[i] for i in order], [gammas[i] for i in order])


def load_futures_main_day(date: str):
    """(epochs, basis) from the 1m futures file; basis = close - row spot."""
    path = FUTURES_DIR / f"{date}.jsonl"
    epochs: list[float] = []
    basis: list = []
    if not path.exists():
        return epochs, basis
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict):
                continue
            epoch = parse_epoch(row.get("t"))
            close_v, spot_v = finite(row.get("close")), finite(row.get("spot"))
            if epoch is None or close_v is None or spot_v is None:
                continue
            epochs.append(float(epoch))
            basis.append(close_v - spot_v)
    order = sorted(range(len(epochs)), key=lambda i: epochs[i])
    return [epochs[i] for i in order], [basis[i] for i in order]


def load_futures_term_day(date: str):
    """(epochs, pairs) from term_<date>.jsonl grouped by timestamp.

    Each pair is {"near": leg, "next": leg|None} with legs carrying
    atm_iv/pcr/max_pain/spot; near = earliest expiry at that timestamp.
    """
    path = FUTURES_DIR / f"term_{date}.jsonl"
    by_epoch: dict[float, list[dict]] = {}
    if not path.exists():
        return [], []
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict):
                continue
            epoch = parse_epoch(row.get("t"))
            if epoch is None:
                continue
            by_epoch.setdefault(float(epoch), []).append(row)
    epochs = sorted(by_epoch)
    pairs: list[dict] = []
    for epoch in epochs:
        legs = sorted(by_epoch[epoch], key=lambda r: str(r.get("expiry") or ""))

        def leg_of(r):
            return {"atm_iv": finite(r.get("atm_iv")), "pcr": finite(r.get("pcr")),
                    "max_pain": finite(r.get("max_pain")),
                    "spot": finite(r.get("spot")), "expiry": r.get("expiry")}

        pairs.append({"near": leg_of(legs[0]),
                      "next": leg_of(legs[1]) if len(legs) > 1 else None})
    return epochs, pairs


def load_breadth_day(date: str):
    """(epochs, advances_pct) usable session rows for one date."""
    path = BREADTH_DIR / "history" / f"{date}.jsonl"
    pairs: list[tuple[float, float]] = []
    if not path.exists():
        return [], []
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict) or row.get("stale") is True:
                continue
            epoch = parse_epoch(row.get("t"))
            adv = finite(row.get("advances_pct"))
            if epoch is None or adv is None or not in_session(float(epoch)):
                continue
            pairs.append((float(epoch), float(adv)))
    pairs.sort()
    return [p[0] for p in pairs], [p[1] for p in pairs]


def breadth_usable_dates(dates) -> list[str]:
    """Dates (from ``dates``) with >=1 fresh (non-stale, in-session,
    advances_pct non-null) breadth row. Freshness is strict by design:
    most advances_pct rows are stale-flagged with a previous-evening
    ``as_of``, so they are not a causal intraday level at poll time."""
    out: list[str] = []
    for date in dates:
        epochs, _ = load_breadth_day(date)
        if len(epochs) >= 1:
            out.append(date)
    return out


def load_ticks_day(date: str):
    """(epochs, spots) from nifty_ticks/<date>.jsonl (empty when absent)."""
    path = TICKS_DIR / f"{date}.jsonl"
    pairs: list[tuple[float, float]] = []
    if path.exists():
        with open(path) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(row, dict):
                    continue
                epoch = parse_epoch(row.get("t"))
                spot = finite(row.get("spot"))
                if epoch is not None and spot is not None and spot > 0:
                    pairs.append((float(epoch), float(spot)))
    pairs.sort()
    # Dedupe identical epochs (last wins, as in load_raw_spot_series).
    deduped: list[tuple[float, float]] = []
    for epoch, spot in pairs:
        if deduped and deduped[-1][0] == epoch:
            deduped[-1] = (epoch, spot)
        else:
            deduped.append((epoch, spot))
    return [p[0] for p in deduped], [p[1] for p in deduped]


def _first_row_keys(path: pathlib.Path):
    try:
        with open(path) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                row = json.loads(line)
                return sorted(row.keys()) if isinstance(row, dict) else \
                    [f"<{type(row).__name__}>"]
    except (OSError, ValueError):
        return []
    return []


def build_inventory(dates_all) -> list[dict]:
    """Phase-0 data inventory: computed coverage + inspected schema verdicts."""
    import re

    def jsonl_files(dirname: str):
        return sorted(p for p in (DATA_ROOT / dirname).glob("*.jsonl")
                      if ".gaps." not in p.name)

    def date_range(paths):
        found = []
        for p in paths:
            m = re.search(r"\d{4}-\d{2}-\d{2}", p.name)
            if m:
                found.append(m.group(0))
        return (min(found), max(found), len(set(found))) if found else (None, None, 0)

    def entry(dataset, paths, fields, usable, why, extra_files=0):
        lo, hi, nd = date_range(paths)
        return {
            "dataset": dataset,
            "files": len(paths) + extra_files,
            "days_covered": nd,
            "date_range": [lo, hi],
            "row_fields": fields,
            "usable_for_causal_pre_move": usable,
            "why": why,
        }

    chain_files = jsonl_files("nifty_chain10s")
    tape_files = jsonl_files("nifty_tape")
    greek_files = jsonl_files("nifty_chain10s_greeks")
    fut_main = [p for p in jsonl_files("nifty_futures")
                if not p.name.startswith("term_")]
    fut_term = sorted((DATA_ROOT / "nifty_futures").glob("term_*.jsonl"))
    tick_files = jsonl_files("nifty_ticks")
    breadth_files = sorted((BREADTH_DIR / "history").glob("*.jsonl")) \
        if (BREADTH_DIR / "history").exists() else []
    wall_files = jsonl_files("nifty_wall_events")
    hist_files = jsonl_files("nifty_hist")
    hist2_files = jsonl_files("nifty_hist2")
    report_files = sorted((DATA_ROOT / "nifty_reports").glob("*.json")) \
        if (DATA_ROOT / "nifty_reports").exists() else []
    sensex_fut = jsonl_files("sensex_futures")
    breadth_usable = breadth_usable_dates(dates_all) if dates_all else []
    # Breadth freshness evidence: in-session non-null rows vs fresh rows.
    breadth_any_dates: list[str] = []
    breadth_fresh_rows = 0
    for bf in breadth_files:
        try:
            brows = [json.loads(ln) for ln in bf.read_text().splitlines()
                     if ln.strip()]
        except (OSError, ValueError):
            continue
        any_session = any(
            isinstance(r, dict) and finite(r.get("advances_pct")) is not None
            and parse_epoch(r.get("t")) is not None
            and in_session(float(parse_epoch(r.get("t"))))
            for r in brows)
        if any_session:
            breadth_any_dates.append(bf.stem)
    for bd in breadth_usable:
        breadth_fresh_rows += len(load_breadth_day(bd)[0])

    detailed = [
        entry("nifty_chain10s", chain_files,
              ["t", "spot", "expiry", "rows"],
              "yes",
              "Raw 10s snapshots; rows=[strike,ce_ltp,ce_oi,ce_vol,pe_ltp,"
              "pe_oi,pe_vol] x30 strikes. Phase-2A strike features + raw "
              "labels come from here. points_for_date summarise caveat "
              "applies to the derived points grid, not these raw rows."),
        entry("nifty_tape", tape_files,
              _first_row_keys(tape_files[0]) if tape_files else [],
              "yes",
              "1m tape (spot/OI/vol/walls/net_gex/flip/max_pain/pcr/ATM IV/"
              "chain). Tape-prefix features (Phase 1 + 2B) use rows <= t."),
        entry("nifty_chain10s_greeks", greek_files,
              ["t", "spot", "expiry", "rows"],
              "yes (subset)",
              "10s greeks rows {strike, ce/pe:{iv,delta,gamma,theta,vega}} "
              "x30. Phase-2C on its own 14 dates, split 70/30 within them."),
        entry("nifty_futures (+term_*)", fut_main + fut_term,
              ["t", "instrument_key", "expiry", "close", "oi", "volume",
               "spot", "basis", "change_1m", "oi_change_1m"]
              + ["term: t,expiry,atm_iv,max_pain,spot(index),pcr"],
              "yes (subset)",
              "Main file is 1m futures (basis = close - spot); term files "
              "pair near/next expiry options stats every ~15m. Phase-2D "
              "gates term features on <=120s freshness (sparse pairs)."),
        entry("nifty_ticks", tick_files,
              ["t", "spot"],
              "yes",
              "Spot-only ticks (~seconds). Phase-2E structure features; "
              "chain spot is the per-day fallback when a ticks file is "
              "absent (none of the 29 sample dates)."),
        entry("nifty_breadth/history", breadth_files,
              ["t", "advances_pct", "advances", "declines", "total", "up",
               "count", "rows", "available", "stale", "fetched_at", "as_of"],
              "partial (subset)",
              f"advances_pct is non-null in-session on "
              f"{len(breadth_any_dates)} dates ({breadth_any_dates}), but "
              f"almost all such rows are stale-flagged (as_of often the "
              f"previous evening); only {breadth_fresh_rows} fresh "
              f"(non-stale) rows exist, on {len(breadth_usable)} sampled "
              f"dates ({breadth_usable}). Phase-2F pools only fresh rows "
              f"(<=300s), split within those dates; coverage is tiny."),
        entry("nifty_wall_events", wall_files,
              ["date", "kind", "side", "t", "level"],
              "no",
              "Sparse event log (wall_test/rejection/break, ~29 events "
              "total), not a time series at arbitrary t. Not used as a "
              "sampled feature source in this study."),
        entry("nifty_timing", sorted((DATA_ROOT / "nifty_timing").iterdir())
              if (DATA_ROOT / "nifty_timing").exists() else [],
              ["nifty_5m_raw.csv (OHLC 5m bars)", "daily_context.csv",
               "sessions.csv", "indicator_stats.json", "timing_stats.json"],
              "no",
              "40 sessions of 5m spot bars (2026-08-17..2026-10-13 per "
              "DATA_QUALITY.md): no options fields and no overlap with "
              "the chain corpus; too coarse for 120s features."),
        entry("nifty_hist", hist_files,
              ["t", "spot", "chain", "walls", "max_pain", "expiry"],
              "yes (extension)",
              "1m tape-like rows (375/day): spot + chain dict "
              "[ce_ltp,pe_ltp,ce_oi,pe_oi,ce_vol,pe_vol] + walls + "
              "max_pain. No net_gex/ATM-IV/pcr/flip/change_day, so it "
              "extends only wall/max-pain/chain-OI features (separate "
              "hist_extended section, own 70/30 split)."),
        entry("nifty_hist2", hist2_files,
              _first_row_keys(hist2_files[0]) if hist2_files else [],
              "no (not used)",
              "Sibling of nifty_hist (similar 1m chain/walls files); not "
              "used to avoid double-counting the same underlying history."),
        entry("nifty_reports", report_files,
              _first_row_keys(report_files[0])
              if report_files and report_files[0].stat().st_size < 5_000_000
              else ["(daily EOD snapshot JSON; see why)"],
              "no",
              "One EOD snapshot per day (fetched_at ~15:39 IST): blocks "
              "like intraday/flow_window are as-of-close reconstructions, "
              "not causal intraday series. Using them at t<close would "
              "leak. Not used."),
        entry("sensex_futures", sensex_fut,
              _first_row_keys(sensex_fut[0]) if sensex_fut else [],
              "no (not NIFTY)",
              "SENSEX futures mirror of nifty_futures. Existence noted; "
              "NIFTY is the primary in this study, SENSEX not used."),
        entry("options_chain10s (generic/SENSEX)", 
              sorted(p for p in (DATA_ROOT / "options_chain10s").rglob("*")
                     if p.is_file()) if (DATA_ROOT / "options_chain10s").exists()
              else [],
              ["(generic options chain10s; not sampled as primary)"],
              "no (not NIFTY)",
              "Generic-options chain10s sibling of nifty_chain10s. "
              "Existence noted; not used (NIFTY primary)."),
    ]

    # nifty_timing filenames carry no dates; range is from DATA_QUALITY.md.
    for inv_entry in detailed:
        if inv_entry["dataset"] == "nifty_timing":
            inv_entry["date_range"] = ["2026-08-17", "2026-10-13"]
            inv_entry["days_covered"] = 40

    detailed_names = {
        "nifty_chain10s", "nifty_tape", "nifty_chain10s_greeks",
        "nifty_futures", "nifty_ticks", "nifty_breadth", "nifty_wall_events",
        "nifty_timing", "nifty_hist", "nifty_hist2", "nifty_reports",
        "sensex_futures", "options_chain10s",
    }
    generic: list[dict] = []
    if DATA_ROOT.exists():
        for child in sorted(p for p in DATA_ROOT.iterdir() if p.is_dir()):
            if child.name in detailed_names:
                continue
            files = [p for p in child.rglob("*") if p.is_file()]
            first_json = next(
                (p for p in files if p.suffix in (".jsonl", ".json")
                 and p.name.endswith(".jsonl") or p.suffix == ".json"), None)
            fields = _first_row_keys(first_json) if (
                first_json is not None and first_json.stat().st_size < 2_000_000) \
                else ["(not sampled: binary/other format or large file)"]
            lo, hi, nd = date_range(files)
            generic.append({
                "dataset": child.name,
                "files": len(files),
                "days_covered": nd,
                "date_range": [lo, hi],
                "row_fields": fields,
                "usable_for_causal_pre_move": "not used",
                "why": "Outside the must-inspect list for this study; "
                       " inventoried for completeness, not used as a "
                       "causal pre-move feature source here.",
            })
    return detailed + generic


HIST_FEATURES = (
    list(WALL_FEATURES)
    + ["mp_0_25_above", "mp_0_25_below", "mp_above_gt50", "mp_below_lt_m50",
       "mp_mig15m_ge50", "mp_mig15m_le_m50"]
    + [f"{side}120_{tail}"
       for side in ("dce", "dpe", "dnet")
       for tail in ("ge250k", "le_m250k", "ge500k", "le_m500k", "ge1M", "le_m1M")]
)


def run_hist_extension() -> dict:
    """Supplementary nifty_hist study (own corpus/split/labels).

    Supported features only: wall distances/erosion, max-pain distance +
    15m migration, and 120s chain-OI delta buckets (common strikes).
    Labels use the hist 1m spot series; gaps >120s exclude (1m cadence).
    """
    dates = sorted(p.stem for p in HIST_DIR.glob("*.jsonl")
                   if ".gaps." not in p.name)
    disc_dates, hold_dates = split_dates(dates)
    split_of = {d: "discovery" for d in disc_dates}
    split_of.update({d: "holdout" for d in hold_dates})
    samples: list[dict] = []
    exclusions: Counter = Counter()

    for date in dates:
        path = HIST_DIR / f"{date}.jsonl"
        epochs: list[float] = []
        spots: list[float] = []
        mps: list = []
        cw_strikes: list = []
        pw_strikes: list = []
        near_calls: list = []
        near_puts: list = []
        chains: list[dict] = []
        with open(path) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(row, dict):
                    continue
                epoch = parse_epoch(row.get("t"))
                spot = finite(row.get("spot"))
                if epoch is None or spot is None or spot <= 0:
                    continue
                epochs.append(float(epoch))
                spots.append(float(spot))
                mps.append(finite(row.get("max_pain")))
                walls = row.get("walls") if isinstance(row.get("walls"), dict) else {}
                calls = walls.get("calls") or []
                puts = walls.get("puts") or []
                cw_strikes.append(
                    finite(calls[0].get("strike"))
                    if calls and isinstance(calls[0], dict) else None)
                pw_strikes.append(
                    finite(puts[0].get("strike"))
                    if puts and isinstance(puts[0], dict) else None)
                near_calls.append(nearest_wall(calls, "call", spot))
                near_puts.append(nearest_wall(puts, "put", spot))
                chain_map: dict[float, tuple[float, float]] = {}
                chain = row.get("chain")
                if isinstance(chain, dict):
                    for sq, cell in chain.items():
                        k = finite(sq)
                        if k is None or not isinstance(cell, (list, tuple)) \
                                or len(cell) < 4:
                            continue
                        ce_oi, pe_oi = finite(cell[2]), finite(cell[3])
                        if ce_oi is not None and pe_oi is not None:
                            chain_map[float(k)] = (ce_oi, pe_oi)
                chains.append(chain_map)
        if len(epochs) < 30:
            exclusions["too_few_rows"] += 1
            continue

        def chain_oi_at(idx: int, strike, side_idx: int):
            cell = chains[idx].get(float(strike)) if strike is not None else None
            return cell[side_idx] if cell is not None else None

        for i, epoch in enumerate(epochs):
            end = epoch + 900.0
            if end > epochs[-1]:
                exclusions["beyond_series_end_15m"] += 1
                continue
            lo = bisect.bisect_right(epochs, epoch)
            hi = bisect.bisect_right(epochs, end)
            if hi <= lo:
                exclusions["no_points_in_15m_window"] += 1
                continue
            if end - epochs[hi - 1] > 120.0:
                exclusions["stale_endpoint_15m"] += 1
                continue
            start = lo - 1 if lo > 0 else lo
            if any(epochs[g + 1] - epochs[g] > 120.0
                   for g in range(start, hi - 1)):
                exclusions["stale_gap_in_15m_window"] += 1
                continue
            spot0 = spots[i]
            moves15 = [spots[idx] - spot0 for idx in range(lo, hi)]
            moves5 = [spots[idx] - spot0 for idx in range(lo, hi)
                      if epochs[idx] <= epoch + 300.0]
            labels = labels_from_moves(moves15, moves5)
            flags: set[str] = set()
            cw_dist = (cw_strikes[i] - spot0) if cw_strikes[i] is not None else None
            pw_dist = (spot0 - pw_strikes[i]) if pw_strikes[i] is not None else None
            for name, on in wall_distance_flags(cw_dist, pw_dist).items():
                if on:
                    flags.add(name)
            # Wall erosion vs the row ~120s ago (2 rows at 1m cadence).
            j120 = bisect.bisect_right(epochs, epoch - 120.0) - 1
            if 0 <= j120 < i and lookback_ok(epoch - epochs[j120], 120.0, 120.0):
                nc = near_calls[i]
                if nc is not None and nc[0] <= 40.0:
                    oi_now = chain_oi_at(i, nc[1], 0)
                    oi_prev = chain_oi_at(j120, nc[1], 0)
                    if oi_now is not None and oi_prev is not None \
                            and oi_now - oi_prev <= -150_000:
                        flags.add("wall_erosion_call_120")
                np_ = near_puts[i]
                if np_ is not None and abs(np_[0]) <= 40.0:
                    oi_now = chain_oi_at(i, np_[1], 1)
                    oi_prev = chain_oi_at(j120, np_[1], 1)
                    if oi_now is not None and oi_prev is not None \
                            and oi_now - oi_prev <= -150_000:
                        flags.add("wall_erosion_put_120")
                common = set(chains[i]) & set(chains[j120])
                if common:
                    dce = sum(chains[i][s][0] - chains[j120][s][0] for s in common)
                    dpe = sum(chains[i][s][1] - chains[j120][s][1] for s in common)
                    flags |= {f for f in oi_delta_flags({120: (dce, dpe)})
                              if f in HIST_FEATURES}
            mp_dist = (spot0 - mps[i]) if mps[i] is not None else None
            j15 = bisect.bisect_right(epochs, epoch - 900.0) - 1
            mp_mig = None
            if 0 <= j15 < i and mps[i] is not None and mps[j15] is not None \
                    and lookback_ok(epoch - epochs[j15], 900.0, 120.0):
                mp_mig = mps[i] - mps[j15]
            for name, on in maxpain_flags(mp_dist, mp_mig).items():
                if on:
                    flags.add(name)
            samples.append({
                "date": date, "epoch": epoch, "hour": hour_bucket(epoch),
                "split": split_of[date], "flags": flags,
                "labels": {k: labels[k] for k in LABEL_KEYS},
                "ret15": spots[hi - 1] - spot0,
            })

    by_split = {name: [s for s in samples if s["split"] == name]
                for name in ("discovery", "holdout")}
    base: dict[str, dict] = {}
    base_rates: dict[str, dict] = {}
    for name in ("discovery", "holdout"):
        g = group_stats(by_split[name])
        base_rates[name] = base_rate_map(g)
        base[name] = {"n": g["n"], "ret15_mean": g["ret15_mean"],
                      "labels": g["labels"]}
    feature_stats: dict[str, dict] = {}
    for feature in HIST_FEATURES:
        per_label: dict[str, dict] = {}
        for key in LABEL_KEYS:
            entry: dict = {}
            for split_name in ("discovery", "holdout"):
                group = [s for s in by_split[split_name] if feature in s["flags"]]
                g = group_stats(group, base_rates[split_name])
                info = g["labels"][key]
                entry[split_name] = {
                    "n": info["n"], "hits": info["hits"],
                    "rate_pct": info["rate_pct"], "lift": info["lift"],
                    "ret15_mean": g["ret15_mean"],
                    "ret15_median": g["ret15_median"]}
            entry["sign_flip_between_splits"] = sign_flip(
                entry["discovery"]["lift"], entry["holdout"]["lift"])
            per_label[key] = entry
        feature_stats[feature] = per_label
    return {
        "dates": dates, "n_dates": len(dates),
        "discovery_dates": disc_dates, "holdout_dates": hold_dates,
        "kept_samples": len(samples),
        "exclusions_by_reason": dict(exclusions),
        "kept_by_split": {k: len(v) for k, v in by_split.items()},
        "supported_features": list(HIST_FEATURES),
        "unsupported_tape_fields_in_hist": [
            "net_gex", "atm_ce_iv/atm_pe_iv", "pcr_oi/pcr_vol", "flip",
            "ce_oi_change_day/pe_oi_change_day", "call_wall/put_wall scalars "
            "(walls lists used instead)"],
        "base_rates": base,
        "feature_stats": feature_stats,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sample-sec", type=float, default=SAMPLE_SEC_DEFAULT)
    parser.add_argument("--out-dir", type=pathlib.Path, default=OUT_DIR)
    parser.add_argument("--max-dates", type=int, default=None,
                        help="smoke-test cap on the number of dates")
    args = parser.parse_args()

    t_start = time.perf_counter()
    from api.reports_api.nifty_arming import (  # lazy: pulls fastapi via chain10s
        build_pressure, load_tape, points_for_date, premium_residual, read_flow,
        safe_num,
    )

    dates_all = sorted(p.stem for p in CHAIN_DIR.glob("*.jsonl")
                       if ".gaps." not in p.name)
    if args.max_dates:
        dates_all = dates_all[: args.max_dates]
    disc_dates, hold_dates = split_dates(dates_all)
    split_of = {d: "discovery" for d in disc_dates}
    split_of.update({d: "holdout" for d in hold_dates})

    # Phase-2 subset families: split their own available dates 70/30.
    def _fam_map(date_list):
        dd, hh = split_dates(sorted(date_list))
        return {d: "discovery" for d in dd} | {d: "holdout" for d in hh}, dd, hh

    greeks_dates = [d for d in dates_all if (GREEKS_DIR / f"{d}.jsonl").exists()]
    futures_dates = [d for d in dates_all if (FUTURES_DIR / f"{d}.jsonl").exists()]
    term_dates = [d for d in dates_all if (FUTURES_DIR / f"term_{d}.jsonl").exists()]
    breadth_dates = breadth_usable_dates(dates_all)
    family_splits: dict[str, dict[str, str]] = {"global": dict(split_of)}
    family_split_dates: dict[str, dict] = {}
    for fam, dlist in (("greeks", greeks_dates), ("futures_basis", futures_dates),
                       ("futures_term", term_dates), ("breadth", breadth_dates)):
        fmap, fdisc, fhold = _fam_map(dlist)
        family_splits[fam] = fmap
        family_split_dates[fam] = {"dates": sorted(dlist),
                                   "discovery_dates": fdisc,
                                   "holdout_dates": fhold}
    family_split_dates["global"] = {"dates": dates_all,
                                    "discovery_dates": disc_dates,
                                    "holdout_dates": hold_dates}

    samples: list[dict] = []
    exclusions: Counter = Counter()
    ret30_unavailable = 0
    attempted = 0
    days_with_samples: list[str] = []
    field_notes: dict[str, str] = {}

    for date in dates_all:
        points = points_for_date(date)
        if not points:
            exclusions["no_points_for_date"] += 1
            continue
        # Tape: canonical reader, direct-file fallback if it returns empty.
        tape_rows = load_tape(date)
        if not tape_rows:
            tape_path = TAPE_DIR / f"{date}.jsonl"
            if tape_path.exists():
                tape_rows = []
                with open(tape_path) as fh:
                    for line in fh:
                        line = line.strip()
                        if line:
                            try:
                                tape_rows.append(json.loads(line))
                            except ValueError:
                                continue
        tape_rows = [r for r in tape_rows if isinstance(r, dict)
                     and parse_epoch(r.get("t")) is not None]
        tape_rows.sort(key=lambda r: str(r.get("t")))
        tape_epochs = [parse_epoch(r.get("t")) for r in tape_rows]
        tape_epochs = [float(e) for e in tape_epochs]  # all parseable above

        points = [p for p in points if isinstance(p, dict)
                  and parse_epoch(p.get("t")) is not None]
        points.sort(key=lambda p: str(p.get("t")))
        epochs = [float(parse_epoch(p["t"])) for p in points]  # type: ignore[arg-type]
        keep = [i for i, e in enumerate(epochs) if in_session(e)]
        points = [points[i] for i in keep]
        epochs = [epochs[i] for i in keep]
        if not points:
            exclusions["no_session_points"] += 1
            continue

        raw_epochs, raw_spots, strike_rows = load_raw_chain(date)
        if not raw_epochs:
            exclusions["no_raw_spot_series"] += 1
            continue
        # Bad-gap prefix over raw gaps: bad_prefix[m] = #bad gaps with index < m.
        bad_prefix = [0]
        for gi in range(len(raw_epochs) - 1):
            bad_prefix.append(bad_prefix[-1]
                              + (1 if raw_epochs[gi + 1] - raw_epochs[gi] > GAP_MAX_S else 0))
        bad_prefix.append(bad_prefix[-1])

        # Phase-2 per-date arrays (greeks/futures/breadth/ticks; empty if absent).
        greeks_epochs, greeks_ce_iv, greeks_pe_iv, greeks_gamma = \
            load_greeks_day(date)
        fut_epochs, fut_basis = load_futures_main_day(date)
        term_epochs, term_pairs = load_futures_term_day(date)
        breadth_epochs, breadth_adv = load_breadth_day(date)
        e_epochs, e_spots = load_ticks_day(date)
        if not e_epochs:
            e_epochs, e_spots = raw_epochs, raw_spots
        e_quiet = quiet_minutes_array(e_epochs, e_spots) if e_epochs else []
        e_abs_prefix = [0.0]
        for ei in range(1, len(e_spots)):
            e_abs_prefix.append(e_abs_prefix[-1] + abs(e_spots[ei] - e_spots[ei - 1]))
        sess_start = session_start_epoch(date)
        or_high = or_low = None
        if sess_start is not None and e_epochs:
            or_lo_i = bisect.bisect_left(e_epochs, sess_start)
            or_hi_i = bisect.bisect_left(e_epochs, sess_start + 1800.0)
            if or_hi_i > or_lo_i:
                or_high = max(e_spots[or_lo_i:or_hi_i])
                or_low = min(e_spots[or_lo_i:or_hi_i])

        # Rolling 1m reads per point (bisect index_ago; read_flow is canonical).
        reasons: list[str | None] = []
        for i, point in enumerate(points):
            j = index_ago_bisect(epochs, i, 60.0)
            # Reject a lookback stretched by a recorder hole (>120s to reach 60s).
            if epochs[i] - epochs[j] > 120.0 and j != i:
                reasons.append(None)
                continue
            d = {"ce": safe_num(point.get("ce")) - safe_num(points[j].get("ce")),
                 "pe": safe_num(point.get("pe")) - safe_num(points[j].get("pe"))}
            ce_now, ce_base = finite(point.get("cePrem")), finite(points[j].get("cePrem"))
            pe_now, pe_base = finite(point.get("pePrem")), finite(points[j].get("pePrem"))
            read = read_flow(
                d,
                ce_now - ce_base if ce_now is not None and ce_base is not None else None,
                pe_now - pe_base if pe_now is not None and pe_base is not None else None,
            )
            reasons.append(read["reason"] if read else None)
        sold_prefix = prefix_counts(reasons, "puts sold")
        bought_prefix = prefix_counts(reasons, "puts bought")

        pressure_cache: dict[int, float] = {}
        tape_feat_cache: dict[int, dict] = {}

        def pressure_rvol(epoch: float) -> float:
            count = bisect.bisect_right(tape_epochs, epoch)
            if count not in pressure_cache:
                if count == 0:
                    pressure_cache[count] = 0.0
                else:
                    pressure = build_pressure(tape_rows[:count])
                    pressure_cache[count] = max(
                        safe_num(pressure.get("last3Ratio")),
                        safe_num(pressure.get("lastRatio")),
                    )
            return pressure_cache[count]

        def tape_features(epoch: float) -> dict:
            k = bisect.bisect_right(tape_epochs, epoch) - 1
            if k not in tape_feat_cache:
                tape_feat_cache[k] = tape_prefix_features(tape_rows, tape_epochs, k)
            return tape_feat_cache[k]

        def lookback_delta(i: int, horizon: float):
            """(dCE, dPE) vs point >=horizon ago, or None if the span is not
            really ~horizon (series start or a recorder hole)."""
            j = index_ago_bisect(epochs, i, horizon)
            if not lookback_ok(epochs[i] - epochs[j], horizon):
                return None
            return (
                safe_num(points[i].get("ce")) - safe_num(points[j].get("ce")),
                safe_num(points[i].get("pe")) - safe_num(points[j].get("pe")),
            )

        day_samples_before = len(samples)
        for i in sample_indices(epochs, args.sample_sec):
            attempted += 1
            epoch = epochs[i]
            point = points[i]
            spot_p = finite(point.get("spot"))

            # --- forward window (raw series) ---------------------------------
            spot0_idx = bisect.bisect_right(raw_epochs, epoch) - 1
            if spot0_idx < 0:
                exclusions["before_series_start"] += 1
                continue
            if epoch - raw_epochs[spot0_idx] > GAP_MAX_S:
                exclusions["stale_spot_at_t"] += 1
                continue
            end15 = epoch + 900.0
            if end15 > raw_epochs[-1]:
                exclusions["beyond_series_end_15m"] += 1
                continue
            lo = bisect.bisect_right(raw_epochs, epoch)
            hi15 = bisect.bisect_right(raw_epochs, end15)
            if hi15 <= lo:
                exclusions["no_points_in_15m_window"] += 1
                continue
            if end15 - raw_epochs[hi15 - 1] > GAP_MAX_S:
                exclusions["stale_endpoint_15m"] += 1
                continue
            gap_start = lo - 1 if lo > 0 else lo
            bad = bad_prefix[hi15 - 1] - bad_prefix[gap_start] if hi15 - 1 > gap_start else 0
            if bad > 0:
                exclusions["stale_gap_in_15m_window"] += 1
                continue
            spot0 = raw_spots[spot0_idx]
            moves15: list[float] = []
            moves5: list[float] = []
            for idx in range(lo, hi15):
                move = raw_spots[idx] - spot0
                moves15.append(move)
                if raw_epochs[idx] <= epoch + 300.0:
                    moves5.append(move)
            labels = labels_from_moves(moves15, moves5)

            def endpoint(horizon_s: float):
                target = epoch + horizon_s
                if target > raw_epochs[-1]:
                    return None
                hidx = bisect.bisect_right(raw_epochs, target)
                if hidx <= lo or target - raw_epochs[hidx - 1] > GAP_MAX_S:
                    return None
                g0 = lo - 1 if lo > 0 else lo
                if bad_prefix[hidx - 1] - bad_prefix[g0] > 0 if hidx - 1 > g0 else False:
                    return None
                return raw_spots[hidx - 1] - spot0

            ret5 = endpoint(300.0)
            ret15 = endpoint(900.0)
            ret30 = endpoint(1800.0)
            if ret30 is None:
                ret30_unavailable += 1

            # --- causal features at t -----------------------------------------
            flags: set[str] = set()
            deltas: dict[int, tuple[float, float] | None] = {}
            for h in OI_HORIZONS:
                deltas[h] = lookback_delta(i, float(h))
            flags |= oi_delta_flags(deltas)

            j120 = index_ago_bisect(epochs, i, 120.0)
            stretched120 = not lookback_ok(epochs[i] - epochs[j120], 120.0)
            d_ce_prem = d_pe_prem = None
            if not stretched120:
                ce_now, ce_prev = finite(point.get("cePrem")), finite(points[j120].get("cePrem"))
                pe_now, pe_prev = finite(point.get("pePrem")), finite(points[j120].get("pePrem"))
                d_ce_prem = (ce_now - ce_prev
                             if ce_now is not None and ce_prev is not None else None)
                d_pe_prem = (pe_now - pe_prev
                             if pe_now is not None and pe_prev is not None else None)
            d120 = deltas[120]
            flow = flow_flags(d120[0] if d120 else None, d120[1] if d120 else None,
                              d_ce_prem, d_pe_prem)
            for name, on in flow.items():
                if on:
                    flags.add(name)

            spot_prev180_idx = index_ago_bisect(epochs, i, 180.0)
            vel180 = None
            if lookback_ok(epochs[i] - epochs[spot_prev180_idx], 180.0):
                sp_now = finite(point.get("spot"))
                sp_prev = finite(points[spot_prev180_idx].get("spot"))
                if sp_now is not None and sp_prev is not None:
                    vel180 = sp_now - sp_prev
            vflags = velocity_flags(vel180)
            for name, on in vflags.items():
                if on:
                    flags.add(name)
            vel_available = vel180 is not None
            if vel_available:
                for name in FLOW_FEATURES:
                    if flow[name]:
                        flags.add(f"{name}_and_flat" if vflags["spot_flat_abs_lt5"]
                                  else f"{name}_and_notflat")

            if not stretched120:
                ce_res = premium_residual(
                    finite(point.get("cePrem")), finite(points[j120].get("cePrem")),
                    spot_p, finite(points[j120].get("spot")), "ce")
                pe_res = premium_residual(
                    finite(point.get("pePrem")), finite(points[j120].get("pePrem")),
                    spot_p, finite(points[j120].get("spot")), "pe")
                if ce_res is not None and ce_res > 0.01:
                    flags.add("ce_prem_resid_gt1pct_120")
                if ce_res is not None and ce_res < -0.01:
                    flags.add("ce_prem_resid_lt_m1pct_120")
                if pe_res is not None and pe_res > 0.01:
                    flags.add("pe_prem_resid_gt1pct_120")
                if pe_res is not None and pe_res < -0.01:
                    flags.add("pe_prem_resid_lt_m1pct_120")

            tfeat = tape_features(epoch)
            for name in GEX_FEATURES + WALL_FEATURES + TAPE_UNUSED_FEATURES:
                if tfeat.get(name):
                    flags.add(name)
            if not tfeat.get("tape_available"):
                field_notes.setdefault(
                    "tape_prefix", "no tape row <= t for some samples; tape flags False")

            if pressure_rvol(epoch) >= 1.8:
                flags.add(PRESSURE_FEATURE)

            lo30 = max(0, i - STREAK_SAMPLES + 1)
            sold_n = sold_prefix[i + 1] - sold_prefix[lo30]
            bought_n = bought_prefix[i + 1] - bought_prefix[lo30]
            if sold_n >= STREAK_MIN:
                flags.add("put_sold_streak_ge8_last30")
            if bought_n >= STREAK_MIN:
                flags.add("put_bought_streak_ge8_last30")

            flags.add(f"hour_{hour_bucket(epoch)}")

            # --- Phase 2 features (causal at t) + family eligibility ----------
            eligible: set[str] = {"global"}

            # A. strike-level raw chain, 120s, common strikes only.
            raw_now_idx = spot0_idx
            if 0 <= raw_now_idx < len(strike_rows) and strike_rows[raw_now_idx]:
                raw_prev_idx = bisect.bisect_right(
                    raw_epochs, raw_epochs[raw_now_idx] - 120.0) - 1
                if raw_prev_idx >= 0 and lookback_ok(
                        raw_epochs[raw_now_idx] - raw_epochs[raw_prev_idx], 120.0):
                    flags |= strike_level_flags(
                        strike_rows[raw_now_idx], strike_rows[raw_prev_idx],
                        raw_spots[raw_now_idx],
                        tfeat.get("call_wall_strike"), tfeat.get("put_wall_strike"))

            # C. greeks (fresh <=120s), 5m changes + gamma vs 5m/60m ago.
            g_idx = bisect.bisect_right(greeks_epochs, epoch) - 1 \
                if greeks_epochs else -1
            if g_idx >= 0 and epoch - greeks_epochs[g_idx] <= 120.0:
                eligible.add("greeks")

                def _g_at(seconds_ago: float):
                    gi = bisect.bisect_right(
                        greeks_epochs, greeks_epochs[g_idx] - seconds_ago) - 1
                    if gi < 0 or not lookback_ok(
                            greeks_epochs[g_idx] - greeks_epochs[gi],
                            seconds_ago, 120.0):
                        return None, None, None
                    return greeks_ce_iv[gi], greeks_pe_iv[gi], greeks_gamma[gi]

                g5_ce, g5_pe, g5_gamma = _g_at(300.0)
                _, _, g60_gamma = _g_at(3600.0)
                ce_now_g, pe_now_g = greeks_ce_iv[g_idx], greeks_pe_iv[g_idx]
                ce_chg = (ce_now_g - g5_ce if ce_now_g is not None
                          and g5_ce is not None else None)
                pe_chg = (pe_now_g - g5_pe if pe_now_g is not None
                          and g5_pe is not None else None)
                skew_chg = None
                if None not in (ce_now_g, pe_now_g, g5_ce, g5_pe):
                    skew_chg = (ce_now_g - pe_now_g) - (g5_ce - g5_pe)
                for name, on in greeks_flags(
                        ce_now_g, pe_now_g, ce_chg, pe_chg, skew_chg,
                        greeks_gamma[g_idx], g5_gamma, g60_gamma).items():
                    if on:
                        flags.add(name)

            # D1. futures basis (1m file, fresh <=120s), 3m change.
            f_idx = bisect.bisect_right(fut_epochs, epoch) - 1 if fut_epochs else -1
            if f_idx >= 0 and epoch - fut_epochs[f_idx] <= 120.0:
                eligible.add("futures_basis")
                f3_idx = bisect.bisect_right(
                    fut_epochs, fut_epochs[f_idx] - 180.0) - 1
                basis_chg = None
                if f3_idx >= 0 and lookback_ok(
                        fut_epochs[f_idx] - fut_epochs[f3_idx], 180.0, 120.0):
                    basis_chg = fut_basis[f_idx] - fut_basis[f3_idx]
                for name, on in futures_basis_flags(
                        fut_basis[f_idx], basis_chg).items():
                    if on:
                        flags.add(name)

            # D2. futures term pairs (fresh <=120s; ~15m cadence -> sparse).
            tm_idx = bisect.bisect_right(term_epochs, epoch) - 1 \
                if term_epochs else -1
            if tm_idx >= 0 and epoch - term_epochs[tm_idx] <= 120.0 \
                    and term_pairs[tm_idx].get("near"):
                eligible.add("futures_term")
                prev_pair = term_pairs[tm_idx - 1] if tm_idx > 0 else None
                for name, on in term_pair_features(
                        term_pairs[tm_idx], prev_pair).items():
                    if on:
                        flags.add(name)

            # F. breadth (usable row fresh <=300s) + flat interaction.
            b_idx = bisect.bisect_right(breadth_epochs, epoch) - 1 \
                if breadth_epochs else -1
            if b_idx >= 0 and epoch - breadth_epochs[b_idx] <= 300.0:
                eligible.add("breadth")
                b5_idx = bisect.bisect_right(
                    breadth_epochs, breadth_epochs[b_idx] - 300.0) - 1
                adv_chg = None
                if b5_idx >= 0 and lookback_ok(
                        breadth_epochs[b_idx] - breadth_epochs[b5_idx],
                        300.0, 300.0):
                    adv_chg = breadth_adv[b_idx] - breadth_adv[b5_idx]
                for name, on in breadth_flags(
                        breadth_adv[b_idx], adv_chg,
                        vflags["spot_flat_abs_lt5"]).items():
                    if on:
                        flags.add(name)

            # E. spot structure on ticks (chain-spot fallback series).
            e_idx = bisect.bisect_right(e_epochs, epoch) - 1 if e_epochs else -1
            if e_idx >= 0 and epoch - e_epochs[e_idx] <= 120.0:
                e_hist = epoch - e_epochs[0]
                if e_hist >= 3600.0:
                    prior_ranges: list[float] = []
                    for k in range(11):
                        w_lo = bisect.bisect_right(e_epochs, epoch - 3600.0 + k * 300.0)
                        w_hi = bisect.bisect_right(e_epochs, epoch - 3600.0 + (k + 1) * 300.0)
                        if w_hi > w_lo:
                            seg = e_spots[w_lo:w_hi]
                            prior_ranges.append(max(seg) - min(seg))
                    last_lo = bisect.bisect_right(e_epochs, epoch - 300.0)
                    last_seg = e_spots[last_lo:e_idx + 1]
                    if len(prior_ranges) == 11 and last_seg:
                        med = statistics.median(prior_ranges)
                        ratio = ((max(last_seg) - min(last_seg)) / med
                                 if med > 0 else None)
                        for name, on in range_compression_flags(ratio).items():
                            if on:
                                flags.add(name)
                if e_idx < len(e_quiet) and e_quiet[e_idx] is not None:
                    q_min = e_quiet[e_idx]
                    if q_min >= 20.0:
                        flags.add("tick_quiet_ge20min")
                    if q_min >= 10.0:
                        flags.add("tick_quiet_ge10min")
                    if 5.0 <= q_min < 10.0:
                        flags.add("tick_quiet_5_10min")
                if e_hist >= 900.0:
                    lo900 = bisect.bisect_right(e_epochs, epoch - 900.0)
                    if lo900 >= 1 and e_idx >= lo900:
                        net15 = abs(e_spots[e_idx] - e_spots[lo900 - 1])
                        path15 = e_abs_prefix[e_idx] - e_abs_prefix[lo900 - 1]
                        eff = (net15 / path15) if path15 > 0 else None
                        for name, on in efficiency_flags(eff).items():
                            if on:
                                flags.add(name)
                if e_hist >= 1800.0:
                    lvl_idx = bisect.bisect_right(e_epochs, epoch - 1800.0)
                    if lvl_idx >= 1:
                        win_lo = bisect.bisect_right(e_epochs, epoch - 1800.0)
                        touches = crossing_count(
                            e_spots[win_lo:e_idx + 1], e_spots[lvl_idx - 1])
                        if touches >= 10:
                            flags.add("tick_touches30_ge10")
                        if touches >= 6:
                            flags.add("tick_touches30_ge6")
                        if touches <= 2:
                            flags.add("tick_touches30_le2")
                if sess_start is not None and epoch >= sess_start + 2700.0 \
                        and or_high is not None and or_low is not None:
                    for name, on in opening_range_flags(
                            spot0, or_high, or_low, True).items():
                        if on:
                            flags.add(name)

            samples.append({
                "date": date,
                "epoch": epoch,
                "t": point.get("t"),
                "hour": hour_bucket(epoch),
                "split": split_of[date],
                "spot0": spot0,
                "flags": flags,
                "labels": {k: labels[k] for k in LABEL_KEYS},
                "mfe15_pts": labels["mfe15_pts"],
                "mae15_pts": labels["mae15_pts"],
                "ret5": ret5,
                "ret15": ret15,
                "ret30": ret30,
                "vel180": vel180,
                "eligible": eligible,
            })
        if len(samples) > day_samples_before:
            days_with_samples.append(date)

    # --- base rates ----------------------------------------------------------
    by_split = {name: [s for s in samples if s["split"] == name]
                for name in ("discovery", "holdout")}
    base: dict[str, dict] = {}
    base_rates_by_split: dict[str, dict] = {}
    for name, group in (("discovery", by_split["discovery"]),
                        ("holdout", by_split["holdout"]),
                        ("all", samples)):
        g = group_stats(group)
        base_rates = base_rate_map(g)
        if name != "all":
            base_rates_by_split[name] = base_rates
        by_hour: dict[str, dict] = {}
        hours = sorted({s["hour"] for s in group})
        for hb in hours:
            hg = group_stats([s for s in group if s["hour"] == hb], base_rates)
            by_hour[hb] = {
                "n": hg["n"], "ret15_mean": hg["ret15_mean"],
                "labels": {k: {"rate_pct": hg["labels"][k]["rate_pct"],
                               "hits": hg["labels"][k]["hits"]}
                           for k in LABEL_KEYS},
            }
        base[name] = {"n": g["n"], "ret15_mean": g["ret15_mean"],
                      "ret15_median": g["ret15_median"],
                      "labels": g["labels"], "by_hour": by_hour}

    # --- family pools/bases (subset families split their own dates) ----------
    family_base_rates: dict[str, dict[str, dict]] = {}
    family_base: dict[str, dict] = {}
    family_pool_by_split: dict[str, dict[str, list]] = {}
    for family, fam_map in family_splits.items():
        pool = [s for s in samples if family in s.get("eligible", {"global"})]
        family_pool_by_split[family] = {
            split_name: [s for s in pool if fam_map.get(s["date"]) == split_name]
            for split_name in ("discovery", "holdout")}
        family_base_rates[family] = {}
        family_base[family] = {}
        for split_name in ("discovery", "holdout"):
            g = group_stats(family_pool_by_split[family][split_name])
            family_base_rates[family][split_name] = base_rate_map(g)
            family_base[family][split_name] = {
                "n": g["n"], "ret15_mean": g["ret15_mean"],
                "ret15_median": g["ret15_median"], "labels": g["labels"]}

    # --- every feature, both splits (family pool + family split) -------------
    feature_stats: dict[str, dict] = {}
    for feature in FEATURE_NAMES:
        family = FEATURE_FAMILY.get(feature, "global")
        per_label: dict[str, dict] = {k: {} for k in LABEL_KEYS}
        for split_name in ("discovery", "holdout"):
            group = [s for s in family_pool_by_split[family][split_name]
                     if feature in s["flags"]]
            g = group_stats(group, family_base_rates[family][split_name])
            for key in LABEL_KEYS:
                info = g["labels"][key]
                per_label[key][split_name] = {
                    "n": info["n"], "hits": info["hits"],
                    "rate_pct": info["rate_pct"], "lift": info["lift"],
                    "ret15_mean": g["ret15_mean"], "ret15_median": g["ret15_median"],
                }
        for key in LABEL_KEYS:
            per_label[key] = {
                "discovery": per_label[key]["discovery"],
                "holdout": per_label[key]["holdout"],
                "sign_flip_between_splits": sign_flip(
                    per_label[key]["discovery"]["lift"],
                    per_label[key]["holdout"]["lift"]),
            }
        feature_stats[feature] = per_label

    def ranked(label_key: str, split_name: str = "discovery", min_n: int = 200,
               families: set | None = None, features=None):
        rows = []
        for feature in (features or FEATURE_NAMES):
            if families is not None \
                    and FEATURE_FAMILY.get(feature, "global") not in families:
                continue
            info = feature_stats[feature][label_key][split_name]
            if info["n"] >= min_n and info["lift"] is not None:
                rows.append((info["lift"], feature))
        rows.sort(reverse=True)
        return [f for _, f in rows]

    # Headline combos are built from global-family singles only (their pool
    # and split are the main 20/9 chain split); subset families get their
    # own combos below.
    top_up = ranked("race15_up", families={"global"})[:5]
    top_down = ranked("race15_down", families={"global"})[:5]
    phase2_top_up = ranked("race15_up", min_n=100, features=PHASE2_FEATURE_NAMES)[:15]
    phase2_top_down = ranked("race15_down", min_n=100,
                             features=PHASE2_FEATURE_NAMES)[:15]

    # --- headline combos (max 10 accepted) ------------------------------------
    combo_candidates: list[tuple[tuple[str, ...], str, str]] = []

    def add_candidate(feats, label_key, why):
        combo_candidates.append((tuple(feats), label_key, why))

    if top_up:
        add_candidate((top_up[0], "spot_flat_abs_lt5"), "race15_up", "top-up x flat")
        add_candidate((top_up[0], "spot_notflat_abs_ge5_avail"), "race15_up",
                      "top-up x notflat")
    if top_down:
        add_candidate((top_down[0], "spot_flat_abs_lt5"), "race15_down", "top-down x flat")
        add_candidate((top_down[0], "spot_notflat_abs_ge5_avail"), "race15_down",
                      "top-down x notflat")
    for a, b in ((0, 1), (0, 2), (1, 2)):
        if len(top_up) > b:
            add_candidate((top_up[a], top_up[b]), "race15_up", "top-up pair")
        if len(top_down) > b:
            add_candidate((top_down[a], top_down[b]), "race15_down", "top-down pair")
    if len(top_up) > 1:
        add_candidate((top_up[1], "spot_flat_abs_lt5"), "race15_up", "top-up2 x flat")
        add_candidate((top_up[1], "spot_notflat_abs_ge5_avail"), "race15_up",
                      "top-up2 x notflat")
    if len(top_down) > 1:
        add_candidate((top_down[1], "spot_flat_abs_lt5"), "race15_down", "top-down2 x flat")
        add_candidate((top_down[1], "spot_notflat_abs_ge5_avail"), "race15_down",
                      "top-down2 x notflat")

    combos: list[dict] = []
    seen_combos: set[tuple[frozenset, str]] = set()
    for feats, label_key, why in combo_candidates:
        if len(combos) >= 10:
            break
        dedup_key = (frozenset(feats), label_key)
        if dedup_key in seen_combos or len(set(feats)) < 2:
            continue
        seen_combos.add(dedup_key)
        # Discovery support gate (>=50 samples) keeps useless ANDs out.
        disc_group = [s for s in by_split["discovery"]
                      if all(f in s["flags"] for f in feats)]
        if len(disc_group) < 50:
            continue
        entry: dict = {
            "features": list(feats),
            "definition": " AND ".join(feats),
            "label": label_key,
            "why": why,
            "splits": {},
            "episodes": {},
        }
        for split_name in ("discovery", "holdout"):
            group = [s for s in by_split[split_name]
                     if all(f in s["flags"] for f in feats)]
            g = group_stats(group, base_rates_by_split[split_name])
            info = g["labels"][label_key]
            sign = 1.0 if label_key == "race15_up" else -1.0
            hit_rate = (
                round(100.0 * sum(1 for s in group
                                  if s["ret15"] is not None and sign * s["ret15"] > 0)
                      / max(1, sum(1 for s in group if s["ret15"] is not None)), 2)
                if group else None)
            entry["splits"][split_name] = {
                "n": info["n"], "hits": info["hits"], "rate_pct": info["rate_pct"],
                "lift": info["lift"], "ret15_mean": g["ret15_mean"],
                "ret15_median": g["ret15_median"], "directional_hit_pct_15m": hit_rate,
            }
            episodes = greedy_episodes(group, EPISODE_SEP_S)
            eg = group_stats(episodes, base_rates_by_split[split_name])
            einfo = eg["labels"][label_key]
            e_hit = (
                round(100.0 * sum(1 for s in episodes
                                  if s["ret15"] is not None and sign * s["ret15"] > 0)
                      / max(1, sum(1 for s in episodes if s["ret15"] is not None)), 2)
                if episodes else None)
            entry["episodes"][split_name] = {
                "n_episodes": len(episodes), "race_win_pct": einfo["rate_pct"],
                "lift_vs_sample_base": einfo["lift"],
                "directional_hit_pct_15m": e_hit,
                "ret15_mean": eg["ret15_mean"], "ret15_median": eg["ret15_median"],
            }
        entry["sign_flip_between_splits"] = sign_flip(
            entry["splits"]["discovery"]["lift"], entry["splits"]["holdout"]["lift"])
        combos.append(entry)

    # --- Phase-2 subset-family combos (top single x flat, max 6) -------------
    def evaluate_family_combo(feats, label_key, family, why):
        entry: dict = {"features": list(feats),
                       "definition": " AND ".join(feats),
                       "label": label_key, "why": why, "family": family,
                       "splits": {}, "episodes": {}}
        for split_name in ("discovery", "holdout"):
            group = [s for s in family_pool_by_split[family][split_name]
                     if all(f in s["flags"] for f in feats)]
            g = group_stats(group, family_base_rates[family][split_name])
            info = g["labels"][label_key]
            sign = 1.0 if label_key == "race15_up" else -1.0
            denom = sum(1 for s in group if s["ret15"] is not None)
            hit_rate = (round(100.0 * sum(
                1 for s in group if s["ret15"] is not None and sign * s["ret15"] > 0)
                / denom, 2) if denom else None)
            entry["splits"][split_name] = {
                "n": info["n"], "hits": info["hits"], "rate_pct": info["rate_pct"],
                "lift": info["lift"], "ret15_mean": g["ret15_mean"],
                "ret15_median": g["ret15_median"],
                "directional_hit_pct_15m": hit_rate}
            episodes = greedy_episodes(group, EPISODE_SEP_S)
            eg = group_stats(episodes, family_base_rates[family][split_name])
            einfo = eg["labels"][label_key]
            edenom = sum(1 for s in episodes if s["ret15"] is not None)
            e_hit = (round(100.0 * sum(
                1 for s in episodes
                if s["ret15"] is not None and sign * s["ret15"] > 0) / edenom, 2)
                if edenom else None)
            entry["episodes"][split_name] = {
                "n_episodes": len(episodes), "race_win_pct": einfo["rate_pct"],
                "lift_vs_sample_base": einfo["lift"],
                "directional_hit_pct_15m": e_hit,
                "ret15_mean": eg["ret15_mean"], "ret15_median": eg["ret15_median"]}
        entry["sign_flip_between_splits"] = sign_flip(
            entry["splits"]["discovery"]["lift"], entry["splits"]["holdout"]["lift"])
        return entry

    phase2_combos: list[dict] = []
    for family in ("greeks", "futures_basis", "futures_term", "breadth"):
        if len(phase2_combos) >= 6:
            break
        for label_key in ("race15_up", "race15_down"):
            if len(phase2_combos) >= 6:
                break
            tops = ranked(label_key, min_n=100, families={family})
            if not tops:
                continue
            feats = (tops[0], "spot_flat_abs_lt5")
            disc_n = sum(1 for s in family_pool_by_split[family]["discovery"]
                         if all(f in s["flags"] for f in feats))
            if disc_n < 30:
                continue
            phase2_combos.append(evaluate_family_combo(
                feats, label_key, family, f"top-{family} x flat"))

    # --- survival candidates (descriptive; multiple-testing caveat applies) ---
    def survives(info_disc, info_hold, label_key, family: str = "global"):
        if info_disc["lift"] is None or info_hold["lift"] is None:
            return False
        if info_disc["lift"] <= 1 or info_hold["lift"] <= 1:
            return False
        if info_disc["n"] < 200 or info_hold["n"] < 100:
            return False
        base_disc = family_base[family]["discovery"]["ret15_mean"]
        base_hold = family_base[family]["holdout"]["ret15_mean"]
        if info_disc["ret15_mean"] is None or info_hold["ret15_mean"] is None \
                or base_disc is None or base_hold is None:
            return False
        if label_key.endswith("_up"):
            return (info_disc["ret15_mean"] > base_disc
                    and info_hold["ret15_mean"] > base_hold)
        return (info_disc["ret15_mean"] < base_disc
                and info_hold["ret15_mean"] < base_hold)

    candidates: list[dict] = []
    for feature in FEATURE_NAMES:
        for label_key in ("race15_up", "race15_down"):
            d = feature_stats[feature][label_key]["discovery"]
            h = feature_stats[feature][label_key]["holdout"]
            fam = FEATURE_FAMILY.get(feature, "global")
            if survives(d, h, label_key, fam):
                candidates.append({
                    "kind": "single", "features": [feature], "label": label_key,
                    "family": fam,
                    "lift_discovery": d["lift"], "lift_holdout": h["lift"],
                    "n_discovery": d["n"], "n_holdout": h["n"],
                    "min_lift": round(min(d["lift"], h["lift"]), 4),
                })
    for entry in combos:
        d, h = entry["splits"]["discovery"], entry["splits"]["holdout"]
        disc_ep = entry["episodes"]["discovery"]
        hold_ep = entry["episodes"]["holdout"]
        ep_ok = (disc_ep["lift_vs_sample_base"] is not None
                 and hold_ep["lift_vs_sample_base"] is not None
                 and disc_ep["lift_vs_sample_base"] > 1
                 and hold_ep["lift_vs_sample_base"] > 1
                 and disc_ep["n_episodes"] >= 30 and hold_ep["n_episodes"] >= 15)
        if survives(d, h, entry["label"]) or ep_ok:
            candidates.append({
                "kind": "combo", "features": entry["features"],
                "label": entry["label"],
                "lift_discovery": d["lift"], "lift_holdout": h["lift"],
                "n_discovery": d["n"], "n_holdout": h["n"],
                "episode_lift_discovery": disc_ep["lift_vs_sample_base"],
                "episode_lift_holdout": hold_ep["lift_vs_sample_base"],
                "n_episodes_discovery": disc_ep["n_episodes"],
                "n_episodes_holdout": hold_ep["n_episodes"],
                "min_lift": round(min(
                    x for x in (d["lift"], h["lift"]) if x is not None), 4)
                if d["lift"] is not None and h["lift"] is not None else None,
            })
    for entry in phase2_combos:
        d, h = entry["splits"]["discovery"], entry["splits"]["holdout"]
        disc_ep = entry["episodes"]["discovery"]
        hold_ep = entry["episodes"]["holdout"]
        ep_ok = (disc_ep["lift_vs_sample_base"] is not None
                 and hold_ep["lift_vs_sample_base"] is not None
                 and disc_ep["lift_vs_sample_base"] > 1
                 and hold_ep["lift_vs_sample_base"] > 1
                 and disc_ep["n_episodes"] >= 20 and hold_ep["n_episodes"] >= 10)
        if survives(d, h, entry["label"], entry["family"]) or ep_ok:
            candidates.append({
                "kind": "combo", "features": entry["features"],
                "label": entry["label"], "family": entry["family"],
                "lift_discovery": d["lift"], "lift_holdout": h["lift"],
                "n_discovery": d["n"], "n_holdout": h["n"],
                "episode_lift_discovery": disc_ep["lift_vs_sample_base"],
                "episode_lift_holdout": hold_ep["lift_vs_sample_base"],
                "n_episodes_discovery": disc_ep["n_episodes"],
                "n_episodes_holdout": hold_ep["n_episodes"],
                "min_lift": round(min(
                    x for x in (d["lift"], h["lift"]) if x is not None), 4)
                if d["lift"] is not None and h["lift"] is not None else None,
            })
    candidates.sort(key=lambda c: (c["min_lift"] is None, -(c["min_lift"] or 0)))

    inventory = build_inventory(dates_all)
    hist_extended = run_hist_extension()

    runtime_s = round(time.perf_counter() - t_start, 2)
    summary = {
        "corpus": {
            "dates": dates_all,
            "n_dates": len(dates_all),
            "discovery_dates": disc_dates,
            "holdout_dates": hold_dates,
            "days_with_kept_samples": days_with_samples,
            "sample_sec": args.sample_sec,
            "sampled_points_attempted": attempted,
            "kept_samples": len(samples),
            "excluded_samples": attempted - len(samples),
            "exclusions_by_reason": dict(exclusions),
            "ret30_unavailable_among_kept": ret30_unavailable,
            "runtime_sec": runtime_s,
            "kept_by_split": {k: len(v) for k, v in by_split.items()},
        },
        "base_rates": base,
        "feature_stats": feature_stats,
        "top_discovery_features": {
            "race15_up": ranked("race15_up")[:15],
            "race15_down": ranked("race15_down")[:15],
        },
        "combos": combos,
        "phase2_combos": phase2_combos,
        "inventory": inventory,
        "family_pools": {
            fam: {
                **family_split_dates.get(fam, {}),
                "eligible_samples_by_split": {
                    k: len(v) for k, v in family_pool_by_split[fam].items()},
                "base_rates": family_base[fam],
            } for fam in family_splits},
        "feature_families_non_global": dict(SUBSET_FEATURE_FAMILY),
        "hist_extended": hist_extended,
        "phase2_top_discovery_features": {
            "race15_up": phase2_top_up,
            "race15_down": phase2_top_down,
        },
        "survival_candidates": candidates,
        "unavailable_or_skipped_fields": {
            "tape_scalar_call_put_wall_missing_early": (
                "scalar call_wall/put_wall are None/absent on some early tape "
                "rows; wall distances fall back to walls.calls/puts[0] (max-OI "
                "entry). No feature skipped on this account."),
            **field_notes,
            "regime_iv_rv": "not used (not in the brief's feature list).",
        },
        "gitignore": gitignore_status(),
        "notes": [
            "points_for_date summarise is mildly non-causal (newest-snapshot "
            "reference strike, median-of-3 peek at i+1); features are rolling "
            "<=t given points, labels use the raw recorded spot series. A live "
            "implementation needs a causal summariser to reproduce these exactly.",
            "OI bucket names: _ge500k means >= +500k, _le_m500k means <= -500k; "
            "dnet = dPE - dCE. Horizon suffix is seconds (60/120/300).",
            "Flat = |spot(t)-spot(t-180s)| < 5pts (available required for "
            "notflat); directional velocity buckets are reported separately.",
            "Lookbacks stretched by a recorder hole (actual span > horizon+60s) "
            "yield no delta/velocity for that sample (flag False).",
            "Samples are 30s-spaced with overlapping 15m labels: effective n is "
            "far below the sample count. Episode dedupe (>=15m apart/day) is "
            "the honest n for headline combos.",
            "sign_flip_between_splits = lift on opposite sides of 1.0 in "
            "discovery vs holdout (noise). Survival candidates are descriptive "
            "and unadjusted for ~260 features x 2 labels of multiple testing.",
            "race15: +30 before -15 in 15m (up) / -30 before +15 (down); "
            "race20 is the symmetric +/-20 race; excursion5 is +/-40 in 5m; "
            "endpoints use last raw spot at/before t+h, None when stale/beyond.",
            "Pressure RVOL = max(last3Ratio, lastRatio) of build_pressure on "
            "the tape prefix <=t, cached per tape-prefix count; flag >=1.8.",
            "Wall erosion: nearest call wall (distance>=0, presqueeze-v2) OI "
            "delta <=-150k over ~120s of tape with dist<=40; put mirror added. "
            "OI via walls list / strikes_top / chain, None -> False.",
            "Streaks: rolling_read (1m, bisect index_ago) reasons 'puts sold' / "
            "'puts bought' counted over the last 30 points (5m), flag >=8 — "
            "the score_pre_move STREAK_MIN definition, computed once per point.",
            "Phase 2A strike buckets use strikes present at BOTH endpoints "
            "(common set); ATM = |strike-spot|<=100 vs spot at t, CE/PE "
            "ITM/OTM mirrored. dvol is the cumulative-volume delta; dprem "
            "is the bucket-mean premium delta over 120s. Wall-strike flags "
            "use the tape-prefix call/put wall strike on raw rows.",
            "Phase 2B tape lookbacks: 5m deltas vs tape row <=t_k-300s "
            "(span <=420s), max-pain migration vs <=t_k-900s (<=1020s); "
            "flip distance = spot-flip, max-pain distance = spot-max_pain.",
            "Phase 2C greeks: ATM = nearest strike to spot in the greeks "
            "row; gamma_near = CE+PE gamma summed within +/-100pts. An "
            "absolute gamma level is DTE-confounded, so relative flags "
            "(vs 5m/60m ago) carry the level/change read; the ge0.02 "
            "absolute flag is descriptive only. Freshness <=120s.",
            "Phase 2D futures: basis from the 1m main file (close-row spot), "
            "3m change vs row <=fut_t-180s; term slope/pcr/max-pain from "
            "term pairs (near/next expiry) gated to <=120s freshness "
            "(pairs are ~15m cadence, so term coverage is sparse by design).",
            "Phase 2E ticks: range compression = range(last 5m)/median of "
            "the 11 prior non-overlapping 5m ranges in the last 60m; "
            "quiet = minutes since trailing-3m |move| last exceeded 15pts "
            "(precomputed per tick, censored at series start); efficiency "
            "= |net15m|/path15m (tick-to-tick); touches = crossings of the "
            "fixed spot(t-30m) level in the last 30m; OR = 09:15-09:45 "
            "ticks range, position flags only from 10:00.",
            "Phase 2F breadth: usable rows are in-session, non-stale, "
            "advances_pct non-null; fresh <=300s; 5m change vs row "
            "<=t-300s. Only dates with >=1 such fresh row form the pool "
            "(most advances_pct rows are stale-flagged, as_of hours old).",
            "Subset families (greeks/futures/breadth): pool = samples "
            "fresh-eligible at t on that family's dates; discovery/holdout "
            "are the first/last 70/30 of THOSE dates; lift is vs the "
            "family-pool base rate, not the global base.",
            "Hist extension (hist_extended): separate corpus (nifty_hist "
            "1m rows), own 70/30 chronological split, 120s-gap label "
            "tolerance (1m cadence), features limited to fields hist "
            "carries (walls/max_pain/chain OI). Not merged with the main "
            "corpus stats.",
        ],
    }

    write_path = args.out_dir / "summary.json"
    write_path.parent.mkdir(parents=True, exist_ok=True)
    write_path.write_text(json.dumps(summary, indent=2) + "\n")

    # --- stdout ---------------------------------------------------------------
    def pct(v):
        return "  —  " if v is None else f"{v:5.2f}%"

    def lift_s(v):
        return "  —  " if v is None else f"{v:5.2f}"

    print(f"Premove edge research — {len(dates_all)} chain dates, "
          f"sample every {args.sample_sec:g}s")
    print(f"  discovery dates ({len(disc_dates)}): {disc_dates}")
    print(f"  holdout dates ({len(hold_dates)}): {hold_dates}")
    print(f"  attempted={attempted} kept={len(samples)} "
          f"excluded={attempted - len(samples)} {dict(exclusions)}")
    print(f"  ret30 unavailable among kept: {ret30_unavailable}; "
          f"runtime={runtime_s}s")
    print(f"  gitignore: {summary['gitignore']}")
    print()
    print("=== Phase 0 data inventory (required datasets) ===")
    for inv in inventory:
        if inv["dataset"] in {
                "nifty_chain10s", "nifty_tape", "nifty_chain10s_greeks",
                "nifty_futures (+term_*)", "nifty_ticks",
                "nifty_breadth/history", "nifty_wall_events", "nifty_timing",
                "nifty_hist", "nifty_hist2", "nifty_reports",
                "sensex_futures", "options_chain10s (generic/SENSEX)"}:
            print(f"  {inv['dataset']:<34} files={inv['files']:<4} "
                  f"days={inv['days_covered']:<4} "
                  f"range={inv['date_range'][0]}..{inv['date_range'][1]} "
                  f"usable={inv['usable_for_causal_pre_move']}")
    print(f"  (+{max(0, len(inventory) - 13)} other datasets inventoried in "
          f"summary.json under 'inventory')")
    print()
    print("=== Base rates ===")
    for split_name in ("discovery", "holdout", "all"):
        b = base[split_name]
        print(f"-- {split_name} (n={b['n']}, ret15 mean={b['ret15_mean']} "
              f"med={b['ret15_median']}) --")
        for key in LABEL_KEYS:
            info = b["labels"][key]
            print(f"  {key:<18} hits={info['hits']:<6d} rate={pct(info['rate_pct'])}")
    print()
    print("=== Base race15_up / race15_down rate by hour ===")
    for split_name in ("discovery", "holdout"):
        print(f"-- {split_name} --")
        for hb, hb_info in sorted(base[split_name]["by_hour"].items()):
            up = hb_info["labels"]["race15_up"]["rate_pct"]
            dn = hb_info["labels"]["race15_down"]["rate_pct"]
            print(f"  hour {hb} n={hb_info['n']:<5d} up={pct(up)} down={pct(dn)}")

    for label_key in ("race15_up", "race15_down"):
        print(f"\n=== Top features for {label_key} (discovery lift, n_disc>=200) ===")
        print(f"  {'feature':<44} {'nD':>5} {'rateD':>6} {'liftD':>5} {'nH':>5} "
              f"{'rateH':>6} {'liftH':>5} {'meanD':>8} {'meanH':>8} flip")
        for feature in ranked(label_key)[:15]:
            d = feature_stats[feature][label_key]["discovery"]
            h = feature_stats[feature][label_key]["holdout"]
            flip = "*" if feature_stats[feature][label_key][
                "sign_flip_between_splits"] else " "
            mean_d = "—" if d["ret15_mean"] is None else f"{d['ret15_mean']:8.2f}"
            mean_h = "—" if h["ret15_mean"] is None else f"{h['ret15_mean']:8.2f}"
            print(f"  {feature:<44} {d['n']:>5} {pct(d['rate_pct'])} {lift_s(d['lift'])} "
                  f"{h['n']:>5} {pct(h['rate_pct'])} {lift_s(h['lift'])} "
                  f"{mean_d} {mean_h} {flip}")

    print("\n=== Survival candidates (lift>1 both splits, det. endpoint agrees) ===")
    if not candidates:
        print("  none")
    for c in candidates[:20]:
        print(f"  [{c['kind']}] {'+'.join(c['features'])} vs {c['label']}: "
              f"liftD={c['lift_discovery']} liftH={c['lift_holdout']} "
              f"nD={c['n_discovery']} nH={c['n_holdout']}"
              + (f" epLiftD={c.get('episode_lift_discovery')} "
                 f"epLiftH={c.get('episode_lift_holdout')} "
                 f"episodes={c.get('n_episodes_discovery')}/{c.get('n_episodes_holdout')}"
                 if c["kind"] == "combo" else "")
              + (f" family={c['family']}" if c.get("family") else ""))

    print("\n=== Headline combos (episode-deduped >=15m/day) ===")
    for entry in combos:
        print(f"  {'+'.join(entry['features'])} vs {entry['label']} "
              f"[flip={'yes' if entry['sign_flip_between_splits'] else 'no'}]")
        for split_name in ("discovery", "holdout"):
            s_info = entry["splits"][split_name]
            e_info = entry["episodes"][split_name]
            print(f"    {split_name:<9} n={s_info['n']:<5} rate={pct(s_info['rate_pct'])} "
                  f"lift={lift_s(s_info['lift'])} ret15mean={s_info['ret15_mean']} "
                  f"dirhit={pct(s_info['directional_hit_pct_15m'])} | "
                  f"episodes={e_info['n_episodes']:<4} racewin={pct(e_info['race_win_pct'])} "
                  f"eplift={lift_s(e_info['lift_vs_sample_base'])} "
                  f"epdirhit={pct(e_info['directional_hit_pct_15m'])}")

    for label_key, tops in (("race15_up", phase2_top_up),
                            ("race15_down", phase2_top_down)):
        print(f"\n=== Phase-2 top features for {label_key} "
              f"(discovery lift, n_disc>=100) ===")
        print(f"  {'feature':<44} {'fam':<15} {'nD':>5} {'rateD':>6} {'liftD':>5} "
              f"{'nH':>5} {'rateH':>6} {'liftH':>5} {'meanD':>8} {'meanH':>8} flip")
        for feature in tops:
            d = feature_stats[feature][label_key]["discovery"]
            h = feature_stats[feature][label_key]["holdout"]
            flip = "*" if feature_stats[feature][label_key][
                "sign_flip_between_splits"] else " "
            mean_d = "—" if d["ret15_mean"] is None else f"{d['ret15_mean']:8.2f}"
            mean_h = "—" if h["ret15_mean"] is None else f"{h['ret15_mean']:8.2f}"
            fam = FEATURE_FAMILY.get(feature, "global")
            print(f"  {feature:<44} {fam:<15} {d['n']:>5} {pct(d['rate_pct'])} "
                  f"{lift_s(d['lift'])} {h['n']:>5} {pct(h['rate_pct'])} "
                  f"{lift_s(h['lift'])} {mean_d} {mean_h} {flip}")

    print("\n=== Phase-2 subset-family combos (episode-deduped) ===")
    if not phase2_combos:
        print("  none (no top single x flat passed the discovery support gate)")
    for entry in phase2_combos:
        print(f"  {'+'.join(entry['features'])} vs {entry['label']} "
              f"[{entry['family']}, flip="
              f"{'yes' if entry['sign_flip_between_splits'] else 'no'}]")
        for split_name in ("discovery", "holdout"):
            s_info = entry["splits"][split_name]
            e_info = entry["episodes"][split_name]
            print(f"    {split_name:<9} n={s_info['n']:<5} rate={pct(s_info['rate_pct'])} "
                  f"lift={lift_s(s_info['lift'])} ret15mean={s_info['ret15_mean']} "
                  f"dirhit={pct(s_info['directional_hit_pct_15m'])} | "
                  f"episodes={e_info['n_episodes']:<4} "
                  f"racewin={pct(e_info['race_win_pct'])} "
                  f"eplift={lift_s(e_info['lift_vs_sample_base'])} "
                  f"epdirhit={pct(e_info['directional_hit_pct_15m'])}")

    print("\n=== Hist extension (nifty_hist, own split) ===")
    print(f"  dates={hist_extended['n_dates']} "
          f"({hist_extended['discovery_dates'][0] if hist_extended['discovery_dates'] else '?'}.."
          f"{hist_extended['holdout_dates'][-1] if hist_extended['holdout_dates'] else '?'}) "
          f"kept={hist_extended['kept_samples']} "
          f"exclusions={hist_extended['exclusions_by_reason']}")
    for split_name in ("discovery", "holdout"):
        hb = hist_extended["base_rates"][split_name]
        print(f"  base {split_name} n={hb['n']} "
              f"race15_up={pct(hb['labels']['race15_up']['rate_pct'])} "
              f"race15_down={pct(hb['labels']['race15_down']['rate_pct'])} "
              f"ret15mean={hb['ret15_mean']}")
    for label_key in ("race15_up", "race15_down"):
        rows = []
        for feature in HIST_FEATURES:
            info = hist_extended["feature_stats"][feature][label_key]["discovery"]
            if info["n"] >= 200 and info["lift"] is not None:
                rows.append((info["lift"], feature))
        rows.sort(reverse=True)
        print(f"  top hist features {label_key} (n_disc>=200):")
        for lift_v, feature in rows[:8]:
            d = hist_extended["feature_stats"][feature][label_key]["discovery"]
            h = hist_extended["feature_stats"][feature][label_key]["holdout"]
            flip = "*" if hist_extended["feature_stats"][feature][label_key][
                "sign_flip_between_splits"] else " "
            print(f"    {feature:<32} nD={d['n']:<6} rateD={pct(d['rate_pct'])} "
                  f"liftD={lift_s(d['lift'])} nH={h['n']:<6} "
                  f"rateH={pct(h['rate_pct'])} liftH={lift_s(h['lift'])} {flip}")

    print(f"\nWrote {write_path} (runtime {runtime_s}s)")
    print("Caveat: points_for_date summarise is mildly non-causal; see docstring.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
