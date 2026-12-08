#!/usr/bin/env python
"""W15 — the fill-honest ``mss5 + next_open`` rule on Yahoo ``MNQ=F`` in NY RTH.

The user question is whether the micro contract (MNQ=F), traded on the New York
regular session, gives independent evidence for the frozen strategy. This wave
runs three PRE-REGISTERED checks, each exactly once, with no tuning:

    mnq_mss5_next_open   W04's fill-honest baseline, unchanged, on MNQ=F 1m RTH
    mnq_frozen_v2        the same fills with the train-frozen v2 filter from
                         ``reports/VWAP_MSS_FVG/v2.json`` applied verbatim
    independence_check   align MNQ=F and NQ=F on common timestamps over the
                         overlapping window; Pearson correlation of 1m returns
                         and the exact-identical-close fraction. Corr > 0.99
                         AND identical fraction > 0.5 => NOT independent
                         evidence (same index feed), whatever the variants show.

The shared Yahoo chunk loader in ``oos_yf.py`` is imported and reused; it is
never edited or duplicated. Its 7-calendar-day windows (vendor ceiling 8 days)
are used unchanged, so the older windows fail under Yahoo's 30-day 1m limit and
are recorded rather than silently treated as empty successes. The bar contract
is ``o,h,l,c,vol,ticks,spread_pts`` with a UTC index; session/VWAP/entry logic
converts to America/New_York and keeps only 09:30–15:59 ET (no entry at/after
15:30 ET).

COST SOURCE ASSUMPTION (explicit, pre-declared): Yahoo has no bid/ask.
``spread_pts`` is the FROZEN median of Dukascopy RTH train spreads
(1.1223217391305957 pts, cut 2026-07-14), the same assumption as ``oos_yf.py``;
it is assumed, not observed on MNQ=F. ``ticks`` is 1 per bar and unused.

Hard gate from STATE.md (verbatim) is applied fail-closed: n<30 is
INSUFFICIENT; otherwise PASS needs bootstrap CI lower > 0, matched-placebo
p < 0.05, fill honesty, a positive 0.5x/1x/2x spread sweep AND independence.

Reproduce: .venv/bin/python -m scripts.research.vwap_mss_fvg.variants.mnq_ny_session
"""
from __future__ import annotations

import fcntl
import json
import os
import sys
from typing import Any, Callable

import numpy as np
import pandas as pd

from scripts.research.vwap_mss_fvg import oos_yf, study, v2  # noqa: E402
from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import entry_timing, fill_frequency  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

SYMBOL_MNQ = "MNQ=F"
SYMBOL_NQ = "NQ=F"
SYMBOLS: tuple[str, ...] = (SYMBOL_MNQ, SYMBOL_NQ)
TARGET_START = oos_yf.TARGET_START       # 2026-10-23
TARGET_END = oos_yf.TARGET_END           # 2026-11-27
END_EXCLUSIVE = oos_yf.END_EXCLUSIVE     # 2026-11-28 (yfinance end is exclusive)
CHUNK_DAYS = oos_yf.CHUNK_DAYS           # 7; vendor serves at most 8 days/request

SWING = 5
HTF_MIN = 5
TIMING = "B"                              # W01 next_open
STRICT_FVG = True
VWAP_ON = True
FROZEN_SPREAD = 1.1223217391305957       # oos_yf Dukascopy train RTH median

MIN_N = 30                                # v2.MIN_HOLDOUT_N, pre-registered
ALPHA = 0.05
N_BOOT = 5000
N_PERM = 10000
SPREAD_MULTIPLIERS = (0.5, 1.0, 2.0)
SEED = S.SEED
CORR_MIN = 0.99
IDENTICAL_MIN = 0.5  # descriptive diagnostic only — no longer a verdict veto
INDEPENDENCE_BASIS = (
    "corr>0.99 same underlying index; identical-close fraction is descriptive only"
)
VARIANTS: tuple[str, ...] = (
    "mnq_mss5_next_open", "mnq_frozen_v2", "independence_check"
)
RECORD_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
)
NUMBER_KEYS: tuple[str, ...] = (
    "sessions", "n", "wr", "mean_R", "ci_low", "placebo_p",
    "same_bar_target_share", "cost_sweep", "nq_corr",
    "identical_close_frac", "independent",
)
COST_KEYS: tuple[str, ...] = ("0.5", "1.0", "2.0")
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/mnq_ny_session.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W15_mnq_ny_session.json"
LEDGER = "reports/VWAP_MSS_FVG/LOOP/LEDGER.md"

