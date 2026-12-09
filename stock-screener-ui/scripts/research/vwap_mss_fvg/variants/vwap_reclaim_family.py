#!/usr/bin/env python
"""W20 — VWAP reclaim/rejection family on the original NQ CFD, NY RTH.

DIFFERENT STRATEGY FAMILY from the MSS/FVG waves: no market-structure or FVG
event is used. Three PRE-REGISTERED variants, each run once on the original
long-history Dukascopy NQ CFD 1m parquet with the v1 70/30 split (cut 2026-07-14):

    reclaim_close      after 10:00 ET, first 1m bar whose close crosses from the
                       other side of session VWAP to a close on the new side;
                       entry at that close, stop = VWAP -/+ 0.2x ATR14 of the
                       SIGNAL bar, target 1:1. One trade per session.
    retest_close       after a confirmed cross (close on the new side), wait for
                       price to return to within 0.1x ATR14 of VWAP and close
                       again on the new side; entry at that close, stop/target
                       from the RETEST bar. One trade per session.
    reclaim_next_open  reclaim_close but entry at the OPEN of the next bar,
                       removing the same-bar fill artifact.

No lookahead: VWAP and ATR are read only at the signal/retest bar; the close
cross uses the current and immediately prior bar only. Fill honesty is inherited
from ``strategy.simulate`` (stop before target, no profit exit on the entry-fill
bar, gap-through stops fill at the open, full fill-bar spread as round-turn cost).
Gate (d) — the NIFTY valid-session adapter — is run ONLY for a variant that
passes the primary (a,b,c,e,f) gates; otherwise it is reported as "not run".
"""
from __future__ import annotations

import fcntl
import json
import os
import sys
from typing import Any, Callable

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from .. import strategy as S  # noqa: E402
from .. import v2  # noqa: E402
from . import entry_timing as E  # noqa: E402

ID = "W20"
TOPIC = "vwap_reclaim_family"
VARIANTS: tuple[str, ...] = ("reclaim_close", "retest_close", "reclaim_next_open")
ENTRY_START = 10 * 60          # 10:00 ET; no signal before this
ATR_STOP_FRAC = 0.2            # stop = VWAP -/+ 0.2 x ATR14 at the signal bar
RETEST_FRAC = 0.1              # retest = within 0.1 x ATR14 of VWAP
MIN_HOLDOUT_N = v2.MIN_HOLDOUT_N
ALPHA = v2.ALPHA
MAX_SAME_BAR_SHARE = 0.05
N_BOOT = 5000
N_PERM = 10_000
COST_KEYS: tuple[str, ...] = ("0.5", "1.0", "2.0")
SCHEMA_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
)
NUMBER_KEYS: tuple[str, ...] = (
    "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
    "holdout_ci_low", "placebo_p", "same_bar_target_share",
    "gap_stop_share", "cost_sweep", "nifty_confirm",
)
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/vwap_reclaim_family.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W20_vwap_reclaim_family.json"
LEDGER = "reports/VWAP_MSS_FVG/LOOP/LEDGER.md"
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
# causal signal helpers (pure)
# --------------------------------------------------------------------------

def crossed_vwap(
    day: S.Day,
    j: int,
    side: int,
    start: int = ENTRY_START,
    last_entry: int = S.LAST_ENTRY,
) -> bool:
    """Bar j closes across session VWAP from the other side in ``side`` direction.

    Only the current and immediately prior bar are read, so the cross is known
    at the close of bar j and cannot see any later bar.
    """
    j = int(j)
    if j <= 0 or j >= len(day.t):
        return False
    t = int(day.t[j])
    if t < start or t >= last_entry:
        return False
    now_v, prev_v = float(day.vwap[j]), float(day.vwap[j - 1])
    now_c, prev_c = float(day.c[j]), float(day.c[j - 1])
    if not all(np.isfinite(v) for v in (now_v, prev_v, now_c, prev_c)):
        return False
    if side > 0:
        return bool(prev_c <= prev_v and now_c > now_v)
    return bool(prev_c >= prev_v and now_c < now_v)


