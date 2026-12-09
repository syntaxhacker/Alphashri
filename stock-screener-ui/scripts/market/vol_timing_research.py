#!/usr/bin/env python3
"""Non-directional "move likely" (volatility timing) validation.

PRE-REGISTERED before evaluating either corpus (thresholds copied from the
prior premove_edge_research findings; NOT tuned on these corpora):

Labels (forward raw spot over the next 15m, spots in (t, t+900s]):
  VOL15 (PRIMARY): max(spot_max - spot_t, spot_t - spot_min) >= 25 pts.
  VOL30 (SECONDARY, >=40 variant): same excursion >= 40 pts within 15m
    (label "vol30_ge40_15m"; the 40 is a within-15m threshold, not 30m).
  Direction race: first touch of +/-25 (VOL15) resp. +/-40 (VOL30) in
    chronological order within the forward window. Conditional on a VOL
    hit exactly one side touches first, so up_first_pct_of_vol ~50% is the
    non-directional signature.

Candidate flags (exact, a priori):
  mp_below_lt_m50: mp_dist = spot - max_pain < -50 (strict), where spot /
    max_pain come from the tape prefix row at/before t on the main corpus
    (tape spot; max_pain, falling back to max_pain_computed) and from the
    hist row at t on nifty_hist. Sign/threshold are exactly
    premove_edge_research.maxpain_flags["mp_below_lt_m50"].
  bigabs_dce120_ge500k / _ge1M: |dCE120| >= 500_000 / >= 1_000_000.
  bigabs_dpe120_ge500k / _ge1M: |dPE120| >= 500_000 / >= 1_000_000.
  bigabs_either_ge500k / _ge1M: either side meets the threshold.
  bigabs_dnet120_ge1M: |dPE120 - dCE120| >= 1_000_000 (dnet = dPE - dCE,
    the premove definition).
  combo_mp_below_and_bigabs_either_ge500k: mp_below AND bigabs_either>=500k.
  Each of the 9 flags above also has an "<flag>_and_flat" variant requiring
  spot-flat: |vel180| < 5 pts (strict), vel180 = spot(t) - spot(t-180s);
  unavailable velocity -> flat variant False (flag itself still evaluated).
  Unavailable OI/max_pain inputs -> that flag False (sample stays in base).

OI deltas: main corpus dCE120/dPE120 are points_for_date ce/pe totals vs
the point ~120s ago (premove lookback_ok, <=60s slack), same caveat that
points_for_date summarise is mildly non-causal. Hist dCE120/dPE120 are
common-strike chain-OI sums vs the row ~120s ago (lookback_ok, <=120s
slack for the 1m cadence). vel180 lookbacks mirror those tolerances.

Sampling: every 30s on the premove main grid (points_for_date, in-session
09:15-15:30 IST), resp. 30s grid over hist rows (in-session filtered).
Label validity mirrors premove: main excludes beyond-series-end, stale
endpoint (>60s) and any >60s raw gap inside the 15m window; hist uses
>120s tolerances, and files with <30 rows are skipped.

Splits: chronological 70/30 per corpus (premove split_dates: floor(0.7*n)
dates discovery, remainder holdout), applied independently to the main
29d chain dates and to the 340 nifty_hist dates.

Verdict gates (pre-registered): per label, a flag is VALIDATED iff
  (a) lift >= 1.3 in all four cells (main disc/hold, hist disc/hold),
      lift = P(VOL|flag in cell) / P(VOL in cell);
  (b) conditional race is non-directional in all four cells: among flagged
      VOL hits, up_first_pct in [40, 60] with >=30 VOL hits per cell;
  (c) episode-deduped lift (greedy >=900s apart per date, vs the
      episode-deduped base of the same cell) is not < 1.0 in any cell.
The headline MOVE LIKELY verdict requires a validated flag for the PRIMARY
VOL15 label; VOL30-only passes are reported as secondary (larger-move
watch) and do not by themselves issue the headline spec.

Honesty note: both corpora are the same data on which premove_edge_research
discovered these flags, split the same way. This study therefore validates
stability of the pre-registered thresholds across premove's splits and the
second corpus; it is not a fresh out-of-sample test.

Helpers are imported from scripts.market.premove_edge_research (pe):
finite, parse_epoch, safe_num_value, split_dates, sample_indices,
index_ago_bisect, lookback_ok, maxpain_flags, velocity_flags,
first_barrier, greedy_episodes, load_raw_spot_series, in_session.
Minimal reimplementation (stated per brief): tape/hist max_pain extraction
mirroring tape_prefix_features, and bad-gap checks via bisect over
precomputed gap-start epochs.

Read-only except reports/vol-timing/summary.json (reports/-ignored).

Run:
    .venv/bin/python scripts/market/vol_timing_research.py
"""
from __future__ import annotations

