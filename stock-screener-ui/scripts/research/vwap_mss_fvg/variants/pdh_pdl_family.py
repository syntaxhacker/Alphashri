#!/usr/bin/env python
"""W21 — prior-day high/low liquidity-sweep family on the original NQ CFD.

A DIFFERENT strategy family from MSS/FVG: the signal is a sweep of the previous
COMPLETED session's RTH extreme. Three PRE-REGISTERED variants, each run once
on the original Dukascopy NQ CFD 1m parquet with the v1 70/30 split
(cut 2026-07-14, train < / holdout >=):

    sweep_reclaim      a bar trades beyond the prior extreme but CLOSES back
                       inside it -> fade at the next bar open; stop = swept
                       level +/- 0.1 x ATR14; target 1:1
    sweep_closebeyond  a bar sweeps the prior extreme and CLOSES beyond it ->
                       continue at the next bar open; stop back inside by
                       0.1 x ATR14; target 1:1
    sweep_vwap_confirm sweep_reclaim plus a close on the correct side of the
                       session VWAP at the signal bar

One trade per prior level per session, at most one position per bar, no entry
at/after 15:30 ET. The prior extreme is read only from the previous completed
session's RTH bars. Entry is the open of the bar after the signal bar.

Fill honesty is inherited verbatim from ``strategy.simulate``: stop checked
before target, no profit exit on the entry-fill bar, gap-through stops fill at
the open, spread charged from the fill bar. No signal, threshold or exit is
tuned after looking at the holdout.

Reproduce: .venv/bin/python -m scripts.research.vwap_mss_fvg.variants.pdh_pdl_family
"""
from __future__ import annotations

import fcntl
import json
import os
import sys
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from .. import strategy as S  # noqa: E402
from .. import v2  # noqa: E402
from . import entry_timing as E  # noqa: E402

ID = "W21"
TOPIC = "pdh_pdl_family"
VARIANTS: tuple[str, ...] = (
    "sweep_reclaim", "sweep_closebeyond", "sweep_vwap_confirm",
)
SCHEMA_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note",
)
NUMBER_KEYS: tuple[str, ...] = (
    "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
    "holdout_ci_low", "placebo_p", "same_bar_target_share",
    "gap_stop_share", "cost_sweep", "nifty_confirm",
)
COST_KEYS: tuple[str, ...] = ("0.5", "1.0", "2.0")
MIN_HOLDOUT_N = v2.MIN_HOLDOUT_N
ALPHA = v2.ALPHA
MAX_SAME_BAR_SHARE = 0.05
N_BOOT = 5000
N_PERM = 10_000
ATR_FRAC = 0.1
CUT_DATE = v2.CUT_DATE
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/pdh_pdl_family.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W21_pdh_pdl_family.json"
LEDGER = "reports/VWAP_MSS_FVG/LOOP/LEDGER.md"

# STATE.md hard gate, verbatim (do not paraphrase).
GATE_TEXT = (
    '> a variant is "validated" only if (a) ≥30 filtered trades on a TRUE '
    "holdout never used for derivation, (b) bootstrap 95% CI lower bound > 0 R, "
    "(c) matched-placebo permutation p < 0.05, (d) survives a second "
    "instrument/context, (e) fill honesty: no profit exit on entry-fill bar, "
    "gap-through stops fill at open, same-bar target share disclosed, (f) "
    "honest cost sweep at 0.5×/1×/2× spread. Variants failing any are recorded "
    "as negative/insufficient — never promoted."
)

# Second-context adapter: NIFTY50 1m cache with VALID sessions only
# (W11/W12 contract). Spread is an ASSUMED proxy, never an observation.
NIFTY_DATA = os.path.join(
    ROOT, "experiments", "data", "nifty_options", "candles",
    "NSE_NIFTY50-INDEX__1.parquet",
)
NIFTY_CUT = "2026-05-15"
NIFTY_START = "2026-01-01"
NIFTY_SPREAD = 0.5
NIFTY_TZ = "Asia/Kolkata"


