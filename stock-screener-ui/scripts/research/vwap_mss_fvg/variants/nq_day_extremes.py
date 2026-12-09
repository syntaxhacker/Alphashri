#!/usr/bin/env python
"""W17 — NY-session FVG entries targeting a day extreme on the original NQ CFD.

Three PRE-REGISTERED variants, each run once on the original long-history
Dukascopy NQ CFD 1m parquet with the v1 70/30 split (cut 2026-07-14):

    prev_high_long = previous COMPLETED session's RTH high / low
    running_high_low = running RTH high / low from bars strictly before fill
    next_open_1to1  = W04 mss5_next_open reproduced exactly (control)

Entry is unchanged: swing-5 5m MSS usable only at/after its HTF bar close,
strict 1m FVG, VWAP on at the zone bar, next-open market fill, stop at the
opposite FVG edge, no entry after 15:30 ET, one position per event. Only the
TARGET is swapped. These are a DIFFERENT strategy from the frozen 1:1 rule:
R = (net points)/risk where risk is the FVG-edge stop distance and the target
distance is the actual distance to the day extreme, so achieved R:R is not 1.

No lookahead: the prior-session extreme comes only from the previous completed
session's RTH bars; the running extreme uses bars strictly before the fill bar.
Fill honesty is inherited unchanged from ``strategy.simulate`` (stop checked
before target, gap-through stops at the open, no profit exit on the fill bar).
"""
from __future__ import annotations

import fcntl
import json
import os
import sys
from typing import Any

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from .. import study, v2  # noqa: E402
from .. import strategy as S  # noqa: E402
from . import entry_timing as E  # noqa: E402

VARIANTS: tuple[str, ...] = (
    "prev_high_low", "running_high_low", "next_open_1to1",
)
CELL: dict[str, Any] = {
    "swing_length": 5,
    "htf_min": 15,
    "strict_fvg": True,
    "fill_mode": "next_open",
    "vwap_filter": "on",
}
SCHEMA_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
)
NUMBER_KEYS: tuple[str, ...] = (
    "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
    "holdout_ci_low", "placebo_p", "same_bar_target_share",
    "gap_stop_share", "rr_median", "skipped_no_magnet", "cost_sweep",
    "delta_vs_control_R",
)
COST_KEYS: tuple[str, ...] = ("0.5", "1.0", "2.0")
MIN_HOLDOUT_N = v2.MIN_HOLDOUT_N
ALPHA = v2.ALPHA
MAX_SAME_BAR_SHARE = 0.05
N_BOOT = 5000
N_PERM = 10_000
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/nq_day_extremes.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W17_nq_day_extremes.json"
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
# W04 mss5_next_open, pinned from its committed artifact; the control must match.
W04_PIN = {
    "train_n": 132, "train_mean_R": -0.077561,
    "holdout_n": 69, "holdout_mean_R": -0.296763,
    "holdout_ci_low": -0.524713, "placebo_p": 0.900410,
    "same_bar_target_share": 0.0, "gap_stop_share": 0.0,
    "cost_sweep": {"0.5": -0.263061, "1.0": -0.296763, "2.0": -0.364168},
}


# --------------------------------------------------------------------------
# causal target helpers (pure)
# --------------------------------------------------------------------------

def _rth_mask(t: np.ndarray) -> np.ndarray:
    return (np.asarray(t) >= S.RTH_OPEN) & (np.asarray(t) < S.RTH_CLOSE)


def previous_extreme(
    day: S.Day, prev_day: S.Day | None, side: int
) -> float | None:
    """Previous COMPLETED session's RTH high (long) or low (short)."""
    if prev_day is None:
        return None
    mask = _rth_mask(prev_day.t)
    bars = prev_day.h if side > 0 else prev_day.l
    values = np.asarray(bars, dtype=float)[mask]
    values = values[np.isfinite(values)]
    if not len(values):
        return None
    return float(np.max(values) if side > 0 else np.min(values))


