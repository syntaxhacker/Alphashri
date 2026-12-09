#!/usr/bin/env python
"""Genuinely unseen-date OOS check for the FROZEN strict-v2 filter.

The v1 study and v2 confirmation both read the same parquet
(``experiments/data/duka_cache/usatechidxusd_1m.parquet``, ending 2026-09-15
03:59 UTC). This module only uses *cached session JSONs dated after that end*.
It never calls Dukascopy: ``fetch_ticks`` is used solely on its cache-hit path,
after an explicit existence check, so a missing cache is an error rather than a
network request.

Bar construction uses the parquet's own builder
(``scripts/research/double_vwap/build_bars.py:one_file``) rather than
``smc_tick_eval.build_1m_bars``. The latter aggregates *bid-only* quotes and
returns just ``time/open/high/low/close``; the parquet is built from *mid*
quotes with ``o,h,l,c,vol,ticks,spread_pts``. Using the same builder keeps VWAP,
ATR, zone-height floor and fill-bar spread cost comparable with the study. No
v1/v2 source, threshold, report or cache file is modified here.

The filter, context fields, statistics and verdict rule are imported from v2 —
none is re-derived. The thresholds are read unchanged from ``v2.json`` and are
never recomputed from OOS data.
"""
from __future__ import annotations

import glob
import html
import json
import os
import sys
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any

import pandas as pd

from . import study, v2
from . import strategy as S
from scripts.research.double_vwap.build_bars import one_file

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

import scripts.smc_tick_eval as TICK  # noqa: E402

CACHE_DIR = os.path.join(ROOT, "experiments", "data", "duka_cache")
PARQUET = S.BARS
OUTDIR = os.path.join(ROOT, "reports", "VWAP_MSS_FVG")
JSON_OUT = os.path.join(OUTDIR, "oos.json")
HTML_OUT = os.path.join(OUTDIR, "oos.html")
TRADES_OUT = os.path.join(OUTDIR, "oos_trades.csv")

CELL_ID = "sl5_htf15_strict_edge_vwapon"  # v1 best-by-train cell, unchanged
BAR_COLUMNS = ("o", "h", "l", "c", "vol", "ticks", "spread_pts")
MIN_N = v2.MIN_HOLDOUT_N
ALPHA = v2.ALPHA

OOS_CLAIM = (
    "TRUE out-of-sample date range: the cached sessions start after the study "
    "parquet end (2026-09-15 03:59 UTC) and were not used in training — not in "
    "v1 training, v1 "
    "holdout, v2 threshold freezing or v2 holdout. No outcome was inspected "
    "before applying the frozen filter."
)
NO_NETWORK_NOTE = (
    "No network fetch: Dukascopy was never contacted. Each session is read only "
    "from its already-cached JSON file; a missing cache is a hard error, never a "
    "fetch (Dukascopy returns HTTP 429 / zero ticks in this environment)."
)


# --------------------------------------------------------------------------
# provenance / frame construction
# --------------------------------------------------------------------------

@lru_cache(maxsize=4)
def load_parquet(path: str = PARQUET) -> pd.DataFrame:
    df = pd.read_parquet(path)
    df.index = pd.to_datetime(df.index, utc=True)
    return df.sort_index()


def parquet_end_date(df: pd.DataFrame | None = None) -> str:
    frame = load_parquet() if df is None else df
    return str(pd.Timestamp(frame.index.max()).tz_convert("UTC").date())


def _cache_days() -> list[str]:
    files = sorted(glob.glob(os.path.join(CACHE_DIR, f"{TICK.INSTRUMENT}_*.json")))
    return [
        os.path.basename(path)[len(TICK.INSTRUMENT) + 1:-len(".json")]
        for path in files
        if "1m" not in os.path.basename(path)
    ]


def study_dates() -> list[str]:
    """Cached days at or before the parquet end (the days v1/v2 could see)."""
    cut = parquet_end_date()
    return [day for day in _cache_days() if day <= cut]


def enumerate_oos_days(cut: str | None = None) -> list[str]:
    """Cached session days strictly after the parquet end, never any study day."""
    cut = cut or parquet_end_date()
    return [day for day in _cache_days() if day > cut]


