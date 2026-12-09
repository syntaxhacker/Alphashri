#!/usr/bin/env python
"""W08 — STOP PLACEMENT as a structural variable of the frozen MSS -> FVG rule.

One pre-registered question, four placements, each run exactly once on the
ORIGINAL v1 parquet and the 2026-07-14 70/30 split. Everything except the stop
is frozen at ``sl5_htf15_strict_next_open_vwapon``: swing 5, 5m MSS bias usable
only at the HTF bar close, strict 1m FVG, VWAP on, market entry at the open of
the bar after the FVG, 1:1 R:R, no entry after 15:30 ET, one position per event,
stop before target, no profit exit on the entry-fill bar, gap-through stops at
the open, full fill-bar spread as round-turn cost.

    fvg_edge      stop at the opposite FVG edge (the W04 baseline, unchanged)
    mss_swing     stop at the MSS swing level (``level`` of the ICT event)
    mid_fvg       stop at the FVG midpoint (tighter; higher cost/risk)
    swing_buffer  stop at the MSS swing level +/- 0.1 x ATR14 (causal buffer)

The pre-declared risk bound (``spread < risk <= 3 x ATR14``) is applied to the
three non-baseline placements only; the baseline keeps W04's own ``valid_zone``
floor so it reproduces ``mss5_next_open`` exactly. ``skipped_risk`` counts the
events rejected by that bound. No threshold is tuned and no winner is selected
after seeing results: all four variants are always reported.

Gate (STATE.md, verbatim): n>=30 on the sealed holdout, bootstrap 95% CI lower
> 0, matched-placebo p<0.05, second-instrument replication, fill honesty and an
honest 0.5x/1x/2x cost sweep. This wave reuses the same parquet and cut as v1,
so gate (d) is NOT tested: a computational PASS here is never a VALIDATED
promotion.
"""
from __future__ import annotations

import json
import os
import sys
from typing import Any

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from .. import strategy as S  # noqa: E402
from .. import study, v2  # noqa: E402
from . import entry_timing as E  # noqa: E402
from . import fill_frequency as F  # noqa: E402

STOP_VARIANTS: tuple[str, ...] = (
    "fvg_edge", "mss_swing", "mid_fvg", "swing_buffer",
)
CELL: dict[str, Any] = {
    "swing_length": 5,
    "htf_min": 15,
    "strict_fvg": True,
    "fill_mode": "next_open",
    "vwap_filter": "on",
}
BUFFER_ATR_FRAC = 0.1
MAX_RISK_ATR = 3.0
SCHEMA_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
)
NUMBER_KEYS: tuple[str, ...] = (
    "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
    "holdout_ci_low", "placebo_p", "same_bar_target_share",
    "gap_stop_share", "skipped_risk", "cost_sweep",
    "delta_vs_baseline_R",
)
COST_KEYS: tuple[str, ...] = F.COST_KEYS
MIN_HOLDOUT_N = v2.MIN_HOLDOUT_N
ALPHA = v2.ALPHA
MAX_SAME_BAR_SHARE = 0.05
N_BOOT = 5_000
N_PERM = 10_000
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/stop_placement.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W08_stop_placement.json"


# --------------------------------------------------------------------------
# pure helpers — no data, no I/O, no holdout peeking
# --------------------------------------------------------------------------

def stop_for(
    variant: str, side: int, zone: dict[str, Any], level: float, atr_pts: float
) -> float:
    """Causal stop price for one placement rule.

    ``level`` is the broken swing price carried by the ICT MSS event; ``atr_pts``
    is the ATR14 of the completed FVG bar, so both are observable before the
    next-bar open used for entry.
    """
    top, bottom = float(zone["top"]), float(zone["bottom"])
    if variant == "fvg_edge":
        return bottom if side > 0 else top
    if variant == "mid_fvg":
        return (top + bottom) / 2.0
    if variant == "mss_swing":
        return float(level)
    if variant == "swing_buffer":
        buffer = BUFFER_ATR_FRAC * float(atr_pts)
        return float(level) - buffer if side > 0 else float(level) + buffer
    raise ValueError(f"unknown stop variant: {variant}")


def risk_skip_ok(spread_pts: float, risk: float, atr_pts: float) -> bool:
    """Pre-declared bound: strictly greater than spread, at most 3x ATR14."""
    s, r, a = float(spread_pts), float(risk), float(atr_pts)
    if not (np.isfinite(s) and np.isfinite(r) and np.isfinite(a)):
        return False
    return bool(r > s and r <= MAX_RISK_ATR * a)


def same_bar_target_share(trades: list[dict[str, Any]]) -> float:
    return F.same_bar_target_share(trades)


def gap_stop_share(trades: list[dict[str, Any]]) -> float:
    return F.gap_stop_share(trades)


def cost_sweep(trades: list[dict[str, Any]]) -> dict[str, float]:
    return F.cost_sweep(trades)


def cost_survives(sweep: dict[str, float]) -> bool:
    return F.cost_survives(sweep)