def running_extreme(day: S.Day, j: int, side: int) -> float | None:
    """Running RTH high/low from bars STRICTLY before the fill bar j."""
    j = int(j)
    if j <= 0 or j > len(day.t):
        return None
    mask = _rth_mask(day.t[:j])
    bars = day.h[:j] if side > 0 else day.l[:j]
    values = np.asarray(bars, dtype=float)[mask]
    values = values[np.isfinite(values)]
    if not len(values):
        return None
    return float(np.max(values) if side > 0 else np.min(values))


def magnet_ok(side: int, entry: float, target: float, spread: float) -> bool:
    """Target must be strictly beyond entry by MORE than the fill-bar spread."""
    e, g, s = float(entry), float(target), float(spread)
    if not (np.isfinite(e) and np.isfinite(g) and np.isfinite(s)):
        return False
    return bool(g - e > s) if side > 0 else bool(e - g > s)


def magnet_target(
    variant: str, side: int, fill: float, stop: float, day: S.Day,
    j: int, prev_day: S.Day | None, spread: float,
) -> float | None:
    """Target level for one fill; None means skip this event (no magnet)."""
    if variant == "next_open_1to1":
        return S.trade_levels(side, fill, stop)
    if variant == "prev_high_low":
        raw = previous_extreme(day, prev_day, side)
    elif variant == "running_high_low":
        raw = running_extreme(day, j, side)
    else:
        raise ValueError(f"unknown variant: {variant}")
    if raw is None or not magnet_ok(side, fill, raw, spread):
        return None
    return float(raw)


def achieved_rr(trade: dict[str, Any]) -> float:
    """Realised target distance / risk; not forced to 1 by the strategy."""
    return float(trade["rr"])


def rr_median(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.median([achieved_rr(tr) for tr in trades]))


def rr_distribution(trades: list[dict[str, Any]]) -> dict[str, float]:
    if not trades:
        return {"p25": float("nan"), "p50": float("nan"), "p75": float("nan"),
                "below_1": 0, "at_1": 0, "above_1": 0}
    rr = np.asarray([achieved_rr(tr) for tr in trades], dtype=float)
    return {
        "p25": float(np.percentile(rr, 25)),
        "p50": float(np.percentile(rr, 50)),
        "p75": float(np.percentile(rr, 75)),
        "below_1": int((rr < 1.0 - 1e-9).sum()),
        "at_1": int((np.abs(rr - 1.0) <= 1e-9).sum()),
        "above_1": int((rr > 1.0 + 1e-9).sum()),
    }


# --------------------------------------------------------------------------
# inferential helpers (no new cost or fill maths)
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
    return float(np.mean([
        tr.get("exit") == "target" and int(tr.get("bars", -1)) == 0
        for tr in trades
    ]))


def gap_stop_share(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.mean([tr.get("exit") == "stop_gap" for tr in trades]))


def gate(
    n: int, ci_low: float, p: float, share: float, survives_2x: bool
) -> str:
    """Pre-registered, fail-closed gate; never relaxed to fit an outcome."""
    if int(n) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    if (np.isfinite(ci_low) and ci_low > 0 and np.isfinite(p) and p < ALPHA
            and np.isfinite(share) and share <= MAX_SAME_BAR_SHARE
            and bool(survives_2x)):
        return "PASS"
    return "FAIL"