@dataclass(frozen=True)
class Spec:
    """Session clock and sweep-buffer configuration for one instrument."""

    rth_open: int
    rth_close: int
    last_entry: int
    eod: int
    atr_frac: float = ATR_FRAC


NY_SPEC = Spec(S.RTH_OPEN, S.RTH_CLOSE, S.LAST_ENTRY, S.EOD)
# IST 09:15-15:30; entry cutoff 15:15 (stricter, W12/W14 convention).
NIFTY_SPEC = Spec(9 * 60 + 15, 15 * 60 + 30, 15 * 60 + 15, 15 * 60 + 30)


# --------------------------------------------------------------------------
# causal helpers (pure)
# --------------------------------------------------------------------------

def _rth_mask(t: np.ndarray, spec: Spec) -> np.ndarray:
    t = np.asarray(t)
    return (t >= spec.rth_open) & (t < spec.rth_close)


def previous_extreme(day: S.Day, kind: str, spec: Spec = NY_SPEC) -> float | None:
    """Previous COMPLETED session's RTH high/low (kind is 'high' or 'low')."""
    if kind not in ("high", "low"):
        raise ValueError(f"unknown extreme kind: {kind}")
    mask = _rth_mask(day.t, spec)
    bars = np.asarray(day.h if kind == "high" else day.l, dtype=float)[mask]
    bars = bars[np.isfinite(bars)]
    if not len(bars):
        return None
    return float(np.max(bars) if kind == "high" else np.min(bars))


def sweep_signal(
    variant: str, day: S.Day, j: int, prev_high: float, prev_low: float,
    spec: Spec = NY_SPEC,
) -> tuple[int, float, str] | None:
    """(side, stop, level) for a signal at bar j; None means no signal.

    side is +1 long / -1 short; stop is already on the correct side of the
    prospective entry. ``level`` is the prior extreme that was swept.
    """
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant: {variant}")
    j = int(j)
    h, l, c = float(day.h[j]), float(day.l[j]), float(day.c[j])
    atr = float(day.atr[j])
    if not all(np.isfinite(v) for v in (h, l, c, atr, prev_high, prev_low)):
        return None
    buf = float(spec.atr_frac) * atr
    if buf < 0:
        return None

    def vwap_ok(want_below: bool) -> bool:
        if variant != "sweep_vwap_confirm":
            return True
        vw = float(day.vwap[j])
        if not np.isfinite(vw):
            return False
        return bool(c < vw) if want_below else bool(c > vw)

    # Prior HIGH: a failing sweep is a short; a closing sweep is a long.
    if h > prev_high:
        if variant in ("sweep_reclaim", "sweep_vwap_confirm"):
            if c < prev_high and vwap_ok(want_below=True):
                return (-1, prev_high + buf, "high")
        elif c > prev_high:  # sweep_closebeyond
            return (+1, prev_high - buf, "high")

    # Prior LOW: a failing sweep is a long; a closing sweep is a short.
    if l < prev_low:
        if variant in ("sweep_reclaim", "sweep_vwap_confirm"):
            if c > prev_low and vwap_ok(want_below=False):
                return (+1, prev_low - buf, "low")
        elif c < prev_low:  # sweep_closebeyond
            return (-1, prev_low + buf, "low")
    return None


def _enter(
    day: S.Day, j: int, side: int, stop: float, level: str, variant: str,
    spec: Spec,
) -> dict[str, Any] | None:
    """Market entry at open of bar j+1; skip if the open is past the stop."""
    k = int(j) + 1
    if k >= len(day.t):
        return None
    if not _rth_mask(np.asarray([day.t[j]]), spec)[0]:
        return None
    if int(day.t[j]) >= spec.last_entry or int(day.t[k]) >= spec.last_entry:
        return None
    entry = float(day.o[k])
    if not np.isfinite(entry) or not np.isfinite(stop):
        return None
    if (side > 0 and entry <= stop) or (side < 0 and entry >= stop):
        return None
    spread = float(day.spread[k])
    if not np.isfinite(spread):
        return None
    target = S.trade_levels(side, entry, stop)
    tr = S.simulate(
        side, entry, stop, target,
        day.o, day.h, day.l, day.c, day.t, k, spread, eod=spec.eod,
    )
    return {
        **tr,
        "date": day.date,
        "entry_t": int(day.t[k]),
        "signal_t": int(day.t[j]),
        "signal_idx": int(j),
        "entry_idx": k,
        "side": int(side),
        "level": level,
        "variant": variant,
        "entry": float(entry),
        "stop": float(stop),
        "target": float(target),
        "risk": float(abs(entry - stop)),
        "spread": spread,
        "same_bar_target": E.same_bar_target_reached(
            side, day.h, day.l, target, k
        ),
    }


