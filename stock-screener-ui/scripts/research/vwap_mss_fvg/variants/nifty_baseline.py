#!/usr/bin/env python
"""W12 — the fill-honest ``mss5 + next_open`` baseline on the NIFTY50 1m cache.

This is ONE pre-declared variant, run once, with nothing tuned. It composes the
same primitives as W02 (swing-5 5m MSS usable only once its HTF bar has closed),
W01 (``next_open`` fill), strict 1m FVG, VWAP on and 1:1 R:R, then applies the
IST session clock (09:15-15:30, no entry after 15:15) to the cached
``NSE_NIFTY50-INDEX__1.parquet`` bars. The frame adapter and the fill-honesty
checks are imported from ``india_context``; event detection, ATR, simulation,
statistics and resampling come from the shared study primitives.

TWO LOUD ASSUMPTIONS (neither is an observation):

* The parquet has NO bid/ask. ``spread_pts = 0.5`` index points is a
  pre-declared proxy (about 0.02% at 25,000), swept at 0.25 / 0.5 / 1.0 points.
  That sweep IS the stated 0.5x / 1x / 2x cost gate, expressed in points.
* Index-level ``volume`` provenance is unverified (likely aggregated turnover).
  VWAP consumes it, so the VWAP filter is a proxy, not an observed traded VWAP.

No network call is made; the parquet is read-only. Reproduce:
  .venv/bin/python -m scripts.research.vwap_mss_fvg.variants.nifty_baseline
"""
from __future__ import annotations

import json
import os
import sys
from typing import Any

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import oos_yf, study  # noqa: E402
from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import entry_timing  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import india_context as IC  # noqa: E402

ID = "W12"
TOPIC = "nifty_baseline"
VARIANT = "mss5_next_open"
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/nifty_baseline.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W12_nifty_baseline.json"
NIFTY_PARQUET = os.path.join(
    ROOT, "experiments", "data", "nifty_options", "candles",
    "NSE_NIFTY50-INDEX__1.parquet",
)

TZ = IC.TZ                                  # reuses the W10 IST frame adapter
SPREAD_PROXY = 0.5                          # index points, ASSUMED NOT OBSERVED
SPREAD_POINTS = (0.25, 0.5, 1.0)            # pre-declared; = 0.5x / 1x / 2x
SWING = 5
HTF_MIN = 5
STRICT_FVG = True
TIMING = "B"                                # W01 next_open
VWAP_ON = True
RR = 1.0
SESSION_OPEN = 9 * 60 + 15                  # 09:15 IST
SESSION_CLOSE = 15 * 60 + 30                # 15:30 IST
LAST_ENTRY = 15 * 60 + 15                   # hard rule: no entry after 15:15 IST
EOD = SESSION_CLOSE                         # no overnight; last bar is 15:29
TRAIN_FRAC = 0.70
VALID_SESSION_MIN_BARS = 60          # same minimum as build_days
VALID_SESSION_VOLUME_FRAC = 0.50     # >=50% of in-session bars with volume > 0
MIN_N = 30
MIN_SESSIONS = 100
MIN_HOLDOUT_SESSIONS = 30
ALPHA = 0.05
N_BOOT = 5000
N_PERM = 10000
SEED = S.SEED

GATE_TEXT = (
    '> a variant is "validated" only if (a) ≥30 filtered trades on a TRUE '
    "holdout never used for derivation, (b) bootstrap 95% CI lower bound > 0 R, "
    "(c) matched-placebo permutation p < 0.05, (d) survives a second "
    "instrument/context, (e) fill honesty: no profit exit on entry-fill bar, "
    "gap-through stops fill at open, same-bar target share disclosed, (f) honest "
    "cost sweep at 0.5×/1×/2× spread. Variants failing any are recorded as "
    "negative/insufficient — never promoted."
)


class _TradeList(list):
    """A trade list that also carries the event-level risk-skip count."""

    skipped_risk = 0


# --------------------------------------------------------------------------
# data — on-disk parquet only, never a network fetch
# --------------------------------------------------------------------------

