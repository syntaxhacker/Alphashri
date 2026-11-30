#!/usr/bin/env python
"""W19 — NY-session Opening Range Breakout (a DIFFERENT strategy family).

Three PRE-REGISTERED variants, each run once on the original long-history
Dukascopy NQ CFD 1m parquet with the v1 70/30 split (cut 2026-07-14):

    orb15          range 09:30-09:45 ET, VWAP filter on
    orb30          range 09:30-10:00 ET, VWAP filter on
    orb15_no_vwap  range 09:30-09:45 ET, no VWAP filter (attribution)

Each session contributes at most one trade: the CLOSE of the first 1m bar
closing above the range high (long) or below the range low (short) is the
fill; the opposite range edge is the stop; the target is 1:1. The range is
fixed by bars that have already closed, so no bar inside the range can be
used as a signal. Entry is barred at/after 15:30 ET.

Fill honesty is inherited unchanged from ``strategy.simulate`` (stop checked
before target, gap-through stops filled at the open, no profit exit on the
fill bar, EOD close, one position at a time) and the full ``spread_pts`` of
the fill bar is the round-turn cost. Bootstrap, the matched placebo and the
NIFTY adapter are imported, never reimplemented:

    .venv/bin/python -m scripts.research.vwap_mss_fvg.variants.orb_family
"""
from __future__ import annotations

import fcntl
import json
import os
import sys
from typing import Any, Callable

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from .. import strategy as S  # noqa: E402
from .. import v2  # noqa: E402
from . import entry_timing as E  # noqa: E402

VARIANTS: tuple[str, ...] = ("orb15", "orb30", "orb15_no_vwap")
RANGE_LEN_MIN: dict[str, int] = {
    "orb15": 15, "orb30": 30, "orb15_no_vwap": 15,
}
VWAP_ON: dict[str, bool] = {
    "orb15": True, "orb30": True, "orb15_no_vwap": False,
}
SCHEMA_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
)
NUMBER_KEYS: tuple[str, ...] = (
    "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
    "holdout_ci_low", "placebo_p", "same_bar_target_share",
    "gap_stop_share", "cost_sweep", "nifty_confirm",
)
COST_KEYS: tuple[str, ...] = ("0.5", "1.0", "2.0")
ID = "W19"
TOPIC = "orb_family"
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/orb_family.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W19_orb_family.json"
LEDGER = "reports/VWAP_MSS_FVG/LOOP/LEDGER.md"
MIN_HOLDOUT_N = v2.MIN_HOLDOUT_N
ALPHA = v2.ALPHA
MAX_SAME_BAR_SHARE = 0.05
N_BOOT = 5000
N_PERM = 10_000
CUT_DATE = v2.CUT_DATE
# STATE.md, hard gate, verbatim (do not paraphrase).
GATE_TEXT = (
    '> a variant is "validated" only if (a) ≥30 filtered trades on a TRUE '
    'holdout never used for derivation, (b) bootstrap 95% CI lower bound > 0 R, '
    '(c) matched-placebo permutation p < 0.05, (d) survives a second '
    'instrument/context, (e) fill honesty: no profit exit on entry-fill bar, '
    'gap-through stops fill at open, same-bar target share disclosed, (f) '
    'honest cost sweep at 0.5×/1×/2× spread. Variants failing any are recorded '
    'as negative/insufficient — never promoted.'
)


# --------------------------------------------------------------------------
# opening range — pure, no lookahead
# --------------------------------------------------------------------------

def range_end(variant: str, session_open: int = S.RTH_OPEN) -> int:
    """First minute eligible for a signal: the range's last bar has closed."""
    if variant not in RANGE_LEN_MIN:
        raise ValueError(f"unknown variant: {variant}")
    return int(session_open) + int(RANGE_LEN_MIN[variant])


def vwap_enabled(variant: str) -> bool:
    if variant not in VWAP_ON:
        raise ValueError(f"unknown variant: {variant}")
    return bool(VWAP_ON[variant])


