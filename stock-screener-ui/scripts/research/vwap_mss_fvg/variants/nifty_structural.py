#!/usr/bin/env python
"""W14 — four pre-registered structural variants on sealed NIFTY 1m data.

The NQ loop found these four questions inconclusive for lack of data; W11
established a genuine 1m NIFTY50 index cache (2,279 sessions, 2026 sessions
carry observed volume). This wave tests the four questions ONCE EACH on the
2026 slice:

    edge_fill      resting FVG near-edge fill (the W01 fill-artifact comparator)
    next_open      market entry at the open of the next 1m bar (W04 baseline)
    swing_buffer   W08 MSS-swing stop with a 0.1 x ATR14 causal buffer
    atr_high       W05 fill-bar ATR14/close >= trailing 60-session median

Everything else is frozen: swing-5 5m MSS mapped to 1m only at the HTF bar
close, strict 1m FVG, VWAP on, 1:1 R:R, IST wall clock, no entry at/after
15:15 IST, one position per event, stop before target, no profit exit on the
entry-fill bar, gap-through stops at the open, HTF usable only at bar close.

The four variants are all reported; no winner is selected after seeing results
and no threshold is tuned on NIFTY. The cut and the spread proxy are frozen
before the holdout statistics are computed. W12/W13 artifacts were not present
at dispatch: ``resolve_settings`` prefers W12's landed cut/spread when such an
artifact exists and otherwise uses the W11-derived proxy declared below.

Reproduce: .venv/bin/python -m scripts.research.vwap_mss_fvg.variants.nifty_structural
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

from .. import oos_yf, strategy as S, study, v2  # noqa: E402
from . import entry_timing as E  # noqa: E402
from . import fill_frequency as F  # noqa: E402
from . import india_context as IC  # noqa: E402
from . import regime_attribution as RA  # noqa: E402
from . import stop_placement as SP  # noqa: E402

ID = "W14"
TOPIC = "nifty_structural"
VARIANTS = ("edge_fill", "next_open", "swing_buffer", "atr_high")
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/nifty_structural.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W14_nifty_structural.json"
DATA = os.path.join(
    ROOT, "experiments", "data", "nifty_options", "candles",
    "NSE_NIFTY50-INDEX__1.parquet",
)
ITEMS_DIR = os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "items")

TZ = IC.TZ
DATA_START = "2026-01-01"          # 2026 sessions carry observed volume
TRAIN_FRAC = 0.70
SWING = 5
HTF_MIN = 5
STRICT_FVG = True
VWAP_ON = True
RR = S.RR
LAST_ENTRY_NIFTY = 15 * 60 + 15    # pre-registered, stricter than S.LAST_ENTRY
BUFFER_ATR_FRAC = SP.BUFFER_ATR_FRAC
MAX_RISK_ATR = SP.MAX_RISK_ATR
ATR_LOOKBACK = RA.ATR_LOOKBACK
N_BOOT = 5000
N_PERM = 10_000
SEED = S.SEED
MIN_HOLDOUT_N = 30
ALPHA = 0.05
MAX_SAME_BAR_SHARE = 0.05
COST_KEYS = ("0.25", "0.5", "1.0")          # task-mandated result schema
GATE_COST_KEYS = ("0.5", "1.0", "2.0")      # verbatim STATE.md gate (f)

# Frozen, measured on the NQ train slice and the NIFTY train slice before any
# holdout was read. No NIFTY outcome enters the spread proxy.
NQ_SPREAD_FROZEN = IC.SPREAD_EXACT
NQ_TRAIN_MEDIAN_CLOSE = 27972.0
NIFTY_TRAIN_MEDIAN_CLOSE = 24121.3

GATE_TEXT = (
    '> a variant is "validated" only if (a) ≥30 filtered trades on a TRUE '
    "holdout never used for derivation, (b) bootstrap 95% CI lower bound > 0 R, "
    "(c) matched-placebo permutation p < 0.05, (d) survives a second "
    "instrument/context, (e) fill honesty: no profit exit on entry-fill bar, "
    "gap-through stops fill at open, same-bar target share disclosed, (f) honest "
    "cost sweep at 0.5×/1×/2× spread. Variants failing any are recorded as "
    "negative/insufficient — never promoted."
)


# --------------------------------------------------------------------------
# settings / data — read-only, no network, no holdout peeking
# --------------------------------------------------------------------------

def proportional_spread(nq_spread: float, nq_close: float, nifty_close: float) -> float:
    """Price-level scaling of the frozen NQ spread; a proxy, never an observation."""
    s, nq, nifty = float(nq_spread), float(nq_close), float(nifty_close)
    if not (np.isfinite(s) and np.isfinite(nifty)) or nq <= 0:
        return 0.0
    return float(s * nifty / nq)


DEFAULT_SPREAD_PTS = proportional_spread(
    NQ_SPREAD_FROZEN, NQ_TRAIN_MEDIAN_CLOSE, NIFTY_TRAIN_MEDIAN_CLOSE
)


def w12_settings(items_dir: str | None = None) -> dict[str, Any] | None:
    """Read W12's landed cut/spread proxy if its artifact exists; else None."""
    base = items_dir or ITEMS_DIR
    if not os.path.isdir(base):
        return None
    for name in sorted(os.listdir(base)):
        if not (name.startswith("W12") and name.endswith(".json")):
            continue
        try:
            with open(os.path.join(base, name)) as fh:
                payload = json.load(fh)
        except (OSError, ValueError):
            continue
        numbers = payload.get("numbers", {}) if isinstance(payload, dict) else {}
        spread = payload.get("spread_pts", numbers.get("spread_pts",
                 numbers.get("spread_assumed")))
        cut = payload.get("cut_date", payload.get("cut", numbers.get("cut_date")))
        if spread is not None or cut is not None:
            return {"spread": spread, "cut_date": cut, "artifact": name}
    return None