def load_nifty(path: str | None = None,
               spread_pts: float = SPREAD_PROXY) -> pd.DataFrame:
    """Map the cached NIFTY parquet to the study's exact 1m bar contract.

    An IST session is 09:15-15:30; the file also carries a 09:14 placeholder
    bar, occasional pre-open/extended-hours rows and a few post-15:29 rows.
    Those are dropped by the declared session clock, never silently coerced.
    """
    raw = pd.read_parquet(path or NIFTY_PARQUET)
    ts = pd.DatetimeIndex(
        pd.to_datetime(raw["ts"], utc=True).dt.tz_convert(TZ), name="t"
    )
    frame = raw[["open", "high", "low", "close", "volume"]].copy()
    frame.columns = ["o", "h", "l", "c", "vol"]
    frame.index = ts
    frame = IC.prepare_frame(frame)
    frame = frame[np.isfinite(frame[list("ohlc")]).all(axis=1)]
    frame = frame[(frame[list("ohlc")] > 0).all(axis=1)]
    hm = frame.index.hour * 60 + frame.index.minute
    frame = frame[(hm >= SESSION_OPEN) & (hm < SESSION_CLOSE)]
    frame = frame[~frame.index.duplicated(keep="first")].sort_index()
    frame["vol"] = frame["vol"].astype(float)
    frame["ticks"] = 1
    frame["spread_pts"] = float(spread_pts)
    return frame[list(oos_yf.BAR_COLUMNS)]


def valid_session_dates(frame: pd.DataFrame) -> list[str]:
    """Sorted dates of sessions that can actually support the VWAP-on filter.

    Exact rule: a session must contain at least ``VALID_SESSION_MIN_BARS``
    in-session (09:15-15:29) bars and have volume > 0 on at least
    ``VALID_SESSION_VOLUME_FRAC`` of those bars. A zero-volume session leaves
    VWAP undefined, so treating it as usable would silently mislabel the whole
    surviving period as a holdout.
    """
    kept: list[str] = []
    for date, group in frame.groupby(frame.index.date):
        volume = group["vol"].to_numpy(float)
        if len(volume) < VALID_SESSION_MIN_BARS:
            continue
        if float(np.mean(volume > 0)) < VALID_SESSION_VOLUME_FRAC:
            continue
        kept.append(str(date))
    return sorted(kept)


def session_vwap(frame: pd.DataFrame) -> pd.Series:
    """Cumulative typical-price VWAP restarted at the 09:15 IST session open."""
    out = np.full(len(frame), np.nan, dtype=float)
    for _, positions in frame.groupby(frame.index.date).indices.items():
        positions = np.asarray(positions, dtype=int)
        group = frame.iloc[positions]
        hm = group.index.hour * 60 + group.index.minute
        in_session = (hm >= SESSION_OPEN) & (hm < SESSION_CLOSE)
        volume = np.where(in_session, group["vol"].to_numpy(float), 0.0)
        typical = (group["h"].to_numpy(float) + group["l"].to_numpy(float)
                   + group["c"].to_numpy(float)) / 3.0
        cum_v = np.cumsum(volume)
        cum_pv = np.cumsum(np.where(in_session, typical * volume, 0.0))
        out[positions] = np.where(
            in_session & (cum_v > 0), cum_pv / np.maximum(cum_v, 1e-12), np.nan
        )
    return pd.Series(out, index=frame.index)


def build_days(frame: pd.DataFrame) -> list[S.Day]:
    """One causal 1m frame per IST session; VWAP/ATR use only completed bars."""
    vwap_all = session_vwap(frame)
    days: list[S.Day] = []
    for date, g in frame.groupby(frame.index.date):
        hm = (g.index.hour * 60 + g.index.minute).to_numpy()
        if len(g) < 60 or int(((hm >= SESSION_OPEN) & (hm < SESSION_CLOSE)).sum()) < 60:
            continue
        o, h, l, c = (g[k].to_numpy(float) for k in ("o", "h", "l", "c"))
        days.append(S.Day(
            date=date, t=hm, o=o, h=h, l=l, c=c,
            vol=g["vol"].to_numpy(float),
            vwap=vwap_all.loc[g.index].to_numpy(float),
            atr=S._atr14(g),
            spread=g["spread_pts"].to_numpy(float),
        ))
    return days


def events_and_zones(
    frame: pd.DataFrame,
) -> tuple[dict[Any, list[dict[str, Any]]], dict[Any, list[dict[str, Any]]]]:
    """Shared ICT primitives; MSS is mapped forward only after its HTF close."""
    return study._htf_mss(frame)[(SWING, HTF_MIN)], study._fvg_zones(frame)[STRICT_FVG]


# --------------------------------------------------------------------------
# frozen baseline
# --------------------------------------------------------------------------