def cache_path(day: str) -> str:
    return os.path.join(CACHE_DIR, f"{TICK.INSTRUMENT}_{day}.json")


def load_cached_ticks(day: str) -> list:
    """Read cached ticks via ``fetch_ticks``'s cache-hit path only."""
    path = cache_path(day)
    if not os.path.isfile(path):
        raise FileNotFoundError(f"no cached JSON for {day}; refusing to fetch: {path}")
    TICK.CACHE_DIR = CACHE_DIR  # absolute, so the cache-hit path is deterministic
    return TICK.fetch_ticks(day)


def bars_from_cached_file(path: str) -> pd.DataFrame:
    """Exact parquet bar contract, built from cached ticks with no network."""
    bars = one_file(path)
    if bars.empty and not len(bars.columns):
        # one_file() returns a bare DataFrame when the cache has zero ticks.
        bars = pd.DataFrame(
            columns=list(BAR_COLUMNS),
            index=pd.DatetimeIndex([], tz="UTC", name="t"),
        )
    if list(bars.columns) != list(BAR_COLUMNS):
        raise ValueError(f"unexpected bar columns from {path}: {list(bars.columns)}")
    if len(bars) and str(bars.index.tz) != "UTC":
        raise ValueError(f"bars from {path} are not UTC-indexed")
    return bars


def build_oos_frame(days: list[str] | None = None) -> pd.DataFrame:
    selected = enumerate_oos_days() if days is None else days
    empty = pd.DataFrame(
        columns=list(BAR_COLUMNS),
        index=pd.DatetimeIndex([], tz="UTC", name="t"),
    )
    frames = [empty] + [bars_from_cached_file(cache_path(day)) for day in selected]
    frame = pd.concat(frames).sort_index() if len(frames) > 1 else empty
    frame = frame[~frame.index.duplicated(keep="first")]
    frame = frame[(frame[list(BAR_COLUMNS[:4])] > 0).all(axis=1)]
    return frame


def _session_dates(frame: pd.DataFrame) -> set[str]:
    if len(frame) == 0:
        return set()
    index = pd.DatetimeIndex(frame.index)
    return {str(day) for day in index.tz_convert(S.TZ).date}


def assert_no_overlap(frame: pd.DataFrame, parquet: pd.DataFrame) -> None:
    overlap = _session_dates(frame) & _session_dates(parquet)
    if overlap:
        raise ValueError(f"OOS frame overlaps study parquet sessions: {sorted(overlap)[:5]}")


# --------------------------------------------------------------------------
# frozen filter (imported, not re-derived or tuned)
# --------------------------------------------------------------------------

def load_frozen_thresholds(path: str = v2.JSON_OUT) -> dict[str, Any]:
    with open(path) as fh:
        payload = json.load(fh)
    th = payload["thresholds"]
    if not th.get("frozen_before_holdout"):
        raise ValueError("v2 thresholds are not marked as frozen before holdout")
    return th


def cell_config() -> dict[str, Any]:
    for cfg in S.grid_configs():
        if S.cell_id(cfg) == CELL_ID:
            return cfg
    raise ValueError(f"unknown v1 cell: {CELL_ID}")


def run_cell(frame: pd.DataFrame) -> list[dict[str, Any]]:
    """Run the v1 cell with the study's own helpers on the OOS frame only."""
    if frame.empty:
        return []
    days = S.build_days(frame)
    if not days:
        return []
    cfg = cell_config()
    htf = study._htf_mss(frame)
    fvg = study._fvg_zones(frame)
    return S.collect(
        days,
        htf[(cfg["swing_length"], cfg["htf_min"])],
        fvg[cfg["strict_fvg"]],
        cfg,
    )


def filter_trades(rows: list[dict[str, Any]], thresholds: dict[str, Any]) -> list[dict[str, Any]]:
    return [row for row in rows if v2.passes_filter(row, thresholds)]


def classify(n: int, mean_ci: Any, permutation_p: float) -> dict[str, Any]:
    return v2.verdict(n, mean_ci, permutation_p)


# --------------------------------------------------------------------------
# orchestration
# --------------------------------------------------------------------------