import argparse
import bisect
import json
import pathlib
import re
import sys
import time
from collections import Counter

ROOT = pathlib.Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import scripts.market.premove_edge_research as pe  # noqa: E402

DATA_ROOT = ROOT / "experiments" / "data"
CHAIN_DIR = DATA_ROOT / "nifty_chain10s"
TAPE_DIR = DATA_ROOT / "nifty_tape"
HIST_DIR = DATA_ROOT / "nifty_hist"
OUT_DIR = ROOT / "reports" / "vol-timing"

SAMPLE_SEC_DEFAULT = 30.0
FORWARD_S = 900.0
VOL15_THR = 25.0
VOL30_THR = 40.0
LABEL_VOL15 = "vol15_ge25_15m"
LABEL_VOL30 = "vol30_ge40_15m"
LABELS = (LABEL_VOL15, LABEL_VOL30)
# label -> (sample race field, race threshold)
RACE_FOR_LABEL = {LABEL_VOL15: ("race25", VOL15_THR),
                  LABEL_VOL30: ("race40", VOL30_THR)}
OI_120 = 120.0
VEL_S = 180.0
FLAT_ABS_MAX = 5.0          # premove spot_flat_abs_lt5: |vel180| < 5
MP_BELOW_MAX = -50.0        # premove mp_below_lt_m50: spot-mp < -50 (strict)
BIG500K = 500_000.0
BIG1M = 1_000_000.0
LIFT_GATE = 1.3
RACE_BAND = (40.0, 60.0)
RACE_MIN_VOL_HITS = 30
EPISODE_SEP_S = 900.0
MAIN_GAP_MAX_S = 60.0
HIST_GAP_MAX_S = 120.0

BASE_FLAGS = (
    "mp_below_lt_m50",
    "bigabs_dce120_ge500k",
    "bigabs_dce120_ge1M",
    "bigabs_dpe120_ge500k",
    "bigabs_dpe120_ge1M",
    "bigabs_either_ge500k",
    "bigabs_either_ge1M",
    "bigabs_dnet120_ge1M",
    "combo_mp_below_and_bigabs_either_ge500k",
)
FLAG_NAMES = BASE_FLAGS + tuple(f"{f}_and_flat" for f in BASE_FLAGS)

FLAG_DEFINITIONS = {
    "mp_below_lt_m50": "spot - max_pain < -50 (tape prefix row <= t on main; hist row at t)",
    "bigabs_dce120_ge500k": "|dCE120| >= 500k",
    "bigabs_dce120_ge1M": "|dCE120| >= 1M",
    "bigabs_dpe120_ge500k": "|dPE120| >= 500k",
    "bigabs_dpe120_ge1M": "|dPE120| >= 1M",
    "bigabs_either_ge500k": "|dCE120|>=500k OR |dPE120|>=500k",
    "bigabs_either_ge1M": "|dCE120|>=1M OR |dPE120|>=1M",
    "bigabs_dnet120_ge1M": "|dPE120-dCE120| >= 1M",
    "combo_mp_below_and_bigabs_either_ge500k":
        "mp_below_lt_m50 AND (|dCE120|>=500k OR |dPE120|>=500k)",
}
for _f in BASE_FLAGS:
    FLAG_DEFINITIONS[f"{_f}_and_flat"] = f"({_f}) AND |vel180| < 5"


# ---------------------------------------------------------------------------
# pure helpers (unit-tested in tests/test_vol_timing_research.py)
# ---------------------------------------------------------------------------

def vol_labels_from_moves(moves) -> dict:
    """VOL labels + excursion magnitudes + symmetric first-touch races."""
    m = [pe.finite(x) for x in (moves or [])]
    m = [float(x) for x in m if x is not None]
    if not m:
        return {"exc_up_pts": None, "exc_down_pts": None,
                LABEL_VOL15: False, LABEL_VOL30: False,
                "race25": "neither", "race40": "neither"}
    exc_up = max(m)
    exc_down = -min(m)
    excursion = max(exc_up, exc_down)
    return {
        "exc_up_pts": exc_up,
        "exc_down_pts": exc_down,
        LABEL_VOL15: excursion >= VOL15_THR,
        LABEL_VOL30: excursion >= VOL30_THR,
        "race25": pe.first_barrier(m, VOL15_THR, -VOL15_THR),
        "race40": pe.first_barrier(m, VOL30_THR, -VOL30_THR),
    }