def entry_window_ok(mss_idx: int, j: int, t: np.ndarray) -> bool:
    return bool(0 <= j - mss_idx <= S.MAX_HOLD_BARS and t[j] < LAST_ENTRY)


def entry_allowed(t: int, close: float, vwap: float, side: int,
                  vwap_on: bool) -> bool:
    if t >= LAST_ENTRY or t < SESSION_OPEN:
        return False
    if not vwap_on:
        return True
    if not np.isfinite(vwap):
        return False
    return (close > vwap) if side > 0 else (close < vwap)


def run_baseline(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    zones_by_day: dict[Any, list[dict[str, Any]]],
) -> _TradeList:
    """W01 timing B on the W02 event source, with the IST clock applied."""
    trades = _TradeList()
    skipped_risk = 0
    for day in days:
        zones = zones_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
        busy_until = -1
        for event in events:
            mss_idx = int(event["idx"])
            if mss_idx <= busy_until or not entry_window_ok(mss_idx, mss_idx, day.t):
                continue
            side = int(event["dir"])
            zone = None
            for cand in zones:
                if int(cand["idx"]) <= mss_idx or not S.fvg_aligned(side, cand["dir"]):
                    continue
                idx = int(cand["idx"])
                if S.valid_zone(cand, float(day.spread[idx]), float(day.atr[idx])):
                    zone = cand
                    break
                skipped_risk += 1
            if zone is None:
                continue
            if not entry_allowed(
                int(day.t[zone["idx"]]), float(day.c[zone["idx"]]),
                float(day.vwap[zone["idx"]]), side, VWAP_ON,
            ):
                continue
            stop = float(zone["bottom"] if side > 0 else zone["top"])
            j = int(zone["idx"]) + 1
            if j >= len(day.t) or not entry_window_ok(mss_idx, j, day.t):
                continue
            hit = entry_timing.next_open_fill(zone["idx"], day.o)
            if hit is None:
                continue
            fill = float(hit["fill"])
            edge = entry_timing.near_edge(zone)
            gap = (fill < edge) if side > 0 else (fill > edge)
            if (side > 0 and fill <= stop) or (side < 0 and fill >= stop):
                skipped_risk += 1
                break
            target = S.trade_levels(side, fill, stop, RR)
            tr = S.simulate(
                side, fill, stop, target, day.o, day.h, day.l, day.c,
                day.t, j, float(day.spread[j]), eod=EOD,
            )
            trades.append({
                **tr,
                "date": day.date,
                "entry_t": int(day.t[j]),
                "entry_idx": j,
                "side": side,
                "mss_htf_idx": event["htf_idx"],
                "fvg_idx": zone["idx"],
                "fill_gap": gap,
                "same_bar_target": entry_timing.same_bar_target_reached(
                    side, day.h, day.l, target, j
                ),
            })
            busy_until = j + tr["bars"]
            break
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    trades.skipped_risk = skipped_risk
    return trades


def split_dates(dates: list[str]) -> tuple[list[str], list[str], str | None]:
    ordered = sorted(dates)
    cut_idx = int(len(ordered) * TRAIN_FRAC)
    cut = ordered[cut_idx] if cut_idx < len(ordered) else None
    return ordered[:cut_idx], ordered[cut_idx:], cut


def matched_placebo_p(
    trades: list[dict[str, Any]],
    days: list[S.Day],
    n_perm: int = N_PERM,
    seed: int = SEED,
) -> float:
    """Seeded one-sided placebo: same-session bars, matched count/risk/cost."""
    if not trades:
        return float("nan")
    by_date = {day.date: day for day in days}
    allowed: dict[Any, np.ndarray] = {}
    spec: list[tuple[Any, float]] = []
    for tr in trades:
        day = by_date.get(tr["date"])
        if day is None or float(tr["risk"]) <= 0:
            return float("nan")
        if tr["date"] not in allowed:
            allowed[tr["date"]] = np.flatnonzero(
                (day.t >= SESSION_OPEN) & (day.t < LAST_ENTRY)
            )
        if not len(allowed[tr["date"]]):
            return float("nan")
        spec.append((tr["date"], float(tr["risk"])))
    rng = np.random.default_rng(seed)
    observed = float(np.mean([float(tr["R"]) for tr in trades]))
    counts = 0
    for _ in range(int(n_perm)):
        sample = np.empty(len(spec), dtype=float)
        for k, (date, risk) in enumerate(spec):
            day = by_date[date]
            j = int(rng.choice(allowed[date]))
            side = int(rng.choice((-1, 1)))
            entry = float(day.o[j])
            stop = entry - side * risk
            tr = S.simulate(
                side, entry, stop, S.trade_levels(side, entry, stop),
                day.o, day.h, day.l, day.c, day.t, j,
                float(day.spread[j]), eod=EOD,
            )
            sample[k] = float(tr["R"])
        if float(sample.mean()) >= observed - 1e-12:
            counts += 1
    return (1.0 + counts) / (1.0 + int(n_perm))