def gate(
    n: int, ci_low: float, p: float, share: float, survives_2x: bool
) -> str:
    """Pre-registered fail-closed gate for (a),(b),(c),(e),(f); (d) noted apart."""
    if int(n) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    if (np.isfinite(ci_low) and ci_low > 0 and np.isfinite(p) and p < ALPHA
            and np.isfinite(share) and share <= MAX_SAME_BAR_SHARE
            and bool(survives_2x)):
        return "PASS"
    return "FAIL"


def _rounded(value: float, digits: int = 6) -> float:
    v = float(value)
    return float(round(v, digits)) if np.isfinite(v) else v


def _note(
    variant: str, baseline: str, n_perm: int, n_boot: int, skipped: int
) -> str:
    return (
        f"W08 {variant}: one of 4 pre-registered STOP PLACEMENT variants of the "
        "frozen sl5_htf15_strict_next_open_vwapon rule (mss5 + next_open, strict "
        "1m FVG, VWAP on, 1:1 RR, no entry after 15:30 ET, one position per event, "
        "stop before target, no profit exit on the entry-fill bar, gap-through "
        "stops at the open, full fill-bar spread). Original v1 parquet and "
        "2026-07-14 split, no threshold tuned, all 4 variants reported. "
        f"fvg_edge is the unchanged W04 baseline ({baseline}); the other three "
        f"apply the pre-declared risk bound spread < risk <= {MAX_RISK_ATR:g}x "
        f"ATR14 (skipped_risk={skipped}) using the ATR14 of the completed FVG "
        f"bar; swing_buffer uses a {BUFFER_ATR_FRAC:g}x ATR14 causal buffer. "
        "Target is always 1:1 from the chosen stop (entry +/- risk). Bootstrap "
        f"{n_boot} resamples and matched same-session placebo {n_perm} seeded "
        f"draws, seed {S.SEED}. Gate: holdout n>={MIN_HOLDOUT_N}, boot95 CI "
        f"lower>0, p<{ALPHA}, same-bar target share<={MAX_SAME_BAR_SHARE}, "
        "2x-spread mean R>0. Gate (d) second instrument/context is NOT tested "
        "here (same parquet and cut as v1), so even a computational PASS is not "
        "a VALIDATED promotion. "
        f"Reproduce: .venv/bin/python -m {ARTIFACT[:-3].replace('/', '.')}"
    )


def result_for(
    variant: str,
    train_trades: list[dict[str, Any]],
    holdout_trades: list[dict[str, Any]],
    holdout_days: list[S.Day],
    baseline_hold_mean_R: float = 0.0,
    skipped_risk: int = 0,
    n_perm: int = N_PERM,
    n_boot: int = N_BOOT,
    seed: int = S.SEED,
) -> dict[str, Any]:
    """Build one exact-schema result record from already-simulated trades."""
    tr = np.asarray([t["R"] for t in train_trades], dtype=float)
    ho = np.asarray([t["R"] for t in holdout_trades], dtype=float)
    ci_low, _ = S.bootstrap_ci(ho, n_resamples=n_boot, seed=seed)
    p = E.matched_placebo_p(holdout_trades, holdout_days, n_perm=n_perm, seed=seed)
    sweep = cost_sweep(holdout_trades)
    hold_mean = float(ho.mean()) if len(ho) else float("nan")
    base = float(baseline_hold_mean_R)
    delta = hold_mean - base if np.isfinite(hold_mean) and np.isfinite(base) else float("nan")
    numbers = {
        "train_n": int(len(tr)),
        "train_mean_R": _rounded(tr.mean()) if len(tr) else float("nan"),
        "holdout_n": int(len(ho)),
        "holdout_mean_R": _rounded(hold_mean),
        "holdout_ci_low": _rounded(ci_low),
        "placebo_p": _rounded(p),
        "same_bar_target_share": _rounded(
            same_bar_target_share(train_trades + holdout_trades)
        ),
        "gap_stop_share": _rounded(
            gap_stop_share(train_trades + holdout_trades)
        ),
        "skipped_risk": int(skipped_risk),
        "cost_sweep": {k: _rounded(v) for k, v in sweep.items()},
        "delta_vs_baseline_R": _rounded(delta),
    }
    return {
        "id": "W08",
        "topic": "stop_placement",
        "variant": variant,
        "gate_result": gate(
            numbers["holdout_n"], ci_low, p,
            numbers["same_bar_target_share"], cost_survives(sweep),
        ),
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": _note(variant, "mss5_next_open", n_perm, n_boot, skipped_risk),
    }


# --------------------------------------------------------------------------
# data path — reuses v1 event/zone construction and strategy.simulate
# --------------------------------------------------------------------------