def matched_placebo_p_magnet(
    holdout_trades: list[dict[str, Any]],
    days: list[S.Day],
    n_perm: int = N_PERM,
    seed: int = S.SEED,
) -> float:
    """One-sided matched placebo for a non-1:1 target.

    Each fill is replaced by a random in-session bar of the SAME session, with
    the same side, risk and achieved R:R; the bar's own spread is charged and
    ``S.simulate`` applies the same honest exits. Only timing/side information
    is removed. The 1:1 control uses ``entry_timing.matched_placebo_p`` so it
    reproduces W04 exactly.
    """
    if not holdout_trades:
        return float("nan")
    by_date = {day.date: day for day in days}
    allowed_by_date: dict[Any, np.ndarray] = {}
    spec: list[tuple[Any, float, float]] = []
    for tr in holdout_trades:
        day = by_date.get(tr["date"])
        risk, rr = float(tr["risk"]), achieved_rr(tr)
        if day is None or risk <= 0 or not np.isfinite(rr) or rr <= 0:
            return float("nan")
        if tr["date"] not in allowed_by_date:
            allowed_by_date[tr["date"]] = np.flatnonzero(
                (day.t >= S.RTH_OPEN) & (day.t < S.LAST_ENTRY)
            )
        if not len(allowed_by_date[tr["date"]]):
            return float("nan")
        spec.append((tr["date"], risk, rr))
    rng = np.random.default_rng(seed)
    observed = float(np.mean([float(tr["R"]) for tr in holdout_trades]))
    counts = 0
    for _ in range(int(n_perm)):
        sample = np.empty(len(spec), dtype=float)
        for k, (date, risk, rr) in enumerate(spec):
            day = by_date[date]
            j = int(rng.choice(allowed_by_date[date]))
            draw_side = int(rng.choice((-1, 1)))
            entry = float(day.o[j])
            stop = entry - draw_side * risk
            target = entry + draw_side * rr * risk
            tr = S.simulate(
                draw_side, entry, stop, target,
                day.o, day.h, day.l, day.c, day.t, j, float(day.spread[j]),
            )
            sample[k] = float(tr["R"])
        if float(sample.mean()) >= observed - 1e-12:
            counts += 1
    return (1.0 + counts) / (1.0 + int(n_perm))


# --------------------------------------------------------------------------
# data path — the W04 entry rule, only the target is swapped
# --------------------------------------------------------------------------

def collect_variant(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    fvg_by_day: dict[Any, list[dict[str, Any]]],
    variant: str,
) -> tuple[list[dict[str, Any]], int]:
    """One candidate per MSS; returns (fills, events skipped for no magnet)."""
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant: {variant}")
    trades: list[dict[str, Any]] = []
    skipped = 0
    for i, day in enumerate(days):
        zones = fvg_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
        prev_day = days[i - 1] if i > 0 else None
        busy_until = -1
        for event in events:
            mss_idx = int(event["idx"])
            if mss_idx <= busy_until or not S.entry_window_ok(mss_idx, mss_idx, day.t):
                continue
            side = int(event["dir"])
            zone = S.first_aligned_fvg(
                mss_idx, side, zones, spread=day.spread, atr=day.atr
            )
            if zone is None:
                continue
            if not S.entry_allowed(
                int(day.t[zone["idx"]]), float(day.c[zone["idx"]]),
                float(day.vwap[zone["idx"]]), side, True,
            ):
                continue
            stop = float(zone["bottom"] if side > 0 else zone["top"])
            j = int(zone["idx"]) + 1
            if j >= len(day.t) or not S.entry_window_ok(mss_idx, j, day.t):
                continue
            hit = E.next_open_fill(int(zone["idx"]), day.o)
            if hit is None:
                continue
            fill = float(hit["fill"])
            if (side > 0 and fill <= stop) or (side < 0 and fill >= stop):
                continue
            spread = float(day.spread[j])
            risk = abs(fill - stop)
            target = magnet_target(variant, side, fill, stop, day, j, prev_day, spread)
            if target is None:
                skipped += 1
                continue
            tr = S.simulate(
                side, fill, stop, target,
                day.o, day.h, day.l, day.c, day.t, j, spread,
            )
            trades.append({
                **tr,
                "date": day.date,
                "entry_t": int(day.t[j]),
                "entry_idx": j,
                "entry": fill,
                "stop": stop,
                "target": float(target),
                "rr": float(abs(target - fill) / risk),
                "side": side,
                "mss_htf_idx": event.get("htf_idx"),
                "fvg_idx": zone["idx"],
                "spread": spread,
                "fill_gap": bool(fill < E.near_edge(zone)) if side > 0 else bool(
                    fill > E.near_edge(zone)
                ),
                "same_bar_target": E.same_bar_target_reached(
                    side, day.h, day.l, target, j
                ),
            })
            busy_until = j + tr["bars"]
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    return trades, skipped