def resolve_settings(items_dir: str | None = None) -> dict[str, Any]:
    """W12's frozen values when available, otherwise the W11-derived proxy."""
    landed = w12_settings(items_dir)
    spread = (
        float(landed["spread"]) if landed and landed.get("spread") is not None
        else DEFAULT_SPREAD_PTS
    )
    if not np.isfinite(spread) or spread <= 0:
        spread = DEFAULT_SPREAD_PTS
    return {
        "spread_pts": spread,
        "cut_date_override": landed.get("cut_date") if landed else None,
        "source": landed["artifact"] if landed else "W11-derived pre-registered fallback",
        "w12_landed": bool(landed),
    }


def load_nifty_frame(
    path: str | None = None, spread_pts: float | None = None
) -> pd.DataFrame:
    """Load the cached 2026 NIFTY 1m bars into the study's exact bar contract.

    The parquet's ``ts`` column carries the Asia/Kolkata timestamp. Volume is
    the index-level aggregate present on 2026 bars (provenance unverified), used
    unchanged by the shared VWAP primitive; spread is the frozen proxy above,
    not a quoted bid/ask.
    """
    raw = pd.read_parquet(path or DATA)
    if "ts" in raw.columns:
        raw = raw.set_index("ts")
    idx = pd.to_datetime(raw.index, utc=True).tz_convert(TZ)
    raw = raw.copy()
    raw.index = idx
    raw = raw.sort_index()
    raw = raw[raw.index >= pd.Timestamp(DATA_START, tz=TZ)]
    idx = raw.index

    names = (
        ("open", "high", "low", "close")
        if "open" in raw.columns else ("o", "h", "l", "c")
    )
    o = raw[names[0]].to_numpy(float)
    h = raw[names[1]].to_numpy(float)
    l = raw[names[2]].to_numpy(float)
    c = raw[names[3]].to_numpy(float)
    vol_col = "volume" if "volume" in raw.columns else "vol"
    vol = raw[vol_col].to_numpy(float)
    valid = (
        np.isfinite(o) & np.isfinite(h) & np.isfinite(l) & np.isfinite(c)
        & (o > 0) & (h > 0) & (l > 0) & (c > 0)
    )
    idx = idx[valid]
    frame = pd.DataFrame({
        "o": o[valid], "h": h[valid], "l": l[valid], "c": c[valid],
        "vol": vol[valid], "ticks": np.ones(int(valid.sum()), dtype=int),
        "spread_pts": np.full(int(valid.sum()), float(
            DEFAULT_SPREAD_PTS if spread_pts is None else spread_pts
        )),
    }, index=idx)
    frame.index.name = "ts"
    return frame[list(oos_yf.BAR_COLUMNS)]