def orb_candidate(
    day: S.Day,
    variant: str,
    session_open: int = S.RTH_OPEN,
    last_entry: int = S.LAST_ENTRY,
) -> dict[str, Any] | None:
    """First session close beyond the fixed range, or None if there is none.

    ``None`` means no breakout bar existed; an ``ok=False`` dict means the
    first breakout existed but was rejected by a pre-registered decision-time
    rule (VWAP, spread/risk floor, or a fill bar that traded through the stop).
    Only the FIRST qualifying close is considered — a rejected breakout is
    not replaced by a later one.
    """
    end = range_end(variant, session_open)
    rng = np.flatnonzero((day.t >= session_open) & (day.t < end))
    if not len(rng):
        return None
    range_high = float(np.max(day.h[rng]))
    range_low = float(np.min(day.l[rng]))
    if not (np.isfinite(range_high) and np.isfinite(range_low)):
        return None
    candidates = np.flatnonzero((day.t >= end) & (day.t < last_entry))
    for raw_j in candidates:
        j = int(raw_j)
        close = float(day.c[j])
        if close > range_high:
            side = 1
        elif close < range_low:
            side = -1
        else:
            continue
        base = {
            "side": side, "j": j, "entry": close, "entry_t": int(day.t[j]),
            "range_high": range_high, "range_low": range_low,
        }
        if not S.entry_allowed(
            int(day.t[j]), close, float(day.vwap[j]), side, vwap_enabled(variant)
        ):
            return {**base, "ok": False, "reason": "vwap"}
        stop = range_low if side > 0 else range_high
        spread = float(day.spread[j])
        risk = abs(close - stop)
        if not np.isfinite(risk) or risk <= 0 or risk <= spread:
            return {**base, "ok": False, "reason": "risk", "stop": stop}
        # Entering AT the close is invalid if that same bar traded through
        # the stop: there would be no instant at which the position existed.
        if (side > 0 and float(day.l[j]) <= stop) or (
            side < 0 and float(day.h[j]) >= stop
        ):
            return {**base, "ok": False, "reason": "entry_bar_stop", "stop": stop}
        return {
            **base, "ok": True, "stop": stop, "spread": spread,
        }
    return None


def collect_orb(
    days: list[S.Day],
    variant: str,
    session_open: int = S.RTH_OPEN,
    last_entry: int = S.LAST_ENTRY,
    eod: int = S.EOD,
) -> tuple[list[dict[str, Any]], int]:
    """Simulate at most one ORB trade per session; return (trades, skipped)."""
    trades: list[dict[str, Any]] = []
    skipped = 0
    for day in days:
        cand = orb_candidate(day, variant, session_open, last_entry)
        if cand is None:
            continue
        if not cand["ok"]:
            skipped += 1
            continue
        j = int(cand["j"])
        side, entry, stop = int(cand["side"]), float(cand["entry"]), float(cand["stop"])
        tr = S.simulate(
            side, entry, stop, S.trade_levels(side, entry, stop),
            day.o, day.h, day.l, day.c, day.t, j, float(cand["spread"]), eod=eod,
        )
        trades.append({
            **tr,
            "date": day.date, "entry_t": int(cand["entry_t"]), "entry_idx": j,
            "entry": entry, "stop": stop, "side": side,
            "range_high": float(cand["range_high"]),
            "range_low": float(cand["range_low"]),
            "spread": float(cand["spread"]),
        })
    trades.sort(key=lambda tr: (str(tr["date"]), int(tr["entry_t"])))
    return trades, skipped


# --------------------------------------------------------------------------
# cost / honesty / pre-registered gate (no new cost maths)
# --------------------------------------------------------------------------