def collect_stop(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    fvg_by_day: dict[Any, list[dict[str, Any]]],
    variant: str,
) -> dict[str, Any]:
    """Simulate every usable MSS with one stop rule; return trades and skip count."""
    if variant not in STOP_VARIANTS:
        raise ValueError(f"unknown stop variant: {variant}")
    vwap_on = CELL["vwap_filter"] == "on"
    trades: list[dict[str, Any]] = []
    skipped_risk = 0
    for day in days:
        zones = fvg_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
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
                float(day.vwap[zone["idx"]]), side, vwap_on,
            ):
                continue
            j = int(zone["idx"]) + 1
            if j >= len(day.t) or not S.entry_window_ok(mss_idx, j, day.t):
                continue
            hit = E.next_open_fill(int(zone["idx"]), day.o)
            if hit is None:
                continue
            fill = float(hit["fill"])
            atr_pts = float(day.atr[zone["idx"]])
            stop = stop_for(variant, side, zone, float(event["level"]), atr_pts)
            if (side > 0 and fill <= stop) or (side < 0 and fill >= stop):
                continue
            spread = float(day.spread[j])
            risk = abs(fill - stop)
            if variant != "fvg_edge":
                if not risk_skip_ok(spread, risk, atr_pts):
                    skipped_risk += 1
                    continue
            target = S.trade_levels(side, fill, stop)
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
                "fvg_idx": zone["idx"],
                "spread": spread,
                "risk": risk,
                "stop": stop,
                "stop_variant": variant,
                "same_bar_target": E.same_bar_target_reached(
                    side, day.h, day.l, target, j
                ),
            })
            busy_until = j + tr["bars"]
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    return {"trades": trades, "skipped_risk": int(skipped_risk)}


def run_all(log=print) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run all four placements exactly once on the original v1 split."""
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != v2.CUT_DATE:
        raise AssertionError(f"split drift: derived {cut}, expected {v2.CUT_DATE}")
    htf = study._htf_mss(df)
    # mss5 = swing 5 on the 5m HTF (W02/W04's mss5), not the 15m baseline.
    mss5 = htf[(CELL["swing_length"], 5)]
    zones = study._fvg_zones(df)[CELL["strict_fvg"]]
    holdout_days = [d for d in days if d.date >= cut]
    log(f"cell={S.cell_id(CELL)} cut={cut} sessions={len(days)}")

    # Baseline must be bit-for-bit the W04 fill_frequency `mss5_next_open` rule.
    w04 = F.collect_combo(days, mss5, zones, cost_filter=False)
    collected: dict[str, dict[str, Any]] = {}
    results: list[dict[str, Any]] = []
    for variant in STOP_VARIANTS:
        collected[variant] = collect_stop(days, mss5, zones, variant)
        if variant == "fvg_edge":
            got = collected[variant]["trades"]
            if len(got) != len(w04) or not np.allclose(
                [t["R"] for t in got], [t["R"] for t in w04], atol=1e-12
            ):
                raise AssertionError("fvg_edge no longer reproduces W04 mss5_next_open")

    base_trades = collected["fvg_edge"]["trades"]
    base_train = [t["R"] for t in base_trades if t["date"] < cut]
    base_hold = [t["R"] for t in base_trades if t["date"] >= cut]
    # W04 mss5_next_open is the frozen baseline; pin its exact numbers so a
    # source/HTF mix-up cannot silently change what "fvg_edge" means.
    if (len(base_train), len(base_hold)) != (132, 69) or not np.allclose(
        float(np.mean(base_hold)), -0.296763, atol=1e-6
    ):
        raise AssertionError("fvg_edge does not reproduce W04 mss5_next_open")
    base_hold_mean = float(np.mean(base_hold)) if base_hold else float("nan")

    for variant in STOP_VARIANTS:
        trades = collected[variant]["trades"]
        train = [t for t in trades if t["date"] < cut]
        hold = [t for t in trades if t["date"] >= cut]
        result = result_for(
            variant, train, hold, holdout_days,
            baseline_hold_mean_R=base_hold_mean,
            skipped_risk=collected[variant]["skipped_risk"],
        )
        results.append(result)
        n = result["numbers"]
        log(
            f"{variant:12s} {result['gate_result']:12s} "
            f"train n={n['train_n']} mean={n['train_mean_R']:+.6f} | "
            f"hold n={n['holdout_n']} mean={n['holdout_mean_R']:+.6f} "
            f"ci_lo={n['holdout_ci_low']:+.6f} p={n['placebo_p']:.6f} "
            f"samebar={n['same_bar_target_share']:.4f} "
            f"gapstop={n['gap_stop_share']:.4f} skipped={n['skipped_risk']} "
            f"delta={n['delta_vs_baseline_R']:+.6f} sweep={n['cost_sweep']}"
        )
    meta = {
        "bars": int(len(df)),
        "sessions": len(days),
        "cut_date": str(cut),
        "variants": len(results),
        "n_perm": N_PERM,
        "n_boot": N_BOOT,
        "seed": S.SEED,
        "buffer_atr_frac": BUFFER_ATR_FRAC,
        "max_risk_atr": MAX_RISK_ATR,
    }
    return results, meta


def write_results(path: str, results: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(results, fh, indent=2)
        fh.write("\n")


def main() -> int:
    results, meta = run_all()
    path = os.path.join(ROOT, ITEM)
    write_results(path, results)
    print(json.dumps(meta, indent=2))
    print(f"wrote {ITEM} ({len(results)} variants)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