def split_sessions(sessions: list[Any]) -> tuple[list[Any], list[Any]]:
    """Chronological 70/30 session split; the holdout is never touched in derivation."""
    ordered = sorted(sessions)
    cut = round(len(ordered) * TRAIN_FRAC)
    return ordered[:cut], ordered[cut:]


def entry_window_ok_nifty(mss_idx: int, j: int, t: np.ndarray) -> bool:
    """Shared entry window with the NIFTY-specific 15:15 IST entry cutoff."""
    mss_idx, j = int(mss_idx), int(j)
    if mss_idx < 0 or j < 0 or j >= len(t) or mss_idx >= len(t):
        return False
    if not (0 <= j - mss_idx <= S.MAX_HOLD_BARS):
        return False
    return bool(t[mss_idx] < LAST_ENTRY_NIFTY and t[j] < LAST_ENTRY_NIFTY)


# --------------------------------------------------------------------------
# imported primitives only — no new signal detection, cost or exit formula
# --------------------------------------------------------------------------

def stop_for(
    variant: str, side: int, zone: dict[str, Any], level: float, atr_pts: float
) -> float:
    """Only `swing_buffer` changes the stop; the other three keep the FVG edge."""
    return SP.stop_for(
        "swing_buffer" if variant == "swing_buffer" else "fvg_edge",
        side, zone, level, atr_pts,
    )


def risk_skip_ok(spread_pts: float, risk: float, atr_pts: float) -> bool:
    return SP.risk_skip_ok(spread_pts, risk, atr_pts)


def regime_ok(
    variant: str, atr_ratio: float | None, atr_ref: float | None, slope: float | None
) -> bool:
    if variant in ("edge_fill", "next_open", "swing_buffer"):
        return True
    return RA.regime_ok(variant, atr_ratio, atr_ref, slope)


def fill_honesty_checks() -> dict[str, bool]:
    """Inherited fill contract, proven on a deterministic synthetic bar pair."""
    return IC.fill_honesty_checks()


def matched_placebo_p(
    holdout_trades: list[dict[str, Any]], days: list[S.Day]
) -> float:
    """W01's matched same-session placebo with the NIFTY 15:15 cutoff.

    Identical construction to ``entry_timing.matched_placebo_p`` (random bars
    from the same session, random side, matched count/risk/fill-bar spread, 1:1
    exit from ``strategy.simulate``); only the candidate-window cutoff is
    narrowed to 15:15 IST to match this wave's frozen entry rule.
    """
    if not holdout_trades:
        return float("nan")
    by_date = {day.date: day for day in days}
    allowed: dict[Any, np.ndarray] = {}
    spec: list[tuple[Any, float]] = []
    for tr in holdout_trades:
        day = by_date.get(tr["date"])
        if day is None or float(tr["risk"]) <= 0:
            return float("nan")
        if tr["date"] not in allowed:
            allowed[tr["date"]] = np.flatnonzero(
                (day.t >= S.RTH_OPEN) & (day.t < LAST_ENTRY_NIFTY)
            )
        if not len(allowed[tr["date"]]):
            return float("nan")
        spec.append((tr["date"], float(tr["risk"])))
    rng = np.random.default_rng(SEED)
    observed = float(np.mean([float(tr["R"]) for tr in holdout_trades]))
    counts = 0
    for _ in range(N_PERM):
        sample = np.empty(len(spec), dtype=float)
        for k, (date, risk) in enumerate(spec):
            day = by_date[date]
            j = int(rng.choice(allowed[date]))
            side = int(rng.choice((-1, 1)))
            entry = float(day.o[j])
            stop = entry - side * risk
            tr = S.simulate(
                side, entry, stop, S.trade_levels(side, entry, stop),
                day.o, day.h, day.l, day.c, day.t, j, float(day.spread[j]),
            )
            sample[k] = float(tr["R"])
        if float(sample.mean()) >= observed - 1e-12:
            counts += 1
    return (1.0 + counts) / (1.0 + N_PERM)