def collect_trades(
    days: list[S.Day], variant: str, spec: Spec = NY_SPEC,
) -> list[dict[str, Any]]:
    """One trade per prior level per session, at most one position per bar."""
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant: {variant}")
    trades: list[dict[str, Any]] = []
    for i, day in enumerate(days):
        prev = days[i - 1] if i > 0 else None
        if prev is None:
            continue
        prev_high = previous_extreme(prev, "high", spec)
        prev_low = previous_extreme(prev, "low", spec)
        if prev_high is None or prev_low is None:
            continue
        taken = {"high": False, "low": False}
        entered_bar = -1
        for j in range(len(day.t) - 1):
            if not _rth_mask(np.asarray([day.t[j]]), spec)[0]:
                continue
            if int(day.t[j]) >= spec.last_entry:
                break
            sig = sweep_signal(variant, day, j, prev_high, prev_low, spec)
            if sig is None:
                continue
            side, stop, level = sig
            if taken[level] or j == entered_bar:
                continue
            trade = _enter(day, j, side, stop, level, variant, spec)
            if trade is None:
                continue
            trades.append(trade)
            taken[level] = True
            entered_bar = j
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    return trades


# --------------------------------------------------------------------------
# statistics / gate
# --------------------------------------------------------------------------

def cost_sweep(trades: list[dict[str, Any]]) -> dict[str, float]:
    """Replace the 1x fill-bar spread with 0.5x / 1x / 2x; 1x is the base R."""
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


def cost_survives(sweep: dict[str, float]) -> bool:
    v = float(sweep["2.0"])
    return bool(np.isfinite(v) and v > 0.0)


def same_bar_target_share(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.mean([
        tr.get("exit") == "target" and int(tr.get("bars", -1)) == 0
        for tr in trades
    ]))


def gap_stop_share(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.mean([tr.get("exit") == "stop_gap" for tr in trades]))


def primary_gate(
    n: int, ci_low: float, p: float, share: float, sweep: dict[str, float],
) -> str:
    """Pre-registered fail-closed verdict for gates (a),(b),(c),(e),(f)."""
    if int(n) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    if (np.isfinite(ci_low) and ci_low > 0 and np.isfinite(p) and p < ALPHA
            and np.isfinite(share) and share <= MAX_SAME_BAR_SHARE
            and cost_survives(sweep)):
        return "PASS"
    return "FAIL"


def final_gate(primary: str, nifty_confirm: str) -> str:
    """Gate (d) is mandatory; a primary PASS without NIFTY is not validated."""
    if primary != "PASS":
        return primary
    if isinstance(nifty_confirm, str) and nifty_confirm.startswith("PASS"):
        return "PASS"
    return "FAIL"


def matched_placebo(
    holdout_trades: list[dict[str, Any]], days: list[S.Day],
    n_perm: int = N_PERM, seed: int = S.SEED,
) -> float:
    """One-sided matched placebo (W01 helper): same-session random bars,
    matched count/risk/cost, 1:1 exit; only timing/side information is removed.
    """
    return E.matched_placebo_p(holdout_trades, days, n_perm=n_perm, seed=seed)


def _rounded(value: float, digits: int = 6) -> float:
    v = float(value)
    return float(round(v, digits)) if np.isfinite(v) else v


# --------------------------------------------------------------------------
# second-context adapter (only runs if the primary clears a,b,c,e,f)
# --------------------------------------------------------------------------