def mp_below_from_spot_mp(spot, max_pain) -> bool:
    """mp_below_lt_m50 exactly as premove: (spot - max_pain) < -50."""
    s, mp = pe.finite(spot), pe.finite(max_pain)
    if s is None or mp is None:
        return False
    return pe.maxpain_flags(s - mp)["mp_below_lt_m50"]


def vol_flags(mp_below: bool, d_ce120, d_pe120, vel180) -> dict[str, bool]:
    """All pre-registered candidate flags (+ flat variants) for one sample.

    None/unavailable inputs make the flags that need them False. dnet uses
    the premove definition dPE - dCE. Flat = |vel180| < 5 via premove's
    velocity_flags (None velocity -> not flat).
    """
    dce, dpe = pe.finite(d_ce120), pe.finite(d_pe120)
    dce_abs = abs(dce) if dce is not None else None
    dpe_abs = abs(dpe) if dpe is not None else None
    dnet_abs = abs(dpe - dce) if (dce is not None and dpe is not None) else None
    flat = pe.velocity_flags(vel180)["spot_flat_abs_lt5"]
    mp = bool(mp_below)
    either500 = bool((dce_abs is not None and dce_abs >= BIG500K)
                     or (dpe_abs is not None and dpe_abs >= BIG500K))
    base = {
        "mp_below_lt_m50": mp,
        "bigabs_dce120_ge500k": bool(dce_abs is not None and dce_abs >= BIG500K),
        "bigabs_dce120_ge1M": bool(dce_abs is not None and dce_abs >= BIG1M),
        "bigabs_dpe120_ge500k": bool(dpe_abs is not None and dpe_abs >= BIG500K),
        "bigabs_dpe120_ge1M": bool(dpe_abs is not None and dpe_abs >= BIG1M),
        "bigabs_either_ge500k": either500,
        "bigabs_either_ge1M": bool((dce_abs is not None and dce_abs >= BIG1M)
                                   or (dpe_abs is not None and dpe_abs >= BIG1M)),
        "bigabs_dnet120_ge1M": bool(dnet_abs is not None and dnet_abs >= BIG1M),
        "combo_mp_below_and_bigabs_either_ge500k": bool(mp and either500),
    }
    out = dict(base)
    for name in BASE_FLAGS:
        out[f"{name}_and_flat"] = bool(base[name] and flat)
    return out


def summarize_samples(samples, base_rates: dict | None = None) -> dict:
    """Per-label n/hits/rate/lift + conditional race for an already-split group.

    ``base_rates`` maps label -> base rate fraction in the same split/corpus
    (None for the base group itself -> lifts None).
    """
    samples = list(samples)
    out: dict[str, dict] = {}
    for label in LABELS:
        race_field, _thr = RACE_FOR_LABEL[label]
        hits = sum(1 for s in samples if s.get(label))
        rate = (hits / len(samples)) if samples else None
        base = (base_rates or {}).get(label)
        vol_group = [s for s in samples if s.get(label)]
        up_first = sum(1 for s in vol_group if s.get(race_field) == "up")
        down_first = sum(1 for s in vol_group if s.get(race_field) == "down")
        out[label] = {
            "n": len(samples),
            "hits": hits,
            "rate_pct": round(100.0 * rate, 2) if rate is not None else None,
            "lift": round(rate / base, 4) if (rate is not None and base) else None,
            "n_vol": len(vol_group),
            "race_up_first": up_first,
            "race_down_first": down_first,
            "race_neither": len(vol_group) - up_first - down_first,
            "race_up_first_pct_of_vol": (
                round(100.0 * up_first / len(vol_group), 2) if vol_group else None),
        }
    return out


def base_rates_of(samples) -> dict[str, float | None]:
    """Label -> hit-rate fraction over ``samples`` (None when empty)."""
    samples = list(samples)
    return {label: (sum(1 for s in samples if s.get(label)) / len(samples)
                    if samples else None) for label in LABELS}


def episode_summary(flagged_samples, sample_base_rates, episode_base_rates) -> dict:
    """Greedy >=900s-apart episodes of a flagged group + both VOL labels."""
    episodes = pe.greedy_episodes(flagged_samples, EPISODE_SEP_S)
    stats = summarize_samples(episodes, sample_base_rates)
    ep_base = summarize_samples(episodes, episode_base_rates)
    out = {"n_episodes": len(episodes)}
    for label in LABELS:
        s = stats[label]
        out[label] = {
            "n_episodes": len(episodes),
            "hits": s["hits"],
            "rate_pct": s["rate_pct"],
            "lift_vs_sample_base": s["lift"],
            "lift_vs_episode_base": ep_base[label]["lift"],
            "n_vol": s["n_vol"],
            "race_up_first_pct_of_vol": s["race_up_first_pct_of_vol"],
        }
    return out