def fill_honesty_checks() -> dict[str, bool]:
    """The inherited W10 contract checks (stop before target, gap at open)."""
    return IC.fill_honesty_checks()


# --------------------------------------------------------------------------
# gate and reporting
# --------------------------------------------------------------------------

def _num(value: Any) -> float | None:
    if value is None:
        return None
    v = float(value)
    return round(v, 6) if np.isfinite(v) else None


def _finite(value: Any) -> bool:
    return value is not None and bool(np.isfinite(float(value)))


def gate_result(metrics: dict[str, Any]) -> str:
    """The verbatim STATE.md gate, fail-closed on too few sessions/trades."""
    if (int(metrics["holdout_n"]) < MIN_N
            or int(metrics["sessions"]) < MIN_SESSIONS
            or int(metrics["holdout_sessions"]) < MIN_HOLDOUT_SESSIONS):
        return "INSUFFICIENT"
    if int(metrics.get("train_n", 0)) == 0:
        return "FAIL"
    ok = (
        _finite(metrics["ci_low"]) and float(metrics["ci_low"]) > 0
        and _finite(metrics["placebo_p"]) and float(metrics["placebo_p"]) < ALPHA
        and _finite(metrics["same_bar_target_share"])
        and bool(metrics["fill_honest"])
        and all(
            _finite(row["mean_R"]) and float(row["mean_R"]) > 0
            for row in metrics["sweep"]
        )
    )
    return "PASS" if ok else "FAIL"