def _session_vwap(
    t: np.ndarray, h: np.ndarray, l: np.ndarray, c: np.ndarray,
    vol: np.ndarray, spec: Spec,
) -> np.ndarray:
    mask = _rth_mask(t, spec)
    volume = np.where(mask, np.asarray(vol, dtype=float), 0.0)
    typical = (np.asarray(h, float) + np.asarray(l, float)
               + np.asarray(c, float)) / 3.0
    cum_v = np.cumsum(volume)
    cum_pv = np.cumsum(np.where(mask, typical * volume, 0.0))
    return np.where(mask & (cum_v > 0), cum_pv / np.maximum(cum_v, 1e-12), np.nan)


def build_nifty_days(path: str = NIFTY_DATA) -> list[S.Day]:
    """VALID NIFTY50 1m sessions on the IST clock (W11/W12 contract)."""
    raw = pd.read_parquet(path)
    df = raw.copy()
    df.index = pd.to_datetime(df["ts"], utc=True).tz_convert(NIFTY_TZ)
    df = df.sort_index()
    df = df[df.index >= pd.Timestamp(NIFTY_START, tz=NIFTY_TZ)]
    days: list[S.Day] = []
    for date, g in df.groupby(df.index.date):
        hm = (g.index.hour * 60 + g.index.minute).to_numpy()
        inside = (hm >= NIFTY_SPEC.rth_open) & (hm < NIFTY_SPEC.rth_close)
        vol = g["volume"].to_numpy(float)
        if int(inside.sum()) < 60 or not (np.sum(vol[inside] > 0) >= 0.5 * int(inside.sum())):
            continue
        o, h, l, c = (g[k].to_numpy(float) for k in ("open", "high", "low", "close"))
        frame = pd.DataFrame({"h": h, "l": l, "c": c})
        days.append(S.Day(
            date=date, t=hm, o=o, h=h, l=l, c=c, vol=vol,
            vwap=_session_vwap(hm, h, l, c, vol, NIFTY_SPEC),
            atr=S._atr14(frame),
            spread=np.full(len(g), NIFTY_SPREAD, dtype=float),
        ))
    return days


def nifty_confirm_adapter(
    variant: str,
    days: list[S.Day] | None = None,
    cut: str | None = None,
    n_perm: int = N_PERM, n_boot: int = N_BOOT, seed: int = S.SEED,
) -> str:
    """Gate (d): same sweep variant on NIFTY50 VALID sessions. Never tuned."""
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant: {variant}")
    days = days if days is not None else build_nifty_days()
    cut = cut or NIFTY_CUT
    empty = f"INSUFFICIENT holdout_n=0 mean_R=nan ci_lo=nan p=nan cut={cut}"
    if not days:
        return empty
    trades = collect_trades(days, variant, NIFTY_SPEC)
    train = [tr for tr in trades if str(tr["date"]) < cut]
    hold = [tr for tr in trades if str(tr["date"]) >= cut]
    if not hold:
        return empty
    hold_days = [d for d in days if str(d.date) >= cut]
    r = np.asarray([tr["R"] for tr in hold], dtype=float)
    ci_low, _ = S.bootstrap_ci(r, n_resamples=n_boot, seed=seed)
    p = matched_placebo(hold, hold_days, n_perm=n_perm, seed=seed)
    sweep = cost_sweep(hold)
    share = same_bar_target_share(train + hold)
    verdict = primary_gate(len(hold), ci_low, p, share, sweep)
    return (
        f"{verdict} holdout_n={len(hold)} mean_R={r.mean():+.6f} "
        f"ci_lo={ci_low:+.6f} p={p:.6f} cut={cut}"
    )


# --------------------------------------------------------------------------
# result record / orchestration
# --------------------------------------------------------------------------