# re-exported premove helpers (documented reuse; tests pin the wiring)
split_dates = pe.split_dates
greedy_episodes = pe.greedy_episodes


def _has_bad_gap(gap_start_epochs: list[float], lo_epoch: float, hi_epoch: float) -> bool:
    """True if any precomputed bad-gap start epoch lies in [lo, hi)."""
    i = bisect.bisect_left(gap_start_epochs, lo_epoch)
    return i < len(gap_start_epochs) and gap_start_epochs[i] < hi_epoch


# ---------------------------------------------------------------------------
# main corpus (29d chain10s points grid + tape), mirroring premove main()
# ---------------------------------------------------------------------------

def load_tape_rows(date: str, load_tape_fn) -> tuple[list, list[float]]:
    rows = load_tape_fn(date)
    if not rows:
        path = TAPE_DIR / f"{date}.jsonl"
        if path.exists():
            rows = []
            with open(path) as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        rows.append(json.loads(line))
                    except ValueError:
                        continue
    rows = [r for r in rows if isinstance(r, dict) and pe.parse_epoch(r.get("t")) is not None]
    rows.sort(key=lambda r: str(r.get("t")))
    return rows, [float(pe.parse_epoch(r["t"])) for r in rows]  # type: ignore[arg-type]


def run_main_corpus(max_dates: int | None = None, sample_sec: float = SAMPLE_SEC_DEFAULT) -> dict:
    from api.reports_api.nifty_arming import load_tape, points_for_date  # lazy (fastapi chain)

    dates_all = sorted(p.stem for p in CHAIN_DIR.glob("*.jsonl") if ".gaps." not in p.name)
    if max_dates:
        dates_all = dates_all[:max_dates]
    disc_dates, hold_dates = pe.split_dates(dates_all)
    split_of = {d: "discovery" for d in disc_dates}
    split_of.update({d: "holdout" for d in hold_dates})

    samples: list[dict] = []
    exclusions: Counter = Counter()
    attempted = 0

    for date in dates_all:
        points = points_for_date(date)
        if not points:
            exclusions["no_points_for_date"] += 1
            continue
        tape_rows, tape_epochs = load_tape_rows(date, load_tape)
        points = [p for p in points if isinstance(p, dict)
                  and pe.parse_epoch(p.get("t")) is not None]
        points.sort(key=lambda p: str(p.get("t")))
        epochs = [float(pe.parse_epoch(p["t"])) for p in points]  # type: ignore[arg-type]
        keep = [i for i, e in enumerate(epochs) if pe.in_session(e)]
        points = [points[i] for i in keep]
        epochs = [epochs[i] for i in keep]
        if not points:
            exclusions["no_session_points"] += 1
            continue
        raw_epochs, raw_spots = pe.load_raw_spot_series(date)
        if not raw_epochs:
            exclusions["no_raw_spot_series"] += 1
            continue
        bad_gap_starts = [raw_epochs[g] for g in range(len(raw_epochs) - 1)
                          if raw_epochs[g + 1] - raw_epochs[g] > MAIN_GAP_MAX_S]

        for i in pe.sample_indices(epochs, sample_sec):
            attempted += 1
            epoch = epochs[i]
            point = points[i]

            spot0_idx = bisect.bisect_right(raw_epochs, epoch) - 1
            if spot0_idx < 0:
                exclusions["before_series_start"] += 1
                continue
            if epoch - raw_epochs[spot0_idx] > MAIN_GAP_MAX_S:
                exclusions["stale_spot_at_t"] += 1
                continue
            end15 = epoch + FORWARD_S
            if end15 > raw_epochs[-1]:
                exclusions["beyond_series_end_15m"] += 1
                continue
            lo = bisect.bisect_right(raw_epochs, epoch)
            hi = bisect.bisect_right(raw_epochs, end15)
            if hi <= lo:
                exclusions["no_points_in_15m_window"] += 1
                continue
            if end15 - raw_epochs[hi - 1] > MAIN_GAP_MAX_S:
                exclusions["stale_endpoint_15m"] += 1
                continue
            if _has_bad_gap(bad_gap_starts, raw_epochs[spot0_idx], raw_epochs[hi - 1]):
                exclusions["stale_gap_in_15m_window"] += 1
                continue
            spot0 = raw_spots[spot0_idx]
            moves = [raw_spots[idx] - spot0 for idx in range(lo, hi)]
            labels = vol_labels_from_moves(moves)

            # dCE120/dPE120 from points totals (premove lookback_delta)
            d_ce120 = d_pe120 = None
            j120 = pe.index_ago_bisect(epochs, i, OI_120)
            if pe.lookback_ok(epochs[i] - epochs[j120], OI_120):
                d_ce120 = pe.safe_num_value(point.get("ce")) - pe.safe_num_value(points[j120].get("ce"))
                d_pe120 = pe.safe_num_value(point.get("pe")) - pe.safe_num_value(points[j120].get("pe"))
            # vel180 from points spot (premove definition)
            vel180 = None
            j180 = pe.index_ago_bisect(epochs, i, VEL_S)
            if pe.lookback_ok(epochs[i] - epochs[j180], VEL_S):
                sp_now = pe.finite(point.get("spot"))
                sp_prev = pe.finite(points[j180].get("spot"))
                if sp_now is not None and sp_prev is not None:
                    vel180 = sp_now - sp_prev
            # max-pain from tape prefix row <= t (mirrors tape_prefix_features)
            mp_below = False
            k = bisect.bisect_right(tape_epochs, epoch) - 1
            if 0 <= k < len(tape_rows):
                row = tape_rows[k]
                mp_now = pe.finite(row.get("max_pain"))
                if mp_now is None:
                    mp_now = pe.finite(row.get("max_pain_computed"))
                mp_below = mp_below_from_spot_mp(row.get("spot"), mp_now)

            samples.append({
                "date": date, "epoch": epoch, "split": split_of[date],
                "flags": vol_flags(mp_below, d_ce120, d_pe120, vel180),
                "exc_up_pts": labels["exc_up_pts"],
                "exc_down_pts": labels["exc_down_pts"],
                LABEL_VOL15: labels[LABEL_VOL15],
                LABEL_VOL30: labels[LABEL_VOL30],
                "race25": labels["race25"], "race40": labels["race40"],
            })

    return {
        "corpus": "main_chain10s_tape",
        "dates": dates_all, "n_dates": len(dates_all),
        "discovery_dates": disc_dates, "holdout_dates": hold_dates,
        "sample_sec": sample_sec, "sampled_attempted": attempted,
        "kept_samples": len(samples),
        "exclusions_by_reason": dict(exclusions),
        "samples": samples,
    }