# --------------------------------------------------------------------------
# decision-time collector
# --------------------------------------------------------------------------

def collect(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    fvg_by_day: dict[Any, list[dict[str, Any]]],
    refs: dict[Any, float | None],
    variant: str,
) -> dict[str, Any]:
    """Simulate every usable MSS once for one frozen structural variant."""
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant: {variant}")
    trades: list[dict[str, Any]] = []
    skipped_risk = 0
    for day in days:
        zones = fvg_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
        ref = refs.get(day.date)
        busy_until = -1
        for event in events:
            mss_idx = int(event["idx"])
            if mss_idx <= busy_until or not entry_window_ok_nifty(mss_idx, mss_idx, day.t):
                continue
            side = int(event["dir"])
            zone = S.first_aligned_fvg(
                mss_idx, side, zones, spread=day.spread, atr=day.atr
            )
            if zone is None:
                continue
            zi = int(zone["idx"])
            if not entry_window_ok_nifty(mss_idx, zi, day.t):
                continue
            if not S.entry_allowed(
                int(day.t[zi]), float(day.c[zi]), float(day.vwap[zi]), side, VWAP_ON
            ):
                continue
            j = zi + 1
            if j >= len(day.t) or not entry_window_ok_nifty(mss_idx, j, day.t):
                continue
            if variant == "edge_fill":
                hit = None
                for k in range(j, len(day.t)):
                    if not entry_window_ok_nifty(mss_idx, k, day.t):
                        break
                    hit = S.fvg_entry(zone, day.o, day.h, day.l, k, "edge")
                    if hit is not None:
                        j = k
                        break
                if hit is None:
                    continue
                fill = float(hit["fill"])
            else:
                fill = float(E.next_open_fill(zi, day.o)["fill"])
            atr_pts = float(day.atr[zi])
            stop = stop_for(variant, side, zone, float(event["level"]), atr_pts)
            if (side > 0 and fill <= stop) or (side < 0 and fill >= stop):
                continue
            spread = float(day.spread[j])
            risk = abs(fill - stop)
            if variant == "swing_buffer" and not risk_skip_ok(spread, risk, atr_pts):
                skipped_risk += 1
                continue
            if variant == "atr_high":
                close = float(day.c[j])
                ratio = float(atr_pts) / close if close > 0 and np.isfinite(close) else float("nan")
                if not regime_ok(variant, ratio, ref, None):
                    continue
            target = S.trade_levels(side, fill, stop, RR)
            tr = S.simulate(
                side, fill, stop, target,
                day.o, day.h, day.l, day.c, day.t, j, spread,
            )
            trades.append({
                **tr,
                "date": day.date,
                "entry_t": int(day.t[j]),
                "entry_idx": j,
                "side": side,
                "mss_htf_idx": event.get("htf_idx"),
                "fvg_idx": zi,
                "spread": spread,
                "risk": risk,
                "stop": stop,
                "fill_gap": (
                    fill < E.near_edge(zone) if side > 0 else fill > E.near_edge(zone)
                ),
                "same_bar_target": E.same_bar_target_reached(
                    side, day.h, day.l, target, j
                ),
            })
            busy_until = j + tr["bars"]
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    return {"trades": trades, "skipped_risk": int(skipped_risk)}


# --------------------------------------------------------------------------
# statistics / gate / exact schema
# --------------------------------------------------------------------------

def task_cost_sweep(trades: list[dict[str, Any]]) -> dict[str, float]:
    """Holdout mean R at 0.25x / 0.5x / 1x of the frozen spread proxy."""
    if not trades:
        return {k: float("nan") for k in COST_KEYS}
    out: dict[str, float] = {}
    for key in COST_KEYS:
        mult = float(key)
        rs = [
            (float(tr["gross"]) - mult * float(tr["spread"])) / float(tr["risk"])
            for tr in trades if float(tr["risk"]) > 0
        ]
        out[key] = float(np.mean(rs)) if rs else float("nan")
    return out