def stop_level(vwap: float, atr: float, side: int) -> float:
    """VWAP -/+ ATR_STOP_FRAC x ATR14, all at the signal/retest bar."""
    v, a = float(vwap), float(atr)
    if not (np.isfinite(v) and np.isfinite(a)):
        return float("nan")
    return float(v - ATR_STOP_FRAC * a) if side > 0 else float(v + ATR_STOP_FRAC * a)


def retest_ready(
    day: S.Day, j: int, k: int, side: int, last_entry: int = S.LAST_ENTRY
) -> bool:
    """Bar k returns within RETEST_FRAC x ATR14 of VWAP and closes on new side."""
    j, k = int(j), int(k)
    if k <= j or k >= len(day.t) or int(day.t[k]) >= last_entry:
        return False
    vwap, atr, close = float(day.vwap[k]), float(day.atr[k]), float(day.c[k])
    if not all(np.isfinite(v) for v in (vwap, atr, close)):
        return False
    if side > 0:
        return bool(float(day.l[k]) <= vwap + RETEST_FRAC * atr and close > vwap)
    return bool(float(day.h[k]) >= vwap - RETEST_FRAC * atr and close < vwap)


def valid_entry(side: int, entry: float, stop: float) -> bool:
    """A trade needs a finite, correctly-signed risk unit."""
    if not (np.isfinite(entry) and np.isfinite(stop)):
        return False
    risk = abs(float(entry) - float(stop))
    return bool(
        risk > 0.0
        and ((side > 0 and entry > stop) or (side < 0 and entry < stop))
    )


def simulate_reclaim(
    side: int,
    entry: float,
    stop: float,
    target: float,
    day: S.Day,
    fill_idx: int,
    scan_start: int,
    spread_pts: float,
) -> dict[str, Any]:
    """Delegate exits to ``S.simulate`` and attach fill-honesty disclosures.

    For a close fill ``scan_start > fill_idx``: the signal/retest bar's high/low
    happened before the close entry, so the exit scan begins on the next bar and
    a would-be target touch on the fill bar is disclosed but never taken. For a
    next-open fill ``scan_start == fill_idx`` and ``S.simulate`` itself refuses a
    profit exit on the entry bar. Gap-through stops fill at that bar's open.
    """
    tr = dict(S.simulate(
        side, entry, stop, target, day.o, day.h, day.l, day.c, day.t,
        int(scan_start), float(spread_pts),
    ))
    fill_idx, scan_start = int(fill_idx), int(scan_start)
    tr.update({
        "fill_idx": fill_idx,
        "scan_start": scan_start,
        "spread": float(spread_pts),
        "fill_bar_profit": bool(tr["exit"] == "target" and int(tr["bars"]) == 0),
        "gap_exit_at_open": bool(
            tr["exit"] != "stop_gap"
            or abs(float(tr["exit_px"]) - float(day.o[scan_start])) <= 1e-9
        ),
        "same_bar_target": E.same_bar_target_reached(
            side, day.h, day.l, target, fill_idx
        ),
    })
    return tr


# --------------------------------------------------------------------------
# honest aggregation (no new cost or fill maths)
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
    v = float(sweep["2.0"])
    return bool(np.isfinite(v) and v > 0.0)


def same_bar_target_share(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.mean([bool(tr.get("same_bar_target", False)) for tr in trades]))


def gap_stop_share(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.mean([tr.get("exit") == "stop_gap" for tr in trades]))


def fill_honesty_ok(trades: list[dict[str, Any]]) -> bool:
    return all(
        not bool(tr.get("fill_bar_profit", False))
        and bool(tr.get("gap_exit_at_open", True))
        for tr in trades
    )