# ---------------------------------------------------------------------------
# hist corpus (340d nifty_hist), mirroring premove run_hist_extension()
# ---------------------------------------------------------------------------

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def run_hist_corpus(max_dates: int | None = None, sample_sec: float = SAMPLE_SEC_DEFAULT) -> dict:
    dates = sorted(p.stem for p in HIST_DIR.glob("*.jsonl")
                   if ".gaps." not in p.name and _DATE_RE.match(p.stem))
    if max_dates:
        dates = dates[:max_dates]
    disc_dates, hold_dates = pe.split_dates(dates)
    split_of = {d: "discovery" for d in disc_dates}
    split_of.update({d: "holdout" for d in hold_dates})

    samples: list[dict] = []
    exclusions: Counter = Counter()
    attempted = 0

    for date in dates:
        path = HIST_DIR / f"{date}.jsonl"
        rows: list[tuple[float, float, float | None, dict]] = []
        with open(path) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(row, dict):
                    continue
                epoch = pe.parse_epoch(row.get("t"))
                spot = pe.finite(row.get("spot"))
                if epoch is None or spot is None or spot <= 0:
                    continue
                chain_map: dict[float, tuple[float, float]] = {}
                chain = row.get("chain")
                if isinstance(chain, dict):
                    for sq, cell in chain.items():
                        strike = pe.finite(sq)
                        if strike is None or not isinstance(cell, (list, tuple)) or len(cell) < 4:
                            continue
                        ce_oi, pe_oi = pe.finite(cell[2]), pe.finite(cell[3])
                        if ce_oi is not None and pe_oi is not None:
                            chain_map[float(strike)] = (float(ce_oi), float(pe_oi))
                rows.append((float(epoch), float(spot), pe.finite(row.get("max_pain")), chain_map))
        rows.sort(key=lambda r: r[0])  # stable; files are chronological already
        if len(rows) < 30:
            exclusions["too_few_rows"] += 1
            continue
        epochs = [r[0] for r in rows]
        spots = [r[1] for r in rows]
        mps = [r[2] for r in rows]
        chains = [r[3] for r in rows]
        bad_gap_starts = [epochs[g] for g in range(len(epochs) - 1)
                          if epochs[g + 1] - epochs[g] > HIST_GAP_MAX_S]

        for i in pe.sample_indices(epochs, sample_sec):
            attempted += 1
            epoch = epochs[i]
            if not pe.in_session(epoch):
                exclusions["out_of_session"] += 1
                continue
            end15 = epoch + FORWARD_S
            if end15 > epochs[-1]:
                exclusions["beyond_series_end_15m"] += 1
                continue
            lo = bisect.bisect_right(epochs, epoch)
            hi = bisect.bisect_right(epochs, end15)
            if hi <= lo:
                exclusions["no_points_in_15m_window"] += 1
                continue
            if end15 - epochs[hi - 1] > HIST_GAP_MAX_S:
                exclusions["stale_endpoint_15m"] += 1
                continue
            start = lo - 1 if lo > 0 else lo
            if _has_bad_gap(bad_gap_starts, epochs[start], epochs[hi - 1]):
                exclusions["stale_gap_in_15m_window"] += 1
                continue
            spot0 = spots[i]
            moves = [spots[idx] - spot0 for idx in range(lo, hi)]
            labels = vol_labels_from_moves(moves)

            d_ce120 = d_pe120 = None
            j120 = bisect.bisect_right(epochs, epoch - OI_120) - 1
            if 0 <= j120 < i and pe.lookback_ok(epoch - epochs[j120], OI_120, HIST_GAP_MAX_S):
                common = set(chains[i]) & set(chains[j120])
                if common:
                    d_ce120 = sum(chains[i][s][0] - chains[j120][s][0] for s in common)
                    d_pe120 = sum(chains[i][s][1] - chains[j120][s][1] for s in common)
            vel180 = None
            j180 = bisect.bisect_right(epochs, epoch - VEL_S) - 1
            if 0 <= j180 < i and pe.lookback_ok(epoch - epochs[j180], VEL_S, HIST_GAP_MAX_S):
                vel180 = spots[i] - spots[j180]

            samples.append({
                "date": date, "epoch": epoch, "split": split_of[date],
                "flags": vol_flags(mp_below_from_spot_mp(spot0, mps[i]),
                                   d_ce120, d_pe120, vel180),
                "exc_up_pts": labels["exc_up_pts"],
                "exc_down_pts": labels["exc_down_pts"],
                LABEL_VOL15: labels[LABEL_VOL15],
                LABEL_VOL30: labels[LABEL_VOL30],
                "race25": labels["race25"], "race40": labels["race40"],
            })

    return {
        "corpus": "nifty_hist",
        "dates": dates, "n_dates": len(dates),
        "discovery_dates": disc_dates, "holdout_dates": hold_dates,
        "sample_sec": sample_sec, "sampled_attempted": attempted,
        "kept_samples": len(samples),
        "exclusions_by_reason": dict(exclusions),
        "samples": samples,
    }