def gate_result(m: dict[str, Any]) -> str:
    """STATE.md gate (a)-(c),(e),(f), fail-closed; (d) disclosed in the note."""
    if int(m["holdout_n"]) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    finite = (
        np.isfinite(float(m["holdout_ci_low"]))
        and np.isfinite(float(m["placebo_p"]))
        and np.isfinite(float(m["same_bar_target_share"]))
    )
    if not finite:
        return "FAIL"
    ok = (
        float(m["holdout_ci_low"]) > 0
        and float(m["placebo_p"]) < ALPHA
        and float(m["same_bar_target_share"]) <= MAX_SAME_BAR_SHARE
        and bool(m["fill_honest"])
        and all(
            np.isfinite(float(v)) and float(v) > 0
            for v in m["gate_sweep"].values()
        )
    )
    return "PASS" if ok else "FAIL"


def _num(value: Any, digits: int = 6) -> float | None:
    if value is None:
        return None
    v = float(value)
    return round(v, digits) if np.isfinite(v) else None


def _mean_r(trades: list[dict[str, Any]]) -> float:
    return float(np.mean([float(tr["R"]) for tr in trades])) if trades else float("nan")


def result_for(variant: str, m: dict[str, Any]) -> dict[str, Any]:
    """The exact W14 JSON record; all assumptions live in `note`."""
    numbers = {
        "train_n": int(m["train_n"]),
        "train_mean_R": _num(m["train_mean_R"]),
        "holdout_n": int(m["holdout_n"]),
        "holdout_mean_R": _num(m["holdout_mean_R"]),
        "holdout_ci_low": _num(m["holdout_ci_low"]),
        "placebo_p": _num(m["placebo_p"]),
        "same_bar_target_share": _num(m["same_bar_target_share"]),
        "gap_stop_share": _num(m["gap_stop_share"]),
        "cost_sweep": {k: _num(m["cost_sweep"][k]) for k in COST_KEYS},
        "delta_vs_baseline_R": _num(m["delta_vs_baseline_R"]),
    }
    sweep_text = "; ".join(f"{k}x={_num(m['cost_sweep'][k])}" for k in COST_KEYS)
    gate_text = "; ".join(
        f"{k}x={_num(m['gate_sweep'][k])}" for k in GATE_COST_KEYS
    )
    note = (
        f"W14 {variant}: one of {len(VARIANTS)} pre-registered structural variants "
        "(edge_fill, next_open, swing_buffer, atr_high) tested ONCE EACH on the "
        "NIFTY 1m cache — all reported, no winner selected, no threshold tuned "
        "on NIFTY. Frozen: swing-5 5m MSS usable only at the HTF close mapped "
        "forward to 1m, strict 1m FVG, VWAP on, 1:1 R:R, Asia/Kolkata wall "
        f"clock, no entry at/after 15:15 IST, one position per event, stop "
        f"before target, no profit exit on the entry-fill bar, gap-through stops "
        f"at the open. swing_buffer uses W08's MSS-swing stop with a "
        f"{BUFFER_ATR_FRAC:g}x ATR14 causal buffer and the pre-declared risk "
        f"bound spread < risk <= {MAX_RISK_ATR:g}x ATR14; atr_high uses W05's "
        f"fill-bar ATR14/close >= trailing {ATR_LOOKBACK}-session median of "
        "completed-session medians. Thresholds were frozen on NQ (W05/W08) and "
        "applied unchanged here; NIFTY is a genuinely sealed SECOND "
        "instrument/context (different instrument, exchange, session and dates "
        f"from the NQ derivation and the Yahoo Nov sample). {m.get('extra', '')} "
        "COST/VOLUME ASSUMPTIONS: NIFTY index bars have no quoted bid/ask, so "
        f"spread_pts={m.get('spread_pts', DEFAULT_SPREAD_PTS)} is a PROXY: the "
        "W10 frozen NQ spread rescaled by the train-median close ratio, not an "
        "observed quote. Volume is the index-level aggregate on 2026 bars "
        "(provenance unverified) and is used unchanged, so VWAP is a volume-"
        "weighted typical-price proxy, not a traded VWAP. "
        "same_bar_target_share is the W01/W05 would-be target TOUCH on the fill "
        "bar (disclosed, never taken); actual target exits on the fill bar are "
        "structurally zero under strategy.simulate. Fill honesty: "
        f"{fill_honesty_checks()}. bootstrap {N_BOOT} resamples seed {SEED}; "
        f"matched placebo {N_PERM} same-session permutations seed {SEED} with "
        "the 15:15 cutoff. Result cost sweep (0.25x/0.5x/1x): " + sweep_text +
        "; verbatim STATE.md gate (f) sweep (0.5x/1x/2x): " + gate_text + ". "
        "Four variants -> multiple comparisons; no promotion from selection. "
        "Gate from STATE.md verbatim: " + GATE_TEXT + " "
        "Verdict fail-closed: holdout n<30 or too few sessions => INSUFFICIENT; "
        "otherwise PASS only with CI lower>0, p<0.05, same-bar share<=5%, fill "
        "honesty and a positive 0.5x/1x/2x sweep; a computational PASS here is "
        "still not an A+ claim. "
        f"Reproduce: .venv/bin/python -m {ARTIFACT[:-3].replace('/', '.')}"
    )
    return {
        "id": ID,
        "topic": TOPIC,
        "variant": variant,
        "gate_result": gate_result(m),
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": note,
    }