def cost_sweep(trades: list[dict[str, Any]]) -> dict[str, float]:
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
    value = float(sweep["2.0"])
    return bool(np.isfinite(value) and value > 0.0)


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
    n: int, ci_low: float, p: float, share: float, survives_2x: bool
) -> str:
    """Gates (a),(b),(c),(e),(f) on the primary feed; fail-closed."""
    if int(n) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    if (np.isfinite(ci_low) and ci_low > 0 and np.isfinite(p) and p < ALPHA
            and np.isfinite(share) and share <= MAX_SAME_BAR_SHARE
            and bool(survives_2x)):
        return "PASS"
    return "FAIL"


def nifty_gate(metrics: dict[str, Any]) -> bool:
    """Gate (d): the SAME rule must also clear the numeric gates on NIFTY."""
    return bool(
        int(metrics["holdout_n"]) >= MIN_HOLDOUT_N
        and np.isfinite(metrics["ci_low"]) and float(metrics["ci_low"]) > 0
        and np.isfinite(metrics["placebo_p"]) and float(metrics["placebo_p"]) < ALPHA
        and np.isfinite(metrics["same_bar_target_share"])
        and float(metrics["same_bar_target_share"]) <= MAX_SAME_BAR_SHARE
        and np.isfinite(metrics["cost_sweep_2x"])
        and float(metrics["cost_sweep_2x"]) > 0
    )


def _rounded(value: float, digits: int = 6) -> float:
    v = float(value)
    return float(round(v, digits)) if np.isfinite(v) else v


# --------------------------------------------------------------------------
# result assembly
# --------------------------------------------------------------------------

def _note(
    variant: str, primary: str, final: str, n_perm: int, n_boot: int,
    skipped: int, share: float, gap_share: float, nifty_confirm: dict | None,
    cut: str, sweep: dict[str, float],
) -> str:
    nifty_text = (
        "NIFTY not run: gate (d) NOT RUN because the primary failed gates "
        "(a)/(b)/(c)/(e)/(f); no second-context claim is made."
        if nifty_confirm is None else
        f"NIFTY gate (d) {nifty_confirm} via W12's corrected 308-session adapter "
        "(IST clock, assumed 0.5-point spread, unverified index volume); "
        "confirmed=" + str(bool(nifty_confirm["confirmed"])) + "."
    )
    return (
        f"W19 {variant}: 3 variants tried, all PRE-REGISTERED (orb15, orb30, "
        "orb15_no_vwap), each run once; no winner selected and no threshold "
        f"tuned. Original v1 NQ CFD parquet, NY RTH 09:30-15:59 ET, v1 split "
        f"cut {cut} (train < / holdout >=). DIFFERENT STRATEGY FAMILY: NY-session "
        "Opening Range Breakout, not MSS/FVG. The range (09:30-09:45 ET for "
        "orb15/orb15_no_vwap, 09:30-10:00 ET for orb30) is fixed by bars that "
        "have already closed; the fill is the CLOSE of the first 1m bar closing "
        "beyond the range, the stop is the opposite range edge, the target is "
        "1:1, one trade per session, no entry at/after 15:30 ET. VWAP filter on "
        "for orb15/orb30 (long close>VWAP, short close<VWAP), deliberately off "
        "for orb15_no_vwap (attribution). Fill honesty inherited unchanged from "
        "strategy.simulate: no profit exit on the entry-fill bar, gap-through "
        "stops fill at the open, stop checked before target, full fill-bar "
        f"spread_pts as cost. Skipped candidates: {skipped}. Same-bar target "
        f"exits: {share}; gap-stop exits: {gap_share}. Bootstrap {n_boot} seeded "
        f"resamples and matched same-session placebo {n_perm} seeded draws "
        f"(W01 primitive), seed {S.SEED}; cost sweep {sweep}. "
        f"Primary gates (a,b,c,e,f): {primary}; final verdict including gate "
        f"(d): {final}. {nifty_text} Gate (verbatim from STATE.md): {GATE_TEXT} "
        f"Reproduce: .venv/bin/python -m {ARTIFACT[:-3].replace('/', '.')}"
    )