def primary_gate(
    n: int,
    ci_low: float,
    p: float,
    share: float,
    survives_2x: bool,
    honesty: bool,
) -> str:
    """Pre-registered, fail-closed primary gate (a,b,c,e,f); (d) handled later."""
    if int(n) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    if (
        np.isfinite(ci_low) and ci_low > 0
        and np.isfinite(p) and p < ALPHA
        and np.isfinite(share) and share <= MAX_SAME_BAR_SHARE
        and bool(survives_2x) and bool(honesty)
    ):
        return "PASS"
    return "FAIL"


def final_gate(primary: str, nifty_survives: bool) -> str:
    """A primary PASS ships only when gate (d) also confirms."""
    if primary != "PASS":
        return primary
    return "PASS" if bool(nifty_survives) else "FAIL"


# --------------------------------------------------------------------------
# one candidate per session, frozen rules
# --------------------------------------------------------------------------

def collect_variant(
    days: list[S.Day],
    variant: str,
    start: int = ENTRY_START,
    last_entry: int = S.LAST_ENTRY,
) -> list[dict[str, Any]]:
    """Simulate at most one trade per session under the pre-registered rule."""
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant: {variant}")
    trades: list[dict[str, Any]] = []
    for day in days:
        t = day.t
        cross_idx = side = None
        for j in range(1, len(t)):
            if int(t[j]) < start:
                continue
            if int(t[j]) >= last_entry:
                break
            if crossed_vwap(day, j, +1, start, last_entry):
                cross_idx, side = j, +1
                break
            if crossed_vwap(day, j, -1, start, last_entry):
                cross_idx, side = j, -1
                break
        if cross_idx is None:
            continue

        made: tuple[int, float, float, int, int] | None = None
        if variant in ("reclaim_close", "reclaim_next_open"):
            if variant == "reclaim_close":
                fill_idx = int(cross_idx)
                entry = float(day.c[fill_idx])
                stop = stop_level(day.vwap[fill_idx], day.atr[fill_idx], side)
                scan_start = fill_idx + 1
            else:
                fill_idx = int(cross_idx) + 1
                if fill_idx >= len(t) or int(t[fill_idx]) >= last_entry:
                    continue
                entry = float(day.o[fill_idx])
                stop = stop_level(day.vwap[cross_idx], day.atr[cross_idx], side)
                scan_start = fill_idx
            if scan_start >= len(t) or not valid_entry(side, entry, stop):
                continue
            made = (side, entry, stop, fill_idx, scan_start)
        else:
            for k in range(int(cross_idx) + 1, len(t)):
                if int(t[k]) >= last_entry:
                    break
                if not retest_ready(day, cross_idx, k, side, last_entry):
                    continue
                fill_idx = int(k)
                entry = float(day.c[fill_idx])
                stop = stop_level(day.vwap[fill_idx], day.atr[fill_idx], side)
                scan_start = fill_idx + 1
                if scan_start >= len(t) or not valid_entry(side, entry, stop):
                    continue
                made = (side, entry, stop, fill_idx, scan_start)
                break
        if made is None:
            continue

        side, entry, stop, fill_idx, scan_start = made
        target = S.trade_levels(side, entry, stop)
        tr = simulate_reclaim(
            side, entry, stop, target, day, fill_idx, scan_start,
            float(day.spread[fill_idx]),
        )
        tr.update({
            "date": day.date,
            "entry_t": int(t[fill_idx]),
            "entry": float(entry),
            "stop": float(stop),
            "target": float(target),
            "side": int(side),
            "cross_idx": int(cross_idx),
        })
        trades.append(tr)
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    return trades


# --------------------------------------------------------------------------
# gate (d): NIFTY valid-session adapter, run only on a primary PASS
# --------------------------------------------------------------------------