def metrics_for(
    trades: list[dict[str, Any]],
    hold_days: list[S.Day],
    baseline_hold_mean: float,
    spread_pts: float,
    extra: str,
) -> dict[str, Any]:
    """Compute one variant's metrics without changing any trade path."""
    hold_r = [float(tr["R"]) for tr in trades]
    ci_low, _ = S.bootstrap_ci(hold_r, n_resamples=N_BOOT, seed=SEED)
    m = {
        "train_n": 0,
        "train_mean_R": float("nan"),
        "holdout_n": len(trades),
        "holdout_mean_R": _mean_r(trades),
        "holdout_ci_low": float(ci_low),
        "placebo_p": matched_placebo_p(trades, hold_days),
        "same_bar_target_share": RA.same_bar_target_share(trades),
        "gap_stop_share": F.gap_stop_share(trades),
        "cost_sweep": task_cost_sweep(trades),
        "gate_sweep": F.cost_sweep(trades),
        "delta_vs_baseline_R": (
            _mean_r(trades) - float(baseline_hold_mean) if np.isfinite(baseline_hold_mean)
            else float("nan")
        ),
        "fill_honest": all(fill_honesty_checks().values()),
        "spread_pts": spread_pts,
        "extra": extra,
    }
    return m


def w12_baseline_check(
    records: list[dict[str, Any]], items_dir: str | None = None
) -> str:
    """Reproduce W12's next_open baseline when its artifact has landed."""
    base = items_dir or ITEMS_DIR
    paths = (
        sorted(os.path.join(base, n) for n in os.listdir(base)
               if n.startswith("W12") and n.endswith(".json"))
        if os.path.isdir(base) else []
    )
    if not paths:
        return (
            "W12 artifact absent at dispatch: no landed W12 numbers to "
            "reproduce against; the next_open baseline is self-pinned by this "
            "run (train/holdout counts, mean R, CI, p and sweep recorded above). "
        )
    ours = next((r for r in records if r["variant"] == "next_open"), None)
    if ours is None:
        return "W12 artifact present but this run has no next_open record. "
    for path in paths:
        try:
            with open(path) as fh:
                payload = json.load(fh)
        except (OSError, ValueError):
            continue
        candidates = payload if isinstance(payload, list) else [payload]
        for record in candidates:
            if not isinstance(record, dict):
                continue
            n = record.get("numbers", record)
            if str(record.get("variant", "")).lower() not in ("next_open", "mss5_next_open"):
                continue
            checks = []
            for key in ("holdout_n", "holdout_mean_R", "holdout_ci_low", "placebo_p"):
                if key not in n:
                    continue
                # Either side can legitimately be None (e.g. a zero-trade
                # holdout maps NaN -> None via _num): such a metric is not
                # comparable, never a crash and never a fake diff.
                theirs, mine = n[key], ours["numbers"].get(key)
                if theirs is None or mine is None:
                    continue
                try:
                    theirs_f, mine_f = float(theirs), float(mine)
                except (TypeError, ValueError):
                    continue
                if np.isfinite(theirs_f) and np.isfinite(mine_f):
                    checks.append((key, theirs_f, mine_f))
            diffs = [
                f"{k}: W12={a} W14={b}" for k, a, b in checks
                if not np.isclose(a, b, atol=1e-6, rtol=0.0)
            ]
            if checks and not diffs:
                return f"W12 next_open baseline reproduced exactly: {len(checks)} metrics match within 1e-6 ({path}). "
            if diffs:
                return f"W12 next_open baseline DID NOT reproduce: {'; '.join(diffs)} ({path}). "
    return "W12 artifact present but contains no comparable next_open numbers. "