def result_for(
    variant: str,
    train_trades: list[dict[str, Any]],
    holdout_trades: list[dict[str, Any]],
    holdout_days: list[S.Day],
    n_perm: int = N_PERM,
    n_boot: int = N_BOOT,
    seed: int = S.SEED,
    nifty_runner: Callable[[], dict[str, Any]] | None = None,
    skipped: int = 0,
    cut: str = CUT_DATE,
) -> dict[str, Any]:
    """Build one exact-schema W19 record from already-simulated trades."""
    tr = np.asarray([float(t["R"]) for t in train_trades], dtype=float)
    ho = np.asarray([float(t["R"]) for t in holdout_trades], dtype=float)
    ci_low, _ = S.bootstrap_ci(ho, n_resamples=n_boot, seed=seed)
    p = E.matched_placebo_p(holdout_trades, holdout_days, n_perm=n_perm, seed=seed)
    sweep = cost_sweep(holdout_trades)
    all_trades = train_trades + holdout_trades
    share = same_bar_target_share(all_trades)
    gap = gap_stop_share(all_trades)
    primary = primary_gate(int(len(ho)), ci_low, p, share, cost_survives(sweep))

    nifty_confirm: dict[str, Any] | None = None
    final = primary
    if primary == "PASS" and nifty_runner is not None:
        nm = nifty_runner()
        confirmed = nifty_gate(nm)
        nifty_confirm = {
            "run": True,
            "sessions": int(nm["sessions"]),
            "cut_date": nm["cut_date"],
            "spread_assumed": _rounded(float(nm["spread_assumed"])),
            "holdout_n": int(nm["holdout_n"]),
            "holdout_mean_R": _rounded(float(nm["holdout_mean_R"])),
            "holdout_ci_low": _rounded(float(nm["ci_low"])),
            "placebo_p": _rounded(float(nm["placebo_p"])),
            "cost_sweep_2x": _rounded(float(nm["cost_sweep_2x"])),
            "confirmed": confirmed,
        }
        final = "PASS" if confirmed else "FAIL"

    numbers = {
        "train_n": int(len(tr)),
        "train_mean_R": _rounded(tr.mean()) if len(tr) else float("nan"),
        "holdout_n": int(len(ho)),
        "holdout_mean_R": _rounded(ho.mean()) if len(ho) else float("nan"),
        "holdout_ci_low": _rounded(ci_low),
        "placebo_p": _rounded(p),
        "same_bar_target_share": _rounded(share),
        "gap_stop_share": _rounded(gap),
        "cost_sweep": {k: _rounded(v) for k, v in sweep.items()},
        "nifty_confirm": nifty_confirm,
    }
    return {
        "id": ID,
        "topic": TOPIC,
        "variant": variant,
        "gate_result": final,
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": _note(variant, primary, final, n_perm, n_boot, int(skipped),
                      share, gap, nifty_confirm, cut, sweep),
    }


# --------------------------------------------------------------------------
# data paths
# --------------------------------------------------------------------------

def run_primary(
    log=print,
) -> tuple[dict[str, list[dict[str, Any]]], dict[str, Any], list[S.Day]]:
    """Load the v1 parquet once and simulate all three variants on that split."""
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != CUT_DATE:
        raise AssertionError(f"split drift: derived {cut}, expected {CUT_DATE}")
    fills: dict[str, list[dict[str, Any]]] = {}
    skipped: dict[str, int] = {}
    for variant in VARIANTS:
        fills[variant], skipped[variant] = collect_orb(days, variant)
        log(f"{variant:14s} fills={len(fills[variant])} skipped={skipped[variant]}")
    meta = {
        "bars": int(len(df)), "sessions": len(days), "cut": str(cut),
        "skipped": skipped,
    }
    return fills, meta, days


