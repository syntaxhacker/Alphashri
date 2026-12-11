#!/usr/bin/env python
"""W04 — combine the two structural Wave-1 findings into three fixed variants.

Wave 1 found that (W01) the ``edge`` resting-limit fill has an unverifiable
56.25% same-bar target share while ``next_open`` cuts it to 6.98%, and (W02)
only ``mss5`` (holdout n=65) and ``mss_and_bos`` (holdout n=35) clear the
n>=30 support bar — both negative with the ``edge`` fill. This wave tests the
three PRE-REGISTERED combinations of those findings, each run once:

    mss5_next_open          5m MSS bias + next-open market entry
    mss_and_bos_next_open   15m MSS + confirming BOS + next-open market entry
    mss5_next_open_cost     mss5_next_open + the v2 train-frozen cost/risk gate

Nothing else changes: strict 1m FVG, VWAP on, 1:1 R:R, no entry after 15:30 ET,
one position per bias event, stop before target, no profit exit on the fill bar,
gap-through stops at the open, original v1 parquet and 2026-07-14 split. HTF
events are mapped forward to the first 1m bar at/after the HTF bar *close*, so
no bias is visible before its candle completes. The cost filter is evaluated on
the fill bar (spread/risk), inside the entry rule — a rejected entry frees the
position for a later MSS rather than post-hoc subsetting a finished trade list.

All three variants are always reported; none is selected after seeing results.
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
from . import htf_bias  # noqa: E402

VARIANTS: tuple[str, ...] = (
    "mss5_next_open", "mss_and_bos_next_open", "mss5_next_open_cost",
)
CELL: dict[str, Any] = {
    "swing_length": 5,
    "htf_min": 15,
    "strict_fvg": True,
    "fill_mode": "next_open",
    "vwap_filter": "on",
}
# v2.json -> thresholds.cost_risk_max, frozen on train before any holdout row.
COST_RISK_MAX = 0.10009547066807306
SCHEMA_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
)
NUMBER_KEYS: tuple[str, ...] = (
    "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
    "holdout_ci_low", "placebo_p", "same_bar_target_share",
    "gap_stop_share", "cost_sweep",
)
COST_KEYS: tuple[str, ...] = ("0.5", "1.0", "2.0")
MIN_HOLDOUT_N = v2.MIN_HOLDOUT_N
ALPHA = v2.ALPHA
MAX_SAME_BAR_SHARE = 0.05
N_BOOT = 5000
N_PERM = 10_000
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/fill_frequency.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W04_fill_frequency.json"


# --------------------------------------------------------------------------
# pure helpers
# --------------------------------------------------------------------------

def cost_filter_ok(
    spread_pts: float, risk_points: float, threshold: float | None = COST_RISK_MAX
) -> bool:
    """Fill-bar spread/risk <= the frozen v2 threshold; fail-closed on bad risk."""
    if threshold is None:
        return True
    s, r, th = float(spread_pts), float(risk_points), float(threshold)
    if not (np.isfinite(s) and np.isfinite(r) and np.isfinite(th)) or r <= 0:
        return False
    return bool(s / r <= th)


def cost_sweep(trades: list[dict[str, Any]]) -> dict[str, float]:
    """Holdout mean R with spread charged at 0.5x / 1x / 2x of the fill bar."""
    if not trades:
        return {k: float("nan") for k in COST_KEYS}
    out: dict[str, float] = {}
    for key in COST_KEYS:
        mult = float(key)
        rs = [
            (float(tr["gross"]) - mult * float(tr["spread"])) / float(tr["risk"])
            for tr in trades
            if float(tr["risk"]) > 0
        ]
        out[key] = float(np.mean(rs)) if rs else float("nan")
    return out


def cost_survives(sweep: dict[str, float]) -> bool:
    """Gate (f): the 2x-spread leg must still be finite and positive."""
    v = float(sweep["2.0"])
    return bool(np.isfinite(v) and v > 0.0)


def same_bar_target_share(trades: list[dict[str, Any]]) -> float:
    """Share of fills whose 1:1 target was touched on the entry-fill bar."""
    if not trades:
        return float("nan")
    return float(np.mean([
        tr.get("exit") == "target" and int(tr.get("bars", -1)) == 0
        for tr in trades
    ]))


def gap_stop_share(trades: list[dict[str, Any]]) -> float:
    """Share of fills stopped out at the open of a gap-through bar."""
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


def _rounded(value: float, digits: int = 6) -> float:
    v = float(value)
    return float(round(v, digits)) if np.isfinite(v) else v


def _note(variant: str, n_perm: int, n_boot: int) -> str:
    return (
        f"W04 {variant}: one of 3 pre-registered combinations of the two Wave-1 "
        "structural findings (W01 next_open cuts same-bar target share from "
        "56.25% to 6.98%; W02 only mss5 n=65 and mss_and_bos n=35 clear n>=30, "
        "both negative with edge fill). Original v1 parquet and v1 70/30 split "
        "(cut 2026-07-14), strict 1m FVG, VWAP on, 1:1 RR, no entry after "
        "15:30 ET, one position per event, stop before target, no profit exit "
        "on the entry-fill bar, gap-through stops at the open. HTF events are "
        "used only at/after HTF bar close. Cost filter variant uses v2's "
        f"train-frozen spread/risk max {COST_RISK_MAX:.17g} at decision time on "
        f"the fill bar, not post-hoc. Bootstrap {n_boot} resamples and matched "
        f"placebo {n_perm} same-session seeded draws, seed {S.SEED}. "
        f"Gate: holdout n>={MIN_HOLDOUT_N}, boot95 CI lower>0, p<{ALPHA}, "
        f"same-bar target share<={MAX_SAME_BAR_SHARE}, 2x-spread mean R>0. "
        "All 3 variants are reported; no winner was cherry-picked. Gate (d) "
        "second instrument/context is NOT tested here — same parquet and cut "
        "as v1 — so even a computational PASS is not a VALIDATED promotion. "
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
) -> dict[str, Any]:
    """Build one exact-schema result record from already-simulated trades."""
    tr = np.asarray([t["R"] for t in train_trades], dtype=float)
    ho = np.asarray([t["R"] for t in holdout_trades], dtype=float)
    ci_low, _ = S.bootstrap_ci(ho, n_resamples=n_boot, seed=seed)
    p = E.matched_placebo_p(holdout_trades, holdout_days, n_perm=n_perm, seed=seed)
    sweep = cost_sweep(holdout_trades)
    numbers = {
        "train_n": int(len(tr)),
        "train_mean_R": _rounded(tr.mean()) if len(tr) else float("nan"),
        "holdout_n": int(len(ho)),
        "holdout_mean_R": _rounded(ho.mean()) if len(ho) else float("nan"),
        "holdout_ci_low": _rounded(ci_low),
        "placebo_p": _rounded(p),
        "same_bar_target_share": _rounded(
            same_bar_target_share(train_trades + holdout_trades)
        ),
        "gap_stop_share": _rounded(gap_stop_share(train_trades + holdout_trades)),
        "cost_sweep": {k: _rounded(v) for k, v in sweep.items()},
    }
    return {
        "id": "W04",
        "topic": "fill_frequency",
        "variant": variant,
        "gate_result": gate(
            numbers["holdout_n"], ci_low, p,
            numbers["same_bar_target_share"], cost_survives(sweep),
        ),
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": _note(variant, n_perm, n_boot),
    }


# --------------------------------------------------------------------------
# data path — reuses v1 primitives; no new signal detection or cost formula
# --------------------------------------------------------------------------

def collect_combo(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    fvg_by_day: dict[Any, list[dict[str, Any]]],
    cost_filter: bool = False,
) -> list[dict[str, Any]]:
    """v1 cell simulation with next-open fills and an optional fill-bar cost gate."""
    vwap_on = CELL["vwap_filter"] == "on"
    trades: list[dict[str, Any]] = []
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
            if cost_filter and not cost_filter_ok(spread, risk):
                continue
            target = S.trade_levels(side, fill, stop)
            tr = S.simulate(
                side, fill, stop, target,
                day.o, day.h, day.l, day.c, day.t, j, spread,
            )
            edge = E.near_edge(zone)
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
                "fill_gap": bool(fill < edge) if side > 0 else bool(fill > edge),
                "same_bar_target": E.same_bar_target_reached(
                    side, day.h, day.l, target, j
                ),
            })
            busy_until = j + tr["bars"]
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    return trades


def run_all(log=print) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run all three combinations exactly once on the original v1 split."""
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != v2.CUT_DATE:
        raise AssertionError(f"split drift: derived {cut}, expected {v2.CUT_DATE}")
    htf = study._htf_mss(df)
    mss5 = htf[(CELL["swing_length"], 5)]
    mss_and_bos = htf_bias.htf_events(
        df, CELL["htf_min"], include_bos=True
    )
    zones = study._fvg_zones(df)[CELL["strict_fvg"]]
    holdout_days = [d for d in days if d.date >= cut]
    log(f"cell={S.cell_id(CELL)} cut={cut} sessions={len(days)}")

    sources = {
        "mss5_next_open": (mss5, False),
        "mss_and_bos_next_open": (mss_and_bos, False),
        "mss5_next_open_cost": (mss5, True),
    }
    results: list[dict[str, Any]] = []
    for variant in VARIANTS:
        events, use_cost = sources[variant]
        trades = collect_combo(days, events, zones, cost_filter=use_cost)
        train = [t for t in trades if t["date"] < cut]
        hold = [t for t in trades if t["date"] >= cut]
        result = result_for(variant, train, hold, holdout_days)
        results.append(result)
        n = result["numbers"]
        log(
            f"{variant:24s} {result['gate_result']:12s} "
            f"train n={n['train_n']} mean={n['train_mean_R']:+.6f} | "
            f"hold n={n['holdout_n']} mean={n['holdout_mean_R']:+.6f} "
            f"ci_lo={n['holdout_ci_low']:+.6f} p={n['placebo_p']:.6f} "
            f"samebar={n['same_bar_target_share']:.4f} "
            f"gapstop={n['gap_stop_share']:.4f} sweep={n['cost_sweep']}"
        )
    meta = {
        "bars": int(len(df)),
        "sessions": len(days),
        "cut_date": str(cut),
        "variants": len(results),
        "cost_risk_max": COST_RISK_MAX,
        "n_perm": N_PERM,
        "n_boot": N_BOOT,
        "seed": S.SEED,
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