# --------------------------------------------------------------------------
# orchestration / IO
# --------------------------------------------------------------------------

def run_all(log=print) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run each of the four frozen variants exactly once on sealed NIFTY data."""
    settings = resolve_settings()
    frame = load_nifty_frame(spread_pts=settings["spread_pts"])
    sessions = sorted(set(frame.index.date))
    train, holdout = split_sessions(sessions)
    cut = (
        str(pd.Timestamp(settings["cut_date_override"]).date())
        if settings["cut_date_override"] else str(holdout[0])
    )
    days = S.build_days(frame)
    mss = study._htf_mss(frame)[(SWING, HTF_MIN)]
    zones = study._fvg_zones(frame)[STRICT_FVG]
    refs = RA.trailing_atr_refs(days)
    hold_days = [d for d in days if str(d.date) >= cut]
    hold_set = {str(d.date) for d in hold_days}
    log(
        f"NIFTY 1m: sessions={len(sessions)} cut={cut} train={len(train)} "
        f"holdout={len(holdout)} days={len(days)} spread={settings['spread_pts']} "
        f"source={settings['source']}"
    )

    collected = {
        v: collect(days, mss, zones, refs, v) for v in VARIANTS
    }
    base_trades = [
        tr for tr in collected["next_open"]["trades"]
        if str(tr["date"]) in hold_set
    ]
    base_mean = _mean_r(base_trades)
    records: list[dict[str, Any]] = []
    for variant in VARIANTS:
        trades = collected[variant]["trades"]
        train_trades = [tr for tr in trades if str(tr["date"]) < cut]
        hold_trades = [tr for tr in trades if str(tr["date"]) in hold_set]
        extra = (
            f"Sessions: {len(sessions)} total, {len(train)} train / "
            f"{len(holdout)} holdout (cut {cut}); train trades "
            f"{len(train_trades)}. skipped_risk="
            f"{collected[variant]['skipped_risk']}. Settings source: "
            f"{settings['source']}."
        )
        m = metrics_for(
            hold_trades, hold_days, base_mean, settings["spread_pts"], extra
        )
        m["train_n"] = len(train_trades)
        m["train_mean_R"] = _mean_r(train_trades)
        record = result_for(variant, m)
        records.append(record)
        n = record["numbers"]
        log(
            f"{variant:12s} {record['gate_result']:12s} "
            f"train n={n['train_n']} mean={n['train_mean_R']} | "
            f"hold n={n['holdout_n']} mean={n['holdout_mean_R']} "
            f"CIlo={n['holdout_ci_low']} p={n['placebo_p']} "
            f"samebar={n['same_bar_target_share']} gap={n['gap_stop_share']} "
            f"delta={n['delta_vs_baseline_R']} sweep={n['cost_sweep']}"
        )
    meta = {
        "bars": int(len(frame)),
        "sessions": len(sessions),
        "cut_date": cut,
        "train_sessions": len(train),
        "holdout_sessions": len(holdout),
        "spread_pts": settings["spread_pts"],
        "settings_source": settings["source"],
        "variants": len(records),
        "n_boot": N_BOOT,
        "n_perm": N_PERM,
        "seed": SEED,
        "w12_check": w12_baseline_check(records),
    }
    log(meta["w12_check"])
    return records, meta


def write_results(path: str, records: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(records, fh, indent=2, allow_nan=False)
        fh.write("\n")


def main() -> int:
    records, meta = run_all()
    path = os.path.join(ROOT, ITEM)
    write_results(path, records)
    print(json.dumps(meta, indent=2))
    print(f"wrote {ITEM} ({len(records)} variants)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