def run_nifty(
    variant: str,
    n_perm: int = N_PERM,
    n_boot: int = N_BOOT,
    seed: int = S.SEED,
) -> dict[str, Any]:
    """Gate (d): the SAME variant on W12's corrected 308 valid NIFTY sessions.

    The IST session clock (09:15-15:30, no entry after 15:15) and the assumed
    0.5-point spread are inherited from W12's adapter verbatim. This is run
    ONLY after a variant passes the primary gates (a,b,c,e,f).
    """
    from . import nifty_baseline as NB  # lazy: never loaded when primary fails

    frame = NB.load_nifty()
    valid = NB.valid_session_dates(frame)
    valid_set = set(valid)
    frame = frame[
        pd.Index([str(d) for d in frame.index.date]).isin(valid_set)
    ].copy()
    _, hold_dates, cut = NB.split_dates(valid)
    hold_set = set(hold_dates)
    days = NB.build_days(frame)
    hold_days = [d for d in days if str(d.date) in hold_set]
    trades, skipped = collect_orb(
        days, variant, session_open=NB.SESSION_OPEN,
        last_entry=NB.LAST_ENTRY, eod=NB.EOD,
    )
    hold = [t for t in trades if str(t["date"]) in hold_set]
    rs = [float(t["R"]) for t in hold]
    ci_low, _ = S.bootstrap_ci(rs, n_resamples=n_boot, seed=seed)
    return {
        "holdout_n": int(len(rs)),
        "holdout_mean_R": _rounded(np.mean(rs)) if rs else float("nan"),
        "ci_low": _rounded(ci_low),
        "placebo_p": _rounded(E.matched_placebo_p(hold, hold_days, n_perm, seed)),
        "same_bar_target_share": _rounded(same_bar_target_share(hold)),
        "cost_sweep_2x": _rounded(cost_sweep(hold)["2.0"]),
        "sessions": int(len(valid)), "cut_date": str(cut),
        "spread_assumed": float(NB.SPREAD_PROXY), "skipped": int(skipped),
    }


def run_all(
    n_perm: int = N_PERM, n_boot: int = N_BOOT, log=print,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run each pre-registered variant once; gate (d) only on a primary PASS."""
    fills, meta, days = run_primary(log=log)
    cut = str(meta["cut"])
    results: list[dict[str, Any]] = []
    for variant in VARIANTS:
        all_tr = fills[variant]
        train = [t for t in all_tr if str(t["date"]) < cut]
        hold = [t for t in all_tr if str(t["date"]) >= cut]
        hold_days = [d for d in days if str(d.date) >= cut]
        runner = lambda v=variant: run_nifty(v, n_perm=n_perm, n_boot=n_boot)
        result = result_for(
            variant, train, hold, hold_days, n_perm=n_perm, n_boot=n_boot,
            nifty_runner=runner, skipped=meta["skipped"][variant], cut=cut,
        )
        results.append(result)
        n = result["numbers"]
        log(
            f"{variant:14s} {result['gate_result']:12s} "
            f"train n={n['train_n']} mean={n['train_mean_R']:+.6f} | "
            f"hold n={n['holdout_n']} mean={n['holdout_mean_R']:+.6f} "
            f"ci_lo={n['holdout_ci_low']:+.6f} p={n['placebo_p']:.6f} "
            f"samebar={n['same_bar_target_share']:.4f} "
            f"gapstop={n['gap_stop_share']:.4f} sweep={n['cost_sweep']} "
            f"nifty={n['nifty_confirm']}"
        )
    meta.update({"variants": len(results), "n_perm": n_perm, "n_boot": n_boot,
                 "seed": S.SEED})
    return results, meta


# --------------------------------------------------------------------------
# persistence
# --------------------------------------------------------------------------

def write_results(path: str, results: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(results, fh, indent=2)
        fh.write("\n")


def append_ledger_row(row: str, path: str = LEDGER) -> None:
    """Append exactly one ledger row under an exclusive lock, then fsync."""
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
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