GATE_TEXT = (
    '> a variant is "validated" only if (a) ≥30 filtered trades on a TRUE '
    "holdout never used for derivation, (b) bootstrap 95% CI lower bound > 0 R, "
    "(c) matched-placebo permutation p < 0.05, (d) survives a second "
    "instrument/context, (e) fill honesty: no profit exit on entry-fill bar, "
    "gap-through stops fill at open, same-bar target share disclosed, (f) honest "
    "cost sweep at 0.5×/1×/2× spread. Variants failing any are recorded as "
    "negative/insufficient — never promoted."
)
COST_NOTE = (
    "Cost is ASSUMED, not observed: Yahoo MNQ=F publishes no bid/ask, so "
    "spread_pts is the FROZEN median of Dukascopy RTH train spreads "
    f"({FROZEN_SPREAD!r}, cut {v2.CUT_DATE}), the same assumption as oos_yf.py. "
    "ticks=1 per bar (unused). Yahoo futures (MNQ=F, NQ=F) versus the Dukascopy "
    "NQ CFD used for derivation is a WEAKER evidence source: different feed, "
    "different cost source."
)
INSTRUMENT_NOTE = (
    "MNQ=F is the MICRO Nasdaq-100 futures contract; NQ=F is the same index at "
    "10x the contract size, and both quote the same underlying index near 26,000. "
    "The independence_check compares their aligned 1m closes; a 1m-return "
    "correlation > 0.99 alone marks MNQ as NOT independent evidence of a second "
    "market, regardless of any variant's mean R. The identical-close fraction is "
    "a descriptive diagnostic, NOT a veto: Yahoo's two contracts have slightly "
    "different last prices/timestamps, so identical closes are uncommon even "
    "when both track the very same index tick-for-tick in returns."
)
SESSION_NOTE = (
    "New York session: UTC contract frame converted to America/New_York, "
    "RTH 09:30–15:59 ET only, no entry at/after 15:30 ET. HTF 5m MSS events are "
    "usable only at/after the HTF bar close mapped forward to 1m; strict 1m FVG "
    "and NY VWAP filter are unchanged. Fill honesty: stop before target, no "
    "profit exit on the entry-fill bar, gap-through stops fill at the open, "
    "same-bar target share disclosed, one position per event."
)


# --------------------------------------------------------------------------
# pure helpers
# --------------------------------------------------------------------------

def _num(value: Any, digits: int = 6) -> float | None:
    if value is None:
        return None
    v = float(value)
    return round(v, digits) if np.isfinite(v) else None


def _finite(value: Any) -> bool:
    if value is None:
        return False
    return bool(np.isfinite(float(value)))


def chunk_windows() -> list[tuple[str, str]]:
    """The shared oos_yf 8-day-chunk window contract (no second implementation)."""
    return oos_yf.chunk_windows(TARGET_START, END_EXCLUSIVE, CHUNK_DAYS)


def fetch_symbol(
    symbol: str,
    spread_pts: float = 0.0,
    downloader: Callable[[str, str, str], pd.DataFrame] | None = None,
) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
    """One orchestrated fetch per symbol through the imported Yahoo loader.

    ``oos_yf.frame_from_yahoo`` reads the module-level ticker to flatten the
    yfinance MultiIndex, so the symbol is scoped for the call and restored in
    ``finally``. Failed/empty chunks are recorded by the loader; none is turned
    into a silent empty success.
    """
    fetch = (
        (lambda start, end: downloader(symbol, start, end)) if downloader
        else (lambda start, end: oos_yf.yf.download(
            symbol, start=start, end=end, interval="1m",
            auto_adjust=False, progress=False,
        ))
    )
    previous = oos_yf.SYMBOL
    try:
        oos_yf.SYMBOL = symbol
        return oos_yf.fetch_all_chunks(downloader=fetch, spread_pts=spread_pts)
    finally:
        oos_yf.SYMBOL = previous