def build_record(metrics: dict[str, Any]) -> dict[str, Any]:
    """The exact W12 JSON schema; both assumptions are disclosed in `note`."""
    numbers = {
        "sessions": int(metrics["sessions"]),
        "cut_date": metrics["cut_date"],
        "train_n": int(metrics["train_n"]),
        "train_mean_R": _num(metrics["train_mean_R"]),
        "holdout_n": int(metrics["holdout_n"]),
        "holdout_mean_R": _num(metrics["mean_R"]),
        "holdout_wr": _num(metrics["holdout_wr"]),
        "holdout_ci_low": _num(metrics["ci_low"]),
        "placebo_p": _num(metrics["placebo_p"]),
        "same_bar_target_share": _num(metrics["same_bar_target_share"]),
        "gap_stop_share": _num(metrics["gap_stop_share"]),
        "spread_assumed": SPREAD_PROXY,
        "cost_sweep": {
            str(row["spread_pts"]): _num(row["mean_R"]) for row in metrics["sweep"]
        },
    }
    sweep_text = "; ".join(
        f"{row['spread_pts']:g} pts: n={row['n']} mean_R={row['mean_R']}"
        for row in metrics["sweep"]
    )
    split_note = (
        f"DATA-INTEGRITY CORRECTION: an earlier W12 pass split 70/30 over all "
        f"{metrics['total_sessions']} sessions, but pre-2025 bars carry volume=0, "
        f"so VWAP is undefined and the VWAP-on filter rejected every candidate "
        f"there — train_n=0 and the entire usable period was mislabeled as holdout. "
        f"VALID SESSION RULE (exact): a session must have at least "
        f"{VALID_SESSION_MIN_BARS} in-session 09:15-15:29 bars AND volume>0 on at "
        f"least {int(VALID_SESSION_VOLUME_FRAC * 100)}% of those bars. "
        f"{metrics['sessions']} of {metrics['total_sessions']} sessions survive "
        f"({metrics['valid_first']}->{metrics['valid_last']}); the 70/30 split is "
        f"recomputed from the sorted dates of VALID sessions ONLY: exact cut "
        f"{metrics['cut_date']}, {metrics['train_sessions']} train sessions and "
        f"{metrics['holdout_sessions']} holdout sessions. numbers.sessions is the "
        f"valid-session count, not the raw parquet session count."
    )
    train_zero_note = (
        " GATE (a) FAIL: the corrected split still yields train_n=0 — this dataset "
        "cannot provide a train segment, so the whole usable period is NOT "
        "relabeled as a holdout; no derivation was performed."
        if int(metrics["train_n"]) == 0 else ""
    )
    note = (
        f"W12: ONE VARIANT ONLY — the pre-declared mss5 + next_open rule, run once "
        f"on the NIFTY50 1m parquet with no tuning. Frozen rule: swing {SWING}, "
        f"{HTF_MIN}m MSS "
        f"usable only at/after its HTF bar close mapped forward to the first 1m bar, "
        f"strict 1m FVG, VWAP on, {RR}:1 R:R, market entry at the open of the bar "
        f"after the FVG formed, IST session 09:15-15:30 with NO ENTRY AFTER 15:15, "
        f"one position per event, stop before target, no profit exit on the entry-fill "
        f"bar, gap-through stops fill at OPEN, no overnight. "
        f"Data: {os.path.relpath(NIFTY_PARQUET, ROOT)}, read-only; "
        f"{metrics['total_sessions']} raw sessions, {metrics['sessions']} valid "
        f"sessions {metrics['valid_first']}->{metrics['valid_last']}. "
        f"{split_note} "
        f"70/30 chronological split by VALID session date: exact cut "
        f"{metrics['cut_date']} "
        f"({metrics['train_sessions']} train sessions / {metrics['train_n']} train "
        f"trades at {metrics['train_mean_R']} R; "
        f"{metrics['holdout_sessions']} holdout sessions / "
        f"{metrics['holdout_n']} holdout trades)."
        f"{train_zero_note} "
        f"LOUD COST DISCLOSURE: the parquet has NO bid/ask, so spread_pts = "
        f"{SPREAD_PROXY} index points is a PRE-DECLARED, ASSUMED spread proxy — "
        f"NOT OBSERVED (about 0.02% at 25,000). The pre-declared sweep "
        f"{SPREAD_POINTS} points IS "
        f"the 0.5x/1x/2x cost gate expressed in points: {sweep_text}. "
        f"LOUD VOLUME DISCLOSURE: index-level volume provenance is UNVERIFIED "
        f"(likely aggregated turnover); VWAP uses that volume, so the VWAP filter is "
        f"a PROXY, not an observed traded VWAP. "
        f"The frame is Asia/Kolkata wall clock (W10's IST adapter imported unchanged). "
        f"Fill honesty: {fill_honesty_checks()}; same-bar target share "
        f"{metrics['same_bar_target_share']} disclosed and never taken; gap-stop "
        f"share {metrics['gap_stop_share']}; skipped-because-risk events "
        f"{metrics['skipped_risk']} (zone below the spread/ATR floor or a fill "
        f"through the stop). Bootstrap {N_BOOT} seeded resamples (seed {SEED}): "
        f"holdout 95% CI [{metrics['ci_low']}, {metrics['ci_high']}]; matched "
        f"placebo {N_PERM} seeded same-session permutations, one-sided p="
        f"{metrics['placebo_p']}. "
        f"Gate (d) context: this run IS the second-instrument/context test "
        f"(NIFTY50 index versus the Dukascopy NQ CFD); the frozen baseline was "
        f"already NEGATIVE on the primary sample (W04), so this run cannot promote "
        f"it even if the numeric gates pass. "
        f"Gate from STATE.md verbatim: {GATE_TEXT} "
        f"Verdict fail-closed: {gate_result(metrics)} — INSUFFICIENT below "
        f"{MIN_N} holdout trades / {MIN_SESSIONS} sessions; otherwise PASS only with "
        f"CI lower > 0, p < 0.05, fill honesty and a positive 0.5x/1x/2x sweep. "
        f"Reproduce: .venv/bin/python -m "
        f"scripts.research.vwap_mss_fvg.variants.nifty_baseline"
    )
    return {
        "id": ID, "topic": TOPIC, "variant": VARIANT,
        "gate_result": gate_result(metrics), "numbers": numbers,
        "artifact": ARTIFACT, "note": note,
    }