# ---------------------------------------------------------------------------
# analysis / verdict
# ---------------------------------------------------------------------------

def analyze_corpus(result: dict) -> dict:
    samples = result["samples"]
    by_split = {name: [s for s in samples if s["split"] == name]
                for name in ("discovery", "holdout")}
    base_rates = {name: base_rates_of(by_split[name]) for name in by_split}
    episode_base_samples = {name: pe.greedy_episodes(by_split[name], EPISODE_SEP_S)
                            for name in by_split}
    episode_base_rates = {name: base_rates_of(episode_base_samples[name])
                          for name in by_split}
    base = {name: summarize_samples(by_split[name]) for name in by_split}
    for name in by_split:
        base[name]["episode_base_n"] = len(episode_base_samples[name])
        base[name]["episode_base"] = summarize_samples(episode_base_samples[name])

    by_flag: dict[str, dict] = {}
    for flag in FLAG_NAMES:
        entry: dict = {"definition": FLAG_DEFINITIONS[flag], "splits": {}}
        for name in ("discovery", "holdout"):
            group = [s for s in by_split[name] if s["flags"].get(flag)]
            entry["splits"][name] = {
                **summarize_samples(group, base_rates[name]),
                "episodes": episode_summary(group, base_rates[name],
                                            episode_base_rates[name]),
            }
        by_flag[flag] = entry

    return {
        "corpus": result["corpus"],
        "n_dates": result["n_dates"],
        "dates_first": result["dates"][0] if result["dates"] else None,
        "dates_last": result["dates"][-1] if result["dates"] else None,
        "discovery_dates": result["discovery_dates"],
        "holdout_dates": result["holdout_dates"],
        "sample_sec": result["sample_sec"],
        "sampled_attempted": result["sampled_attempted"],
        "kept_samples": result["kept_samples"],
        "kept_by_split": {k: len(v) for k, v in by_split.items()},
        "exclusions_by_reason": result["exclusions_by_reason"],
        "base_rates": base,
        "base_rate_fractions": base_rates,
        "episode_base_rate_fractions": episode_base_rates,
        "by_flag": by_flag,
    }