def run_oos() -> dict[str, Any]:
    parquet = load_parquet()
    cut = parquet_end_date(parquet)
    days = enumerate_oos_days(cut)

    provenance = []
    for day in days:
        path = cache_path(day)
        ticks = load_cached_ticks(day)
        mtime = datetime.fromtimestamp(os.path.getmtime(path), tz=timezone.utc)
        provenance.append({
            "day": day,
            "cache_file": os.path.relpath(path, ROOT),
            "ticks": len(ticks),
            "file_mtime_utc": mtime.isoformat(),
            "used": len(ticks) > 0,
        })

    frame = build_oos_frame(days)
    assert_no_overlap(frame, parquet)
    oos_days = S.build_days(frame)

    thresholds = load_frozen_thresholds()
    trades = run_cell(frame)
    enriched = v2.enrich_trades(trades, {day.date: day for day in oos_days})
    for row in enriched:
        row["R"] = v2.r_from_trade(row)
        row["cell_id"] = CELL_ID
        row["segment"] = "oos"

    unfiltered = v2.summarize(enriched)
    subset = filter_trades(enriched, thresholds)
    filtered = v2.summarize(subset)
    perm_p = v2.permutation_test(
        [float(row["R"]) for row in subset],
        [float(row["R"]) for row in enriched],
        n_perm=v2.N_PERM,
        seed=S.SEED,
    )
    result = classify(filtered["n"], filtered["mean_R_boot95"], perm_p)

    total_ticks = sum(row["ticks"] for row in provenance)
    empty_note = ""
    if total_ticks == 0:
        empty_note = (
            f"All {len(provenance)} cached OOS JSON files contain zero ticks. "
            "These cache files were created by failed Dukascopy fetches (HTTP 429 / "
            "no ticks). No 1m bars can be built, so zero trades can be emitted; the "
            "frozen hypothesis cannot be tested on this date range. No network "
            "fetch was attempted to repair them."
        )

    return {
        "study": "OOS check of the train-frozen v2 filter on genuinely unseen dates",
        "cell_id": CELL_ID,
        "cell_config": cell_config(),
        "no_network_fetch": True,
        "no_network_note": NO_NETWORK_NOTE,
        "oos_claim": OOS_CLAIM,
        "bar_contract": list(BAR_COLUMNS),
        "bar_builder": (
            "scripts/research/double_vwap/build_bars.py:one_file — exact builder of "
            "the study parquet (mid-quote OHLC, vol, ticks, mean spread_pts, UTC "
            "minute index). smc_tick_eval.build_1m_bars is bid-only and lacks "
            "vol/ticks/spread_pts, so it cannot reproduce the parquet contract."
        ),
        "parquet": {
            "file": os.path.relpath(PARQUET, ROOT),
            "last_bar_utc": str(parquet.index.max()),
            "end_date_used_as_cutoff": cut,
            "sessions": len(_session_dates(parquet)),
        },
        "oos": {
            "cached_sessions": len(days),
            "cached_date_range": [days[0], days[-1]] if days else [],
            "sessions_with_ticks": sum(1 for row in provenance if row["ticks"] > 0),
            "usable_sessions": len(oos_days),
            "bars": len(frame),
            "ticks": total_ticks,
            "first_bar_utc": str(frame.index.min()) if len(frame) else None,
            "last_bar_utc": str(frame.index.max()) if len(frame) else None,
            "provenance": provenance,
        },
        "overlap_check": "passed — no OOS session date appears in the study parquet",
        "thresholds": thresholds,
        "unfiltered": unfiltered,
        "filtered": filtered,
        "removed_by_filter": unfiltered["n"] - filtered["n"],
        "wilson_95_wr": filtered["win_rate_wilson95"],
        "bootstrap_95_mean_R": filtered["mean_R_boot95"],
        "permutation": perm_p,
        "bootstrap_resamples": v2.N_BOOT,
        "permutation_resamples": v2.N_PERM,
        "seed": S.SEED,
        "verdict_rule": v2.VERDICT_RULE_TEXT,
        "verdict": result,
        "R_formula": "R = (gross - fill-bar spread_pts) / risk_points; unchanged from v1/v2",
        "empty_cache_note": empty_note,
        "trades": enriched,
    }