def prepare_rth(frame_utc: pd.DataFrame) -> pd.DataFrame:
    """Convert the UTC contract frame to ET and keep only 09:30–15:59 ET bars."""
    out = frame_utc.copy()
    out.index = pd.to_datetime(out.index, utc=True).tz_convert(S.TZ)
    out = out.sort_index()
    hm = out.index.hour * 60 + out.index.minute
    return out.loc[(hm >= S.RTH_OPEN) & (hm < S.RTH_CLOSE)].copy()


def events_and_zones(
    frame_et: pd.DataFrame,
) -> tuple[dict[Any, list[dict[str, Any]]], dict[Any, list[dict[str, Any]]]]:
    """5m MSS at HTF close + strict 1m FVG, both from the study primitives."""
    htf = study._htf_mss(frame_et)
    return htf[(SWING, HTF_MIN)], study._fvg_zones(frame_et)[STRICT_FVG]


def collect_baseline(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    zones_by_day: dict[Any, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    """The W04 ``mss5_next_open`` baseline, unchanged (no cost filter)."""
    return fill_frequency.collect_combo(days, mss_by_day, zones_by_day,
                                        cost_filter=False)


def filter_v2(
    trades: list[dict[str, Any]],
    days: list[S.Day],
    thresholds: dict[str, Any],
) -> list[dict[str, Any]]:
    """Apply the train-frozen v2 filter verbatim, after causal enrichment."""
    if not trades:
        return []
    enriched = v2.enrich_trades(trades, {day.date: day for day in days})
    day_keys = {str(day.date): day.date for day in days}
    out: list[dict[str, Any]] = []
    for row in enriched:
        if not v2.passes_filter(row, thresholds):
            continue
        normalized = dict(row)
        # v2.enrich_trades stringifies the date; matched_placebo_p keys by day.
        normalized["date"] = day_keys.get(str(row["date"]), row["date"])
        out.append(normalized)
    return out


def fill_honesty_checks() -> dict[str, bool]:
    """Prove the inherited fill contract on deterministic synthetic bars."""
    t = np.array([570])
    o, h, l, c = (np.array([100.0]), np.array([110.0]),
                  np.array([99.5]), np.array([105.0]))
    entry_bar = S.simulate(1, 100.0, 99.0, 101.0, o, h, l, c, t, 0, 0.25)
    o2 = np.array([100.0, 98.0])
    h2 = np.array([100.4, 98.2])
    l2 = np.array([99.6, 97.8])
    c2 = np.array([100.1, 98.0])
    gap_bar = S.simulate(
        1, 100.0, 99.0, 101.0, o2, h2, l2, c2, np.array([570, 571]), 1, 0.25
    )
    return {
        "no_entry_bar_profit_exit": bool(entry_bar["exit"] != "target"),
        "gap_stop_fills_at_open": bool(
            gap_bar["exit"] == "stop_gap" and gap_bar["exit_px"] == 98.0
        ),
        "same_bar_target_disclosed": bool(
            entry_timing.same_bar_target_reached(1, h, l, 101.0, 0)
        ),
    }


def trade_metrics(
    trades: list[dict[str, Any]], days: list[S.Day]
) -> dict[str, Any]:
    """Seeded bootstrap, matched placebo and the pre-declared cost sweep."""
    rs = [float(tr["R"]) for tr in trades]
    ci_low, ci_high = S.bootstrap_ci(rs, n_resamples=N_BOOT, seed=SEED)
    return {
        "n": len(rs),
        "wr": _num(100.0 * float(np.mean(np.asarray(rs) > 0))) if rs else None,
        "mean_R": _num(np.mean(rs)) if rs else None,
        "ci_low": _num(ci_low),
        "ci_high": _num(ci_high),
        "placebo_p": _num(
            entry_timing.matched_placebo_p(trades, days, n_perm=N_PERM, seed=SEED)
        ),
        "same_bar_target_share": _num(fill_frequency.same_bar_target_share(trades)),
        "gap_stop_share": _num(fill_frequency.gap_stop_share(trades)),
        "cost_sweep": {
            key: _num(value)
            for key, value in fill_frequency.cost_sweep(trades).items()
        },
        "fill_honest": all(fill_honesty_checks().values()),
    }


def independence(
    mnq_utc: pd.DataFrame, nq_utc: pd.DataFrame
) -> dict[str, Any]:
    """Corr of 1m returns and exact-identical-close share on common RTH bars."""
    def closes(frame: pd.DataFrame, name: str) -> pd.Series:
        if frame is None or frame.empty:
            return pd.Series(dtype=float, name=name)
        series = frame["c"].rename(name)
        series.index = pd.to_datetime(series.index, utc=True)
        return series[~series.index.duplicated(keep="first")].sort_index()

    aligned = pd.concat(
        [closes(mnq_utc, "mnq"), closes(nq_utc, "nq")], axis=1, join="inner"
    ).sort_index()
    if not aligned.empty:
        et = pd.DatetimeIndex(aligned.index).tz_convert(S.TZ)
        hm = et.hour * 60 + et.minute
        aligned = aligned.loc[(hm >= S.RTH_OPEN) & (hm < S.RTH_CLOSE)]

    common = int(len(aligned))
    base: dict[str, Any] = {"common_bars": common}
    if common < 2:
        return {
            **base, "nq_corr": None, "identical_close_frac": None,
            "independent": None, "gate_result": "INSUFFICIENT",
            "note": (
                f"Only {common} common RTH timestamps; correlation and "
                "identical-close share are undefined. No independence claim."
            ),
        }

    mnq_c, nq_c = aligned["mnq"].to_numpy(float), aligned["nq"].to_numpy(float)
    identical = float(np.mean(mnq_c == nq_c))
    r_mnq = aligned["mnq"].pct_change()
    r_nq = aligned["nq"].pct_change()
    ok = np.isfinite(r_mnq.to_numpy(float)) & np.isfinite(r_nq.to_numpy(float))
    corr = (
        float(np.corrcoef(r_mnq[ok], r_nq[ok])[0, 1]) if int(ok.sum()) >= 2
        else float("nan")
    )
    corr_value = _num(corr)
    identical_value = _num(identical)
    if corr_value is None:
        return {
            **base, "nq_corr": None, "identical_close_frac": identical_value,
            "independent": None, "gate_result": "INSUFFICIENT",
            "note": "Return correlation undefined; no independence claim.",
        }

    # Correlation alone decides independence: both contracts quote the same
    # Nasdaq-100 index, so corr > 0.99 is conclusive. Exact-identical closes are
    # rare on Yahoo because the two contracts' last prints/timestamps differ;
    # treating that fraction as a veto wrongly called the same index "independent".
    independent = not (corr_value > CORR_MIN)
    verdict = "PASS"  # the check itself completed; `independent` carries the verdict
    note = (
        f"Aligned {common} common NY-RTH timestamps for MNQ=F and NQ=F. "
        f"Pearson corr of 1m returns = {corr_value}; exact-identical-close "
        f"fraction = {identical_value} (descriptive diagnostic only). "
        f"Independence rule (corrected): corr > {CORR_MIN} ALONE => NOT "
        f"independent evidence (same underlying index). Basis: "
        f"{INDEPENDENCE_BASIS}. Verdict: "
        + ("independent by the correlation rule" if independent
           else "NOT independent — same underlying Nasdaq-100 index; no variant "
                "may be promoted as second-instrument evidence, gate (d) not "
                "satisfied in substance")
        + "."
    )
    return {
        **base, "nq_corr": corr_value, "identical_close_frac": identical_value,
        "independent": bool(independent), "gate_result": verdict,
        "independence_basis": INDEPENDENCE_BASIS, "note": note,
    }


def gate_result(metrics: dict[str, Any], independent: bool | None) -> str:
    """STATE.md hard gate, fail-closed; n<30 dominates as in v2.verdict."""
    if int(metrics.get("n") or 0) < MIN_N:
        return "INSUFFICIENT"
    if independent is False:
        return "FAIL"  # gate (d): MNQ is not independent evidence
    ok = (
        _finite(metrics.get("ci_low")) and float(metrics["ci_low"]) > 0
        and _finite(metrics.get("placebo_p")) and float(metrics["placebo_p"]) < ALPHA
        and _finite(metrics.get("same_bar_target_share"))  # disclosed, not capped
        and bool(metrics.get("fill_honest"))
        and all(
            _finite(value) and float(value) > 0
            for value in (metrics.get("cost_sweep") or {}).values()
        )
    )
    return "PASS" if ok else "FAIL"


def build_record(variant: str, metrics: dict[str, Any]) -> dict[str, Any]:
    """Emit the exact W15 JSON schema; every caveat lives in the note."""
    sweep = metrics.get("cost_sweep")
    numbers = {
        "sessions": int(metrics["sessions"]) if metrics.get("sessions") is not None else None,
        "n": int(metrics["n"]) if metrics.get("n") is not None else None,
        "wr": _num(metrics.get("wr")),
        "mean_R": _num(metrics.get("mean_R")),
        "ci_low": _num(metrics.get("ci_low")),
        "placebo_p": _num(metrics.get("placebo_p")),
        "same_bar_target_share": _num(metrics.get("same_bar_target_share")),
        "cost_sweep": (
            {key: _num(sweep.get(key)) for key in COST_KEYS} if sweep else None
        ),
        "nq_corr": _num(metrics.get("nq_corr")),
        "identical_close_frac": _num(metrics.get("identical_close_frac")),
        "independent": metrics.get("independent"),
    }
    if variant == "independence_check":
        numbers["independence_basis"] = metrics.get(
            "independence_basis", INDEPENDENCE_BASIS
        )
    note = (
        f"W15 {variant}: {metrics.get('note', '')} {COST_NOTE} {INSTRUMENT_NOTE} "
        f"{SESSION_NOTE} "
        f"Bootstrap {N_BOOT} resamples and matched placebo {N_PERM} seeded "
        f"permutations (seed {SEED}); cost sweep keys are 0.5, 1.0, 2.0. "
        f"Gate from STATE.md verbatim: {GATE_TEXT} "
        f"Fail-closed verdict: n<{MIN_N} => INSUFFICIENT; otherwise PASS needs "
        f"CI lower > 0, p < {ALPHA}, fill honesty, a positive 0.5x/1x/2x sweep "
        f"and independence. No promotion of an unvalidated variant. "
        f"Reproduce: .venv/bin/python -m "
        f"{ARTIFACT[:-3].replace('/', '.')}"
    )
    return {
        "id": "W15",
        "topic": "mnq_ny_session",
        "variant": variant,
        "gate_result": metrics["gate_result"],
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": note,
    }


# --------------------------------------------------------------------------
# orchestration / outputs
# --------------------------------------------------------------------------

def run_all(
    downloader: Callable[[str, str, str], pd.DataFrame] | None = None,
    parquet: pd.DataFrame | None = None,
    spread_pts: float | None = None,
    log: Callable[[str], None] = print,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run all three pre-registered checks exactly once and return records."""
    pq = oos_yf.load_parquet() if parquet is None else parquet
    spread = FROZEN_SPREAD if spread_pts is None else float(spread_pts)
    thresholds = oos_yf.load_frozen_thresholds()

    frames: dict[str, pd.DataFrame] = {}
    manifests: dict[str, list[dict[str, Any]]] = {}
    for symbol in SYMBOLS:
        frame_utc, manifest = fetch_symbol(
            symbol, spread_pts=spread, downloader=downloader
        )
        if not frame_utc.empty:
            oos_yf.assert_no_overlap(frame_utc, pq)
        frames[symbol] = frame_utc
        manifests[symbol] = manifest
        statuses = [row["status"] for row in manifest]
        log(f"{symbol}: {len(frame_utc)} bars, chunks "
            f"{statuses.count('ok')} ok / {statuses.count('empty')} empty / "
            f"{statuses.count('error')} error")

    indep = independence(frames[SYMBOL_MNQ], frames[SYMBOL_NQ])
    frame_et = prepare_rth(frames[SYMBOL_MNQ])
    days = S.build_days(frame_et)
    mss, zones = events_and_zones(frame_et)
    sessions = sorted({str(day.date) for day in days})

    baseline = collect_baseline(days, mss, zones)
    filtered = filter_v2(baseline, days, thresholds)
    common = {
        "sessions": len(sessions),
        "sessions_list": sessions,
        "chunk_statuses": [
            row["status"] for row in manifests[SYMBOL_MNQ]
        ],
        "spread_assumed": spread,
    }
    base_metrics = {**common, **trade_metrics(baseline, days)}
    v2_metrics = {**common, **trade_metrics(filtered, days)}
    variant_metrics = {
        "mnq_mss5_next_open": base_metrics,
        "mnq_frozen_v2": v2_metrics,
    }
    records: list[dict[str, Any]] = []
    for variant in VARIANTS[:2]:
        metrics = variant_metrics[variant]
        metrics["gate_result"] = gate_result(metrics, indep["independent"])
        metrics["note"] = (
            f"MNQ=F NY RTH. fill-honest baseline mss5 + next_open (swing {SWING}, "
            f"{HTF_MIN}m MSS at HTF close, strict 1m FVG, VWAP on, 1:1 RR, "
            f"no entry after 15:30 ET). "
            + ("v2 train-frozen filter applied verbatim from v2.json. "
               if variant == "mnq_frozen_v2" else "No v2 filter applied. ")
            + f"{len(sessions)} sessions; unfiltered baseline n={len(baseline)}; "
            f"n after v2 filter={len(filtered)}. "
            f"Same-bar target share {metrics['same_bar_target_share']} disclosed; "
            f"gap-stop share {metrics['gap_stop_share']}. "
            f"Independence: corr={indep['nq_corr']}, identical-close="
            f"{indep['identical_close_frac']}, independent={indep['independent']}."
        )
        records.append(build_record(variant, metrics))

    indep_metrics = {
        "sessions": len(sessions),
        "nq_corr": indep["nq_corr"],
        "identical_close_frac": indep["identical_close_frac"],
        "independent": indep["independent"],
        "independence_basis": indep.get("independence_basis", INDEPENDENCE_BASIS),
        "gate_result": indep["gate_result"],
        "note": indep["note"],
    }
    records.append(build_record("independence_check", indep_metrics))

    meta = {
        "spread_pts": spread,
        "symbols": list(SYMBOLS),
        "fetches_per_symbol": 1,
        "chunk_windows": chunk_windows(),
        "chunk_statuses_mnq": common["chunk_statuses"],
        "sessions": sessions,
        "bars_mnq": int(len(frames[SYMBOL_MNQ])),
        "bars_nq": int(len(frames[SYMBOL_NQ])),
        "unfiltered_baseline_n": len(baseline),
        "v2_filtered_n": len(filtered),
        "independence": indep,
        "n_boot": N_BOOT,
        "n_perm": N_PERM,
        "seed": SEED,
    }
    return records, meta


def write_results(path: str, records: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(records, fh, indent=2)
        fh.write("\n")


def build_ledger_row(records: list[dict[str, Any]], meta: dict[str, Any]) -> str:
    """One canonical 7-column LEDGER row summarising all three checks."""
    by_variant = {row["variant"]: row for row in records}
    base = by_variant["mnq_mss5_next_open"]["numbers"]
    f2 = by_variant["mnq_frozen_v2"]["numbers"]
    ind = by_variant["independence_check"]["numbers"]
    strategy_gates = [
        by_variant[name]["gate_result"]
        for name in VARIANTS[:2]
    ]
    # The independence check is a prerequisite, not a strategy validation:
    # its PASS must never upgrade an INSUFFICIENT/FAIL strategy verdict.
    verdict = (
        "FAIL" if "FAIL" in strategy_gates
        else "INSUFFICIENT" if "INSUFFICIENT" in strategy_gates
        else "PASS"
    )
    numbers = (
        f"sessions={base['sessions']} baseline n/Wr/R/CI/p="
        f"{base['n']}/{base['wr']}/{base['mean_R']}/{base['ci_low']}/{base['placebo_p']} "
        f"v2 n/R={f2['n']}/{f2['mean_R']} "
        f"samebar={base['same_bar_target_share']} "
        f"sweep={base['cost_sweep']} "
        f"nq_corr={ind['nq_corr']} identical={ind['identical_close_frac']} "
        f"independent={ind['independent']} spread={meta['spread_pts']!r}"
    )
    artifact = (
        f"{ITEM}, {ARTIFACT}, "
        "tests/test_vwap_mss_fvg_mnq_ny_session.py"
    )
    next_step = (
        "no promotion; MNQ not independent of NQ (corr "
        f"{ind['nq_corr']}); gate (d) not satisfied in substance — acquire a "
        "genuinely different instrument with >=30 sealed trades and an observed "
        "spread for gate (a)+(d); do not re-tune mss5/next_open on this sample."
    )
    return (
        f"| W15 | MNQ=F micro NY-RTH check of mss5+next_open and frozen v2, "
        f"plus MNQ-vs-NQ independence | "
        f"mnq_mss5_next_open / mnq_frozen_v2 / independence_check | "
        f"{verdict} | {numbers} | {artifact} | {next_step} |\n"
    )


def append_ledger_row(path: str, row: str) -> bool:
    """Append one row under an exclusive flock and fsync; idempotent on W15."""
    with open(path, "a+") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            fh.seek(0)
            existing = fh.read()
            if "| W15 |" in existing:
                return False
            fh.seek(0, os.SEEK_END)
            if existing and not existing.endswith("\n"):
                fh.write("\n")
            fh.write(row.rstrip("\n") + "\n")
            fh.flush()
            os.fsync(fh.fileno())
            return True
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def replace_w15_row(
    path: str, replacements: tuple[tuple[str, str], ...]
) -> bool:
    """Correct the EXISTING single W15 row in place under flock + fsync.

    No line is added or removed, so this never creates a second W15 row. Each
    replacement is a no-op once applied, making repeated calls idempotent.
    """
    with open(path, "r+") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            fh.seek(0)
            text = fh.read()
            lines = text.splitlines(keepends=True)
            targets = [i for i, line in enumerate(lines)
                       if line.startswith("| W15 |")]
            if len(targets) != 1:
                raise ValueError(f"expected exactly one W15 row, found {len(targets)}")
            i = targets[0]
            original = lines[i]
            updated = original
            for old, new in replacements:
                updated = updated.replace(old, new)
            if updated == original:
                return False
            lines[i] = updated
            fh.seek(0)
            fh.write("".join(lines))
            fh.truncate()
            fh.flush()
            os.fsync(fh.fileno())
            return True
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def main(outdir: str | None = None, ledger_path: str | None = None) -> int:
    records, meta = run_all()
    out = outdir or os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "items")
    path = os.path.join(out, os.path.basename(ITEM))
    write_results(path, records)

    ledger = ledger_path or os.path.join(ROOT, LEDGER)
    appended = append_ledger_row(ledger, build_ledger_row(records, meta))

    print(json.dumps({
        "spread_pts": meta["spread_pts"],
        "sessions": len(meta["sessions"]),
        "bars_mnq": meta["bars_mnq"],
        "bars_nq": meta["bars_nq"],
        "unfiltered_baseline_n": meta["unfiltered_baseline_n"],
        "v2_filtered_n": meta["v2_filtered_n"],
        "independence": {
            key: meta["independence"][key]
            for key in ("common_bars", "nq_corr", "identical_close_frac",
                        "independent", "gate_result")
        },
        "ledger_appended": appended,
    }, indent=2))
    for record in records:
        print(f"{record['variant']:22s} {record['gate_result']:12s} "
              f"{record['numbers']}")
    print(f"wrote {path}; ledger {'appended' if appended else 'already present'}: "
          f"{ledger}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