def _cell_lift(analyses: dict, corpus: str, split: str, flag: str, label: str):
    info = analyses.get(corpus, {}).get("by_flag", {}).get(flag, {})
    return info.get("splits", {}).get(split, {}).get(label, {}).get("lift")


def _race_ok_cell(analyses: dict, corpus: str, split: str, flag: str, label: str) -> bool:
    info = analyses.get(corpus, {}).get("by_flag", {}).get(flag, {})
    cell = info.get("splits", {}).get(split, {}).get(label, {})
    pct = cell.get("race_up_first_pct_of_vol")
    return (pct is not None and cell.get("n_vol", 0) >= RACE_MIN_VOL_HITS
            and RACE_BAND[0] <= pct <= RACE_BAND[1])


def evaluate_verdict(analyses: dict) -> dict:
    """Pre-registered gates per label across main+hist, all four cells."""
    corpora = ("main_chain10s_tape", "nifty_hist")
    per_label: dict[str, dict] = {}
    for label in LABELS:
        lift_pass, validated = [], []
        for flag in FLAG_NAMES:
            lifts = {(c, s): _cell_lift(analyses, c, s, flag, label)
                     for c in corpora for s in ("discovery", "holdout")}
            if all(v is not None and v >= LIFT_GATE for v in lifts.values()):
                lift_pass.append(flag)
                race_ok = all(_race_ok_cell(analyses, c, s, flag, label)
                              for c in corpora for s in ("discovery", "holdout"))
                ep_ok = True
                for c in corpora:
                    for s in ("discovery", "holdout"):
                        ep_lift = (analyses[c]["by_flag"][flag]["splits"][s]
                                   ["episodes"][label]["lift_vs_episode_base"])
                        if ep_lift is None or ep_lift < 1.0:
                            ep_ok = False
                if race_ok and ep_ok:
                    validated.append(flag)
        per_label[label] = {"lift_gate_flags": lift_pass,
                            "validated_flags": validated}
    primary = per_label[LABEL_VOL15]["validated_flags"]
    spec = None
    if primary:
        spec = {"label": LABEL_VOL15,
                "threshold_pts_within_15m": VOL15_THR,
                "flags": [
                    {"flag": f, "definition": FLAG_DEFINITIONS[f],
                     "lifts": {f"{c}/{s}": _cell_lift(analyses, c, s, f, LABEL_VOL15)
                               for c in corpora for s in ("discovery", "holdout")},
                     "n": {f"{c}/{s}": analyses[c]["by_flag"][f]["splits"][s][LABEL_VOL15]["n"]
                           for c in corpora for s in ("discovery", "holdout")},
                     "race_up_first_pct_of_vol":
                         {f"{c}/{s}": analyses[c]["by_flag"][f]["splits"][s][LABEL_VOL15]
                          ["race_up_first_pct_of_vol"]
                          for c in corpora for s in ("discovery", "holdout")}}
                    for f in primary]}
    return {
        "gates": {"primary_label": LABEL_VOL15,
                  "lift_gate": LIFT_GATE,
                  "race_band_pct": list(RACE_BAND),
                  "race_min_vol_hits_per_cell": RACE_MIN_VOL_HITS,
                  "episode_lift_void_below": 1.0,
                  "cells": [f"{c}/{s}" for c in corpora
                            for s in ("discovery", "holdout")]},
        "per_label": per_label,
        "primary_validated_flags": primary,
        "move_likely_spec": spec,
        "plain_verdict": ("yes: " + ", ".join(primary) if primary else "no"),
    }