def _rounded(value: float, digits: int = 6) -> float:
    v = float(value)
    return float(round(v, digits)) if np.isfinite(v) else v


def _note(
    variant: str, dist: dict[str, float], skipped: int, n_perm: int, n_boot: int,
    touch_share: float, verdict: str,
) -> str:
    return (
        f"W17 {variant}: 3 variants tried, all PRE-REGISTERED (prev_high_low, "
        "running_high_low, next_open_1to1 control), each run once; no winner "
        "selected. Original v1 NQ CFD parquet, NY RTH, v1 split cut 2026-07-14 "
        "(train < / holdout >=). Entry frozen at mss5 + strict FVG + VWAP on + "
        "next-open fill + opposite-FVG-edge stop, HTF usable only at/after HTF "
        "close, no entry after 15:30 ET, one position per event. Targets: "
        "prev_high_low = previous COMPLETED session's RTH high (long)/low "
        "(short); running_high_low = running RTH high/low from bars strictly "
        "before the fill bar, skipped when already at/within spread of entry; "
        "next_open_1to1 = W04 mss5_next_open reproduced exactly. "
        "This is a DIFFERENT strategy from the frozen 1:1 rule: R = net points "
        "/ FVG-edge risk with the ACTUAL target distance, so achieved R:R is "
        f"not 1. Achieved R:R distribution (train+holdout): p25={dist['p25']}, "
        f"median={dist['p50']}, p75={dist['p75']}; below 1R={dist['below_1']}, "
        f"at 1R={dist['at_1']}, above 1R={dist['above_1']}. Skipped for no "
        f"magnet: {skipped}. Would-be same-bar target touches (NEVER taken): "
        f"{touch_share}. Bootstrap {n_boot} resamples and "
        f"{'W04 W01-style matched placebo' if variant == 'next_open_1to1' else 'matched same-session placebo (side/risk/R:R matched)'}"
        f" {n_perm} seeded draws, seed {S.SEED}. Verdict {verdict}. "
        f"Gate (verbatim from STATE.md): {GATE_TEXT} Gate (d) second "
        "instrument/context is NOT tested here (same parquet and cut as v1), so "
        "even a computational PASS is not a VALIDATED promotion. "
        f"Reproduce: .venv/bin/python -m {ARTIFACT[:-3].replace('/', '.')}"
    )


def result_for(
    variant: str,
    train_trades: list[dict[str, Any]],
    holdout_trades: list[dict[str, Any]],
    holdout_days: list[S.Day],
    control_mean_R: float,
    skipped_no_magnet: int = 0,
    n_perm: int = N_PERM,
    n_boot: int = N_BOOT,
    seed: int = S.SEED,
) -> dict[str, Any]:
    """Build one exact-schema W17 result record from already-simulated trades."""
    tr = np.asarray([t["R"] for t in train_trades], dtype=float)
    ho = np.asarray([t["R"] for t in holdout_trades], dtype=float)
    ci_low, _ = S.bootstrap_ci(ho, n_resamples=n_boot, seed=seed)
    p = (
        E.matched_placebo_p(holdout_trades, holdout_days, n_perm=n_perm, seed=seed)
        if variant == "next_open_1to1"
        else matched_placebo_p_magnet(holdout_trades, holdout_days, n_perm=n_perm, seed=seed)
    )
    sweep = cost_sweep(holdout_trades)
    all_trades = train_trades + holdout_trades
    dist = rr_distribution(all_trades)
    touch_share = (
        float(np.mean([bool(tr.get("same_bar_target")) for tr in all_trades]))
        if all_trades else float("nan")
    )
    mean_hold = float(ho.mean()) if len(ho) else float("nan")
    numbers = {
        "train_n": int(len(tr)),
        "train_mean_R": _rounded(tr.mean()) if len(tr) else float("nan"),
        "holdout_n": int(len(ho)),
        "holdout_mean_R": _rounded(mean_hold),
        "holdout_ci_low": _rounded(ci_low),
        "placebo_p": _rounded(p),
        "same_bar_target_share": _rounded(same_bar_target_share(all_trades)),
        "gap_stop_share": _rounded(gap_stop_share(all_trades)),
        "rr_median": _rounded(rr_median(all_trades)),
        "skipped_no_magnet": int(skipped_no_magnet),
        "cost_sweep": {k: _rounded(v) for k, v in sweep.items()},
        "delta_vs_control_R": (
            0.0 if variant == "next_open_1to1"
            else _rounded(mean_hold - float(control_mean_R))
        ),
    }
    verdict = gate(
        numbers["holdout_n"], ci_low, p,
        numbers["same_bar_target_share"], cost_survives(sweep),
    )
    return {
        "id": "W17",
        "topic": "nq_day_extremes",
        "variant": variant,
        "gate_result": verdict,
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": _note(variant, dist, int(skipped_no_magnet), n_perm, n_boot,
                      touch_share, verdict),
    }