def result_for(
    variant: str,
    train_trades: list[dict[str, Any]],
    holdout_trades: list[dict[str, Any]],
    holdout_days: list[S.Day],
    n_perm: int = N_PERM, n_boot: int = N_BOOT, seed: int = S.SEED,
    nifty_confirm: str = "not_run",
    gate_result: str | None = None,
) -> dict[str, Any]:
    """Build one exact-schema W21 record from already-simulated trades."""
    tr = np.asarray([t["R"] for t in train_trades], dtype=float)
    ho = np.asarray([t["R"] for t in holdout_trades], dtype=float)
    ci_low, _ = S.bootstrap_ci(ho, n_resamples=n_boot, seed=seed)
    p = matched_placebo(holdout_trades, holdout_days, n_perm=n_perm, seed=seed)
    sweep = cost_sweep(holdout_trades)
    all_trades = train_trades + holdout_trades
    numbers: dict[str, Any] = {
        "train_n": int(len(tr)),
        "train_mean_R": _rounded(tr.mean()) if len(tr) else float("nan"),
        "holdout_n": int(len(ho)),
        "holdout_mean_R": _rounded(ho.mean()) if len(ho) else float("nan"),
        "holdout_ci_low": _rounded(ci_low),
        "placebo_p": _rounded(p),
        "same_bar_target_share": _rounded(same_bar_target_share(all_trades)),
        "gap_stop_share": _rounded(gap_stop_share(all_trades)),
        "cost_sweep": {k: _rounded(v) for k, v in sweep.items()},
        "nifty_confirm": nifty_confirm,
    }
    primary = primary_gate(
        numbers["holdout_n"], ci_low, p,
        numbers["same_bar_target_share"], sweep,
    )
    verdict = gate_result if gate_result is not None else final_gate(primary, nifty_confirm)
    note = (
        f"W21 {variant}: 3 variants tried, all PRE-REGISTERED "
        "(sweep_reclaim, sweep_closebeyond, sweep_vwap_confirm), each run once; "
        "no winner selected. DIFFERENT STRATEGY FAMILY (PDH/PDL liquidity sweep, "
        "not MSS/FVG). Original v1 NQ CFD parquet, NY RTH, v1 split cut "
        "2026-07-14 (train < / holdout >=). Prior high/low from the previous "
        "COMPLETED session's RTH bars only; stop at the swept level +/- 0.1 x "
        "ATR14; 1:1 target; next-bar-open entry; one trade per prior level per "
        "session; no entry at/after 15:30 ET; fill honesty inherited from "
        "strategy.simulate (stop before target, no entry-bar profit exit, gap "
        "stops at the open), spread from the fill bar. Bootstrap "
        f"{n_boot} resamples and matched placebo {n_perm} seeded draws, seed "
        f"{seed}. Primary gates (a,b,c,e,f) = {primary}; gate (d) NIFTY "
        f"valid-session adapter = {nifty_confirm}. "
        f"Gate (verbatim from STATE.md): {GATE_TEXT} "
        f"Reproduce: .venv/bin/python -m {ARTIFACT[:-3].replace('/', '.')}"
    )
    return {
        "id": ID,
        "topic": TOPIC,
        "variant": variant,
        "gate_result": verdict,
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": note,
    }