def run_nifty_confirm(
    variant: str,
    path: str | None = None,
    n_perm: int = N_PERM,
    n_boot: int = N_BOOT,
    seed: int = S.SEED,
) -> dict[str, Any]:
    """Second-context check on W12's valid-session NIFTY50 1m parquet.

    The 10:00 ET cutoff is 30 minutes into the NY RTH session; on the 09:15 IST
    NIFTY session it maps to 09:45 IST. No entry at/after 15:15 IST. The spread
    is the W12 ASSUMED 0.5-point proxy (not observed) and index volume
    provenance is unverified, so this is the weaker multi-context check.
    """
    import pandas as pd

    from . import nifty_baseline as NB

    frame = NB.load_nifty(path)
    valid = set(NB.valid_session_dates(frame))
    frame = frame[
        pd.Index([str(d) for d in frame.index.date]).isin(valid)
    ].copy()
    _, hold_dates, cut = NB.split_dates(sorted(valid))
    hold_set = set(hold_dates)
    days = NB.build_days(frame)
    hold_days = [d for d in days if str(d.date) in hold_set]
    trades = collect_variant(
        days, variant, start=NB.SESSION_OPEN + 30, last_entry=NB.LAST_ENTRY
    )
    hold = [t for t in trades if str(t["date"]) in hold_set]
    rs = np.asarray([float(t["R"]) for t in hold], dtype=float)
    ci_low, _ = S.bootstrap_ci(rs, n_resamples=n_boot, seed=seed)
    p = NB.matched_placebo_p(hold, hold_days, n_perm=n_perm, seed=seed)
    sweep = cost_sweep(hold)
    mean_hold = float(rs.mean()) if len(rs) else float("nan")
    survives = bool(
        len(rs) >= MIN_HOLDOUT_N
        and np.isfinite(ci_low) and ci_low > 0
        and np.isfinite(p) and p < ALPHA
        and cost_survives(sweep)
        and fill_honesty_ok(hold)
    )
    return {
        "status": "run",
        "instrument": "NIFTY50 1m (W12 valid-session)",
        "cut_date": cut,
        "holdout_n": int(len(rs)),
        "holdout_mean_R": _rounded(mean_hold),
        "holdout_ci_low": _rounded(ci_low),
        "placebo_p": _rounded(p),
        "cost_sweep": {k: _rounded(v) for k, v in sweep.items()},
        "survives": survives,
        "note": (
            "IST clock; 10:00 ET mapped to 30 min into session (09:45 IST); no "
            "entry after 15:15 IST; spread proxy 0.5 index points ASSUMED not "
            "observed; index volume provenance UNVERIFIED."
        ),
    }


# --------------------------------------------------------------------------
# exact-schema result and report
# --------------------------------------------------------------------------

def _rounded(value: float, digits: int = 6) -> float:
    v = float(value)
    return float(round(v, digits)) if np.isfinite(v) else v