def assert_control_matches_w04(result: dict[str, Any]) -> None:
    """The 1:1 control must reproduce W04 mss5_next_open exactly."""
    got = result["numbers"]
    for key in ("train_n", "holdout_n", "same_bar_target_share", "gap_stop_share"):
        if got[key] != W04_PIN[key]:
            raise AssertionError(f"control drift {key}: {got[key]} != {W04_PIN[key]}")
    for key in ("train_mean_R", "holdout_mean_R", "holdout_ci_low", "placebo_p"):
        if abs(float(got[key]) - float(W04_PIN[key])) > 1e-6:
            raise AssertionError(f"control drift {key}: {got[key]} != {W04_PIN[key]}")
    for k in COST_KEYS:
        if abs(float(got["cost_sweep"][k]) - float(W04_PIN["cost_sweep"][k])) > 1e-6:
            raise AssertionError(f"control drift sweep {k}")


def run_all(log=print) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run all three variants once on the original long-history v1 split."""
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != v2.CUT_DATE:
        raise AssertionError(f"split drift: derived {cut}, expected {v2.CUT_DATE}")
    htf = study._htf_mss(df)
    mss5 = htf[(CELL["swing_length"], 5)]
    zones = study._fvg_zones(df)[CELL["strict_fvg"]]
    holdout_days = [d for d in days if d.date >= cut]
    log(f"cell={S.cell_id(CELL)} cut={cut} sessions={len(days)}")

    fills: dict[str, list[dict[str, Any]]] = {}
    skips: dict[str, int] = {}
    for variant in VARIANTS:
        fills[variant], skips[variant] = collect_variant(days, mss5, zones, variant)

    control_mean = float(np.mean([
        tr["R"] for tr in fills["next_open_1to1"] if tr["date"] >= cut
    ]))
    results: list[dict[str, Any]] = []
    for variant in VARIANTS:
        all_tr = fills[variant]
        train = [t for t in all_tr if t["date"] < cut]
        hold = [t for t in all_tr if t["date"] >= cut]
        result = result_for(
            variant, train, hold, holdout_days, control_mean,
            skipped_no_magnet=skips[variant],
        )
        if variant == "next_open_1to1":
            assert_control_matches_w04(result)
        results.append(result)
        n = result["numbers"]
        log(
            f"{variant:18s} {result['gate_result']:12s} "
            f"train n={n['train_n']} mean={n['train_mean_R']:+.6f} | "
            f"hold n={n['holdout_n']} mean={n['holdout_mean_R']:+.6f} "
            f"ci_lo={n['holdout_ci_low']:+.6f} p={n['placebo_p']:.6f} "
            f"samebar={n['same_bar_target_share']:.4f} "
            f"gapstop={n['gap_stop_share']:.4f} rr_med={n['rr_median']:.4f} "
            f"skipped={n['skipped_no_magnet']} sweep={n['cost_sweep']}"
        )
    meta = {
        "bars": int(len(df)), "sessions": len(days), "cut_date": str(cut),
        "variants": len(results), "n_perm": N_PERM, "n_boot": N_BOOT,
        "seed": S.SEED, "control_mean_R": _rounded(control_mean),
    }
    return results, meta


def write_results(path: str, results: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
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