def _segment_metrics(
    trades: list[dict[str, Any]],
    days: list[S.Day],
    sessions: int,
    holdout_sessions: int,
    cut_date: str | None,
    first_session: str | None,
    last_session: str | None,
    sweep: list[dict[str, Any]],
) -> dict[str, Any]:
    rs = [float(tr["R"]) for tr in trades]
    ci_low, ci_high = S.bootstrap_ci(rs, n_resamples=N_BOOT, seed=SEED)
    return {
        "sessions": sessions, "holdout_sessions": holdout_sessions,
        "cut_date": cut_date,
        "train_n": 0, "train_mean_R": None, "holdout_n": len(rs),
        "mean_R": _num(np.mean(rs)) if rs else None,
        "holdout_wr": _num(100.0 * np.mean([r > 0 for r in rs])) if rs else None,
        "ci_low": _num(ci_low), "ci_high": _num(ci_high),
        "placebo_p": _num(matched_placebo_p(trades, days)),
        "same_bar_target_share": _num(
            np.mean([bool(tr.get("same_bar_target")) for tr in trades])
            if trades else None
        ),
        "gap_stop_share": _num(
            np.mean([tr.get("exit") == "stop_gap" for tr in trades])
            if trades else None
        ),
        "spread_assumed": SPREAD_PROXY,
        "skipped_risk": int(getattr(trades, "skipped_risk", 0)),
        "fill_honest": all(fill_honesty_checks().values()),
        "sweep": sweep,
        "first_session": first_session, "last_session": last_session,
    }


def run_all(path: str | None = None) -> tuple[dict[str, Any], dict[str, Any]]:
    frame = load_nifty(path)
    total_sessions = sorted({str(day) for day in frame.index.date})
    sessions = valid_session_dates(frame)
    valid_set = set(sessions)
    frame = frame[
        pd.Index([str(day) for day in frame.index.date]).isin(valid_set)
    ].copy()
    train_dates, hold_dates, cut = split_dates(sessions)
    train_set, hold_set = set(train_dates), set(hold_dates)

    mss, zones = events_and_zones(frame)
    days = build_days(frame)
    hold_days = [d for d in days if str(d.date) in hold_set]
    all_trades = run_baseline(days, mss, zones)
    train_trades = [t for t in all_trades if str(t["date"]) in train_set]
    hold_trades = [t for t in all_trades if str(t["date"]) in hold_set]

    sweep: list[dict[str, Any]] = []
    for spread in SPREAD_POINTS:
        scaled = oos_yf.scaled_spread(frame, spread)
        rows = [
            t for t in run_baseline(build_days(scaled), mss, zones)
            if str(t["date"]) in hold_set
        ]
        sweep.append({
            "spread_pts": spread, "n": len(rows),
            "mean_R": _num(np.mean([float(t["R"]) for t in rows])) if rows else None,
        })

    metrics = _segment_metrics(
        hold_trades, hold_days, len(sessions), len(hold_dates), cut,
        sessions[0] if sessions else None, sessions[-1] if sessions else None,
        sweep,
    )
    metrics.update({
        "train_n": len(train_trades),
        "train_mean_R": _num(
            np.mean([float(t["R"]) for t in train_trades])
        ) if train_trades else None,
        "skipped_risk": int(getattr(all_trades, "skipped_risk", 0)),
        "total_sessions": len(total_sessions),
        "train_sessions": len(train_dates),
        "valid_first": sessions[0] if sessions else None,
        "valid_last": sessions[-1] if sessions else None,
    })
    record = build_record(metrics)
    meta = {
        "parquet": os.path.relpath(NIFTY_PARQUET, ROOT),
        "bars": int(len(frame)),
        "total_sessions": len(total_sessions),
        "sessions": len(sessions),
        "valid_session_rule": (
            f">={VALID_SESSION_MIN_BARS} in-session bars and volume>0 on "
            f">={VALID_SESSION_VOLUME_FRAC:.0%} of them"
        ),
        "cut_date": cut,
        "train_sessions": len(train_dates),
        "holdout_sessions": len(hold_dates),
        "train_n": len(train_trades),
        "holdout_n": len(hold_trades),
        "skipped_risk": int(getattr(all_trades, "skipped_risk", 0)),
        "spread_assumed": SPREAD_PROXY,
        "n_boot": N_BOOT, "n_perm": N_PERM, "seed": SEED,
        "network_calls": 0,
    }
    return record, meta


def write_results(path: str, record: dict[str, Any]) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(record, fh, indent=2)
        fh.write("\n")


def main(outdir: str | None = None) -> int:
    record, meta = run_all()
    out = outdir or os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "items")
    path = os.path.join(out, os.path.basename(ITEM))
    write_results(path, record)
    print(json.dumps(meta, indent=2))
    print(f"{record['gate_result']} {record['numbers']}")
    print(f"wrote {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