def _note(
    variant: str,
    primary: str,
    verdict: str,
    nifty: Any,
    n_perm: int,
    n_boot: int,
) -> str:
    nifty_text = (
        "gate (d) NOT RUN (primary gates a,b,c,e,f not all passed)"
        if isinstance(nifty, str)
        else f"gate (d) NIFTY valid-session adapter run: survives={nifty.get('survives')}"
    )
    return (
        f"{ID} {variant}: 3 variants tried, all PRE-REGISTERED "
        "(reclaim_close, retest_close, reclaim_next_open), each run once; no "
        "winner selected. DIFFERENT STRATEGY FAMILY (VWAP reclaim/rejection, no "
        "MSS/FVG event). Original v1 NQ CFD parquet, NY RTH, v1 split cut "
        "2026-07-14 (train < / holdout >=). Signal: first 1m close after 10:00 "
        "ET crossing session VWAP from the other side, one trade per session, "
        "no entry after 15:30 ET; stop = VWAP -/+ 0.2x ATR14 at the signal bar, "
        "target 1:1. reclaim_close enters at the cross close; retest_close waits "
        "for a return within 0.1x ATR14 and a close back on the new side; "
        "reclaim_next_open enters at the next bar's open. Fill honesty inherited "
        "from strategy.simulate: stop before target, no profit exit on the "
        "entry-fill bar, gap-through stops at the open, full fill-bar spread as "
        "round-turn cost; would-be same-bar target touches are disclosed, never "
        "taken. Bootstrap "
        f"{n_boot} resamples and matched same-session placebo {n_perm} seeded "
        f"draws, seed {S.SEED}. Primary (a,b,c,e,f) = {primary}; {nifty_text}; "
        f"final verdict {verdict}. Gate (verbatim from STATE.md): {GATE_TEXT} "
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
    nifty_runner: Callable[[str], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Build one exact-schema W20 result; gate (d) runs only on a primary PASS."""
    tr = np.asarray([t["R"] for t in train_trades], dtype=float)
    ho = np.asarray([t["R"] for t in holdout_trades], dtype=float)
    ci_low, _ = S.bootstrap_ci(ho, n_resamples=n_boot, seed=seed)
    p = E.matched_placebo_p(holdout_trades, holdout_days, n_perm=n_perm, seed=seed)
    sweep = cost_sweep(holdout_trades)
    all_trades = train_trades + holdout_trades
    share = same_bar_target_share(all_trades)
    honesty = fill_honesty_ok(all_trades)
    primary = primary_gate(
        int(len(ho)), ci_low, p, share, cost_survives(sweep), honesty
    )
    if primary == "PASS":
        if nifty_runner is not None:
            nifty: Any = nifty_runner(variant)
            verdict = final_gate(primary, bool(nifty.get("survives", False)))
        else:
            nifty = "not run"
            verdict = final_gate(primary, False)
    else:
        nifty = "not run"
        verdict = primary
    numbers = {
        "train_n": int(len(tr)),
        "train_mean_R": _rounded(tr.mean()) if len(tr) else float("nan"),
        "holdout_n": int(len(ho)),
        "holdout_mean_R": _rounded(ho.mean()) if len(ho) else float("nan"),
        "holdout_ci_low": _rounded(ci_low),
        "placebo_p": _rounded(p),
        "same_bar_target_share": _rounded(share),
        "gap_stop_share": _rounded(gap_stop_share(all_trades)),
        "cost_sweep": {k: _rounded(v) for k, v in sweep.items()},
        "nifty_confirm": nifty,
    }
    return {
        "id": ID,
        "topic": TOPIC,
        "variant": variant,
        "gate_result": verdict,
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": _note(variant, primary, verdict, nifty, n_perm, n_boot),
    }


def run_all(log=print) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run all three variants once on the original long-history v1 split."""
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != v2.CUT_DATE:
        raise AssertionError(f"split drift: derived {cut}, expected {v2.CUT_DATE}")
    holdout_days = [d for d in days if d.date >= cut]
    log(f"sessions={len(days)} cut={cut} variants={len(VARIANTS)}")
    results: list[dict[str, Any]] = []
    for variant in VARIANTS:
        trades = collect_variant(days, variant)
        train = [t for t in trades if t["date"] < cut]
        hold = [t for t in trades if t["date"] >= cut]
        res = result_for(
            variant, train, hold, holdout_days,
            nifty_runner=lambda v: run_nifty_confirm(v),
        )
        results.append(res)
        n = res["numbers"]
        log(
            f"{variant:18s} {res['gate_result']:12s} "
            f"train n={n['train_n']} mean={n['train_mean_R']:+.6f} | "
            f"hold n={n['holdout_n']} mean={n['holdout_mean_R']:+.6f} "
            f"ci_lo={n['holdout_ci_low']:+.6f} p={n['placebo_p']:.6f} "
            f"samebar={n['same_bar_target_share']:.4f} "
            f"gapstop={n['gap_stop_share']:.4f} sweep={n['cost_sweep']} "
            f"nifty={n['nifty_confirm'] if isinstance(n['nifty_confirm'], str) else n['nifty_confirm'].get('survives')}"
        )
    meta = {
        "dataset": os.path.relpath(S.BARS, ROOT),
        "bars": int(len(df)),
        "sessions": len(days),
        "cut_date": str(cut),
        "variants": len(results),
        "n_perm": N_PERM,
        "n_boot": N_BOOT,
        "seed": S.SEED,
    }
    return results, meta


def write_results(path: str, results: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(results, fh, indent=2, allow_nan=True)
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