def gitignore_status() -> dict:
    gi = ROOT / ".gitignore"
    try:
        lines = [ln.strip() for ln in gi.read_text().splitlines()]
    except OSError:
        lines = []
    ignored = any(ln in ("reports/", "reports/**", "/reports/", "/reports/**")
                  for ln in lines)
    return {"path": "reports/vol-timing/summary.json",
            "ignored_by_reports_rule": ignored, "gitignore_file": ".gitignore",
            "note": "reports/ in stock-screener-ui/.gitignore ignores this "
                    "output; it is a generated local artifact."}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=pathlib.Path, default=OUT_DIR)
    parser.add_argument("--sample-sec", type=float, default=SAMPLE_SEC_DEFAULT)
    parser.add_argument("--max-main-dates", type=int, default=None)
    parser.add_argument("--max-hist-dates", type=int, default=None)
    args = parser.parse_args()

    t0 = time.perf_counter()
    main_result = run_main_corpus(args.max_main_dates, args.sample_sec)
    hist_result = run_hist_corpus(args.max_hist_dates, args.sample_sec)
    analyses = {
        "main_chain10s_tape": analyze_corpus(main_result),
        "nifty_hist": analyze_corpus(hist_result),
    }
    verdict = evaluate_verdict(analyses)
    runtime_s = round(time.perf_counter() - t0, 2)
    summary = {
        "pre_registration": {
            "labels": {LABEL_VOL15: "excursion >=25pts either direction within 15m (PRIMARY)",
                       LABEL_VOL30: "excursion >=40pts either direction within 15m (SECONDARY)"},
            "flags": {f: FLAG_DEFINITIONS[f] for f in FLAG_NAMES},
            "verdict_gates": verdict["gates"],
            "docstring": "thresholds fixed a priori in module docstring before evaluation",
        },
        "corpora": analyses,
        "verdict": verdict,
        "runtime_sec": runtime_s,
        "gitignore": gitignore_status(),
        "notes": [
            "VOL15 = vol15_ge25_15m (>=25 within 15m); VOL30 = vol30_ge40_15m (>=40 within 15m).",
            "Race = first touch of +/-label threshold in (t, t+900s]; "
            "race_up_first_pct_of_vol is conditional on the VOL hit.",
            "Episode lifts: lift_vs_sample_base uses the split sample base; "
            "lift_vs_episode_base uses the greedy >=900s-apart deduped base of the same cell.",
            "Flag False when its inputs are unavailable/out-of-tolerance; sample remains in base.",
            "Main-corpus points_for_date summarise is mildly non-causal (premove caveat).",
            "Both corpora are the premove discovery corpora/splits; not fresh out-of-sample.",
        ],
    }
    write_path = args.out_dir / "summary.json"
    write_path.parent.mkdir(parents=True, exist_ok=True)
    write_path.write_text(json.dumps(summary, indent=2) + "\n")

    def pct(v):
        return "  —  " if v is None else f"{v:5.2f}%"

    def lift_s(v):
        return "  —  " if v is None else f"{v:5.3f}"

    print(f"Vol timing research — main {analyses['main_chain10s_tape']['n_dates']}d, "
          f"hist {analyses['nifty_hist']['n_dates']}d, sample {args.sample_sec:g}s, "
          f"runtime={runtime_s}s")
    for cname, a in analyses.items():
        print(f"  {cname}: kept={a['kept_samples']} by_split={a['kept_by_split']} "
              f"exclusions={a['exclusions_by_reason']}")
        for split in ("discovery", "holdout"):
            b = a["base_rates"][split]
            for label in LABELS:
                li = b[label]
                print(f"    base {split:<9} {label}: n={li['n']:<7} hits={li['hits']:<7} "
                      f"rate={pct(li['rate_pct'])} race_up_of_vol={pct(li['race_up_first_pct_of_vol'])}")
    for label in LABELS:
        print(f"\n=== {label} per flag (D=discovery H=holdout) ===")
        print(f"  {'flag':<52} {'liftMD':>6} {'nMD':>6} {'liftMH':>6} {'nMH':>6} "
              f"{'liftHD':>6} {'nHD':>7} {'liftHH':>6} {'nHH':>7} {'epLiftMin':>9}")
        for flag in FLAG_NAMES:
            cells = []
            ep_min = None
            for cname in ("main_chain10s_tape", "nifty_hist"):
                for split in ("discovery", "holdout"):
                    li = analyses[cname]["by_flag"][flag]["splits"][split][label]
                    cells.append((li["lift"], li["n"]))
                    epl = analyses[cname]["by_flag"][flag]["splits"][split]["episodes"][label]["lift_vs_episode_base"]
                    if epl is not None:
                        ep_min = epl if ep_min is None else min(ep_min, epl)
            print(f"  {flag:<52} " + " ".join(f"{lift_s(l):>6} {n:>6}" if idx < 2
                  else f"{lift_s(l):>6} {n:>7}" for idx, (l, n) in enumerate(cells))
                  + f" {lift_s(ep_min):>9}")
        print(f"  lift-gate flags: {verdict['per_label'][label]['lift_gate_flags']}")
        print(f"  validated flags: {verdict['per_label'][label]['validated_flags']}")
    print(f"\nVerdict (PRIMARY {LABEL_VOL15}): {verdict['plain_verdict']}")
    if verdict["move_likely_spec"]:
        for f in verdict["move_likely_spec"]["flags"]:
            print(f"  spec flag={f['flag']} def={f['definition']} "
                  f"lifts={f['lifts']} n={f['n']} race_up%={f['race_up_first_pct_of_vol']}")
    print(f"Wrote {write_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
