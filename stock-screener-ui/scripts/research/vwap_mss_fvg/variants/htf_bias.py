#!/usr/bin/env python
"""W02 — HTF-bias alternatives for the frozen MSS -> FVG rule.

Same rule, four different sources of the higher-timeframe bias event:

    mss15       15m MSS only (the v1 baseline cell)
    mss5        5m MSS events
    mss30       30m MSS events
    mss_and_bos 15m MSS plus subsequent 15m BOS that confirm the MSS direction

Everything else is frozen at the v1 best-by-train cell
``sl5_htf15_strict_edge_vwapon``: swing 5, strict 1m FVG, edge fill, VWAP filter
on, 1:1 R:R, full fill-bar spread as round-turn cost, no entry after 15:30 ET.
No threshold is tuned. All four variants are always reported — never only a
winner — and the artifact reproduces every number deterministically.

Causality: an HTF event is mapped to the first 1m bar at/after the *close* of
its HTF bar (``strategy.htf_close_time`` via ``strategy.map_mss_to_1m``), so a
bias is never visible before its candle completes. BOS confirmation keeps only
a BOS whose direction matches the most recently preceding MSS; a BOS before
any MSS has no bias to confirm and is discarded.

Placebo: a one-sided permutation against the pooled holdout trades of all four
variants (matched on trade count, same RTH sessions and the same strict-FVG /
edge-fill / VWAP machinery). It is computed with the v1 seed, not fitted.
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

from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402

VARIANTS: tuple[str, ...] = ("mss15", "mss5", "mss30", "mss_and_bos")
CELL: dict[str, Any] = {
    "swing_length": 5,
    "htf_min": 15,
    "strict_fvg": True,
    "fill_mode": "edge",
    "vwap_filter": "on",
}
SCHEMA_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
)
NUMBER_KEYS: tuple[str, ...] = (
    "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
    "holdout_ci_low", "placebo_p", "same_bar_target_share",
)
MIN_HOLDOUT_N = 30
ALPHA = 0.05
N_PERM = 10_000
N_BOOT = 5_000
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/htf_bias.py"
JSON_OUT = os.path.join(
    ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "items", "W02_htf_bias.json"
)


# --------------------------------------------------------------------------
# pure helpers
# --------------------------------------------------------------------------

def confirm_bias_bos(
    mss_events: list[dict[str, Any]], bos_events: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """MSS events plus BOS events that confirm the most recent MSS direction."""
    merged = [("mss", e) for e in mss_events] + [("bos", e) for e in bos_events]
    merged.sort(key=lambda item: int(item[1]["idx"]))
    bias: int | None = None
    kept: list[dict[str, Any]] = []
    for kind, event in merged:
        if kind == "mss":
            bias = int(event["dir"])
            kept.append(event)
        elif bias is not None and int(event["dir"]) == bias:
            kept.append(event)
    return kept


def same_bar_target_share(trades: list[dict[str, Any]]) -> float:
    """Share of fills that hit the 1:1 target on the entry-fill bar itself."""
    if not trades:
        return float("nan")
    hits = sum(
        1 for t in trades
        if t.get("exit") == "target" and int(t.get("bars", -1)) == 0
    )
    return float(hits / len(trades))


def placebo_p(
    subset: Any,
    universe: Any,
    n_perm: int = N_PERM,
    seed: int = S.SEED,
) -> float:
    """One-sided p: random same-size draw from the pooled universe >= observed."""
    a = np.asarray(universe, dtype=float)
    b = np.asarray(subset, dtype=float)
    if len(b) == 0 or len(a) == 0 or len(b) > len(a):
        return float("nan")
    rng = np.random.default_rng(seed)
    observed = float(b.mean())
    counts = 0
    for _ in range(n_perm):
        draw = rng.choice(a, size=len(b), replace=False)
        if float(draw.mean()) >= observed - 1e-12:
            counts += 1
    return (1.0 + counts) / (1.0 + n_perm)


def gate_result(n: int, ci_low: float, p: float) -> str:
    """Pre-registered gate: n >= 30 AND CI lower > 0 AND placebo p < 0.05."""
    if int(n) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    if np.isfinite(ci_low) and ci_low > 0 and np.isfinite(p) and p < ALPHA:
        return "PASS"
    return "FAIL"


def _rounded(value: float, digits: int = 6) -> float:
    return round(float(value), digits)


def _note(variant: str, n_perm: int) -> str:
    return (
        f"W02 {variant}: one of four HTF-bias alternatives of the frozen "
        "sl5_htf15_strict_edge_vwapon rule, all four reported on the original v1 "
        "parquet and split. HTF events are usable only at the HTF bar close and "
        "mapped forward to 1m; strict 1m FVG, edge fill, VWAP on, 1:1 R:R, "
        "full fill-bar spread cost, no entry after 15:30 ET. "
        "same_bar_target_share is over train+holdout fills. "
        f"Placebo = one-sided permutation of random same-size draws from the "
        f"pooled holdout trades of all four variants (matched on trade count, "
        f"same RTH sessions/fill machinery), {n_perm} draws, seed {S.SEED}. "
        f"Reproduce: .venv/bin/python -m {ARTIFACT[:-3].replace('/', '.')}"
    )


def result_for(
    variant: str,
    train_trades: list[dict[str, Any]],
    holdout_trades: list[dict[str, Any]],
    pooled_universe_r: Any,
    n_perm: int = N_PERM,
    n_boot: int = N_BOOT,
    seed: int = S.SEED,
) -> dict[str, Any]:
    """Build one exact-schema result record from already-simulated trades."""
    tr = np.asarray([t["R"] for t in train_trades], dtype=float)
    ho = np.asarray([t["R"] for t in holdout_trades], dtype=float)
    ci_low, _ = S.bootstrap_ci(ho, n_resamples=n_boot, seed=seed)
    p = placebo_p(ho, pooled_universe_r, n_perm=n_perm, seed=seed)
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
    }
    return {
        "id": "W02",
        "topic": "htf_bias",
        "variant": variant,
        "gate_result": gate_result(numbers["holdout_n"], ci_low, p),
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": _note(variant, n_perm),
    }


# --------------------------------------------------------------------------
# data path (reuses study.py's own event/zone construction, no new detection)
# --------------------------------------------------------------------------

def _local_positions(df: pd.DataFrame) -> np.ndarray:
    positions = np.empty(len(df), dtype=int)
    for group_positions in df.groupby(df.index.date).indices.values():
        group_positions = np.asarray(group_positions, dtype=int)
        positions[group_positions] = np.arange(len(group_positions))
    return positions


def htf_events(
    df: pd.DataFrame, minutes: int, include_bos: bool = False
) -> dict[Any, list[dict[str, Any]]]:
    """Confirmed bias events from ``compute_ict`` on one HTF, mapped to 1m."""
    from scripts.research.ict_pine import compute_ict

    htf = S.resample_htf(df, minutes)
    ict = compute_ict(htf, swing_length=CELL["swing_length"], strict_fvg=False)
    mss = list(ict["structure"]["mss"])
    events = confirm_bias_bos(mss, ict["structure"]["bos"]) if include_bos else mss
    mapped = S.map_mss_to_1m(htf.index, events, df.index)
    local_pos = _local_positions(df)
    by_day: dict[Any, list[dict[str, Any]]] = {}
    for event in mapped:
        ts = df.index[event["idx"]]
        # An HTF event mapped past the calendar boundary belongs to no 1m session.
        if ts.date() != htf.index[event["htf_idx"]].date():
            continue
        by_day.setdefault(ts.date(), []).append(
            {**event, "idx": int(local_pos[event["idx"]])}
        )
    return by_day


def fvg_zones(df: pd.DataFrame) -> dict[Any, list[dict[str, Any]]]:
    """Strict 1m FVG zones from the ICT primitive (no copied detection)."""
    from scripts.research.ict_pine import imbalance

    out: dict[Any, list[dict[str, Any]]] = {}
    for date, group in df.groupby(df.index.date):
        frame = group[["o", "h", "l", "c"]].rename(
            columns={"o": "open", "h": "high", "l": "low", "c": "close"}
        )
        out[date] = imbalance.fvg(frame, strict=True)
    return out


def run_all(df: pd.DataFrame | None = None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run every variant and return (four results, reproducibility metadata)."""
    if df is None:
        df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]  # v1 split, unchanged
    zones = fvg_zones(df)

    source: dict[str, list[dict[str, Any]]] = {}
    for variant in VARIANTS:
        if variant == "mss_and_bos":
            events = htf_events(df, 15, include_bos=True)
        else:
            events = htf_events(df, int(variant[3:]))
        source[variant] = S.collect(days, events, zones, CELL)

    pooled_holdout_r = [
        t["R"] for variant in VARIANTS for t in source[variant] if t["date"] >= cut
    ]
    results = [
        result_for(
            variant,
            [t for t in source[variant] if t["date"] < cut],
            [t for t in source[variant] if t["date"] >= cut],
            pooled_holdout_r,
        )
        for variant in VARIANTS
    ]
    meta = {
        "bars": int(len(df)),
        "sessions": len(days),
        "first_session": str(dates[0]),
        "last_session": str(dates[-1]),
        "cut_date": str(cut),
        "pooled_holdout_n": len(pooled_holdout_r),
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
    write_results(JSON_OUT, results)
    print(json.dumps(meta, indent=2))
    for result in results:
        n = result["numbers"]
        print(
            f"{result['variant']:12s} {result['gate_result']:12s} "
            f"train n={n['train_n']} mean={n['train_mean_R']:+.6f} | "
            f"hold n={n['holdout_n']} mean={n['holdout_mean_R']:+.6f} "
            f"ci_low={n['holdout_ci_low']:+.6f} p={n['placebo_p']:.6f} "
            f"same_bar_target={n['same_bar_target_share']:.4f}"
        )
    print(f"wrote {JSON_OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