def run_all(log=print) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run all three variants once on the original long-history v1 split."""
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != CUT_DATE:
        raise AssertionError(f"split drift: derived {cut}, expected {CUT_DATE}")
    holdout_days = [d for d in days if d.date >= cut]
    log(f"family={TOPIC} cut={cut} sessions={len(days)} variants={len(VARIANTS)}")

    results: list[dict[str, Any]] = []
    for variant in VARIANTS:
        trades = collect_trades(days, variant, NY_SPEC)
        train = [tr for tr in trades if tr["date"] < cut]
        hold = [tr for tr in trades if tr["date"] >= cut]
        tr = np.asarray([t["R"] for t in train], dtype=float)
        ho = np.asarray([t["R"] for t in hold], dtype=float)
        ci_low, _ = S.bootstrap_ci(ho, n_resamples=N_BOOT, seed=S.SEED)
        p = matched_placebo(hold, holdout_days, n_perm=N_PERM, seed=S.SEED)
        sweep = cost_sweep(hold)
        share = same_bar_target_share(trades)
        primary = primary_gate(len(ho), ci_low, p, share, sweep)
        # Gate (d) is only run if the primary clears (a,b,c,e,f).
        nifty = (
            nifty_confirm_adapter(variant)
            if primary == "PASS" else "not_run"
        )
        result = result_for(
            variant, train, hold, holdout_days,
            nifty_confirm=nifty, gate_result=final_gate(primary, nifty),
        )
        results.append(result)
        n = result["numbers"]
        log(
            f"{variant:20s} {result['gate_result']:12s} "
            f"primary={primary:12s} nifty={nifty} "
            f"train n={n['train_n']} mean={n['train_mean_R']:+.6f} | "
            f"hold n={n['holdout_n']} mean={n['holdout_mean_R']:+.6f} "
            f"ci_lo={n['holdout_ci_low']:+.6f} p={n['placebo_p']:.6f} "
            f"samebar={n['same_bar_target_share']:.4f} "
            f"gapstop={n['gap_stop_share']:.4f} sweep={n['cost_sweep']}"
        )
    meta = {
        "bars": int(len(df)), "sessions": len(days), "cut_date": str(cut),
        "variants": len(results), "n_perm": N_PERM, "n_boot": N_BOOT,
        "seed": S.SEED, "family": TOPIC,
    }
    return results, meta


def write_results(path: str, results: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(results, fh, indent=2)
        fh.write("\n")


def _compact(result: dict[str, Any]) -> str:
    n = result["numbers"]
    return (
        f"{result['variant']}: train_n={n['train_n']} train_mean={n['train_mean_R']}; "
        f"hold_n={n['holdout_n']} hold_mean={n['holdout_mean_R']} "
        f"ci_lo={n['holdout_ci_low']} p={n['placebo_p']} "
        f"samebar={n['same_bar_target_share']} gapstop={n['gap_stop_share']} "
        f"sweep={n['cost_sweep']} nifty={n['nifty_confirm']} "
        f"verdict={result['gate_result']}"
    )


def build_ledger_row(results: list[dict[str, Any]], meta: dict[str, Any]) -> str:
    """Exactly ONE seven-column row summarising all three variants."""
    verdicts = ", ".join(f"{r['variant']}={r['gate_result']}" for r in results)
    numbers = " ; ".join(_compact(r) for r in results)
    return (
        f"| {ID} | W21 prior-day high/low liquidity-sweep family on the original "
        "NQ CFD, NY RTH (different family from MSS/FVG); 3 pre-registered "
        "variants, none cherry-picked | "
        + "sweep_reclaim,sweep_closebeyond,sweep_vwap_confirm (prev COMPLETED "
        "session RTH high/low, swept level +/- 0.1x ATR14 stop, 1:1 target, "
        "next-bar-open entry, one trade per prior level per session, no entry "
        f">=15:30 ET; cut {meta['cut_date']}, train < / holdout >=) | "
        + f"{verdicts}; no promotion | "
        + f"{numbers} | "
        + f"{ARTIFACT}; {ITEM}; tests/test_vwap_mss_fvg_pdh_pdl_family.py | "
        + "no promotion; gate (a)+(d) needs >=30 filtered trades on a sealed "
        "second instrument/context with an observed spread - do not re-tune "
        "these sweeps on this parquet |"
    )


def ledger_has_row(path: str = LEDGER, row_id: str = ID) -> bool:
    if not os.path.isfile(path):
        return False
    with open(path) as fh:
        return any(line.startswith(f"| {row_id} |") for line in fh)


def append_ledger_row(row: str, path: str = LEDGER) -> None:
    """Append exactly one row under an exclusive lock, then fsync."""
    with open(path, "a") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        fh.seek(0, os.SEEK_END)
        fh.write(row if row.endswith("\n") else row + "\n")
        fh.flush()
        os.fsync(fh.fileno())
        fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def main() -> int:
    results, meta = run_all()
    write_results(os.path.join(ROOT, ITEM), results)
    print(json.dumps(meta, indent=2))
    print(f"wrote {ITEM} ({len(results)} variants)")
    ledger_path = os.path.join(ROOT, LEDGER)
    if not ledger_has_row(ledger_path):
        append_ledger_row(build_ledger_row(results, meta), ledger_path)
        print(f"appended one {ID} row to {LEDGER}")
    else:
        print(f"{LEDGER} already has an {ID} row; not appending another")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