# --------------------------------------------------------------------------
# outputs
# --------------------------------------------------------------------------

def _fmt(value: Any, digits: int = 4) -> str:
    import math
    if value is None or (isinstance(value, float) and not math.isfinite(value)):
        return "n/a"
    return f"{float(value):+.{digits}f}"


def write_html(path: str, payload: dict[str, Any]) -> None:
    e = lambda x: html.escape(str(x))
    th = payload["thresholds"]
    oos_info = payload["oos"]
    un = payload["unfiltered"]
    fi = payload["filtered"]
    v = payload["verdict"]
    rows = "\n".join(
        "<tr><td>{}</td><td class=num>{}</td><td>{}</td><td>{}</td></tr>".format(
            e(r["day"]), r["ticks"], e(r["file_mtime_utc"]),
            "yes" if r["used"] else "no",
        )
        for r in oos_info["provenance"]
    )
    warning = (
        f'<p class="warn"><strong>Data availability:</strong> {e(payload["empty_cache_note"])}</p>'
        if payload["empty_cache_note"] else ""
    )
    body = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VWAP MSS FVG — unseen-date OOS check</title>
<style>
body{{background:#000;color:#e8edf4;font:14px/1.5 system-ui,sans-serif;margin:0;padding:24px;max-width:1080px}}
h1,h2{{color:#fff}} h2{{margin-top:32px;border-bottom:1px solid #2c313b;padding-bottom:6px}}
table{{border-collapse:collapse;width:100%}} th,td{{border:1px solid #2c313b;padding:6px 8px;text-align:left}}
th{{background:#13161c}} .num{{text-align:right}}
.verdict{{font-size:20px;font-weight:700;padding:12px;background:#13161c;border-left:4px solid #f0b429}}
.warn{{background:#1f242d;border-left:4px solid #d29922;padding:12px}}
code{{color:#8ab4f8}}
</style></head><body>
<h1>Strict v2 filter — genuinely unseen-date OOS check</h1>
<p class="warn"><strong>{e(payload["oos_claim"])}</strong></p>
<p><strong>No network fetch.</strong> {e(payload["no_network_note"])}</p>
{warning}

<h2>Provenance — cached Dukascopy session JSONs after the study parquet</h2>
<p>Study parquet: <code>{e(payload["parquet"]["file"])}</code>, last bar
{e(payload["parquet"]["last_bar_utc"])} (cutoff date <code>{e(payload["parquet"]["end_date_used_as_cutoff"])}</code>).
Only the {oos_info['cached_sessions']} cached session days strictly after that cutoff are read:
{e(oos_info['cached_date_range'][0])} → {e(oos_info['cached_date_range'][-1]) if oos_info['cached_date_range'] else 'n/a'}.
Cached days at or before the cutoff were never read by this module.</p>
<table>
<tr><th>Cached day</th><th>Ticks</th><th>File mtime (UTC)</th><th>Used</th></tr>
{rows}
</table>
<p>Bars built: <strong>{oos_info['bars']}</strong> across <strong>{oos_info['usable_sessions']}</strong>
usable sessions from {oos_info['ticks']} cached ticks. Column contract:
<code>{e(', '.join(payload['bar_contract']))}</code>, UTC minute index. Builder:
{e(payload['bar_builder'])}</p>
<p>{e(payload['overlap_check'])}. Date overlap with the study parquet is asserted in code.</p>

<h2>Frozen thresholds (read unchanged from <code>reports/VWAP_MSS_FVG/v2.json</code>)</h2>
<table>
<tr><th>Parameter</th><th>Frozen value</th></tr>
<tr><td>cell</td><td><code>{e(payload['cell_id'])}</code></td></tr>
<tr><td>side</td><td>{e(th['side'])}</td></tr>
<tr><td>fvg_atr_min (FVG height / ATR14 at zone bar)</td>
<td class=num>{th['fvg_atr_min']!r}</td></tr>
<tr><td>cost_risk_max (fill-bar spread_pts / risk_points)</td>
<td class=num>{th['cost_risk_max']!r}</td></tr>
<tr><td>VWAP condition</td><td>{e(th['vwap_condition'])}</td></tr>
<tr><td>frozen before holdout</td><td>{th['frozen_before_holdout']}</td></tr>
</table>
<p>No threshold was re-derived, tuned or updated on OOS data. Predicates, context
fields, statistics and verdict come from <code>v2.py</code> unchanged.</p>

<h2>Unfiltered vs filtered on the unseen dates</h2>
<table>
<tr><th></th><th>n</th><th>wins</th><th>WR %</th><th>Wilson 95% WR</th>
<th>mean R</th><th>boot 95% mean R</th><th>total R</th></tr>
<tr><td>unfiltered</td><td class=num>{un['n']}</td><td class=num>{un['wins']}</td>
<td class=num>{_fmt(un['win_rate_pct'], 2)}</td><td class=num>—</td>
<td class=num>{_fmt(un['mean_R'])}</td><td class=num>—</td>
<td class=num>{_fmt(un['total_R'])}</td></tr>
<tr><td><strong>filtered</strong></td><td class=num>{fi['n']}</td><td class=num>{fi['wins']}</td>
<td class=num>{_fmt(fi['win_rate_pct'], 2)}</td>
<td class=num>[{_fmt(payload['wilson_95_wr'][0], 3)}, {_fmt(payload['wilson_95_wr'][1], 3)}]</td>
<td class=num>{_fmt(fi['mean_R'])}</td>
<td class=num>[{_fmt(payload['bootstrap_95_mean_R'][0])}, {_fmt(payload['bootstrap_95_mean_R'][1])}]</td>
<td class=num>{_fmt(fi['total_R'])}</td></tr>
</table>
<p>Removed by the frozen filter: <strong>{payload['removed_by_filter']}</strong> of {un['n']}.
Wilson 95% WR interval; {payload['bootstrap_resamples']} seeded bootstrap resamples and
{payload['permutation_resamples']} seeded permutation draws (seed {payload['seed']}).
Permutation p (one-sided, same-size random subset of the unfiltered OOS trades):
<strong>{_fmt(payload['permutation'], 6)}</strong>.</p>

<h2>Verdict (pre-registered rule, unchanged)</h2>
<p>{e(payload['verdict_rule'])}</p>
<p class="verdict">{e(v['classification'])}</p>
<p>{e(v['text'])}</p>
</body></html>
"""
    with open(path, "w") as fh:
        fh.write(body)


def main(outdir: str = OUTDIR) -> int:
    os.makedirs(outdir, exist_ok=True)
    payload = run_oos()
    json_path = os.path.join(outdir, "oos.json")
    html_path = os.path.join(outdir, "oos.html")
    trades_path = os.path.join(outdir, "oos_trades.csv")
    with open(json_path, "w") as fh:
        json.dump(payload, fh, indent=2)
        fh.write("\n")
    v2.write_trades_csv(trades_path, payload["trades"], payload["thresholds"])
    write_html(html_path, payload)

    oos_info = payload["oos"]
    print(f"cached OOS sessions {oos_info['cached_sessions']} "
          f"{oos_info['cached_date_range'][0]} -> {oos_info['cached_date_range'][-1]} "
          f"(ticks={oos_info['ticks']}, bars={oos_info['bars']}, "
          f"usable={oos_info['usable_sessions']})")
    print(f"unfiltered n={payload['unfiltered']['n']} "
          f"WR={_fmt(payload['unfiltered']['win_rate_pct'], 2)} "
          f"meanR={_fmt(payload['unfiltered']['mean_R'])}")
    print(f"filtered n={payload['filtered']['n']} wins={payload['filtered']['wins']} "
          f"WR={_fmt(payload['filtered']['win_rate_pct'], 2)} "
          f"meanR={_fmt(payload['filtered']['mean_R'])} "
          f"totalR={_fmt(payload['filtered']['total_R'])}")
    print(f"Wilson95 WR={payload['wilson_95_wr']} boot95 meanR={payload['bootstrap_95_mean_R']} "
          f"permutation p={_fmt(payload['permutation'], 6)}")
    print(f"VERDICT: {payload['verdict']['classification']}")
    if payload["empty_cache_note"]:
        print(f"DATA AVAILABILITY: {payload['empty_cache_note']}")
    print(f"wrote {json_path}, {html_path}, {trades_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
