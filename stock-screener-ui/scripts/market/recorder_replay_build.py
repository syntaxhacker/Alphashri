#!/usr/bin/env python3
"""Build a standalone, replayable HTML replay of one recorder session.

One playhead drives every panel: press Play and the spot, GEX, positioning,
volume, strike ladder and context strips advance frame by frame from the
tape. Stdlib only; the output HTML is fully self-contained (no CDN) and
works from file://.

Usage:
    python3 scripts/market/recorder_replay_build.py
    python3 scripts/market/recorder_replay_build.py --symbol NIFTY --date 2026-12-09
    python3 scripts/market/recorder_replay_build.py --out /tmp/x.html
"""
from __future__ import annotations

import argparse
import bisect
import html
import json
import math
import os
import re
import statistics
import sys
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
IST = timezone(timedelta(hours=5, minutes=30))

# Per-symbol recorder layouts (relative to repo root). Futures/greeks and the
# confluence tape are optional; the tape itself is mandatory.
SYMBOL_PATHS = {
    "SENSEX": {
        "tape": "experiments/data/options_tape/SENSEX/{date}.jsonl",
        "chain": "experiments/data/options_chain10s/SENSEX/{date}.jsonl",
        "greeks": "experiments/data/options_chain10s_greeks/SENSEX/{date}.jsonl",
        "futures": "experiments/data/sensex_futures/{date}.jsonl",
        "gaps": "experiments/data/options_tape/SENSEX/{date}.gaps.jsonl",
        "confluence": "experiments/data/nifty_tape/{date}.jsonl",
        "confluence_symbol": "NIFTY",
    },
    "NIFTY": {
        "tape": "experiments/data/nifty_tape/{date}.jsonl",
        "chain": "experiments/data/nifty_chain10s/{date}.jsonl",
        "greeks": "experiments/data/nifty_chain10s_greeks/{date}.jsonl",
        "futures": "experiments/data/nifty_futures/{date}.jsonl",
        "gaps": "experiments/data/nifty_tape/{date}.gaps.jsonl",
        "confluence": "experiments/data/options_tape/SENSEX/{date}.jsonl",
        "confluence_symbol": "SENSEX",
    },
}


SYMBOLS = SYMBOL_PATHS


def symbol_paths(sym, date_str=None):
    """Resolve recorder file paths for a symbol.

    Legacy layouts for SENSEX/NIFTY (SYMBOLS registry); any other symbol uses
    the generic layout options_tape/{SYM}, options_chain10s/{SYM},
    options_chain10s_greeks/{SYM}, {sym_lower}_futures.
    """
    sym = str(sym).upper()
    d = date_str or "{date}"
    if sym in SYMBOLS:
        templates = dict(SYMBOLS[sym])
    else:
        templates = {
            "tape": "experiments/data/options_tape/{sym}/{date}.jsonl",
            "chain": "experiments/data/options_chain10s/{sym}/{date}.jsonl",
            "greeks": "experiments/data/options_chain10s_greeks/{sym}/{date}.jsonl",
            "futures": "experiments/data/{sym_lower}_futures/{date}.jsonl",
            "gaps": "experiments/data/options_tape/{sym}/{date}.gaps.jsonl",
            "confluence": ("experiments/data/nifty_tape/{date}.jsonl" if sym != "NIFTY"
                           else "experiments/data/options_tape/SENSEX/{date}.jsonl"),
        }
    fmt = {"date": d, "sym": sym, "SYM": sym, "sym_lower": sym.lower()}
    return {k: ROOT / v.format(**fmt) for k, v in templates.items() if k != "confluence_symbol"}


def tape_dates(sym):
    """Sorted available tape dates (YYYY-MM-DD) for a symbol, gaps excluded."""
    tape_dir = symbol_paths(sym)["tape"].parent
    if not tape_dir.exists():
        return []
    out = []
    for p in sorted(tape_dir.glob("*.jsonl")):
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", p.stem):
            out.append(p.stem)
    return out


def latest_tape_date(sym, before=None):
    """Latest tape date ≤ today IST (or < before when before given)."""
    today = datetime.now(IST).date().isoformat()
    limit = before or today
    cands = [d for d in tape_dates(sym) if d <= limit] if before is None else \
        [d for d in tape_dates(sym) if d < before]
    return cands[-1] if cands else None


def derive_grid(strikes, median_spot, count=41):
    """The `count` strikes closest to the day-median spot, sorted."""
    uniq = sorted({int(round(num(s))) for s in strikes})
    if len(uniq) <= count:
        return uniq
    closest = sorted(uniq, key=lambda s: (abs(s - median_spot), s))[:count]
    return sorted(closest)


class BuildError(RuntimeError):
    pass


def parse_ts(value):
    dt = datetime.fromisoformat(str(value))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=IST)
    return dt


def load_jsonl(path: Path):
    rows = []
    with path.open() as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def rel(path: Path) -> str:
    try:
        return path.resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return str(path)


def num(value, default=0.0):
    if value is None:
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def fmt_int(value) -> str:
    return f"{int(round(num(value))):,}"


def fmt_pts(value, dec=2) -> str:
    return f"{num(value):,.{dec}f}"


def fmt_signed(value, dec=2) -> str:
    v = num(value)
    return f"{v:+,.{dec}f}"


def fmt_m(value) -> str:
    return f"{num(value) / 1e6:.2f}M"


def fmt_time(dt: datetime) -> str:
    return dt.strftime("%H:%M:%S")


def fmt_hm(dt: datetime) -> str:
    return dt.strftime("%H:%M")


def group_ranges(minutes):
    """Group sorted minute-of-day ints into 'HH:MM–HH:MM' / 'HH:MM' labels."""
    if not minutes:
        return []
    out = []
    start = prev = minutes[0]
    for m in minutes[1:]:
        if m == prev + 1:
            prev = m
            continue
        out.append((start, prev))
        start = prev = m
    out.append((start, prev))

    def lab(a, b):
        sa = f"{a // 60:02d}:{a % 60:02d}"
        sb = f"{b // 60:02d}:{b % 60:02d}"
        return sa if a == b else f"{sa}–{sb}"

    return [lab(a, b) for a, b in out]


def first_argmax(rows, key):
    best_i, best_v = 0, None
    for i, r in enumerate(rows):
        v = num(r.get(key))
        if best_v is None or v > best_v:
            best_i, best_v = i, v
    return best_i


def first_argmin(rows, key):
    best_i, best_v = 0, None
    for i, r in enumerate(rows):
        v = num(r.get(key))
        if best_v is None or v < best_v:
            best_i, best_v = i, v
    return best_i


def build_chapters(tape, dts):
    n = len(tape)
    i_min = first_argmin(tape, "net_gex")
    i_max = first_argmax(tape, "net_gex")
    i_ce = first_argmax(tape, "ce_oi")
    i_pe = first_argmax(tape, "pe_oi")
    i_pcr = first_argmin(tape, "pcr_oi")

    def expl(i, kind):
        r = tape[i]
        t = fmt_time(dts[i])
        spot = fmt_pts(r.get("spot"))
        gex = fmt_signed(r.get("net_gex"))
        if kind == "hourly":
            g = num(r.get("net_gex"))
            regime = "Flat" if abs(g) < 1 else ("Long gamma" if g > 0 else "Short gamma")
            delta = num(r.get("spot")) - num(tape[0].get("spot"))
            return (
                f"Hourly snapshot at {t}: spot {spot} ({fmt_signed(delta)} pts vs open), "
                f"net GEX {gex} Cr/pt ({regime}), PCR-OI {num(r.get('pcr_oi')):.2f}. "
                f"CE OI {fmt_m(r.get('ce_oi'))} versus PE OI {fmt_m(r.get('pe_oi'))}."
            ), (
                f"Watch spot against the {fmt_int(r.get('put_wall'))}–{fmt_int(r.get('call_wall'))} "
                f"wall corridor and whether net GEX holds its sign into the next hour."
            )
        if kind == "first":
            return (
                f"First recorded frame at {t}: spot {spot}, net GEX {gex} Cr/pt, "
                f"PCR-OI {num(r.get('pcr_oi')):.2f}. CE OI {fmt_m(r.get('ce_oi'))} "
                f"versus PE OI {fmt_m(r.get('pe_oi'))} sets the opening balance."
            ), (
                f"Watch whether net GEX builds above zero and spot stays inside "
                f"the {fmt_int(r.get('put_wall'))}–{fmt_int(r.get('call_wall'))} wall corridor."
            )
        if kind == "gex_min":
            return (
                f"Net GEX bottoms at {gex} Cr/pt (spot {spot}). Call gamma no "
                f"longer covers put gamma under the recorder convention, so this "
                f"is the session's most short-gamma tape frame."
            ), "Watch for a recovery back above zero GEX and the spot reaction near the walls."
        if kind == "gex_max":
            return (
                f"Net GEX peaks at {gex} Cr/pt (spot {spot}) — the strongest "
                f"long-gamma reading of the day under the recorder convention."
            ), "Watch whether spot pins toward max pain or stalls under the call wall."
        if kind == "ce_max":
            return (
                f"CE OI peaks at {fmt_int(r.get('ce_oi'))} ({fmt_m(r.get('ce_oi'))}) "
                f"at {t}, spot {spot}, net GEX {gex} Cr/pt."
            ), "Watch the ladder: which CE strikes carry the peak, and whether it unwinds into the close."
        if kind == "pe_max":
            return (
                f"PE OI peaks at {fmt_int(r.get('pe_oi'))} ({fmt_m(r.get('pe_oi'))}) "
                f"at {t}, spot {spot}, net GEX {gex} Cr/pt."
            ), "Watch the PE wall strikes and whether put OI holds or unwinds after the peak."
        if kind == "pcr_min":
            return (
                f"PCR-OI troughs at {num(r.get('pcr_oi')):.2f} (spot {spot}, "
                f"net GEX {gex} Cr/pt) — the most call-heavy OI balance of the day."
            ), "Watch whether PCR-OI mean-reverts as CE OI unwinds later."
        return (
            f"Last recorded frame at {t}: spot {spot}, net GEX {gex} Cr/pt, "
            f"CE OI {fmt_m(r.get('ce_oi'))}, PE OI {fmt_m(r.get('pe_oi'))}, "
            f"PCR-OI {num(r.get('pcr_oi')):.2f}."
        ), "Compare the closing balance with the opening frame and the CE/PE OI peaks."

    candidates = [
        (0, "Open — first tape frame", "first"),
        (i_min, "Net GEX minimum", "gex_min"),
        (i_max, "Net GEX maximum", "gex_max"),
        (i_ce, "CE OI maximum", "ce_max"),
        (i_pe, "PE OI maximum", "pe_max"),
        (i_pcr, "PCR-OI minimum", "pcr_min"),
        (n - 1, "Close — last tape frame", "last"),
    ]
    seen = {}
    for idx, label, kind in candidates:
        if idx not in seen:
            text, watch = expl(idx, kind)
            seen[idx] = {
                "i": idx,
                "t": fmt_time(dts[idx]),
                "label": label,
                "expl": text,
                "watch": watch,
            }
    # Interim hourly snapshots keep the narration card fresh between the
    # extreme chapters. An hourly frame within 5 frames of an extreme/base
    # chapter is skipped — the extreme chapter wins.
    base_indices = set(seen)
    if dts:
        for hour in (10, 11, 12, 13, 14, 15):
            target = dts[0].replace(hour=hour, minute=0, second=0, microsecond=0)
            idx = bisect.bisect_left(dts, target)
            if idx >= n or idx in seen:
                continue
            if any(abs(idx - b) <= 5 for b in base_indices):
                continue
            text, watch = expl(idx, "hourly")
            seen[idx] = {
                "i": idx,
                "t": fmt_time(dts[idx]),
                "label": f"{hour:02d}:00 — hourly snapshot",
                "expl": text,
                "watch": watch,
            }
    return [seen[k] for k in sorted(seen)]


def compute_hourly(tape, dts):
    by_hour = defaultdict(list)
    for r, dt in zip(tape, dts):
        by_hour[dt.hour].append(r)
    rows = []
    for hour in sorted(by_hour):
        rs = by_hour[hour]
        spots = [num(r.get("spot")) for r in rs]
        pos = sum(1 for r in rs if num(r.get("net_gex")) > 0)
        last = rs[-1]
        rows.append({
            "hour": f"{hour:02d}:00",
            "open": round(spots[0], 2),
            "close": round(spots[-1], 2),
            "low": round(min(spots), 2),
            "high": round(max(spots), 2),
            "mean_gex": round(sum(num(r.get("net_gex")) for r in rs) / len(rs), 2),
            "pct_pos": round(100.0 * pos / len(rs), 1),
            "n": len(rs),
            "ce_oi_end": int(round(num(last.get("ce_oi")))),
            "pe_oi_end": int(round(num(last.get("pe_oi")))),
            "pcr_oi_end": round(num(last.get("pcr_oi")), 2),
            "pcr_vol_end": round(num(last.get("pcr_vol")), 2),
        })
    return rows


def compute_five_min(tape):
    buckets = {"gt5": [], "zero_to5": [], "lt0": []}
    for i in range(max(0, len(tape) - 5)):
        move = abs(num(tape[i + 5].get("spot")) - num(tape[i].get("spot")))
        g = num(tape[i].get("net_gex"))
        if g > 5:
            buckets["gt5"].append(move)
        elif g > 0:
            buckets["zero_to5"].append(move)
        else:
            buckets["lt0"].append(move)
    out = {}
    for k, vals in buckets.items():
        out[k] = {
            "n": len(vals),
            "mean": round(sum(vals) / len(vals), 2) if vals else None,
        }
    return out


def _fmt_basis_1dp(value):
    # Half-up 1dp via Decimal on the repr, so 660.35 displays as 660.4.
    from decimal import Decimal, ROUND_HALF_UP

    return str(Decimal(repr(num(value))).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def compute_highlights(tape, dts, futures_rows, episodes=None, wall_episodes=None):
    """Rule-computed peak/event highlights (no hardcoded frame indices).

    Each entry: frame, time (HH:MM), tag, label, value, marker (short canvas
    label), panel, y (marker value in the primary panel's scale), explain,
    falsify. Entries sharing a frame are merged (both tags kept, primary
    panel = first rule). Sorted by frame.
    """
    n = len(tape)
    raw = []

    def add(i, tag, label, value, marker, panel, y, explain, falsify):
        raw.append({
            "frame": i, "time": fmt_hm(dts[i]), "tag": tag, "label": label,
            "value": value, "marker": marker, "panel": panel, "y": round(num(y), 4),
            "explain": explain, "falsify": falsify,
        })

    def tstr(i):
        return fmt_time(dts[i])

    i = first_argmax(tape, "net_gex")
    add(i, "PEAK_GEX", "Peak net GEX", f"{fmt_signed(tape[i].get('net_gex'))} Cr/pt",
        fmt_signed(tape[i].get("net_gex")), "B", tape[i].get("net_gex"),
        f"Highest net GEX of the session at {tstr(i)} (spot {fmt_pts(tape[i].get('spot'))}). "
        f"Under the recorder convention this is the strongest long-gamma reading of the day.",
        "Recompute argmax(net_gex) over the tape; it must land on this frame and value.")

    i = first_argmin(tape, "net_gex")
    add(i, "TROUGH_GEX", "Trough net GEX", f"{fmt_signed(tape[i].get('net_gex'))} Cr/pt",
        fmt_signed(tape[i].get("net_gex")), "B", tape[i].get("net_gex"),
        f"Lowest net GEX of the session at {tstr(i)} (spot {fmt_pts(tape[i].get('spot'))}). "
        f"Call gamma failed to cover put gamma here under the recorder convention.",
        "Recompute argmin(net_gex) over the tape; it must land on this frame and value.")

    i = first_argmax(tape, "ce_oi")
    add(i, "CE_OI_PEAK", "CE OI peak", fmt_int(tape[i].get("ce_oi")),
        fmt_m(tape[i].get("ce_oi")), "C", num(tape[i].get("ce_oi")) / 1e6,
        f"Call OI peaked at {fmt_int(tape[i].get('ce_oi'))} at {tstr(i)} "
        f"(spot {fmt_pts(tape[i].get('spot'))}, net GEX {fmt_signed(tape[i].get('net_gex'))} Cr/pt), "
        f"then unwound into the close.",
        "Recompute argmax(ce_oi) over the tape; it must land on this frame and value.")

    i = first_argmax(tape, "pe_oi")
    add(i, "PE_OI_PEAK", "PE OI peak", fmt_int(tape[i].get("pe_oi")),
        fmt_m(tape[i].get("pe_oi")), "C", num(tape[i].get("pe_oi")) / 1e6,
        f"Put OI peaked at {fmt_int(tape[i].get('pe_oi'))} at {tstr(i)} "
        f"(spot {fmt_pts(tape[i].get('spot'))}, net GEX {fmt_signed(tape[i].get('net_gex'))} Cr/pt), "
        f"then unwound into the close.",
        "Recompute argmax(pe_oi) over the tape; it must land on this frame and value.")

    # Wall-approach episodes (one highlight per episode, replacing the former
    # single day-high/day-low wall tests).
    for we in wall_episodes or []:
        i = we["extreme"]
        if we["side"] == "call":
            add(i, "WALL_TEST_HIGH", "Call-wall approach",
                f"{fmt_pts(tape[i].get('spot'))} · {we['distance']} pts below call wall {fmt_int(we['wall'])}",
                f"{we['distance']}pts", "A", tape[i].get("spot"),
                f"Call-wall approach {we['start_t']}–{we['end_t']}: extreme spot {fmt_pts(tape[i].get('spot'))} "
                f"at {tstr(i)}, {we['distance']} pts below the {fmt_int(we['wall'])} call wall. "
                f"Spot reaction +5m {fmt_signed(we['reaction5'], 0)} / +15m {fmt_signed(we['reaction15'], 0)} / "
                f"+30m {fmt_signed(we['reaction30'], 0)} pts — verdict {we['verdict']}.",
                "Group tape frames with call_wall−spot ≤ threshold (gap ≤2); extreme = max spot in the group.")
        else:
            add(i, "WALL_TEST_LOW", "Put-wall approach",
                f"{fmt_pts(tape[i].get('spot'))} · {we['distance']} pts above put wall {fmt_int(we['wall'])}",
                f"{we['distance']}pts", "A", tape[i].get("spot"),
                f"Put-wall approach {we['start_t']}–{we['end_t']}: extreme spot {fmt_pts(tape[i].get('spot'))} "
                f"at {tstr(i)}, {we['distance']} pts above the {fmt_int(we['wall'])} put wall. "
                f"Spot reaction +5m {fmt_signed(we['reaction5'], 0)} / +15m {fmt_signed(we['reaction15'], 0)} / "
                f"+30m {fmt_signed(we['reaction30'], 0)} pts — verdict {we['verdict']}.",
                "Group tape frames with spot−put_wall ≤ threshold (gap ≤2); extreme = min spot in the group.")

    i = first_argmin(tape, "pcr_oi")
    add(i, "PCR_OI_MIN", "PCR-OI trough", f"{num(tape[i].get('pcr_oi')):.2f}",
        f"{num(tape[i].get('pcr_oi')):.2f}", "C", tape[i].get("pcr_oi"),
        f"PCR-OI bottomed at {num(tape[i].get('pcr_oi')):.2f} at {tstr(i)} — the most "
        f"call-heavy OI balance of the day (CE OI {fmt_m(tape[i].get('ce_oi'))} vs PE OI {fmt_m(tape[i].get('pe_oi'))}).",
        "Recompute argmin(pcr_oi) over the tape; marker sits on the PCR dashed line (own scale).")

    i = first_argmax(tape, "pcr_oi")
    add(i, "PCR_OI_MAX", "PCR-OI peak", f"{num(tape[i].get('pcr_oi')):.2f}",
        f"{num(tape[i].get('pcr_oi')):.2f}", "C", tape[i].get("pcr_oi"),
        f"PCR-OI peaked at {num(tape[i].get('pcr_oi')):.2f} at {tstr(i)} — the most "
        f"put-heavy OI balance of the day (CE OI {fmt_m(tape[i].get('ce_oi'))} vs PE OI {fmt_m(tape[i].get('pe_oi'))}).",
        "Recompute argmax(pcr_oi) over the tape; marker sits on the PCR dashed line (own scale).")

    # OPEN_OI_SURGE: largest combined CE+PE OI increase over a 5-frame window
    # ending within the first 15 frames (first occurrence wins ties).
    best_i, best_v, best_ce, best_pe = None, None, 0.0, 0.0
    for j in range(5, min(15, n)):
        ce_d = num(tape[j].get("ce_oi")) - num(tape[j - 5].get("ce_oi"))
        pe_d = num(tape[j].get("pe_oi")) - num(tape[j - 5].get("pe_oi"))
        if best_v is None or ce_d + pe_d > best_v:
            best_i, best_v, best_ce, best_pe = j, ce_d + pe_d, ce_d, pe_d
    if best_i is not None:
        add(best_i, "OPEN_OI_SURGE", "Opening OI surge",
            f"CE {fmt_signed(best_ce / 1e6)}M / PE {fmt_signed(best_pe / 1e6)}M over 5 frames",
            f"+{best_v / 1e6:.2f}M", "C", num(tape[best_i].get("ce_oi")) / 1e6,
            f"Largest combined CE+PE OI build in the first 15 frames ends here at {tstr(best_i)}: "
            f"CE +{best_ce / 1e6:.2f}M and PE +{best_pe / 1e6:.2f}M over the prior 5 frames. "
            f"Both sides built OI together into the open rather than one side dominating.",
            "Recompute max over ending frames 5..14 of (CE+PE OI change vs 5 frames earlier); first max wins ties.")

    # UNWIND_BURST: largest 5-frame CE OI drop by ending frame.
    # Panel choice (documented): if the largest 5-frame combined-volume burst
    # ends within 3 frames of the unwind frame, the primary panel is D
    # (volume) and the marker sits on the CE-volume line; otherwise C.
    if n > 5:
        i_unwind, drop = None, None
        for j in range(5, n):
            d = num(tape[j].get("ce_oi")) - num(tape[j - 5].get("ce_oi"))
            if drop is None or d < drop:
                i_unwind, drop = j, d
        vol_windows = []
        for j in range(5, n):
            v = (num(tape[j].get("ce_vol")) - num(tape[j - 5].get("ce_vol"))
                 + num(tape[j].get("pe_vol")) - num(tape[j - 5].get("pe_vol")))
            vol_windows.append((v, j))
        vol_best_v, vol_best_i = None, None
        for v, j in vol_windows:  # first occurrence wins ties
            if vol_best_v is None or v > vol_best_v:
                vol_best_v, vol_best_i = v, j
        unwind_vol = next(v for v, j in vol_windows if j == i_unwind)
        unwind_vol_rank = 1 + sum(1 for v, _j in vol_windows if v > unwind_vol)
        same_burst = abs(vol_best_i - i_unwind) <= 3
        panel = "D" if same_burst else "C"
        y_val = num(tape[i_unwind].get("ce_vol")) / 1e9 if panel == "D" else num(tape[i_unwind].get("ce_oi")) / 1e6
        vol_note = ""
        if unwind_vol_rank <= 3:
            vol_note = (f" The same 5-frame window also ranks #{unwind_vol_rank} for combined "
                        f"traded volume (+{unwind_vol / 1e6:.1f}M), so the marker is on panel D.")
        add(i_unwind, "UNWIND_BURST", "CE OI unwind burst",
            f"CE OI {fmt_signed(drop / 1e6)}M over 5 frames",
            f"{drop / 1e6:.2f}M", panel, y_val,
            f"Largest 5-frame CE OI drop of the day ends here at {tstr(i_unwind)} "
            f"({drop / 1e6:.2f}M in 5 frames; CE OI {fmt_m(tape[i_unwind].get('ce_oi'))}).{vol_note}",
            "Recompute min over ending frames of CE OI change vs 5 frames earlier.")

    # REGIME_SETTLES_*: last GEX sign change after which >=90% of the next
    # 30 frames share the new sign. Skipped silently if none qualifies.
    def gex_sign(v):
        return 1 if v > 0 else (-1 if v < 0 else 0)

    qualifying = []
    for j in range(1, n):
        s = gex_sign(num(tape[j].get("net_gex")))
        if s == 0 or s == gex_sign(num(tape[j - 1].get("net_gex"))):
            continue
        window = list(range(j + 1, min(n, j + 31)))
        if len(window) < 30:
            continue
        share = sum(1 for k in window if gex_sign(num(tape[k].get("net_gex"))) == s) / len(window)
        if share >= 0.9:
            qualifying.append((j, s, share))
    if qualifying:
        j, s, share = qualifying[-1]
        tag = "REGIME_SETTLES_LONG" if s > 0 else "REGIME_SETTLES_SHORT"
        word = "positive" if s > 0 else "negative"
        add(j, tag, "GEX regime settles",
            f"net GEX {fmt_signed(tape[j].get('net_gex'))} Cr/pt · next 30 frames {share * 100:.0f}% {word}",
            fmt_signed(tape[j].get("net_gex")), "B", tape[j].get("net_gex"),
            f"Last GEX sign change of the day that then held: from {tstr(j)} on, "
            f"{share * 100:.0f}% of the next 30 frames stayed {word}. Earlier sign flips "
            f"were not followed by this persistence, so they are not marked.",
            "Recompute sign changes and the >=90%-of-next-30 rule; the last qualifying change wins.")

    # BASIS_PEAK: max futures basis mapped to the nearest tape frame.
    basis_rows = []
    for r in futures_rows or []:
        b = r.get("basis")
        if b is None and r.get("close") is not None and r.get("spot") is not None:
            b = num(r["close"]) - num(r["spot"])
        if b is not None:
            basis_rows.append((num(b), parse_ts(r["t"])))
    if basis_rows:
        best_b, best_bt = None, None
        for b, bt in basis_rows:  # first occurrence wins ties
            if best_b is None or b > best_b:
                best_b, best_bt = b, bt
        i = min(range(n), key=lambda k: abs((dts[k] - best_bt).total_seconds()))
        add(i, "BASIS_PEAK", "Futures basis peak", f"{_fmt_basis_1dp(best_b)} pts",
            _fmt_basis_1dp(best_b), "F", best_b,
            f"Futures basis peaked at {_fmt_basis_1dp(best_b)} pts (futures row {fmt_time(best_bt)}; "
            f"nearest tape frame {tstr(i)}). Context only — panel F is not the hero tape.",
            "Recompute max(basis) over the futures file and map to the nearest tape timestamp.")

    # Merge squeeze episodes into same-frame highlights: the UNWIND_BURST
    # highlight and its CALL_COVERING episode are one event (both tags, marker
    # on panel C's CE OI line); likewise OPEN_OI_SURGE + WRITING_SURGE.
    for h in raw:
        for ep in episodes or []:
            if ep["end"] != h["frame"] or ep["merged_highlight"]:
                continue
            if h["tag"] == "UNWIND_BURST" and ep["type"] == "CALL_COVERING":
                h["tag"] = "CALL_COVERING + UNWIND_BURST"
                h["panel"] = "C"
                h["y"] = round(num(tape[h["frame"]].get("ce_oi")) / 1e6, 4)
                h["explain"] += " " + ep["read"]
                h["falsify"] += " This window is also the detected CALL_COVERING episode (5-frame ΔOI rule)."
                ep["merged_highlight"] = True
            elif h["tag"] == "OPEN_OI_SURGE" and ep["type"] == "WRITING_SURGE":
                h["tag"] = "OPEN_OI_SURGE + WRITING_SURGE"
                h["explain"] += " " + ep["read"]
                ep["merged_highlight"] = True

    # Dedupe same-frame entries: keep both tags, primary panel/value = first.
    by_frame = {}
    for h in raw:
        f = h["frame"]
        if f in by_frame:
            e = by_frame[f]
            e["tag"] += " + " + h["tag"]
            e["label"] += " + " + h["label"]
            e["value"] += " · " + h["value"]
            e["marker"] += " · " + h["marker"]
            e["explain"] += " " + h["explain"]
            e["falsify"] += " " + h["falsify"]
        else:
            by_frame[f] = dict(h)
    return [by_frame[k] for k in sorted(by_frame)]


def compute_checkpoints(tape, dts, frames):
    """Tape row vs embedded frame at checkpoint frames; PASS within rounding."""
    n = len(tape)
    specs = []
    if n:
        specs.append((0, "First frame"))
        for i, r in enumerate(tape):
            if num(r.get("net_gex")) >= 25:
                specs.append((i, "First net GEX ≥ 25"))
                break
        specs.append((first_argmax(tape, "ce_oi"), "CE_OI_PEAK"))
        specs.append((first_argmax(tape, "net_gex"), "PEAK_GEX"))
        specs.append((n - 1, "Last frame"))
    by_frame = {}
    for i, label in specs:
        if i in by_frame:
            by_frame[i]["label"] += " + " + label
        else:
            by_frame[i] = {"frame": i, "label": label}
    tolerances = {"spot": 0.01, "net_gex": 0.01, "pcr_oi": 0.001, "ce_oi": 0.5, "pe_oi": 0.5}
    out = []
    for i in sorted(by_frame):
        t, e = tape[i], frames[i]
        tape_vals = {
            "spot": num(t.get("spot")), "net_gex": num(t.get("net_gex")),
            "pcr_oi": num(t.get("pcr_oi")), "ce_oi": num(t.get("ce_oi")),
            "pe_oi": num(t.get("pe_oi")),
        }
        emb_vals = {
            "spot": num(e.get("spot")), "net_gex": num(e.get("net_gex")),
            "pcr_oi": num(e.get("pcr_oi")), "ce_oi": num(e.get("ce_oi")),
            "pe_oi": num(e.get("pe_oi")),
        }
        ok = all(abs(tape_vals[k] - emb_vals[k]) <= tolerances[k] for k in tolerances)
        out.append({
            "frame": i, "time": fmt_time(dts[i]), "label": by_frame[i]["label"],
            "tape": tape_vals, "embedded": emb_vals,
            "result": "PASS" if ok else "FAIL",
        })
    return out


def compute_episodes(tape, dts, ladder, grid, min_oi=1_500_000):
    """5-frame ΔOI squeeze/covering episodes, greedy non-overlap.

    Candidates: ΔCE ≤ −1.5M (CALL_COVERING), ΔPE ≤ −1.5M (PUT_COVERING) over
    5 frames; WRITING_SURGE = largest combined CE+PE increase ≥ +5M ending
    within the first 15 frames. Greedy: largest |primary Δ| first (ties by
    earliest end frame); a candidate is skipped when its end frame is within
    5 frames (strictly < 5) of an already-picked episode's end frame.
    """
    n = len(tape)
    candidates = []
    for j in range(5, n):
        dce = num(tape[j].get("ce_oi")) - num(tape[j - 5].get("ce_oi"))
        dpe = num(tape[j].get("pe_oi")) - num(tape[j - 5].get("pe_oi"))
        if dce <= -min_oi:
            candidates.append({"type": "CALL_COVERING", "end": j, "dce": dce, "dpe": dpe, "mag": abs(dce)})
        if dpe <= -min_oi:
            candidates.append({"type": "PUT_COVERING", "end": j, "dce": dce, "dpe": dpe, "mag": abs(dpe)})
    # Opening writing surge (separate rule over the first 15 frames).
    best = None
    for j in range(5, min(15, n)):
        dce = num(tape[j].get("ce_oi")) - num(tape[j - 5].get("ce_oi"))
        dpe = num(tape[j].get("pe_oi")) - num(tape[j - 5].get("pe_oi"))
        if dce + dpe >= 5_000_000 and (best is None or dce + dpe > best["mag"]):
            best = {"type": "WRITING_SURGE", "end": j, "dce": dce, "dpe": dpe, "mag": dce + dpe}
    if best is not None:
        candidates.append(best)
    candidates.sort(key=lambda c: (-c["mag"], c["end"], c["type"]))
    picked = []
    for c in candidates:
        if any(abs(c["end"] - p["end"]) < 5 for p in picked):
            continue
        picked.append(c)
    picked.sort(key=lambda c: c["end"])

    episodes = []
    for c in picked:
        start, end = c["end"] - 5, c["end"]
        # Top-3 strikes by ΔOI over the window from the ladder arrays.
        deltas = []
        for si, s in enumerate(grid):
            dce = ladder[end][si][0] - ladder[start][si][0]
            dpe = ladder[end][si][1] - ladder[start][si][1]
            deltas.append((s, dce, dpe))
        if c["type"] == "CALL_COVERING":
            top = sorted(deltas, key=lambda x: x[1])[:3]
            top_label = " · ".join(f"{s} CE {fmt_signed(d / 1e6)}M" for s, d, _dp in top)
            read = (f"Call OI fell {abs(c['dce']) / 1e6:.2f}M in 5 frames while spot moved "
                    f"{fmt_signed(num(tape[end].get('spot')) - num(tape[start].get('spot')), 0)} pts — "
                    f"call positions closed/unwound into {fmt_hm(dts[end])}.")
            honesty = "OI fell = positions closed; long-exit vs writer-exit cannot be distinguished from OI alone."
        elif c["type"] == "PUT_COVERING":
            top = sorted(deltas, key=lambda x: x[2])[:3]
            top_label = " · ".join(f"{s} PE {fmt_signed(d / 1e6)}M" for s, _dc, d in top)
            read = (f"Put OI fell {abs(c['dpe']) / 1e6:.2f}M in 5 frames while spot moved "
                    f"{fmt_signed(num(tape[end].get('spot')) - num(tape[start].get('spot')), 0)} pts — "
                    f"put positions closed/unwound into {fmt_hm(dts[end])}.")
            honesty = "OI fell = positions closed; long-exit vs writer-exit cannot be distinguished from OI alone."
        else:
            top = sorted(deltas, key=lambda x: -(x[1] + x[2]))[:3]
            top_label = " · ".join(f"{s} CE {fmt_signed(dc / 1e6)}M / PE {fmt_signed(dp / 1e6)}M" for s, dc, dp in top)
            read = (f"Both sides built OI into the open: CE {fmt_signed(c['dce'] / 1e6)}M and "
                    f"PE {fmt_signed(c['dpe'] / 1e6)}M over 5 frames ending {fmt_hm(dts[end])} "
                    f"(spot {fmt_signed(num(tape[end].get('spot')) - num(tape[start].get('spot')), 0)} pts).")
            honesty = "OI rose = positions opened; buyer vs writer cannot be distinguished from OI alone."
        # Aftermath: tape spot at end+5/+15/+30 (clamped at the last frame)
        # minus spot at the end frame. Verdict from +15m: <=-20 FELL, >=+20
        # RALLY, else FLAT. Clamped flags end+30 beyond the tape.
        end_spot = num(tape[end].get("spot"))
        def _after(k):
            return round(num(tape[min(n - 1, end + k)].get("spot")) - end_spot, 2)
        after5, after15, after30 = _after(5), _after(15), _after(30)
        verdict = "FELL" if after15 <= -20 else ("RALLY" if after15 >= 20 else "FLAT")
        # Round-15 enrichment: tape CE/PE OI change to end+30 (clamped), GEX
        # trough inside the window, and ΔOI at the wall strikes DURING the
        # window (start->end, ladder arrays; nearest grid strike to the wall
        # level at the episode end frame).
        j30 = min(n - 1, end + 30)
        ce_after30 = int(round(num(tape[j30].get("ce_oi")) - num(tape[end].get("ce_oi"))))
        pe_after30 = int(round(num(tape[j30].get("pe_oi")) - num(tape[end].get("pe_oi"))))
        gex_min_window = round(min(num(tape[k].get("net_gex")) for k in range(start, end + 1)), 2)
        def _wall_delta(wall_key, col):
            wv = num(tape[end].get(wall_key))
            si = min(range(len(grid)), key=lambda s: abs(grid[s] - wv)) if grid else 0
            return int(round(deltas[si][col])) if grid else 0
        wall_pe_delta = _wall_delta("put_wall", 2)
        wall_ce_delta = _wall_delta("call_wall", 1)
        # Absorption heuristic: classification uses ONLY type + after15
        # (rules in order); ce/wall/GEX flags only enrich the reason text.
        if c["type"] == "WRITING_SURGE":
            absorb_label = f"WRITING · spot {verdict.lower()}"
        elif c["type"] == "PUT_COVERING" and after15 >= 20:
            absorb_label = "ABSORBED · bounce"
        elif c["type"] == "PUT_COVERING" and after15 <= -20:
            absorb_label = "NO ABSORPTION · fell"
        elif c["type"] == "CALL_COVERING" and after15 >= 20:
            absorb_label = "SQUEEZE · rally"
        elif c["type"] == "CALL_COVERING" and after15 <= -20:
            absorb_label = "UNWIND · fell"
        else:
            absorb_label = "FLAT · no follow-through"
        _reason_parts = []
        if ce_after30 >= 2_000_000:
            _reason_parts.append(f"CE after30 {fmt_signed(ce_after30 / 1e6)}M (writers pressing)")
        if wall_pe_delta <= -200_000:
            _reason_parts.append(f"wall PE {fmt_signed(wall_pe_delta / 1e6)}M (support unwound)")
        if gex_min_window <= -5:
            _reason_parts.append(f"GEX trough {gex_min_window:.1f} in window")
        absorb_reason = " · ".join(_reason_parts) if _reason_parts else f"after15 {fmt_signed(after15, 0)}pts only signal"
        episodes.append({
            "start": start, "end": end,
            "start_t": fmt_hm(dts[start]), "end_t": fmt_hm(dts[end]),
            "type": c["type"],
            "dce": int(round(c["dce"])), "dpe": int(round(c["dpe"])),
            "spot_delta": round(end_spot - num(tape[start].get("spot")), 2),
            "net_gex_end": round(num(tape[end].get("net_gex")), 2),
            "top_label": top_label,
            "read": read, "honesty": honesty,
            "merged_highlight": False,
            "after5": after5, "after15": after15, "after30": after30,
            "aftermath": verdict, "clamped": bool(end + 30 > n - 1),
            "ce_after30": ce_after30, "pe_after30": pe_after30,
            "gex_min_window": gex_min_window,
            "wall_pe_delta": wall_pe_delta, "wall_ce_delta": wall_ce_delta,
            "absorb_label": absorb_label, "absorb_reason": absorb_reason,
        })
    return episodes


def compute_wall_episodes(tape, dts, grid):
    """Wall-approach episodes and spot reactions.

    Call threshold: call_wall − spot ≤ max(150, 1.5×spacing); put threshold:
    spot − put_wall ≤ max(300, 3×spacing), spacing = grid step. Qualifying
    tape frames grouped when the gap between successive qualifying frames
    is ≤2 frames. Reaction = spot change at +5/+15/+30 frames (clamped).
    """
    n = len(tape)
    spacing = 100.0
    if len(grid) > 1:
        diffs = [grid[i + 1] - grid[i] for i in range(len(grid) - 1)]
        spacing = float(statistics.median(diffs))
    call_thresh = max(150.0, 1.5 * spacing)
    put_thresh = max(300.0, 3.0 * spacing)

    def group(idxs):
        eps = []
        for i in idxs:
            if eps and i - eps[-1][-1] <= 2:
                eps[-1].append(i)
            else:
                eps.append([i])
        return eps

    def reaction(ext, k):
        j = min(n - 1, ext + k)
        return round(num(tape[j].get("spot")) - num(tape[ext].get("spot")), 2)

    def oi_after30(ext, key):
        j = min(n - 1, ext + 30)
        return int(round(num(tape[j].get(key)) - num(tape[ext].get(key))))

    out = []
    call_idxs = [i for i, r in enumerate(tape) if num(r.get("call_wall")) - num(r.get("spot")) <= call_thresh]
    for ep in group(call_idxs):
        ext = max(ep, key=lambda i: num(tape[i].get("spot")))
        breached = any(num(tape[i].get("spot")) >= num(tape[i].get("call_wall")) for i in range(ep[0], ep[-1] + 1))
        r30 = reaction(ext, 30)
        verdict = "BREACHED" if breached else ("REJECTED" if r30 <= -100 else ("HELD-BOUNCED" if r30 < 0 else "UNRESOLVED"))
        out.append({
            "side": "call", "start": ep[0], "end": ep[-1],
            "start_t": fmt_hm(dts[ep[0]]), "end_t": fmt_hm(dts[ep[-1]]),
            "extreme": ext, "extreme_t": fmt_hm(dts[ext]),
            "extreme_spot": round(num(tape[ext].get("spot")), 2),
            "distance": int(round(num(tape[ext].get("call_wall")) - num(tape[ext].get("spot")))),
            "wall": round(num(tape[ext].get("call_wall")), 2),
            "reaction5": reaction(ext, 5), "reaction15": reaction(ext, 15), "reaction30": r30,
            "ce_after30": oi_after30(ext, "ce_oi"), "pe_after30": oi_after30(ext, "pe_oi"),
            "verdict": verdict, "threshold": round(call_thresh, 2),
        })
    put_idxs = [i for i, r in enumerate(tape) if num(r.get("spot")) - num(r.get("put_wall")) <= put_thresh]
    for ep in group(put_idxs):
        ext = min(ep, key=lambda i: num(tape[i].get("spot")))
        breached = any(num(tape[i].get("spot")) <= num(tape[i].get("put_wall")) for i in range(ep[0], ep[-1] + 1))
        r30 = reaction(ext, 30)
        verdict = "BREACHED" if breached else ("HELD-BOUNCED" if r30 >= 25 else "UNRESOLVED")
        out.append({
            "side": "put", "start": ep[0], "end": ep[-1],
            "start_t": fmt_hm(dts[ep[0]]), "end_t": fmt_hm(dts[ep[-1]]),
            "extreme": ext, "extreme_t": fmt_hm(dts[ext]),
            "extreme_spot": round(num(tape[ext].get("spot")), 2),
            "distance": int(round(num(tape[ext].get("spot")) - num(tape[ext].get("put_wall")))),
            "wall": round(num(tape[ext].get("put_wall")), 2),
            "reaction5": reaction(ext, 5), "reaction15": reaction(ext, 15), "reaction30": r30,
            "ce_after30": oi_after30(ext, "ce_oi"), "pe_after30": oi_after30(ext, "pe_oi"),
            "verdict": verdict, "threshold": round(put_thresh, 2),
        })
    out.sort(key=lambda e: e["extreme"])
    return out


def _band_ranges(n_strikes, n_bands=12):
    """Contiguous as-equal-count strike index ranges partitioning the grid."""
    if n_strikes <= 0:
        return []
    nb = min(n_bands, n_strikes)
    base, rem = divmod(n_strikes, nb)
    out, start = [], 0
    for bi in range(nb):
        cnt = base + (1 if bi < rem else 0)
        out.append((start, start + cnt - 1))
        start += cnt
    return out


def compute_heat_maxes(ladder, grid):
    """Panel G normalisation maxima (per-strike and 12-band, Δ5f and since-open)."""
    n = len(ladder)
    nS = len(grid)
    bands = _band_ranges(nS, 12)
    band_of = [0] * nS
    for bi, (a, b) in enumerate(bands):
        for s in range(a, b + 1):
            band_of[s] = bi
    heat = heat_band = since = since_band = 1
    if not n or not nS:
        return {"heat_max": heat, "heat_band_max": heat_band,
                "heat_since_open_max": since, "heat_band_since_open_max": since_band}
    open_row = ladder[0]
    for i in range(n):
        base = ladder[max(0, i - 5)]
        band5 = [0] * len(bands)
        band_since = [0] * len(bands)
        for s in range(nS):
            cell = ladder[i][s]
            if not cell:
                continue
            d5 = (cell[0] - base[s][0]) + (cell[1] - base[s][1]) if base[s] else 0
            ds = (cell[0] - open_row[s][0]) + (cell[1] - open_row[s][1]) if open_row[s] else 0
            heat = max(heat, abs(d5))
            since = max(since, abs(ds))
            band5[band_of[s]] += d5
            band_since[band_of[s]] += ds
        heat_band = max([heat_band] + [abs(v) for v in band5])
        since_band = max([since_band] + [abs(v) for v in band_since])
    return {"heat_max": int(heat), "heat_band_max": int(heat_band),
            "heat_since_open_max": int(since), "heat_band_since_open_max": int(since_band)}


def _heat_pct_thresholds(absvals):
    """[p50,p75,p90,p95,p99,max] over NONZERO |v|, nearest-rank ceil(p*n)-1."""
    s = sorted(int(round(v)) for v in absvals if v)
    if not s:
        return [0, 0, 0, 0, 0, 0]
    def q(p):
        return s[max(0, math.ceil(p * len(s)) - 1)]
    return [q(0.5), q(0.75), q(0.9), q(0.95), q(0.99), s[-1]]


def compute_heat_extremes(ladder, grid, dts=None):
    """Panel G round-12 metadata: day extremes, percentiles, Δ5f column moments
    and the top-5 writing/covering events table data (per mode, from the ladder).

    Extremes are the first-occurrence max (writing) / min (covering) cell per
    mode. Events are greedy: largest-first (ties by earliest frame, then strike);
    a cell is skipped when a listed event sits within 5 frames (|Δframe| <= 5)
    at the same strike. Only strictly positive/negative cells are listed, so a
    mode with no covering cell (e.g. every since-open cell net-wrote) has an
    empty covering list. Percentiles use nonzero |v| (nearest-rank), per-strike
    and band-sum distributions separately. Column extremes are the max/min
    column-summed net Δ5f frame (first occurrence).
    """
    n = len(ladder)
    nS = len(grid)
    bands = _band_ranges(nS, 12)
    band_of = [0] * nS
    for bi, (a, b) in enumerate(bands):
        for s in range(a, b + 1):
            band_of[s] = bi
    times = [fmt_hm(dt) for dt in dts] if dts else [""] * n
    best = {"d5": {"write": None, "cover": None}, "since": {"write": None, "cover": None}}
    cells = {"d5": [], "since": []}
    band_cells = {"d5": [], "since": []}
    col_sums = []
    if not n or not nS:
        empty = {"frame": 0, "strike": int(grid[0]) if grid else 0, "value": 0}
        return {
            "heat_extremes": {"d5": {"write": dict(empty), "cover": dict(empty)},
                              "since": {"write": dict(empty), "cover": dict(empty)}},
            "heat_pct": {"d5": [0] * 6, "since": [0] * 6},
            "heat_pct_band": {"d5": [0] * 6, "since": [0] * 6},
            "heat_column_extremes": [{"frame": 0, "value": 0}, {"frame": 0, "value": 0}],
            "heat_events": {"d5": {"write": [], "cover": []}, "since": {"write": [], "cover": []}},
        }
    open_row = ladder[0]
    for i in range(n):
        base5 = ladder[max(0, i - 5)]
        band5 = [0] * len(bands)
        band_since = [0] * len(bands)
        col_total = 0
        for s in range(nS):
            cell = ladder[i][s]
            b5 = base5[s]
            bo = open_row[s]
            if not cell or not b5 or not bo:
                continue
            v5 = (cell[0] - b5[0]) + (cell[1] - b5[1])
            vs = (cell[0] - bo[0]) + (cell[1] - bo[1])
            cells["d5"].append((int(v5), i, s))
            cells["since"].append((int(vs), i, s))
            band5[band_of[s]] += v5
            band_since[band_of[s]] += vs
            col_total += v5
            for mode, v in (("d5", v5), ("since", vs)):
                if best[mode]["write"] is None or v > best[mode]["write"][0]:
                    best[mode]["write"] = (int(v), i, s)
                if best[mode]["cover"] is None or v < best[mode]["cover"][0]:
                    best[mode]["cover"] = (int(v), i, s)
        band_cells["d5"].extend(band5)
        band_cells["since"].extend(band_since)
        col_sums.append(int(col_total))

    def extreme_entry(mode, side):
        v, f, s = best[mode][side]
        return {"frame": int(f), "strike": int(grid[s]), "value": int(v)}

    def top_events(mode, side):
        pool = cells[mode]
        if side == "write":
            ordered = sorted((c for c in pool if c[0] > 0), key=lambda c: (-c[0], c[1], c[2]))
        else:
            ordered = sorted((c for c in pool if c[0] < 0), key=lambda c: (c[0], c[1], c[2]))
        picked = []
        for v, f, s in ordered:
            if any(s == ps and abs(f - pf) <= 5 for _pv, pf, ps in picked):
                continue
            picked.append((v, f, s))
            if len(picked) >= 5:
                break
        return [{"frame": int(f), "time": times[f], "strike": int(grid[s]), "value": int(v)}
                for v, f, s in picked]

    col_max_i = max(range(n), key=lambda i: col_sums[i]) if n else 0
    # first occurrence of the max/min column sums (max() above keeps first max tie
    # by scanning order only for equal keys via max returning first maximal item).
    col_max_v = col_sums[col_max_i]
    col_min_i = min(range(n), key=lambda i: col_sums[i]) if n else 0
    col_min_v = col_sums[col_min_i]
    return {
        "heat_extremes": {
            "d5": {"write": extreme_entry("d5", "write"), "cover": extreme_entry("d5", "cover")},
            "since": {"write": extreme_entry("since", "write"), "cover": extreme_entry("since", "cover")},
        },
        "heat_pct": {
            "d5": _heat_pct_thresholds([abs(v) for v, _f, _s in cells["d5"]]),
            "since": _heat_pct_thresholds([abs(v) for v, _f, _s in cells["since"]]),
        },
        "heat_pct_band": {
            "d5": _heat_pct_thresholds([abs(v) for v in band_cells["d5"]]),
            "since": _heat_pct_thresholds([abs(v) for v in band_cells["since"]]),
        },
        "heat_column_extremes": [
            {"frame": int(col_max_i), "value": int(col_max_v)},
            {"frame": int(col_min_i), "value": int(col_min_v)},
        ],
        "heat_events": {
            "d5": {"write": top_events("d5", "write"), "cover": top_events("d5", "cover")},
            "since": {"write": top_events("since", "write"), "cover": top_events("since", "cover")},
        },
    }


def build_embed_dataset(sym, date_str, episode_min_oi, primary_sym):
    """Full per-symbol dataset for embedded (non-primary) symbols.

    Mirrors the primary inline build: aligned chain/greeks ladder (5-tuples),
    OHLC candles, chapters, episodes, wall episodes, highlights, checkpoints
    (loud BuildError on recompute/checkpoint mismatch), futures strip and the
    other-symbol confluence lane. Returns None when the tape is absent.
    """
    paths = symbol_paths(sym, date_str)
    tape_path = paths["tape"]
    if not tape_path.exists():
        return None
    pairs = sorted(((parse_ts(r["t"]), r) for r in load_jsonl(tape_path)), key=lambda p: p[0])
    dts = [p[0] for p in pairs]
    tape = [p[1] for p in pairs]
    n = len(tape)
    chain = load_jsonl(paths["chain"]) if paths["chain"].exists() else []
    greeks = load_jsonl(paths["greeks"]) if paths["greeks"].exists() else []
    chain_dts = [parse_ts(r["t"]) for r in chain]
    greeks_dts = [parse_ts(r["t"]) for r in greeks]
    median_spot = statistics.median(num(r.get("spot")) for r in tape)
    all_strikes = []
    for fr in chain:
        all_strikes.extend(num(row[0]) for row in fr.get("rows", []))
    if not all_strikes:
        for fr in greeks:
            all_strikes.extend(num(row.get("strike")) for row in fr.get("rows", []))
    grid = derive_grid(all_strikes, median_spot)
    spots_by_minute = {}
    for fr, fdt in sorted(zip(chain, chain_dts), key=lambda p: p[1]):
        if fr.get("spot") is not None:
            spots_by_minute.setdefault(fmt_hm(fdt), []).append(num(fr["spot"]))
    frames, ladder = [], []
    max_gex_err, gex_checked, ohlc_synthesized = 0.0, 0, 0
    for dt, r in zip(dts, tape):
        spot = num(r.get("spot"))
        mv = spots_by_minute.get(fmt_hm(dt))
        if mv:
            ohlc = [round(mv[0], 2), round(max(mv), 2), round(min(mv), 2), round(mv[-1], 2)]
        else:
            ohlc_synthesized += 1
            ohlc = [round(spot, 2)] * 4
        ci = bisect.bisect_right(chain_dts, dt) - 1 if chain_dts else -1
        gi = bisect.bisect_right(greeks_dts, dt) - 1 if greeks_dts else -1
        cmap = {}
        if 0 <= ci < len(chain):
            for row in chain[ci].get("rows", []):
                cmap[int(round(num(row[0])))] = (num(row[2]), num(row[5]), num(row[3]), num(row[6]))
        gmap = {}
        if 0 <= gi < len(greeks):
            for row in greeks[gi].get("rows", []):
                ce = row.get("ce") or {}
                pe = row.get("pe") or {}
                gmap[int(round(num(row.get("strike"))))] = (num(ce.get("gamma")), num(pe.get("gamma")))
        frame_ladder = []
        for s in grid:
            ce_oi, pe_oi, ce_vol_s, pe_vol_s = cmap.get(s, (0.0, 0.0, 0.0, 0.0))
            gc, gp = gmap.get(s, (0.0, 0.0))
            net = round((gc * ce_oi - gp * pe_oi) * spot / 1e7, 2) if (s in cmap and s in gmap) else 0.0
            frame_ladder.append([int(round(ce_oi)), int(round(pe_oi)), net,
                                 int(round(ce_vol_s)), int(round(pe_vol_s))])
        ladder.append(frame_ladder)
        call_gex = put_gex = 0.0
        for s, (gc, gp) in gmap.items():
            if s in cmap:
                call_gex += gc * cmap[s][0] * spot / 1e7
                put_gex += gp * cmap[s][1] * spot / 1e7
        if gmap and cmap:
            max_gex_err = max(max_gex_err, abs(round(call_gex - put_gex, 2) - num(r.get("net_gex"))))
            gex_checked += 1
        flip = r.get("flip")
        frames.append({
            "t": fmt_time(dt), "spot": round(spot, 2),
            "ce_oi": int(round(num(r.get("ce_oi")))), "pe_oi": int(round(num(r.get("pe_oi")))),
            "ce_vol": int(round(num(r.get("ce_vol")))), "pe_vol": int(round(num(r.get("pe_vol")))),
            "pcr_oi": round(num(r.get("pcr_oi")), 4), "pcr_vol": round(num(r.get("pcr_vol")), 4),
            "max_pain": round(num(r.get("max_pain")), 2),
            "flip": (round(num(flip), 2) if flip is not None else None),
            "net_gex": round(num(r.get("net_gex")), 2),
            "call_gex": round(call_gex, 2), "put_gex": round(put_gex, 2),
            "call_wall": round(num(r.get("call_wall")), 2), "put_wall": round(num(r.get("put_wall")), 2),
            "atm_ce_iv": (round(num(r.get("atm_ce_iv")), 2) if r.get("atm_ce_iv") is not None else None),
            "atm_pe_iv": (round(num(r.get("atm_pe_iv")), 2) if r.get("atm_pe_iv") is not None else None),
            "ohlc": ohlc,
        })
    # Embed symbols: recompute divergence is reported in meta/stdout, not fatal
    # (only the primary dataset asserts loudly in main()). NIFTY's recorder
    # net_gex does not reproduce from its greeks file under the SENSEX formula.
    if greeks and max_gex_err >= 0.15:
        print(f"WARNING {sym}: max|recomputed-tape net_gex| = {max_gex_err:.2f} Cr/pt (>0.15); "
              f"Panel B components use the per-strike formula while the net line uses tape net_gex")
    episodes = compute_episodes(tape, dts, ladder, grid, episode_min_oi)
    wall_episodes = compute_wall_episodes(tape, dts, grid)
    chapters = build_chapters(tape, dts)
    futures_rows = load_jsonl(paths["futures"]) if paths["futures"].exists() else []
    futures = []
    futures_basis_n = 0
    for r in futures_rows:
        basis = r.get("basis")
        if basis is None and r.get("close") is not None and r.get("spot") is not None:
            basis = num(r["close"]) - num(r["spot"])
        if basis is None:
            continue
        futures_basis_n += 1
        futures.append([frame_index_at_or_before(dts, parse_ts(r["t"])), round(num(basis), 2),
                        round(num(r.get("close")), 2), int(round(num(r.get("oi"))))])
    checkpoints = compute_checkpoints(tape, dts, frames)
    if any(c["result"] != "PASS" for c in checkpoints):
        raise BuildError(f"{sym}: checkpoint self-verification FAILED")
    highlights = compute_highlights(tape, dts, futures_rows, episodes, wall_episodes)
    # Confluence = the other embedded symbol (primary preferred).
    others = [primary_sym] if sym != primary_sym else ["NIFTY", "SENSEX"]
    confluence = []
    for other in others:
        if other == sym:
            continue
        opath = symbol_paths(other, date_str)["tape"]
        if not opath.exists():
            continue
        for r in load_jsonl(opath):
            if r.get("spot") is None:
                continue
            confluence.append([frame_index_at_or_before(dts, parse_ts(r["t"])),
                               round(num(r.get("spot")), 2), round(num(r.get("net_gex")), 2),
                               round(num(r.get("pcr_oi")), 4)])
        break
    present = {dt.hour * 60 + dt.minute for dt in dts}
    grid_minutes = list(range(9 * 60 + 15, 15 * 60 + 39 + 1))
    missing = [m for m in grid_minutes if m not in present]
    candle_hi = max(f["ohlc"][1] for f in frames) if frames else 0.0
    candle_lo = min(f["ohlc"][2] for f in frames) if frames else 0.0
    panel_a_domain = [round(min(candle_lo, min(num(r.get("put_wall")) for r in tape),
                                 min(num(r.get("max_pain")) for r in tape)) - 60, 2),
                      round(max(candle_hi, max(num(r.get("call_wall")) for r in tape),
                                max(num(r.get("max_pain")) for r in tape)) + 60, 2)]
    gaps_n = 0
    if paths["gaps"].exists():
        gaps_n = sum(1 for line in paths["gaps"].read_text().splitlines() if line.strip())
    heat_meta = compute_heat_maxes(ladder, grid)
    heat_extra = compute_heat_extremes(ladder, grid, dts)
    meta = {
        **heat_meta,
        **heat_extra,
        "symbol": sym, "date": date_str,
        "expiry": str(tape[0].get("expiry") or (chain[0].get("expiry") if chain else "—")),
        "frames": n, "panel_a_domain": panel_a_domain,
        "ohlc_day_high": round(candle_hi, 2), "ohlc_day_low": round(candle_lo, 2),
        "ohlc_synthesized": ohlc_synthesized,
        "median_spot": round(median_spot, 2),
        "spot_min": round(min(num(r.get("spot")) for r in tape), 2),
        "spot_max": round(max(num(r.get("spot")) for r in tape), 2),
        "net_gex_min": round(min(num(r.get("net_gex")) for r in tape), 2),
        "net_gex_max": round(max(num(r.get("net_gex")) for r in tape), 2),
        "degraded": sum(1 for r in tape if r.get("gex_degraded")), "gaps": gaps_n,
        "missing_minutes": [f"{m // 60:02d}:{m % 60:02d}" for m in missing],
        "missing_ranges": group_ranges(missing),
        "max_gex_err": round(max_gex_err, 4),
        "chain_frames": len(chain), "greeks_frames": len(greeks),
        "futures_rows": len(futures_rows), "futures_basis_n": futures_basis_n,
        "has_chain": bool(chain), "has_greeks": bool(greeks),
        "has_futures": futures_basis_n > 0,
        "atm_iv_available": any(r.get("atm_ce_iv") is not None for r in tape),
        "first_t": fmt_time(dts[0]) if dts else "—", "last_t": fmt_time(dts[-1]) if dts else "—",
    }
    return {
        "meta": meta, "strikes": grid, "frames": frames, "ladder": ladder,
        "chapters": chapters, "highlights": highlights, "checkpoints": checkpoints,
        "episodes": episodes, "wall_episodes": wall_episodes,
        "futures": futures, "confluence": confluence, "hourly": [],
    }


def build_compare_frames(sym, date_str):
    """Light prev-day tape series for the compare ghost (spot/GEX/OI only)."""
    path = symbol_paths(sym, date_str)["tape"]
    if not path.exists():
        return []
    rows = sorted(((parse_ts(r["t"]), r) for r in load_jsonl(path)), key=lambda p: p[0])
    return [{
        "t": fmt_time(dt), "spot": round(num(r.get("spot")), 2),
        "net_gex": round(num(r.get("net_gex")), 2),
        "ce_oi": int(round(num(r.get("ce_oi")))), "pe_oi": int(round(num(r.get("pe_oi")))),
    } for dt, r in rows]


def frame_index_at_or_before(frame_dts, dt):
    idx = bisect.bisect_right(frame_dts, dt) - 1
    return max(0, min(len(frame_dts) - 1, idx))


PAGE_TEMPLATE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>__TITLE__</title>
<style>
:root{
  --bg:#000;--surface:#13161C;--alt:#1F242D;--border:#2C313B;
  --text:#E8E8E8;--muted:#9B9B9B;--dim:#AEB6C2;
  --primary:#FFB020;--info:#63B3FF;--green:#2FE08A;--red:#FF5C6C;--violet:#B79CFF;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,Helvetica,Arial,sans-serif
}
*{box-sizing:border-box}
html{background:var(--bg);scroll-padding-top:150px}
body{margin:0;background:var(--bg);color:var(--text);font:13px/1.55 var(--sans);-webkit-font-smoothing:antialiased;overflow-x:clip;max-width:100%}
a{color:var(--info);text-decoration:none}
a:hover{text-decoration:underline}
code{font-family:var(--mono);font-size:.94em;color:#D5D5D5}
.top{position:sticky;top:0;z-index:70;background:#050608;border-bottom:1px solid var(--border)}
.top-in{max-width:1560px;margin:0 auto;padding:0 20px;height:46px;display:flex;align-items:center;gap:14px;min-width:0}
.brand{display:flex;align-items:baseline;gap:7px;white-space:nowrap;color:var(--text);font:600 11px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase}
.brand span{color:var(--primary);font-weight:500;letter-spacing:.04em}
.brand:hover{text-decoration:none;color:#fff}
.nav{display:flex;align-items:center;gap:1px;flex:1;min-width:0;overflow-x:auto;scrollbar-width:none;overscroll-behavior-x:contain}
.nav::-webkit-scrollbar{display:none}
.nav a{color:var(--muted);font-size:12px;line-height:1;padding:7px 9px;border-radius:4px;white-space:nowrap;flex:0 0 auto}
.nav a:hover{color:var(--text);background:var(--alt);text-decoration:none}
.top-link{color:var(--muted);font:600 10px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;white-space:nowrap;padding:6px 0}
.top-link:hover{color:var(--text);text-decoration:none}
.page{max-width:1560px;margin:0 auto;padding:20px 20px 56px;min-width:0}
.kicker{font:600 10px/1 var(--mono);letter-spacing:.16em;text-transform:uppercase;color:var(--primary)}
h1{font-size:28px;line-height:1.18;letter-spacing:-.02em;margin:9px 0 8px;font-weight:650}
h2{font-size:21px;line-height:1.25;letter-spacing:-.01em;margin:8px 0 6px;font-weight:640}
h3{font-size:13px;line-height:1.3;letter-spacing:.02em;margin:0;font-weight:640}
.lede{color:var(--muted);font-size:13px;max-width:112ch;margin:0 0 14px}
.lede b{color:var(--text);font-weight:600}
.badges{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 14px}
.badge{font:600 9.5px/1 var(--mono);letter-spacing:.09em;text-transform:uppercase;color:#BDBDBD;border:1px solid var(--border);border-radius:4px;padding:5px 7px;background:var(--surface)}
.badge.hot{color:var(--primary);border-color:rgba(255,176,32,.45);background:rgba(255,176,32,.07)}
.transport{position:sticky;top:46px;z-index:65;background:#050608;border-top:1px solid var(--border);border-bottom:1px solid var(--border)}
.transport-in{max-width:1560px;margin:0 auto;padding:10px 20px 12px}
.transport-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.btn{background:var(--alt);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:7px 11px;font:600 12px/1 var(--sans);cursor:pointer;white-space:nowrap}
.btn:hover{border-color:#3D4452;background:#232936}
.btn:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.btn.primary{background:var(--primary);border-color:var(--primary);color:#140D02;min-width:96px}
.btn.primary:hover{background:#E8A23E}
.btn[aria-pressed="true"]{background:rgba(255,176,32,.16);border-color:rgba(255,176,32,.6);color:var(--primary)}
.btn.toggle{font-family:var(--mono);font-size:11px}
select{background:var(--alt);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:6px 8px;font:12px var(--sans)}
select:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
input[type="range"]{flex:1 1 220px;min-width:140px;accent-color:var(--primary);height:28px}
.clock{font:600 19px/1 var(--mono);color:var(--text);letter-spacing:.02em;white-space:nowrap}
.clock .frame{color:var(--dim);font-size:12px;font-weight:500;margin-left:8px}
.loop-lab{display:flex;align-items:center;gap:6px;color:var(--muted);font-size:12px;white-space:nowrap;cursor:pointer}
.keys-hint{color:var(--dim);font-size:11px;white-space:nowrap}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:9px}
.chip{background:var(--surface);color:var(--muted);border:1px solid var(--border);border-radius:999px;padding:5px 10px;font:600 10.5px/1.2 var(--mono);cursor:pointer;max-width:100%;text-align:left}
.chip:hover{color:var(--text);border-color:#3D4452}
.chip:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.chip.is-active{color:var(--primary);border-color:rgba(255,176,32,.55);background:rgba(255,176,32,.08)}
.hl-bar{display:flex;align-items:center;gap:10px;padding:8px 0 2px;min-width:0}
.hl-legend{flex:none;color:var(--dim);font-size:10.5px;line-height:1.4;white-space:nowrap}
.hl-legend .dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin:0 3px 0 8px;vertical-align:-1px}
.hl-legend .dot:first-child{margin-left:0}
.hl-chips{display:flex;gap:6px;overflow-x:auto;flex-wrap:nowrap;padding:2px 2px 6px;min-width:0;scrollbar-width:thin}
.hl-chip{flex:none;white-space:nowrap}
.hl-chip.is-active{color:var(--text);border-color:var(--primary);outline:2px solid var(--primary);outline-offset:1px;background:var(--alt)}
.hl-badge{display:inline-block;font:600 9px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;padding:4px 7px;border-radius:4px;border:1px solid;margin-left:8px;vertical-align:2px}
.hl-badge[hidden]{display:none}
.pass{color:#86D6A9;font-weight:700}
.fail{color:#F3A7AC;font-weight:700}
.spark{width:100%;height:26px;display:block;margin-top:6px;background:#0B0D11;border:1px solid #1B1F26;border-radius:4px}
.balance-bar{display:flex;align-items:center;gap:10px;margin:0 0 12px;min-width:0}
.bb-lab{color:var(--muted);font-size:11px;white-space:nowrap}
.bb-lab b{color:var(--text);font-family:var(--mono);font-size:11.5px}
.bb-track{position:relative;flex:1;height:10px;border-radius:5px;background:var(--green);overflow:hidden;min-width:60px}
.bb-ce{position:absolute;left:0;top:0;bottom:0;background:var(--red);width:50%}
.bb-tick{position:absolute;left:50%;top:0;bottom:0;width:2px;margin-left:-1px;background:var(--text)}
.bb-mid{color:var(--dim);font:11px var(--mono);white-space:nowrap}
#tooltip{position:fixed;z-index:120;max-width:300px;background:#101318;border:1px solid var(--border);border-radius:8px;padding:9px 11px;font:11.5px/1.5 var(--mono);color:#D2D2D2;pointer-events:none;box-shadow:0 8px 24px rgba(0,0,0,.55)}
#tooltip b{color:var(--text)}
#tooltip .tt-dim{color:var(--dim)}
#tooltip .tt-amber{color:#FFB020}
.hl-bar{display:flex;align-items:center;gap:10px;padding:8px 0 2px;min-width:0}
.hl-legend{flex:none;color:var(--dim);font-size:10.5px;line-height:1.4;white-space:nowrap}
.hl-legend .dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin:0 3px 0 8px;vertical-align:-1px}
.hl-legend .dot:first-child{margin-left:0}
.hl-chips{display:flex;gap:6px;overflow-x:auto;flex-wrap:nowrap;padding:2px 2px 6px;min-width:0;scrollbar-width:thin}
.hl-chip{flex:none;white-space:nowrap}
.hl-chip.is-active{color:var(--text);border-color:var(--primary);outline:2px solid var(--primary);outline-offset:1px;background:var(--alt)}
.hl-badge{display:inline-block;font:600 9px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;padding:4px 7px;border-radius:4px;border:1px solid;margin-left:8px;vertical-align:2px}
.hl-badge[hidden]{display:none}
.pass{color:#86D6A9;font-weight:700}
.fail{color:#F3A7AC;font-weight:700}
.kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:1px;background:var(--border);border:1px solid var(--border);border-radius:10px;overflow:hidden;margin:16px 0 14px}
.kpi{background:var(--surface);padding:10px 12px 11px;min-width:0}
.kpi .k{font:600 9px/1.2 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
.kpi .v{font:600 15px/1.35 var(--mono);margin-top:5px;letter-spacing:-.01em;overflow-wrap:anywhere}
.kpi .s{color:var(--dim);font-size:11px;margin-top:2px;line-height:1.4}
.pill{display:inline-block;font:600 8.5px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;padding:4px 6px;border-radius:4px;border:1px solid;margin-left:7px;vertical-align:2px;white-space:nowrap}
.pill-long{color:#86D6A9;border-color:rgba(47,224,138,.5);background:rgba(47,224,138,.12)}
.pill-short{color:#F3A7AC;border-color:rgba(255,92,108,.5);background:rgba(255,92,108,.12)}
.pill-flat{color:var(--muted);border-color:var(--border);background:var(--alt)}
.narration{border:1px solid var(--border);border-left:3px solid var(--primary);background:var(--surface);border-radius:8px;padding:12px 16px;margin:0 0 16px;min-height:96px}
.narration .when{font:600 10px/1.3 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--primary)}
.narration h3{font-size:16px;margin:6px 0 4px}
.narration p{margin:0 0 5px;color:#C9C9C9;font-size:12.5px;max-width:135ch}
.narration .watch{color:var(--muted)}
.narration .watch b{color:var(--text);font-weight:600}
.panel{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:13px 14px 10px;margin:0 0 14px;min-width:0}
.panel-hd{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:8px}
.panel-hd .legend{color:var(--dim);font-size:11px;line-height:1.5}
.panel-hd .legend b{color:var(--muted);font-weight:600}
.fs-btn{flex:none;width:24px;height:24px;line-height:1;padding:0;background:var(--alt);color:var(--muted);border:1px solid var(--border);border-radius:6px;font-size:13px;cursor:pointer}
.fs-btn:hover{color:var(--text);border-color:#3D4452}
.fs-btn:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.fs-target:fullscreen{background:#000;display:flex;flex-direction:column;padding:14px;overflow:hidden}
.fs-target:fullscreen .canvas-wrap{flex:1;min-height:0;position:relative}
.fs-target:fullscreen canvas.chart{position:absolute;inset:0;width:100% !important;height:100% !important}
.fs-target.fs-fallback{position:fixed;inset:0;z-index:9998;background:#000;display:flex;flex-direction:column;padding:14px;overflow:hidden}
.fs-target.fs-fallback .canvas-wrap{flex:1;min-height:0;position:relative}
.fs-target.fs-fallback canvas.chart{position:absolute;inset:0;width:100% !important;height:100% !important}
.sw{display:inline-block;width:9px;height:9px;border-radius:2px;margin:0 3px 0 10px;vertical-align:-1px}
.sw:first-child{margin-left:0}
canvas.chart{width:100%;display:block;background:#0B0D11;border:1px solid #1B1F26;border-radius:6px}
.ctx-lab{font:600 9px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--violet);border:1px solid rgba(183,156,255,.4);border-radius:4px;padding:4px 6px;background:rgba(183,156,255,.08)}
.mini-chip{display:inline-block;font:600 9px/1 var(--mono);letter-spacing:.06em;text-transform:uppercase;border:1px solid var(--border);border-radius:4px;padding:3px 6px;margin-left:6px;white-space:nowrap;vertical-align:1px}
.heat-scale{display:inline-flex;align-items:flex-start;gap:4px;font:9px var(--mono);color:var(--muted);white-space:nowrap;flex:none}
.hm-end{font:600 11px var(--mono);color:#D8DEE8;white-space:nowrap;padding-top:13px;flex:none}
#hm-min{text-align:right}
#hm-max{text-align:left}
.hm-bar{position:relative;width:124px;height:24px;flex:0 1 124px;min-width:60px}
.hm-grad2{position:absolute;left:0;right:0;top:1px;height:9px;border-radius:3px;border:1px solid var(--border);background:linear-gradient(90deg,#FF6E3C,#0B0D11 50%,#2DB4DC)}
.hm-mark{position:absolute;top:0;width:1px;height:11px;background:rgba(232,232,232,.7)}
.hm-tick{position:absolute;top:13px;font:8px var(--mono);color:var(--muted);transform:translateX(-50%);white-space:nowrap}
#hm-mid{font-size:11px;font-weight:600;color:#D8DEE8}
.heat-ext-row{cursor:pointer}
.heat-ext-row:hover td{background:var(--alt)}
.after-fell{color:#FF8A94;border-color:rgba(255,92,108,.55)}
.after-rally{color:#7DE8B0;border-color:rgba(47,224,138,.55)}
.after-flat{color:#C9D1DD;border-color:var(--border)}
.sym-tabs{display:flex;gap:6px;flex:none;min-width:0;overflow-x:auto;scrollbar-width:thin}
.sym-tab{background:var(--surface);color:var(--muted);border:1px solid var(--border);border-radius:999px;padding:5px 12px;font:600 11px/1.2 var(--mono);cursor:pointer;flex:none;white-space:nowrap}
.sym-tab:hover{color:var(--text);border-color:#3D4452}
.sym-tab:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.sym-tab.is-active{color:#140D02;background:var(--primary);border-color:var(--primary)}
.pin-gauge{flex:none;display:flex;align-items:center;gap:8px;color:var(--muted);font-size:10.5px;white-space:nowrap}
.pin-gauge b{color:var(--text);font-family:var(--mono)}
.pg-track{position:relative;width:130px;height:8px;border-radius:4px;background:var(--alt);border:1px solid var(--border)}
.pg-mid{position:absolute;left:50%;top:-2px;bottom:-2px;width:2px;margin-left:-1px;background:var(--primary)}
.pg-dot{position:absolute;top:50%;width:9px;height:9px;margin-top:-4.5px;border-radius:50%;background:var(--primary);left:calc(50% - 4px)}
.hl-badge.pulse{animation:hlPulse .5s ease-in-out 3}
@keyframes hlPulse{0%,100%{box-shadow:0 0 0 0 rgba(255,176,32,0)}50%{box-shadow:0 0 0 5px rgba(255,176,32,.55)}}
.static-sec{margin-top:32px;border-top:1px solid #1B1F26;padding-top:24px}
.corr-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:12px 0 6px}
.corr{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:12px 14px;min-width:0}
.corr h4{margin:0 0 6px;font-size:12.5px;font-weight:640}
.corr p,.corr li{margin:0;color:#C5C5C5;font-size:12px;line-height:1.6}
.corr ul{margin:0;padding-left:17px}
.corr li{margin-bottom:5px}
.corr p b,.corr li b{color:var(--text);font-weight:600}
.corr.good{border-left:3px solid var(--green)}
.corr.warn{border-left:3px solid var(--primary)}
.corr.bad{border-left:3px solid var(--red)}
.tbl-wrap{overflow-x:auto;background:var(--surface);border:1px solid var(--border);border-radius:8px;max-width:100%;-webkit-overflow-scrolling:touch;margin-top:12px}
.qt{width:100%;border-collapse:collapse;font-size:12px}
.qt th{text-align:left;vertical-align:bottom;padding:8px 10px;white-space:nowrap;color:var(--muted);font:600 9px/1.25 var(--mono);letter-spacing:.1em;text-transform:uppercase;border-bottom:1px solid var(--border);background:#101318}
.qt td{padding:9px 10px;border-bottom:1px solid #1C2027;vertical-align:top;color:#D2D2D2;line-height:1.5}
.qt tbody tr:last-child td{border-bottom:0}
.qt tbody tr:hover td{background:#171B22}
.qt .num{text-align:right;font-family:var(--mono);font-size:11.5px;white-space:nowrap}
.qt td strong{color:var(--text);font-weight:600}
.qt td .muted{color:var(--muted)}
.caption{color:var(--dim);font-size:11px;margin:6px 0 0;max-width:150ch}
.list{margin:10px 0 0;padding-left:18px;color:#C9C9C9;font-size:12px}
.list li{margin:0 0 7px}
.list b{color:var(--text);font-weight:600}
.note{color:var(--dim);font-size:11.5px;margin:10px 0 0;max-width:150ch}
.foot{border-top:1px solid var(--border);margin-top:34px;padding-top:16px;color:var(--muted);font-size:11.5px}
.foot p{margin:0 0 8px;max-width:160ch}
/* Fit-to-screen film shell: in fit mode the shell is exactly one viewport
   tall and the panel grid fills it; static sections stay below in flow. */
.film-shell{display:block;width:100%;min-width:0}
.static-flow{padding-top:0}
.ctx-lane{display:block}
.ctx-lane + .ctx-lane{margin-top:12px}
.film-shell.fit{height:100dvh;width:100%;display:flex;flex-direction:column;overflow:hidden}
.film-shell.fit .top{flex:none}
.film-shell.fit .page{display:block;width:100%;max-width:none;min-width:0}
.film-shell.fit .top-in{max-width:none}
.film-shell.fit .film-inner{flex:1 1 auto;width:100%;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;padding:8px 10px 10px;max-width:none}
.film-shell.fit .film-inner *{min-width:0}
.film-shell.fit .transport-row>*{min-width:0}
.film-shell.fit #scrub{flex:1 1 0;min-width:0}
.film-shell.fit .panel-grid>*{min-width:0}
.film-shell.fit .kpis>*{min-width:0}
.film-shell.fit .title-block{flex:none;display:flex;align-items:center;gap:8px 14px;flex-wrap:wrap;margin-bottom:6px}
.film-shell.fit .title-block .kicker,.film-shell.fit .title-block .lede{display:none}
.film-shell.fit .title-block h1{font-size:17px;margin:0}
.film-shell.fit .title-block .badges{display:none}
.title-nav{display:none}
.film-shell.fit .title-nav{align-items:center;gap:2px;margin-left:auto}
.film-shell.fit .title-nav a{color:var(--muted);font-size:11px;padding:5px 7px;border-radius:4px;white-space:nowrap}
.film-shell.fit .title-nav a:hover{color:var(--text);background:var(--alt);text-decoration:none}
.film-shell.fit .transport{flex:none;position:static;border-top:0}
.film-shell.fit .transport-in{max-width:none;padding:6px 0 7px}
.film-shell.fit .transport-row{gap:6px}
.film-shell.fit .btn{padding:5px 8px;font-size:11.5px}
.film-shell.fit .clock{font-size:17px}
.film-shell.fit .chips{margin-top:6px;gap:5px;flex-wrap:nowrap;overflow-x:auto;padding-bottom:2px;scrollbar-width:thin}
.film-shell.fit .chip{flex:none;padding:4px 8px;font-size:10px}
.film-shell.fit .kpis{flex:none;grid-template-columns:repeat(10,minmax(0,1fr));margin:6px 0}
.film-shell.fit .kpi{padding:4px 7px 5px}
.film-shell.fit .kpi .v{font-size:12.5px;margin-top:1px}
.film-shell.fit .kpi .s{display:none}
.film-shell.fit #kpi-spot-delta{display:block;font-size:9.5px;line-height:1.25;margin-top:1px}
.film-shell.fit .spark{display:none}
.film-shell.fit .balance-bar{gap:8px;margin:0 0 6px}
.film-shell.fit .bb-track{height:8px}
.film-shell.fit .bb-lab{font-size:10.5px}
.film-shell.fit .narration{flex:none;min-height:0;height:30px;overflow:hidden;display:flex;align-items:baseline;gap:8px;white-space:nowrap;padding:5px 12px;margin:0 0 8px;line-height:1.25}
.film-shell.fit .narration .when{flex:none}
.film-shell.fit .narration h3{font-size:13px;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.film-shell.fit .narration p{display:none}
.film-shell.fit .spark{height:12px;margin-top:3px}
.film-shell.fit .balance-bar{flex:none}
.film-shell.fit .panel-hd .legend{display:none}
.film-shell.fit .panel-e .legend{display:block}
.film-shell.fit .legend-text{display:none}
.film-shell.fit .hl-bar{flex:none;height:34px;padding:3px 0 0;margin-top:2px}
.film-shell.fit .hl-chips{padding:1px 2px 3px}
.film-shell.fit .hl-chip{padding:4px 8px;font-size:10px}
.film-shell.fit .panel-grid{flex:1 1 auto;min-height:0}
.film-shell.fit .panel{display:flex;flex-direction:column;min-height:0;min-width:0;margin:0;padding:6px 8px;overflow:hidden}
.film-shell.fit .panel-hd{flex:none;min-height:20px;align-items:center;margin-bottom:2px}
.film-shell.fit .panel-hd h3{font-size:11.5px}
.film-shell.fit .panel-hd .legend{font-size:10.5px;line-height:1.4}
.film-shell.fit .canvas-wrap{flex:1;min-height:0;position:relative}
.film-shell.fit canvas.chart{position:absolute;inset:0;width:100% !important;height:100% !important}
.film-shell.fit .panel .caption{display:none}
.film-shell.fit .ctx-lane{display:flex;flex-direction:column;min-height:0;min-width:0}
.film-shell.fit .ctx-lane + .ctx-lane{margin-top:0}
@media (min-width:761px){
  .film-shell.fit .top{display:none}
  .film-shell.fit .chips{display:none}
  .film-shell.fit .title-nav{display:flex}
  .film-shell.fit .panel-grid{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);grid-template-rows:1.55fr 1fr 1fr 0.7fr 68px 132px;gap:8px}
  .film-shell.fit .panel-f{padding-top:6px;padding-bottom:6px}
  .film-shell.fit .panel-a{grid-column:1;grid-row:1}
  .film-shell.fit .panel-b{grid-column:1;grid-row:2}
  .film-shell.fit .panel-c{grid-column:1;grid-row:3}
  .film-shell.fit .panel-d{grid-column:1;grid-row:4}
  .film-shell.fit .panel-e{grid-column:2;grid-row:1/5}
  .film-shell.fit .panel-f{grid-column:1/-1;grid-row:5;flex-direction:row;gap:14px}
  .film-shell.fit .panel-g{grid-column:1/-1;grid-row:6}
  .film-shell.fit .panel-f .ctx-lane{flex:1 1 0}
}
@media (max-width:1399px){
  .film-shell.fit .title-nav{display:none}
}
@media (max-width:760px){
  .film-shell.fit .film-inner{padding:8px 12px 10px}
  .film-shell.fit .panel-grid{display:flex;flex-direction:column;overflow-y:auto}
  .film-shell.fit .panel{flex:none;min-height:190px}
  .film-shell.fit .panel-e{min-height:320px}
  .film-shell.fit .panel-f{min-height:0}
  .film-shell.fit .canvas-wrap{flex:none;height:190px}
  .film-shell.fit .panel-e .canvas-wrap{height:320px}
  .film-shell.fit .panel-f .canvas-wrap{height:110px}
  .film-shell.fit .panel-g{min-height:160px}
  .film-shell.fit .panel-g .canvas-wrap{height:240px}
  .film-shell.fit .kpis{grid-template-columns:repeat(5,minmax(0,1fr))}
  .film-shell.fit .hl-legend .hl-words{display:none}
  .film-shell.fit .bb-mid{display:none}
}
@media (max-width:1200px){
  .kpis{grid-template-columns:repeat(3,minmax(0,1fr))}
  .corr-grid{grid-template-columns:minmax(0,1fr)}
}
@media (max-width:760px){
  .top-in{padding:0 12px;gap:10px;height:44px}
  .brand{font-size:10px;letter-spacing:.08em}
  .brand span{display:none}
  .top-link{display:none}
  .nav a{font-size:11.5px;padding:6px 8px}
  .transport{top:44px}
  .transport-in{padding:9px 12px 10px}
  .clock{font-size:16px}
  .keys-hint{display:none}
  .page{padding:16px 12px 44px}
  h1{font-size:22px}
  .kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
  .kpi .v{font-size:13px}
  .panel{padding:11px 10px 8px}
  .chips{gap:5px;flex-wrap:nowrap;overflow-x:auto;padding-bottom:4px;scrollbar-width:thin}
  .chip{flex:none;padding:5px 8px;font-size:10px}
  .hl-legend .hl-words{display:none}
  .bb-mid{display:none}
  .sym-tabs{flex-wrap:nowrap;padding-bottom:2px}
  .sym-tab{flex:none}
  input[type="range"]{flex-basis:100%;order:5}
  .speed-lab{margin-left:auto}
}
@media print{
  .transport,.nav,.top-link,.chips{display:none !important}
  .top{position:static}
  .transport{position:static}
  body{background:#000}
  .film-shell{height:auto !important;overflow:visible !important;display:block !important}
  .film-shell.fit .film-inner{display:block !important;overflow:visible !important}
  .film-shell.fit .title-block{display:block !important}
  .film-shell.fit .title-block .kicker,.film-shell.fit .title-block .lede{display:block !important}
  .panel-grid{display:block !important;overflow:visible !important}
  .canvas-wrap{height:auto !important;display:block !important}
  canvas.chart{position:static !important}
  #canvas-spot{height:430px !important}
  #canvas-gex{height:290px !important}
  #canvas-oi{height:290px !important}
  #canvas-vol{height:250px !important}
  #canvas-ladder{height:760px !important}
  #canvas-futures,#canvas-nifty,#canvas-iv{height:160px !important}
  #canvas-heat{height:330px !important}
  .panel,.corr,.tbl-wrap{break-inside:avoid}
}
</style>
</head>
<body>
<div class="film-shell" id="film-shell">
<header class="top">
  <div class="top-in">
    <a class="brand" href="__INDEX_LINK__">__SYMBOL__ recorder replay <span>__DATE__</span></a>
    <nav class="nav" aria-label="Replay sections">
      <a href="#film">Film</a><a href="#highlights">Highlights</a><a href="#verdict">Verdict</a><a href="#hourly">Hourly</a><a href="#health">Recorder health</a><a href="#method">Methodology</a>
    </nav>
    <a class="top-link" href="../index.html">Reports index</a>
  </div>
</header>

<div class="page film-inner">
  <div class="title-block">
  <p class="kicker">Options recorder · replay</p>
  <h1>__SYMBOL__ positioning flow — __DATE__</h1>
  <div class="sym-tabs" id="sym-tabs" role="tablist" aria-label="Symbol"></div>
  <p class="lede">__LEDE__ Press <b>Play</b> and one playhead drives every panel: spot against its walls, net GEX, the CE/PE OI balance, cumulative volume, the strike ladder and the context strips all advance together from the first tape frame to the last. Scrub, step by a frame, or jump to a chapter; the narration card follows the playhead.</p>
  <div class="badges">
    <span class="badge hot">__SYMBOL__</span>
    <span class="badge">__DATE__</span>
    <span class="badge">expiry __EXPIRY__</span>
    <span class="badge">__DTE__</span>
    <span class="badge">__NFRAMES__ tape frames</span>
    <span class="badge">__NSTRIKES__ ladder strikes</span>
    <span class="badge hot">__N_HIGHLIGHTS__ highlights</span>
  </div>
  <nav class="title-nav" aria-label="Replay sections (fit mode)">
    <a href="#film">Film</a><a href="#highlights">Highlights</a><a href="#verdict">Verdict</a><a href="#hourly">Hourly</a><a href="#health">Recorder health</a><a href="#method">Methodology</a>
  </nav>
  </div>

  <div class="transport" role="group" aria-label="Replay transport">
    <div class="transport-in">
      <div class="transport-row">
        <button type="button" class="btn primary" id="play" aria-label="Play or pause the replay">▶ Play</button>
        <button type="button" class="btn" id="restart" aria-label="Restart replay from the first frame">Restart</button>
        <button type="button" class="btn" id="hl-prev" aria-label="Jump to previous highlight (P)">⏮</button>
        <button type="button" class="btn" id="hl-next" aria-label="Jump to next highlight (N)">⏭</button>
        <button type="button" class="btn" id="step-back-5" data-step="-5" aria-label="Step back 5 frames, about 5 minutes">−5m</button>
        <button type="button" class="btn" id="step-back-1" data-step="-1" aria-label="Step back 1 frame">−1m</button>
        <button type="button" class="btn" id="step-fwd-1" data-step="1" aria-label="Step forward 1 frame">+1m</button>
        <button type="button" class="btn" id="step-fwd-5" data-step="5" aria-label="Step forward 5 frames, about 5 minutes">+5m</button>
        <input type="range" id="scrub" min="0" max="__MAX_FRAME__" value="0" step="1" aria-label="Replay playhead, frame by frame">
        <output class="clock" id="clock" aria-live="off">—<span class="frame" id="framecount"></span></output>
        <label class="speed-lab" style="color:var(--muted);font-size:12px">Speed
          <select id="speed" aria-label="Replay speed">
            <option value="0.5">0.5×</option>
            <option value="1" selected>1×</option>
            <option value="2">2×</option>
            <option value="4">4×</option>
            <option value="8">8×</option>
          </select>
        </label>
        <label class="loop-lab"><input type="checkbox" id="loop"> Loop</label>
        <label class="loop-lab"><input type="checkbox" id="autopause"> Pause at highlights</label>
        <button type="button" class="btn toggle" id="compare-toggle" aria-pressed="false" aria-label="Toggle previous-day compare ghost">Compare</button>
        <button type="button" class="btn toggle" id="fit-toggle" aria-pressed="false" aria-label="Toggle fit-to-screen layout">Fit screen</button>
        <button type="button" class="btn toggle" id="copy-link" aria-label="Copy link to this frame">Copy link</button>
        <button type="button" class="btn toggle" id="copy-summary" aria-label="Copy current frame summary">Copy summary</button>
        <button type="button" class="btn toggle" id="export-png" aria-label="Export visible charts as PNG">⤓ PNG</button>
        <span class="keys-hint">Space play/pause · ←/→ step · Shift+←/→ ±5 · Hover = values · Click chart = jump playhead</span>
      </div>
      <div class="chips" id="chapters" aria-label="Chapter jumps"></div>
    </div>
  </div>

  <div class="hl-bar">
    <span class="hl-legend"><span class="dot" style="background:#FFB020"></span>peak<span class="dot" style="background:#B79CFF"></span>trough/wall<span class="dot" style="background:#63B3FF"></span>surge/unwind<span class="dot" style="background:#2FE08A"></span>regime<span class="hl-words"> · bands = squeeze episodes · ◆ = wall reaction · hatched = no tape that minute</span></span>
    <div class="hl-chips" id="hl-chips" role="group" aria-label="Highlight and squeeze-episode jumps"></div>
  </div>

  <section class="kpis" aria-label="Playhead indicators">
    <div class="kpi"><div class="k">Spot</div><div class="v" id="kpi-spot">—</div><div class="s" id="kpi-spot-delta">—</div><canvas class="spark" id="spark-spot" aria-hidden="true"></canvas></div>
    <div class="kpi"><div class="k">To call wall</div><div class="v" id="kpi-call-dist">—</div><div class="s" id="kpi-call-wall">—</div></div>
    <div class="kpi"><div class="k">To put wall</div><div class="v" id="kpi-put-dist">—</div><div class="s" id="kpi-put-wall">—</div></div>
    <div class="kpi"><div class="k">Vs max pain</div><div class="v" id="kpi-maxpain-dist">—</div><div class="s" id="kpi-maxpain">—</div></div>
    <div class="kpi"><div class="k">To flip</div><div class="v" id="kpi-flip-dist">—</div><div class="s" id="kpi-flip">—</div></div>
    <div class="kpi"><div class="k">Net GEX · Cr/pt</div><div class="v"><span id="kpi-gex">—</span><span class="pill pill-flat" id="kpi-regime">—</span></div><div class="s" id="kpi-gex-sub">recorder convention</div><canvas class="spark" id="spark-gex" aria-hidden="true"></canvas></div>
    <div class="kpi"><div class="k">PCR-OI</div><div class="v" id="kpi-pcr-oi">—</div><div class="s">put / call open interest</div><canvas class="spark" id="spark-pcr" aria-hidden="true"></canvas></div>
    <div class="kpi"><div class="k">PCR-vol</div><div class="v" id="kpi-pcr-vol">—</div><div class="s">put / call cumulative volume</div></div>
    <div class="kpi"><div class="k">CE OI</div><div class="v" id="kpi-ce-oi">—</div><div class="s" id="kpi-ce-oi-sub">—</div><canvas class="spark" id="spark-ce" aria-hidden="true"></canvas></div>
    <div class="kpi"><div class="k">PE OI</div><div class="v" id="kpi-pe-oi">—</div><div class="s" id="kpi-pe-oi-sub">—</div><canvas class="spark" id="spark-pe" aria-hidden="true"></canvas></div>
  </section>

  <div class="balance-bar" aria-label="Call versus put open interest share">
    <span class="bb-lab">CE share <b id="bb-ce-pct">—</b></span>
    <div class="bb-track"><div class="bb-ce" id="bb-ce"></div><div class="bb-tick"></div></div>
    <span class="bb-lab"><b id="bb-pe-pct">—</b> PE share</span>
    <span class="bb-mid" id="bb-mid">—</span>
  </div>

  <section class="narration" id="film" aria-live="polite">
    <div class="when"><span id="chapter-time">__INIT_CHAPTER_TIME__</span> · chapter<span id="hl-badge" class="hl-badge" hidden></span></div>
    <h3 id="chapter-title">__INIT_CHAPTER_TITLE__</h3>
    <p id="chapter-expl">__INIT_CHAPTER_EXPL__</p>
    <p class="watch" id="chapter-watch"><b>Watch:</b> __INIT_CHAPTER_WATCH__</p>
  </section>

  <section class="panel-grid" id="panel-grid" aria-label="Replay panels">
    <div class="panel panel-a fs-target" id="panel-a">
      <div class="panel-hd"><h3>A · Spot OHLC vs levels</h3>
        <div class="legend"><span class="sw" style="background:var(--primary)"></span><b>1-min candles</b> · shaded = wall corridor · dashed = max pain · dotted violet = flip (clipped/off-scale-marked) · wash = 5f majority regime · bands = squeeze episodes · ◆ = wall reaction · faint = full day</div><div class="pin-gauge" aria-label="Spot distance to max pain"><span>vs max pain <b id="pg-val">—</b></span><div class="pg-track"><div class="pg-mid"></div><div class="pg-dot" id="pg-dot"></div></div></div><button type="button" class="fs-btn" data-fs-target="panel-a" data-fs-label="Spot OHLC vs levels" aria-label="Fullscreen: Spot OHLC vs levels" aria-pressed="false" title="Fullscreen">⛶</button></div>
      <div class="canvas-wrap"><canvas class="chart" id="canvas-spot" style="height:430px" role="img" aria-label="Spot price against call wall, put wall, max pain and flip levels over the session"></canvas></div>
    </div>

    <div class="panel panel-b fs-target" id="panel-b">
      <div class="panel-hd"><h3>B · Net GEX (Cr/pt)</h3>
        <div class="legend" id="gex-legend"><span class="sw" style="background:var(--green)"></span>above zero = long gamma (recorder convention) <span class="sw" style="background:var(--red)"></span>below zero = short gamma <span class="mini-chip" style="color:#F0A0A6;border-color:rgba(255,92,108,.5)">call-GEX</span><span class="mini-chip" style="color:#86D6A9;border-color:rgba(47,224,138,.5)">put-GEX</span></div><button type="button" class="btn toggle" id="gex-mode-parts" aria-pressed="true" aria-label="Net GEX with call/put components">Net + parts</button><button type="button" class="btn toggle" id="gex-mode-net" aria-pressed="false" aria-label="Net GEX only, zoomed to net range">Net only</button><button type="button" class="fs-btn" data-fs-target="panel-b" data-fs-label="Net GEX" aria-label="Fullscreen: Net GEX" aria-pressed="false" title="Fullscreen">⛶</button></div>
      <div class="canvas-wrap"><canvas class="chart" id="canvas-gex" style="height:290px" role="img" aria-label="Net gamma exposure over the session with call and put GEX components"></canvas></div>
    </div>

    <div class="panel panel-c fs-target" id="panel-c">
      <div class="panel-hd"><h3>C · Positioning balance</h3>
        <div class="legend"><span class="sw" style="background:var(--red)"></span><b>CE OI</b> <span class="sw" style="background:var(--green)"></span><b>PE OI</b> (millions) · dashed violet = <b>PCR-OI (own scale)</b></div><button type="button" class="fs-btn" data-fs-target="panel-c" data-fs-label="Positioning balance" aria-label="Fullscreen: Positioning balance" aria-pressed="false" title="Fullscreen">⛶</button></div>
      <div class="canvas-wrap"><canvas class="chart" id="canvas-oi" style="height:290px" role="img" aria-label="Call and put open interest in millions with PCR-OI on a secondary scale"></canvas></div>
    </div>

    <div class="panel panel-d fs-target" id="panel-d">
      <div class="panel-hd"><h3>D · Cumulative volume (billions)</h3>
        <div class="legend"><span class="sw" style="background:var(--red)"></span><b>CE volume</b> <span class="sw" style="background:var(--green)"></span><b>PE volume</b> · slope = trading pace · lines together = balanced two-sided churn · steepening = burst (e.g. unwind volume) · compare slope ratio (PCR-vol) vs OI panel (positions held)</div><button type="button" class="fs-btn" data-fs-target="panel-d" data-fs-label="Cumulative volume" aria-label="Fullscreen: Cumulative volume" aria-pressed="false" title="Fullscreen">⛶</button></div>
      <div class="canvas-wrap"><canvas class="chart" id="canvas-vol" style="height:250px" role="img" aria-label="Cumulative call and put traded volume over the session"></canvas></div>
    </div>

    <div class="panel panel-e fs-target" id="panel-e">
      <div class="panel-hd"><h3>E · Strike ladder — nearest chain frame to the playhead</h3>
        <div class="legend">
          <button type="button" class="btn toggle" id="ladder-level" aria-pressed="true" aria-label="Show ladder as open interest levels">Level OI</button>
          <button type="button" class="btn toggle" id="ladder-delta" aria-pressed="false" aria-label="Show ladder as change in open interest since the open">ΔOI since open</button>
          <button type="button" class="btn toggle" id="ladder-gex" aria-pressed="false" aria-label="Show ladder as per-strike net GEX">Strike GEX</button>
          <button type="button" class="btn toggle" id="ladder-vol" aria-pressed="false" aria-label="Show ladder as cumulative per-strike volume">Volume</button>
          <button type="button" class="btn toggle" id="ladder-d5" aria-pressed="false" aria-label="Show ladder as per-strike change in OI over the last 5 frames">Δ5f</button>
          <span class="legend-text" style="margin-left:8px"><span class="sw" style="background:var(--red)"></span><b>CE left</b> <span class="sw" style="background:var(--green)"></span><b>PE right</b> · orange edge = call wall, green edge = put wall · Δ mode: solid = OI up, <b>hatched = OI down</b>, bright edge = covering last 5f · GEX mode: green right = +, red left = −</span>
        </div><button type="button" class="fs-btn" data-fs-target="panel-e" data-fs-label="Strike ladder" aria-label="Fullscreen: Strike ladder" aria-pressed="false" title="Fullscreen">⛶</button></div>
      <div class="canvas-wrap"><canvas class="chart" id="canvas-ladder" style="height:760px" role="img" aria-label="Diverging strike ladder of call and put open interest around spot"></canvas></div>
      <p class="caption">Bars use the nearest chain10s frame at or before each tape frame. The ladder grid is the 41 strikes closest to the day-median spot; a strike missing from a frame’s window contributes 0 for that frame (see Methodology).</p>
    </div>

    <div class="panel panel-f">
      <div class="ctx-lane fs-target" id="panel-f1">
        <div class="panel-hd"><h3 id="f1-title">F1 · __SYMBOL__ futures basis — context</h3>
          <span class="ctx-lab">Context only · __SYMBOL__ is the hero</span><button type="button" class="fs-btn" data-fs-target="panel-f1" data-fs-label="Futures basis context" aria-label="Fullscreen: Futures basis context" aria-pressed="false" title="Fullscreen">⛶</button></div>
        <div class="canvas-wrap"><canvas class="chart" id="canvas-futures" style="height:160px" role="img" aria-label="Nearest futures basis over the session, context strip"></canvas></div>
      </div>
      <div class="ctx-lane fs-target" id="panel-f2">
        <div class="panel-hd"><h3 id="f2-title">F2 · __CONF_SYMBOL__ mini-lane — context</h3>
          <span class="ctx-lab" id="f2-lab">Context only · dot coloured by __CONF_SYMBOL__ net GEX sign</span><button type="button" class="fs-btn" data-fs-target="panel-f2" data-fs-label="Confluence mini-lane context" aria-label="Fullscreen: Confluence mini-lane context" aria-pressed="false" title="Fullscreen">⛶</button></div>
        <div class="canvas-wrap"><canvas class="chart" id="canvas-nifty" style="height:160px" role="img" aria-label="Normalised confluence index spot lane with playhead dot coloured by its net GEX sign"></canvas></div>
      </div>
      <div class="ctx-lane fs-target" id="panel-f3">
        <div class="panel-hd"><h3>F3 · ATM IV — context</h3>
          <span class="ctx-lab">ATM implied vol · CE/PE + spread</span><button type="button" class="fs-btn" data-fs-target="panel-f3" data-fs-label="ATM IV context" aria-label="Fullscreen: ATM IV context" aria-pressed="false" title="Fullscreen">⛶</button></div>
        <div class="canvas-wrap"><canvas class="chart" id="canvas-iv" style="height:160px" role="img" aria-label="ATM call and put implied volatility with spread"></canvas></div>
      </div>
      <p class="caption">Context strips are aligned to the playhead by timestamp (nearest frame at or before each context row). They are not scaled to the hero panels.</p>
    </div>

    <div class="panel panel-g fs-target" id="panel-g">
      <div class="panel-hd"><h3 id="heat-title">G · Strike×time ΔOI heatmap (net ΔOI, last 5 frames)</h3>
        <div class="legend">x = time → · y = strike ↑ · <span class="sw" style="background:rgba(45,180,220,.8)"></span>teal = positions added (<span id="heat-unit">net ΔOI 5f</span> &gt; 0) · <span class="sw" style="background:rgba(255,110,60,.8)"></span>orange = positions closed (&lt; 0) · ◆ = day extreme · white outline = ≥60% of max · vertical ticks = biggest market-wide 5m moments · ▣ episode callout = absorption verdict (scroll/fullscreen) · sqrt intensity (mid values boosted) · hover any cell · 12 bands at fit, per-strike tall · hatched = no tape</div><button type="button" class="btn toggle" id="heat-mode-d5" aria-pressed="true" aria-label="Heatmap mode: net change over last 5 frames">Δ5f</button><button type="button" class="btn toggle" id="heat-mode-since" aria-pressed="false" aria-label="Heatmap mode: net change since open">Since open</button><span class="heat-scale"><span class="hm-end" id="hm-min">−max</span><span class="hm-bar" id="hm-bar" title="sqrt scaling (mid values boosted; legend ticks are true contract values)"><span class="hm-grad2" id="hm-grad"></span><span class="hm-mark" id="hm-qneg"></span><span class="hm-tick" id="hm-mid">0</span><span class="hm-mark" id="hm-qpos"></span></span><span class="hm-end" id="hm-max">+max</span></span><button type="button" class="fs-btn" data-fs-target="panel-g" data-fs-label="Strike heatmap" aria-label="Fullscreen: Strike heatmap" aria-pressed="false" title="Fullscreen">⛶</button></div>
      <div class="canvas-wrap"><canvas class="chart" id="canvas-heat" style="height:330px" role="img" aria-label="Heatmap of net open-interest change per strike over time"></canvas></div>
    </div>
  </section>
  </div>
</div>
<div class="page static-flow">

  <section class="static-sec" id="highlights">
    <p class="kicker">Static read-out</p>
    <h2>Highlights</h2>
    <p class="lede">Rule-computed peaks and events from the tape (one session; GEX is a recorder-convention proxy, not dealer positioning truth). The same markers appear on the film; click a rail chip above to jump to any row.</p>
    <div class="tbl-wrap"><table class="qt">
      <thead><tr><th>Time</th><th>Tag</th><th class="num">Value</th><th>What it means</th><th>Check / falsify</th></tr></thead>
      <tbody>__HIGHLIGHTS_TBODY__</tbody>
    </table></div>
    <h3 style="margin-top:20px">Chapters (full text)</h3>
    <div class="tbl-wrap"><table class="qt">
      <thead><tr><th>Time</th><th>Chapter</th><th>Explanation</th><th>Watch</th></tr></thead>
      <tbody>__CHAPTERS_TBODY__</tbody>
    </table></div>
    <h3 style="margin-top:20px">Checkpoint self-verification</h3>
    <div class="tbl-wrap"><table class="qt">
      <thead><tr><th>Checkpoint</th><th class="num">Tape spot / GEX / PCR-OI / CE OI / PE OI</th><th class="num">Embedded frame spot / GEX / PCR-OI / CE OI / PE OI</th><th>Result</th></tr></thead>
      <tbody>__CHECKPOINTS_TBODY__</tbody>
    </table></div>
    <p class="caption">Both sides come from the same recorder files. Equality is asserted at build time (the build fails loudly on any mismatch beyond rounding) — it catches alignment/embedding bugs; it is not independent market truth.</p>
  </section>

  <section class="static-sec" id="heat-extremes">
    <p class="kicker">Static read-out</p>
    <h2>Heatmap extremes</h2>
    <p class="lede">Largest net ΔOI heatmap cells (Panel G) per symbol and mode — top 5 writing and top 5 covering events, greedy dedupe: a cell is skipped when a listed event sits within 5 frames (|Δframe| ≤ 5) at the same strike. Only strictly positive (writing) / strictly negative (covering) cells are listed, so a mode/side with no such cell contributes no rows. Values are normalised within each symbol/mode/day and are not comparable across symbols or days. Click a row to jump the playhead there (paused); a row for the other symbol switches to that dataset first, and the heatmap mode follows the row.</p>
    <div class="tbl-wrap"><table class="qt" id="heat-extremes-table">
      <thead><tr><th>Symbol</th><th>Mode</th><th>Frame / time</th><th class="num">Strike</th><th class="num">Net ΔOI</th></tr></thead>
      <tbody>__HEAT_EXTREMES_TBODY__</tbody>
    </table></div>
    <p class="caption">Δ5f = net ΔOI over the last 5 frames (ΔCE+ΔPE from the ladder arrays); Since open = net ΔOI since the first frame. ΔOI falling means positions closed — writer-exit vs long-exit cannot be distinguished from OI alone.</p>
  </section>

  <section class="static-sec" id="episodes">
    <p class="kicker">Static read-out</p>
    <h2>Squeeze &amp; covering episodes</h2>
    <p class="lede">5-frame ΔOI windows detected greedily (largest |Δ| first). OI falling means positions closed; whether longs exited or writers closed cannot be distinguished from OI alone.</p>
    <div class="tbl-wrap"><table class="qt">
      <thead><tr><th>Window</th><th>Type</th><th class="num">ΔCE OI</th><th class="num">ΔPE OI</th><th class="num">Spot Δ</th><th class="num">Spot +15m</th><th class="num">Spot +30m</th><th>Aftermath</th><th>Absorption read</th><th>Top strikes by ΔOI</th><th>Read</th></tr></thead>
      <tbody>__EPISODES_TBODY__</tbody>
    </table></div>
    <h3 style="margin-top:20px">Wall approaches &amp; reactions</h3>
    <div class="tbl-wrap"><table class="qt">
      <thead><tr><th>Window</th><th>Wall / verdict</th><th class="num">Extreme</th><th class="num">Distance</th><th class="num">Reaction +5m / +15m / +30m (pts)</th></tr></thead>
      <tbody>__WALL_TBODY__</tbody>
    </table></div>
  </section>

  <section class="static-sec" id="verdict">
    <p class="kicker">Static read-out</p>
    <h2>Verdict</h2>
    __VERDICT_CARDS__
  </section>

  <section class="static-sec" id="hourly">
    <p class="kicker">Static read-out</p>
    <h2>Hourly tape summary</h2>
    <div class="tbl-wrap"><table class="qt">
      <thead><tr><th>Hour</th><th class="num">Spot open</th><th class="num">Spot close</th><th class="num">Spot range (low–high)</th><th class="num">Mean net GEX</th><th class="num">% rows GEX&gt;0</th><th class="num">End CE OI</th><th class="num">End PE OI</th><th class="num">PCR-OI end</th><th class="num">PCR-vol end</th></tr></thead>
      <tbody>__HOURLY_TBODY__</tbody>
    </table></div>
    <p class="caption">Hours are IST clock hours of the tape frames recorded in that hour. “End” OI/PCR values are the last tape frame in the hour.</p>
  </section>

  <section class="static-sec" id="health">
    <p class="kicker">Static read-out</p>
    <h2>Recorder health</h2>
    <div class="tbl-wrap"><table class="qt">
      <thead><tr><th>Item</th><th>Value</th></tr></thead>
      <tbody>__HEALTH_TBODY__</tbody>
    </table></div>
    <p class="note">__MISSING_NOTE__</p>
  </section>

  <section class="static-sec" id="method">
    <p class="kicker">Static read-out</p>
    <h2>Methodology &amp; data sources</h2>
    <ul class="list">
      <li><b>Frames.</b> One replay frame per tape row (__NFRAMES__ frames), in tape order. The playhead index is the x-axis of every time-series panel; missing tape minutes therefore do not stretch the axis.</li>
      <li><b>Frame alignment.</b> For each tape timestamp, the ladder and GEX use the nearest chain10s / greeks frame <b>at or before</b> that timestamp. No frame is ever taken from the future relative to the playhead.</li>
      <li><b>Strike grid.</b> The <b>41 strikes closest to the day-median spot (__MEDIAN_SPOT__)</b> among all strikes appearing in any chain frame, sorted — __GRID_WINDOW__ (__NSTRIKES__ strikes, spacing __GRID_SPACING__ pts). A strike absent from a particular frame contributes <b>0</b> CE OI / PE OI / net GEX for that frame; outer grid strikes may simply be outside that frame’s recorder window.</li>
      <li><b>Chain column order</b> (chain10s <code>rows</code>): <code>[strike, ce_ltp, ce_oi, ce_vol, pe_ltp, pe_oi, pe_vol]</code>.</li>
      <li><b>Per-strike net GEX</b> (Cr/pt): <code>round((gamma_ce·ce_oi − gamma_pe·pe_oi)·spot/10^7, 2)</code>, with gamma from the aligned greeks frame and OI from the aligned chain frame. Call-GEX and put-GEX components in panel B are the two sums before subtraction, over the full aligned frame.</li>
      <li><b>Reproduction check.</b> Summing the per-strike net GEX over the full aligned frame reproduces the tape’s own <code>net_gex</code> with max absolute error __MAX_GEX_ERR__ Cr/pt over all __NFRAMES__ frames (tolerance 0.15).</li>
      <li><b>Regime pill.</b> Net GEX &gt; 0 is labelled “Long gamma”, &lt; 0 “Short gamma”, and |GEX| &lt; 1 “Flat” — recorder convention only; see the sign-convention caveat in the verdict cards.</li>
      <li><b>Panel A domain.</b> Static full-day domain __PANEL_A_DOMAIN__ — from candle high/low, call/put walls and max pain only (±60 pts padding). The flip series is drawn only where it falls inside the domain (clipped); when the playhead flip is off-scale, a top/bottom-edge marker gives its level and signed distance from spot.</li>
      <li><b>Chapters.</b> Extreme chapters (open, GEX/CE/PE/PCR extremes, close) plus interim hourly snapshots at the first frame at-or-after each hour 10:00–15:00, skipped when within 5 frames of an extreme chapter, so the narration card never goes stale between extremes.</li>
      <li><b>Ladder Δ mode.</b> ΔOI is the current ladder frame minus the first frame, strike by strike. Increases are solid bars outward from centre; decreases are hatched outline bars on the same side (OI unwound since the open). A bright edge marks strikes whose ΔOI over the last 5 frames is ≤ −25,000 (actively covering).</li>
      <li><b>Ladder Strike-GEX mode.</b> Per-strike net GEX = <code>round((gamma_ce·ce_oi − gamma_pe·pe_oi)·spot/10^7, 2)</code> Cr/pt from the aligned greeks+chain frame (the third ladder element). Positive plotted right in green, negative left in red, one signed bar per strike; spot line and wall-strike highlights stay in all modes. Ladder cells are <code>[ce_oi, pe_oi, net_gex, ce_vol, pe_vol]</code>.</li>
      <li><b>Spot OHLC (Panel A).</b> Each tape minute's candle aggregates the chain10s <code>spot</code> snapshots inside that IST minute (open = first, high/low = extremes, close = last). Honest caveat: a minute's candle aggregates chain spots across that IST minute, so the final candle at the playhead may include ≤60s of spots after the tape timestamp within the same minute; all earlier candles are complete and strictly in the past. Minutes with no chain spot (none today) would synthesise o=h=l=c=tape spot.</li>
      <li><b>Regime shading &amp; sparklines.</b> Panel A background wash is tinted green/red by the 5-frame majority sign of net GEX (visual only — “wash = 5f majority regime” in the legend; sign data everywhere else unchanged). KPI sparklines plot the full-day tape series (spot, net GEX, PCR-OI, CE OI, PE OI) faint with the revealed-to-playhead portion solid and a playhead dot. The balance bar shows CE OI share of CE+PE OI (centre tick = 50%). Panel B fills call-GEX above zero and put-GEX (mirrored) below zero so their separation reads as net GEX. Panel B's header toggle switches between Net + parts (union domain with the components de-emphasised under a 2.5px net line) and Net only (domain zoomed to the 15%-padded net-GEX range with components hidden).</li>
      <li><b>Cumulative volume (Panel D).</b> Volume counts every trade (churn); OI counts surviving positions. Slope = trading pace: lines together = balanced two-sided churn, steepening = a burst (e.g. unwind volume), and the volume slope ratio (PCR-vol) can surge while OI stays flat during closing churn — slope kinks mark event times. Compare the volume slope ratio against Panel C (positions held); the tooltip Δ5f volume helps locate bursts.</li>
      <li><b>Squeeze episodes &amp; bands.</b> 5-frame ΔOI windows with ΔCE ≤ −__EPISODE_MIN_OI_M__ (CALL_COVERING), ΔPE ≤ −__EPISODE_MIN_OI_M__ (PUT_COVERING) — threshold set by <code>--episode-min-oi</code> — plus the opening WRITING_SURGE (combined Δ ≥ +5M within the first 15 frames), picked greedily largest |Δ| first, skipping windows whose end is within 5 frames of a picked end. Violet/sky/amber bands mark them on Panels A and C. The ladder covering flag/tooltip threshold is <code>max(25000, episode_min_oi/60)</code>.</li>
      <li><b>Episode aftermath (did spot fall after positions closed?).</b> For every squeeze/covering/writing episode, aftermath = tape spot at the episode END frame +5/+15/+30 frames (clamped at the last tape frame; a <code>clamped</code> flag marks windows whose +30 runs past the tape) minus spot at the end frame. The verdict reads the +15m move: ≤ −20pts = <b>FELL</b> (red ▼), ≥ +20pts = <b>RALLY</b> (green ▲), otherwise <b>FLAT</b> (grey ◆). Covering-episode markers (triangle/ ◆ at the end frame's spot, tiny ±pts label for the +15m move) are drawn on Panels A and G as recorded-day annotations — <b>always visible, NOT gated by the playhead reveal</b> (like highlight markers) — and both panels hit-test them to a tooltip (type, window, ΔCE/ΔPE, end spot → +15m, verdict). The Panel G hover tooltip also appends a forward line <code>spot {hovered} · +15m {±pts}</code>: this is the <b>recorded future spot</b> shown for analysis — playback reveal of the panels themselves is unaffected. Honesty: one session is suggestive, type-dependent evidence, not causation — in this session put-covering episodes bounced (+31/+78) and also mixed (−79 at +15m), while call-covering split between rally continuation and falls; ΔOI falling still cannot separate writer-exit from long-exit, so “positions closed” never by itself proves spot had to fall.</li>
      <li><b>Absorption read (heuristic).</b> The classification uses only the episode type and the +15m spot aftermath (after15): PUT_COVERING with after15 ≥ +20pts = <b>ABSORBED · bounce</b>; PUT_COVERING with after15 ≤ −20pts = <b>NO ABSORPTION · fell</b>; CALL_COVERING ≥ +20 = <b>SQUEEZE · rally</b>; CALL_COVERING ≤ −20 = <b>UNWIND · fell</b>; WRITING_SURGE = <b>WRITING · spot rally/fell/flat</b> (no absorption claim); anything else = <b>FLAT · no follow-through</b>. The reason line only enriches the label with neighbouring-ΔOI flags that fire: CE OI change from episode end to +30 frames ≥ +2M (“writers pressing” — reason text only, the classification itself does not use it), ΔPE at the put-wall strike during the window ≤ −200k (“support unwound”), and net-GEX trough inside the window ≤ −5. Panel A draws a two-line callout per episode (type + time, absorb label + after15) anchored to the episode-end candle — always visible like the aftermath markers, and skipped (boxes only) when the Panel A plot is under 140px tall in fit mode. Honesty: absorption is inferred from aftermath + neighbouring ΔOI, not observed aggressor flow; one session ≠ causation.</li>
      <li><b>Wall episodes &amp; markers.</b> Call approaches are tape frames with call_wall−spot ≤ max(150, 1.5×strike spacing); put approaches spot−put_wall ≤ max(300, 3×spacing); qualifying frames grouped with gaps ≤2 frames form one episode. ◆ markers sit on the extreme candle's high (call) / low (put); verdicts use the +30-frame reaction (REJECTED / HELD-BOUNCED / BREACHED / UNRESOLVED).</li>
      <li><b>Tooltips.</b> Hover (or tap) inspects values on every panel — OHLC/walls/flip on A, GEX components on B, OI + 5-frame ΔOI on C, cumulative volume + 5-frame Δ on D, futures close/basis/OI and the confluence lane on F, and strike detail (ITM/OTM/ATM, Δ since open, Δ last 5 frames with amber covering flags, per-strike volumes and GEX) on the ladder. Tooltips are inspection only and never move the playhead; clicking a time chart jumps the playhead to that frame.</li>
      <li><b>Rendering.</b> Vanilla canvas, device-pixel-ratio aware, redrawn only when the playhead moves (or on resize). Every time-series shows the full day as a faint ghost, the revealed-to-playhead portion solid, and a playhead line/dot. Canvas/KPI numbers use en-IN digit grouping. At short canvas heights (&lt;120px, fit mode) axes label only min/max ticks, Panel A wall names move to the right edge, episode/diamond/highlight texts are dieted (largest episodes and closest wall approaches only), and all Panel A texts pass through one collision pass that nudges overlapping labels ≥12px apart.</li>
      <li><b>Fit screen.</b> The top bar, transport, KPI strip, chapter card and panels A–F sit in a <code>.film-shell</code>; the static sections below stay in normal page flow. Pressing <b>Fit screen</b> (default off at all widths — the page loads in tall scroll mode with sticky transport; fit is opt-in via the button or a <code>#fit=1</code> link) makes the shell exactly <code>100dvh</code> with <code>overflow:hidden</code>: on desktop the panel grid fills the rest of the viewport in two columns — A–D stacked on the left, the strike ladder spanning the right, context strips as a short full-width bottom row — with compact chrome (one-row KPI strip without sparklines — sparklines show in scroll mode — single-line chapter strip, highlights rail fixed at ~34px; at ≥761px the top bar and chapter chips are hidden in fit mode, with section links moved into the title row — chapters remain available in scroll mode and the static Chapters table — and the film spans the full viewport width) and canvases sized to their containers via <code>ResizeObserver</code> + redraw on toggle/resize. Full chapter text is in the static Chapters table below the film. On mobile (&lt;760px) fit mode keeps the <code>100dvh</code> shell but the panel area scrolls internally instead of shrinking unreadably (panels ≈190px tall, ladder ≈320px); turning fit off restores the stacked page scroll with sticky transport.</li>
    </ul>
    <h3 style="margin-top:18px">Data sources</h3>
    <ul class="list">__SOURCE_LIST__</ul>
    <h3 style="margin-top:18px">Per-symbol sources actually used</h3>
    <ul class="list">__SYMBOL_SOURCES__</ul>
    <ul class="list">
      <li><b>Symbols, compare &amp; heatmap.</b> Title-row tabs switch the embedded symbol dataset (playhead, KPIs, chapters, highlights, ladder, confluence lane F2 = the other embedded symbol, F3 = ATM IV). The transport <b>Compare</b> chip ghosts the previous tape day (dashed, same axes/units — values are directly comparable) on Panels A/B/C. Panel G colours each strike×frame cell by net ΔOI over the last 5 frames (ΔCE+ΔPE from the ladder arrays), teal for writing, orange for covering. Colour alpha uses <b>sqrt scaling</b>: intensity = sqrt(|v|/rowMax), so mid values are boosted (a cell at 25% of max already renders at half intensity) — while the <b>4% deadband still applies to the RAW ratio</b> |v|/rowMax: cells below 4% of the panel max render blank although tooltips still report true values. The gradient legend is built in JS from the same sqrt colour function (stops at value fractions 0, 1/16, 4/16, 9/16, 1 of max → positions 0, .25, .5, .75, 1 of each half-bar) with unlabelled tick marks at the ±max/4 positions (halfway across each half-bar through the same sqrt mapping) and numeric labels only at −max, 0, +max — the end labels sit outside the bar ends so they can never collide with the bar at narrow widths — sqrt scaling (mid values boosted; legend ticks are true contract values). Cells with raw |v| ≥ 60% of the active rowMax get a <b>1.5px white outline</b>; cells ≥ 80% also get a same-hue glow (shadowBlur 6; 60–80% stroke only) — in since-open mode a broad ≥60% plateau merges visually into a block outline. <b>◆ markers</b> with tiny signed labels (+727k / −632k style) sit on the day's largest writing and largest covering cells per mode/symbol (first occurrence of the max/min cell; in band mode the containing band cell is marked; a side with no strictly-signed cell is not marked). In <b>Δ5f mode only</b>, thin white vertical lines spanning the plot mark the biggest market-wide 5-minute moments — the max/min column-summed net Δ5f frames (summed over all strikes) — with signed top labels (+5.4M / −5.0M style); they are hidden in since-open mode. Extreme (◆), market-wide-moment and covering-aftermath labels render as high-contrast filled pills at 12–13px (dark text on saturated fills) so they stay legible over busy teal/orange cells. In fit mode the Panel G row is taller (132px) so band labels and pills stay legible, and ≥60% extreme outlines are double-stroked (dark keyline plus white core) for contrast on saturated cells. At scroll/fullscreen heights (heat plot ≥180px) Panel G also draws the same two-line episode callout boxes anchored to the episode-end spot point, de-collided against the pill labels; in fit/band mode it keeps triangles + ±pts pills only. Heat colours, extremes and percentiles are normalised <b>within this panel/day/mode/symbol</b> (per-symbol heat maxima/extremes embedded at build) and are not comparable across days or symbols. At fit size (plot &lt;180px) strikes aggregate into 12 contiguous bands (values summed over the band, labels are band strike ranges); at taller plot heights (scroll mode / fullscreen, plot ≥180px) the heatmap draws full per-strike rows. Reading it: a horizontal band = one strike zone repeatedly written or covered; a vertical bright column = many strikes moving at one moment (market-wide event); compare with spot — covering above spot removes resistance and tends to occur in squeezes, while writing above spot builds resistance. ΔOI cannot tell writer-exit from long-exit: it only shows positions closed. A white spot-path line (tape spot mapped onto the strike scale) and stepped amber/teal wall lines cross the cells, with CW/PW micro-labels at the playhead walls; the gradient legend's ticks follow the active mode, branch (band vs per-strike) and symbol normalisation. Heat tooltips append percentile tags (· ≥p75 / · ≥p90 / · top 5% / · top 1%) comparing |v| with the embedded nonzero-|v| thresholds [p50, p75, p90, p95, p99, max] — per-strike cells use the per-strike distribution, band cells use the band-sum distribution — plus a · EXTREME tag for cells ≥60% of rowMax, and a forward spot line (see the aftermath bullet). The static <b>Heatmap extremes</b> table lists the top 5 writing and top 5 covering cells per symbol/mode with greedy dedupe (skip a cell within 5 frames, |Δframe| ≤ 5, at the same strike as a listed event; strictly signed cells only); clicking a row jumps the playhead there (paused) and switches symbol/mode first when needed. Hatched grey bands mark missing tape minutes (recorder gaps). Panel A's pin gauge shows spot minus max pain clamped to ±300pts (centre = max pain).</li>
      <li><b>Rebuild for another day/index.</b> Defaults (SENSEX primary, latest tape date ≤ today IST, SENSEX+NIFTY embedded, prev-day compare) reproduce this page:</li>
    </ul>
    <pre>.venv/bin/python scripts/market/recorder_replay_build.py
.venv/bin/python scripts/market/recorder_replay_build.py --symbol NIFTY
.venv/bin/python scripts/market/recorder_replay_build.py --symbol BANKNIFTY --date 2026-12-09
.venv/bin/python scripts/market/recorder_replay_build.py --list-dates</pre>
  </section>

  <footer class="foot">
    <p>Generated by <code>scripts/market/recorder_replay_build.py</code> from the recorder files listed under Methodology. Self-contained: no external requests; works from <code>file://</code>. Print stylesheet hides the transport bar.</p>
    <p><a href="../index.html">Reports index</a></p>
  </footer>
</div>

<div id="tooltip" hidden></div>
<script type="application/json" id="replay-data">__DATA_JSON__</script>
<script>
(function(){
"use strict";
var el = function(id){ return document.getElementById(id); };
var DATA = JSON.parse(el('replay-data').textContent);
var primarySym = DATA.primary || 'SENSEX';
var embedSymbols = (DATA.embed_symbols && DATA.embed_symbols.length) ? DATA.embed_symbols : [primarySym];
var activeSym = primarySym;
var DS = null;
var frames = [];
var ladder = [];
var grid = [];
var N = 0;
var playhead = 0;
var playing = false;
var speed = 1;
var ladderMode = 'level';
var rafId = null;
var lastTs = null;
var acc = 0;

function clampIdx(i){ return Math.max(0, Math.min(N - 1, i)); }
function fmtInt(n){ return Math.round(n).toLocaleString('en-IN'); }
function fmt2(n){ return Number(n).toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2}); }
function fmtSigned(n, dec){
  var v = Number(n).toFixed(dec == null ? 2 : dec);
  return (Number(n) >= 0 ? '+' : '') + v;
}
function series(key){ return frames.map(function(f){ return f[key]; }); }
var spots = [], netGex = [], callGex = [], putGex = [];
var ceOi = [], peOi = [], pcrOi = [];
var ceVol = [], peVol = [];
var callWalls = [], putWalls = [];
var maxPains = [], flips = [];
var openSpot = 0;
var highlights = [];
var episodes = [];
var wallEpisodes = [];
var chapters = [];
var compareFrames = [];
var compareOn = false;
var gapBandsIdx = [];
var coverThresh = Math.max(25000, (DATA.episode_min_oi || 1500000) / 60);
var heatMode = 'd5f'; /* persists across tab switches */
var gexMode = 'parts'; /* persists across tab switches */
var resumeTimer = null;
var hitInfo = {};
var hoverState = {canvasId:null, idx:null, ladderStrike:null};

var hourTicks = [];
function computeHourTicks(){
  hourTicks = [];
  var prev = null;
  for (var i = 0; i < N; i++){
    var h = frames[i].t.slice(0, 2);
    if (h !== prev){ hourTicks.push({i:i, label:h + ':00'}); prev = h; }
  }
}

var ladderMax = 1, deltaMax = 1, gexMax = 1, volMax = 1, d5Max = 1, heatMax = 1;
var modeMaxNote = {level:null, delta:null, gex:null, volume:null, d5:null};
function computeMaxima(){
  ladderMax = 1; deltaMax = 1; gexMax = 1; volMax = 1; d5Max = 1; heatMax = 1;
  modeMaxNote = {level:null, delta:null, gex:null, volume:null, d5:null};
  var openL = ladder[0] || [];
  for (var f = 0; f < ladder.length; f++){
    var base = ladder[Math.max(0, f - 5)] || [];
    for (var s = 0; s < grid.length; s++){
      var cell = ladder[f][s];
      if (!cell) continue;
      ladderMax = Math.max(ladderMax, cell[0], cell[1]);
      gexMax = Math.max(gexMax, Math.abs(cell[2] || 0));
      volMax = Math.max(volMax, cell[3] || 0, cell[4] || 0);
      if (!modeMaxNote.level || Math.max(cell[0], cell[1]) > modeMaxNote.level.v)
        modeMaxNote.level = {s:grid[s], v:Math.max(cell[0], cell[1])};
      if (!modeMaxNote.gex || Math.abs(cell[2] || 0) > Math.abs(modeMaxNote.gex.v))
        modeMaxNote.gex = {s:grid[s], v:cell[2] || 0};
      if (!modeMaxNote.volume || Math.max(cell[3] || 0, cell[4] || 0) > modeMaxNote.volume.v)
        modeMaxNote.volume = {s:grid[s], v:Math.max(cell[3] || 0, cell[4] || 0)};
      if (openL[s]){
        deltaMax = Math.max(deltaMax, Math.abs(cell[0] - openL[s][0]), Math.abs(cell[1] - openL[s][1]));
        var dv0 = cell[0] - openL[s][0];
        var dv1 = cell[1] - openL[s][1];
        var dbestD = Math.abs(dv0) >= Math.abs(dv1) ? dv0 : dv1;
        if (!modeMaxNote.delta || Math.abs(dbestD) > Math.abs(modeMaxNote.delta.v))
          modeMaxNote.delta = {s:grid[s], v:dbestD};
      }
      if (base[s]){
        var dce5 = cell[0] - base[s][0];
        var dpe5 = cell[1] - base[s][1];
        d5Max = Math.max(d5Max, Math.abs(dce5), Math.abs(dpe5));
        heatMax = Math.max(heatMax, Math.abs(dce5 + dpe5));
        var dbest5 = Math.abs(dce5) >= Math.abs(dpe5) ? dce5 : dpe5;
        if (!modeMaxNote.d5 || Math.abs(dbest5) > Math.abs(modeMaxNote.d5.v))
          modeMaxNote.d5 = {s:grid[s], v:dbest5};
      }
    }
  }
}
function computeGapBands(){
  gapBandsIdx = [];
  var miss = (DS && DS.meta && DS.meta.missing_minutes) || [];
  var byNext = {};
  miss.forEach(function(minutesStr){
    var nextIdx = -1;
    for (var i = 0; i < N; i++){
      if (frames[i].t.slice(0, 5) > minutesStr){ nextIdx = i; break; }
    }
    if (nextIdx <= 0) return;
    if (!byNext[nextIdx]) byNext[nextIdx] = {fromIdx: nextIdx - 1, toIdx: nextIdx, minutes: []};
    byNext[nextIdx].minutes.push(minutesStr);
  });
  Object.keys(byNext).forEach(function(k){
    var b = byNext[k];
    b.label = b.minutes[0] === b.minutes[b.minutes.length - 1]
      ? b.minutes[0] : b.minutes[0] + '–' + b.minutes[b.minutes.length - 1];
    gapBandsIdx.push(b);
  });
}
function parseHash(){
  var h = (typeof location !== 'undefined' && location.hash) || '';
  var mf = h.match(/f=(\d+)/), ms = h.match(/s=([A-Za-z0-9_]+)/), mfit = h.match(/fit=([01])/);
  return {f: mf ? parseInt(mf[1], 10) : null, s: ms ? ms[1].toUpperCase() : null,
    fit: mfit ? parseInt(mfit[1], 10) : null};
}
function writeHash(){
  try {
    history.replaceState(null, '', '#f=' + playhead + '&s=' + activeSym + (fitOn ? '&fit=1' : ''));
  } catch (e) {}
}
function otherSymbol(){
  for (var i = 0; i < embedSymbols.length; i++){
    if (embedSymbols[i] !== activeSym) return embedSymbols[i];
  }
  return DATA.confluence_symbol || primarySym;
}
function loadDataset(sym){
  DS = (DATA.symbols && DATA.symbols[sym]) || (DATA.symbols && DATA.symbols[primarySym]) || null;
  if (!DS) return false;
  activeSym = (DS.meta && DS.meta.symbol) ? DS.meta.symbol : sym;
  frames = DS.frames || [];
  ladder = DS.ladder || [];
  grid = DS.strikes || [];
  chapters = DS.chapters || [];
  highlights = DS.highlights || [];
  episodes = DS.episodes || [];
  wallEpisodes = DS.wall_episodes || [];
  N = frames.length;
  spots = series('spot'); netGex = series('net_gex'); callGex = series('call_gex'); putGex = series('put_gex');
  ceOi = series('ce_oi'); peOi = series('pe_oi'); pcrOi = series('pcr_oi');
  ceVol = series('ce_vol'); peVol = series('pe_vol');
  callWalls = series('call_wall'); putWalls = series('put_wall');
  maxPains = series('max_pain'); flips = series('flip');
  openSpot = spots[0] || 0;
  computeHourTicks();
  computeMaxima();
  computeGapBands();
  compareFrames = (DATA.compare && DATA.compare[activeSym]) || [];
  if (typeof scrub !== 'undefined' && scrub) scrub.max = String(Math.max(0, N - 1));
  buildChapterChips();
  buildHlChips();
  buildSymTabs();
  var other = otherSymbol();
  var f1t = el('f1-title'); if (f1t) f1t.textContent = 'F1 · ' + activeSym + ' futures basis — context';
  var f2t = el('f2-title'); if (f2t) f2t.textContent = 'F2 · ' + other + ' mini-lane — context';
  var f2lab = el('f2-lab'); if (f2lab) f2lab.textContent = 'Context only · dot coloured by ' + other + ' net GEX sign';
  var cmpBtn = el('compare-toggle');
  if (cmpBtn){
    cmpBtn.style.display = compareFrames.length ? '' : 'none';
    var cd = DATA.compare_dates && DATA.compare_dates[activeSym];
    cmpBtn.textContent = 'Compare' + (cd ? ' ' + cd.slice(5) : '');
    cmpBtn.setAttribute('aria-pressed', String(compareOn));
  }
  datasetLoaded = true;
  return true;
}
function setSymbol(sym, frameIdx){
  if (!DATA.symbols || !DATA.symbols[sym]) sym = primarySym;
  loadDataset(sym);
  playhead = clampIdx(frameIdx != null && isFinite(frameIdx) ? frameIdx : 0);
  render();
}
function clearChipBox(box){
  if (!box) return;
  box.innerHTML = '';
  if (box.firstChild && box.removeChild){ while (box.firstChild) box.removeChild(box.firstChild); }
}
function buildSymTabs(){
  var box = el('sym-tabs');
  if (!box) return;
  clearChipBox(box);
  if (embedSymbols.length < 2 || !DATA.symbols){ box.style.display = 'none'; return; }
  box.style.display = '';
  embedSymbols.forEach(function(sym){
    if (!DATA.symbols[sym]) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'sym-tab' + (sym === activeSym ? ' is-active' : '');
    b.textContent = sym;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(sym === activeSym));
    b.setAttribute('aria-label', 'Show ' + sym + ' dataset');
    b.addEventListener('click', function(){
      var hf = parseHash().f;
      setSymbol(sym, hf);
    });
    box.appendChild(b);
  });
}
function nextHighlight(){
  for (var i = 0; i < highlights.length; i++){
    if (highlights[i].frame > playhead){
      if (playing) setPlaying(false);
      setFrame(highlights[i].frame);
      return;
    }
  }
}
function prevHighlight(){
  for (var i = highlights.length - 1; i >= 0; i--){
    if (highlights[i].frame < playhead){
      if (playing) setPlaying(false);
      setFrame(highlights[i].frame);
      return;
    }
  }
}

var chipEls = [];
function buildChapterChips(){
  var chipsBox = el('chapters');
  chipEls = [];
  if (!chipsBox) return;
  clearChipBox(chipsBox);
  chapters.forEach(function(ch, ci){
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = (ch.label.indexOf(ch.t.slice(0, 5)) === 0 ? ch.label : ch.t.slice(0, 5) + ' · ' + ch.label);
    b.setAttribute('aria-label', 'Jump to chapter ' + ch.label + ' at ' + ch.t);
    b.addEventListener('click', function(){ setFrame(ch.i); });
    chipsBox.appendChild(b);
    chipEls.push(b);
  });
}
/* Highlights rail: highlight chips + squeeze-episode chips (merged episodes
   already carried by a highlight chip are not duplicated). */
var hlChipEls = [];
var epChipEls = [];
function buildHlChips(){
  var box = el('hl-chips');
  hlChipEls = [];
  epChipEls = [];
  if (!box) return;
  clearChipBox(box);
  highlights.forEach(function(h){
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip hl-chip';
    b.textContent = h.time + ' · ' + h.tag + ' ' + (h.marker || h.value);
    b.setAttribute('aria-label', 'Jump to highlight ' + h.tag + ' at ' + h.time + ', frame ' + h.frame);
    b.addEventListener('click', function(){
      if (playing) setPlaying(false);
      setFrame(h.frame);
    });
    box.appendChild(b);
    hlChipEls.push(b);
  });
  episodes.forEach(function(ep){
    if (ep.merged_highlight) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip hl-chip';
    var dv = ep.type === 'PUT_COVERING' ? ep.dpe : (ep.type === 'WRITING_SURGE' ? ep.dce + ep.dpe : ep.dce);
    b.textContent = ep.end_t + ' · ' + ep.type + ' ' + fmtSigned(dv / 1e6, 2) + 'M';
    b.setAttribute('aria-label', 'Jump to squeeze episode ' + ep.type + ' ending ' + ep.end_t);
    b.addEventListener('click', function(){
      if (playing) setPlaying(false);
      setFrame(ep.end);
    });
    box.appendChild(b);
    epChipEls.push({el:b, ep:ep});
  });
}

function currentChapter(){
  var cur = chapters.length ? chapters[0] : null;
  for (var i = 0; i < chapters.length; i++){
    if (chapters[i].i <= playhead) cur = chapters[i];
  }
  return cur;
}

var scrub = el('scrub');
scrub.max = String(N - 1);
scrub.addEventListener('input', function(){ setFrame(parseInt(scrub.value, 10) || 0); });
el('speed').addEventListener('change', function(e){ speed = parseFloat(e.target.value) || 1; });
el('loop').addEventListener('change', function(){ /* read at end of day */ });
document.querySelectorAll('[data-step]').forEach(function(btn){
  btn.addEventListener('click', function(){ setFrame(playhead + (parseInt(btn.getAttribute('data-step'), 10) || 0)); });
});
el('restart').addEventListener('click', function(){ setFrame(0); lastTs = null; acc = 0; });
el('ladder-level').addEventListener('click', function(){ setLadderMode('level'); });
el('ladder-delta').addEventListener('click', function(){ setLadderMode('delta'); });
if (el('ladder-gex')) el('ladder-gex').addEventListener('click', function(){ setLadderMode('gex'); });
if (el('ladder-vol')) el('ladder-vol').addEventListener('click', function(){ setLadderMode('volume'); });
if (el('ladder-d5')) el('ladder-d5').addEventListener('click', function(){ setLadderMode('d5'); });
function setHeatMode(m){
  heatMode = m;
  if (el('heat-mode-d5')) el('heat-mode-d5').setAttribute('aria-pressed', String(m === 'd5f'));
  if (el('heat-mode-since')) el('heat-mode-since').setAttribute('aria-pressed', String(m === 'since'));
  drawHeat();
}
if (el('heat-mode-d5')) el('heat-mode-d5').addEventListener('click', function(){ setHeatMode('d5f'); });
if (el('heat-mode-since')) el('heat-mode-since').addEventListener('click', function(){ setHeatMode('since'); });
function setGexMode(m){
  gexMode = m;
  if (el('gex-mode-parts')) el('gex-mode-parts').setAttribute('aria-pressed', String(m === 'parts'));
  if (el('gex-mode-net')) el('gex-mode-net').setAttribute('aria-pressed', String(m === 'net'));
  var lg = el('gex-legend');
  if (lg) lg.innerHTML = m === 'net'
    ? '<span class="sw" style="background:#FFFFFF"></span><b>net GEX only</b> · components hidden, zoomed to net range · above zero = long gamma (recorder convention)'
    : '<span class="sw" style="background:var(--green)"></span>above zero = long gamma (recorder convention) <span class="sw" style="background:var(--red)"></span>below zero = short gamma <span class="mini-chip" style="color:#F0A0A6;border-color:rgba(255,92,108,.5)">call-GEX</span><span class="mini-chip" style="color:#86D6A9;border-color:rgba(47,224,138,.5)">put-GEX</span>';
  drawGex();
}
if (el('gex-mode-parts')) el('gex-mode-parts').addEventListener('click', function(){ setGexMode('parts'); });
if (el('gex-mode-net')) el('gex-mode-net').addEventListener('click', function(){ setGexMode('net'); });
document.querySelectorAll('.heat-ext-row').forEach(function(row){
  function jumpHeatRow(){
    var sym = row.getAttribute('data-sym');
    var fr = parseInt(row.getAttribute('data-frame'), 10);
    var md = row.getAttribute('data-mode');
    if (!isFinite(fr)) return;
    if (playing) setPlaying(false);
    if (md && md !== heatMode) setHeatMode(md);
    if (sym && sym !== activeSym && DATA.symbols && DATA.symbols[sym]) setSymbol(sym, fr);
    else setFrame(fr);
  }
  row.addEventListener('click', jumpHeatRow);
  row.addEventListener('keydown', function(e){
    if (e.key === 'Enter' || e.key === ' '){ if (e.preventDefault) e.preventDefault(); jumpHeatRow(); }
  });
});
if (el('hl-prev')) el('hl-prev').addEventListener('click', function(){ prevHighlight(); });
if (el('hl-next')) el('hl-next').addEventListener('click', function(){ nextHighlight(); });
if (el('compare-toggle')) el('compare-toggle').addEventListener('click', function(){
  compareOn = !compareOn;
  el('compare-toggle').setAttribute('aria-pressed', String(compareOn));
  drawAll();
});
function copyTextToClipboard(txt){
  function fallback(){
    try {
      var ta = document.createElement('textarea');
      ta.value = txt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    } catch (e) {}
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(txt).catch(fallback);
    } else fallback();
  } catch (e) { fallback(); }
}
if (el('copy-link')) el('copy-link').addEventListener('click', function(){ copyTextToClipboard(location.href); });
if (el('copy-summary')) el('copy-summary').addEventListener('click', function(){
  var f = frames[playhead];
  if (!f) return;
  var ch2 = currentChapter();
  var regimeW = Math.abs(f.net_gex) < 1 ? 'Flat' : (f.net_gex > 0 ? 'Long gamma' : 'Short gamma');
  var txt = activeSym + ' ' + (DATA.date || '') + ' ' + f.t + ' (frame ' + (playhead + 1) + '/' + N + ')\n' +
    'Spot ' + fmt2(f.spot) + ' · call wall −' + fmtInt(f.call_wall - f.spot) + ' pts · put wall +' +
    fmtInt(f.spot - f.put_wall) + ' pts · max pain ' + fmtSigned(f.spot - f.max_pain, 0) + ' pts\n' +
    'Net GEX ' + fmtSigned(f.net_gex, 2) + ' Cr/pt (' + regimeW + ') · PCR-OI ' + Number(f.pcr_oi).toFixed(2) +
    ' · PCR-vol ' + Number(f.pcr_vol).toFixed(2) + '\n' +
    'CE OI ' + (f.ce_oi / 1e6).toFixed(2) + 'M · PE OI ' + (f.pe_oi / 1e6).toFixed(2) + 'M' +
    (ch2 ? '\nChapter: ' + ch2.label + ' — ' + ch2.expl : '');
  copyTextToClipboard(txt);
});
function exportPng(){
  try {
    var ids = ['canvas-spot', 'canvas-gex', 'canvas-oi', 'canvas-ladder', 'canvas-heat'];
    var cvs = [];
    ids.forEach(function(id){ var c = el(id); if (c && c.width > 0 && c.height > 0) cvs.push(c); });
    if (!cvs.length || typeof document === 'undefined' || !document.createElement) return;
    var targetW = 1600, pad = 16, headerH = 96, gapY = 12;
    var totalH = headerH + pad;
    cvs.forEach(function(c){ totalH += Math.round(c.height * (targetW - 2 * pad) / c.width) + gapY; });
    var off = document.createElement('canvas');
    off.width = targetW; off.height = totalH;
    var octx = off.getContext('2d');
    if (!octx) return;
    octx.fillStyle = '#000000';
    octx.fillRect(0, 0, targetW, totalH);
    octx.fillStyle = '#E8E8E8';
    octx.font = '600 22px ui-monospace, Menlo, Consolas, monospace';
    var f3 = frames[playhead] || {};
    octx.fillText(activeSym + ' recorder replay · ' + (DATA.date || '') + ' · ' + (f3.t || '') +
      ' · frame ' + (playhead + 1) + '/' + N, pad, pad + 24);
    octx.font = '16px ui-monospace, Menlo, Consolas, monospace';
    octx.fillStyle = '#AEB6C2';
    octx.fillText('Spot ' + (f3.spot != null ? fmt2(f3.spot) : '—') + ' · Net GEX ' +
      (f3.net_gex != null ? fmtSigned(f3.net_gex, 2) : '—') + ' Cr/pt · PCR-OI ' +
      (f3.pcr_oi != null ? Number(f3.pcr_oi).toFixed(2) : '—') + ' · CE OI ' +
      (f3.ce_oi != null ? (f3.ce_oi / 1e6).toFixed(2) + 'M' : '—') + ' · PE OI ' +
      (f3.pe_oi != null ? (f3.pe_oi / 1e6).toFixed(2) + 'M' : '—'), pad, pad + 52);
    var yy = headerH;
    cvs.forEach(function(c){
      var hh = Math.round(c.height * (targetW - 2 * pad) / c.width);
      octx.drawImage(c, pad, yy, targetW - 2 * pad, hh);
      yy += hh + gapY;
    });
    if (off.toBlob && typeof URL !== 'undefined' && URL.createObjectURL){
      off.toBlob(function(blob){
        if (!blob) return;
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'recorder_' + activeSym.toLowerCase() + '_' + (DATA.date || '') + '_' +
          (frames[playhead] ? frames[playhead].t.replace(/[^0-9]/g, '').slice(0, 4) : '0000') + '.png';
        if (a.click) a.click();
        if (URL.revokeObjectURL) URL.revokeObjectURL(a.href);
      });
    }
  } catch (e) {}
}
if (el('export-png')) el('export-png').addEventListener('click', function(){ exportPng(); });

/* Fit screen: default OFF at all widths (tall scroll mode); #fit=1 opts in; toggling redraws on
   the next animation frame once the shell has its new size. */
var fitBtn = el('fit-toggle');
var filmShell = el('film-shell');
var fitOn = parseHash().fit === 1; /* default OFF at all widths; #fit=1 opts in */
function setFit(on, redraw){
  fitOn = on;
  if (filmShell && filmShell.classList) filmShell.classList.toggle('fit', on);
  if (document.body && document.body.classList) document.body.classList.toggle('fit', on);
  if (fitBtn && fitBtn.setAttribute) fitBtn.setAttribute('aria-pressed', String(on));
  if (redraw) requestAnimationFrame(function(){ drawAll(); });
}
if (fitBtn) fitBtn.addEventListener('click', function(){ setFit(!fitOn, true); });
setFit(fitOn, false);
function setLadderMode(m){
  ladderMode = m;
  el('ladder-level').setAttribute('aria-pressed', String(m === 'level'));
  el('ladder-delta').setAttribute('aria-pressed', String(m === 'delta'));
  if (el('ladder-gex')) el('ladder-gex').setAttribute('aria-pressed', String(m === 'gex'));
  if (el('ladder-vol')) el('ladder-vol').setAttribute('aria-pressed', String(m === 'volume'));
  if (el('ladder-d5')) el('ladder-d5').setAttribute('aria-pressed', String(m === 'd5'));
  drawAll();
}

var playBtn = el('play');
function setPlaying(on){
  playing = on;
  playBtn.textContent = on ? '❚❚ Pause' : '▶ Play';
  playBtn.setAttribute('aria-label', on ? 'Pause the replay' : 'Play the replay');
  lastTs = null; acc = 0;
  if (on){ rafId = requestAnimationFrame(tick); }
  else if (rafId != null){ cancelAnimationFrame(rafId); rafId = null; }
}
function togglePlay(){
  if (resumeTimer){ clearTimeout(resumeTimer); resumeTimer = null; }
  if (!playing && playhead >= N - 1){ playhead = 0; }
  setPlaying(!playing);
  render();
}
playBtn.addEventListener('click', togglePlay);
function tick(ts){
  if (!playing) return;
  if (lastTs == null) lastTs = ts;
  var dt = (ts - lastTs) / 1000;
  lastTs = ts;
  acc += dt * 8 * speed; /* 1x = 8 frames/sec */
  var steps = Math.floor(acc);
  if (steps > 0){
    acc -= steps;
    var target = playhead + steps;
    /* Auto-pause at highlights (playback only, never on scrub/step): pause on
       crossing, pulse the chapter badge, resume after 1500ms if still enabled. */
    var apEl = el('autopause');
    if (apEl && apEl.checked){
      var cross = null;
      highlights.forEach(function(h){
        if (!cross && h.frame > playhead && h.frame <= target) cross = h;
      });
      if (cross){
        setFrame(cross.frame);
        setPlaying(false);
        var badge = el('hl-badge');
        if (badge && badge.classList){
          badge.classList.remove('pulse');
          void badge.offsetWidth;
          badge.classList.add('pulse');
          setTimeout(function(){ badge.classList.remove('pulse'); }, 1600);
        }
        resumeTimer = setTimeout(function(){
          resumeTimer = null;
          var ap2 = el('autopause');
          if (ap2 && ap2.checked && !playing) setPlaying(true);
        }, 1500);
        return;
      }
    }
    if (target >= N - 1){
      if (el('loop').checked){
        target = target - (N - 1);
        setFrame(clampIdx(target));
      } else {
        setFrame(N - 1);
        setPlaying(false);
        return;
      }
    } else {
      setFrame(target);
    }
  }
  rafId = requestAnimationFrame(tick);
}

document.addEventListener('keydown', function(e){
  var t = e.target;
  var tag = t && t.tagName ? t.tagName : '';
  if (tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (tag === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox') return;
  if (e.code === 'Space' || e.key === ' '){
    if (tag === 'BUTTON') return; /* let the focused button activate */
    e.preventDefault();
    togglePlay();
  } else if (e.key === 'n' || e.key === 'N'){
    e.preventDefault();
    nextHighlight();
  } else if (e.key === 'p' || e.key === 'P'){
    e.preventDefault();
    prevHighlight();
  } else if (e.key === 'ArrowLeft'){
    e.preventDefault();
    setFrame(playhead - (e.shiftKey ? 5 : 1));
  } else if (e.key === 'ArrowRight'){
    e.preventDefault();
    setFrame(playhead + (e.shiftKey ? 5 : 1));
  }
});

function setFrame(i){
  playhead = clampIdx(i);
  render();
}

var resizeTimer = null;
function scheduleRedraw(){
  if (resizeTimer) clearTimeout(resizeTimer);
  resizeTimer = setTimeout(drawAll, 80);
}
window.addEventListener('resize', scheduleRedraw);
/* Canvas containers drive redraws in fit mode (toggle, viewport resize,
   panel-grid reflow); canvases are sized from their wrappers each draw. */
if (typeof ResizeObserver !== 'undefined'){
  var resizeObserver = new ResizeObserver(scheduleRedraw);
  var roTargets = document.querySelectorAll('#film-shell, #panel-grid, .canvas-wrap');
  if (roTargets && roTargets.forEach){
    roTargets.forEach(function(t){ resizeObserver.observe(t); });
  }
}

function fitCanvas(cv, minH, minW){
  /* Measure the .canvas-wrap host (flex-sized in fit mode), not the canvas
     itself — measuring the canvas would be circular when it is absolutely
     positioned inside the wrap. Sparklines (no wrap parent) use their own rect. */
  var host = cv.parentElement;
  var useWrap = host && host.className && host.className.indexOf('canvas-wrap') >= 0;
  var rect = useWrap ? host.getBoundingClientRect() : cv.getBoundingClientRect();
  var dpr = window.devicePixelRatio || 1;
  var w = Math.max(minW || 260, Math.round(rect.width));
  var h = Math.max(minH || 70, Math.round(rect.height));
  var W = Math.round(w * dpr), H = Math.round(h * dpr);
  if (cv.width !== W || cv.height !== H){ cv.width = W; cv.height = H; }
  var ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = '11px ui-monospace, Menlo, Consolas, monospace';
  return {ctx:ctx, w:w, h:h};
}
function geom(w, h){
  if (h < 120) return {l:40, r:w - 10, t:4, b:h - 16};
  return {l:66, r:w - 14, t:12, b:h - 24};
}
function xFor(i, g){ return g.l + (N <= 1 ? 0 : (i / (N - 1)) * (g.r - g.l)); }
function yFor(v, g, ymin, ymax){
  if (ymax === ymin) return (g.t + g.b) / 2;
  return g.b - ((v - ymin) / (ymax - ymin)) * (g.b - g.t);
}
function domain(vals, includeZero){
  var lo = Infinity, hi = -Infinity;
  vals.forEach(function(v){ if (v != null && isFinite(v) && v !== undefined){ lo = Math.min(lo, v); hi = Math.max(hi, v); } });
  if (!isFinite(lo)){ lo = 0; hi = 1; }
  if (includeZero){ lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  var pad = (hi - lo) * 0.1 || 1;
  return {lo:lo - pad, hi:hi + pad};
}
function drawAxes(ctx, g, ymin, ymax, fmt, zeroVal){
  ctx.save();
  ctx.strokeStyle = '#3A4150';
  ctx.fillStyle = '#AEB6C2';
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  var shortAxis = (g.b - g.t) < 86; /* short canvas: label only min/max ticks */
  if (shortAxis) ctx.font = '9px ui-monospace, Menlo, Consolas, monospace';
  for (var k = 0; k <= 4; k++){
    var v = ymin + (ymax - ymin) * k / 4;
    var y = yFor(v, g, ymin, ymax);
    ctx.beginPath(); ctx.moveTo(g.l, y); ctx.lineTo(g.r, y); ctx.stroke();
    if (!shortAxis || k === 0 || k === 4) ctx.fillText(fmt(v), g.l - 8, y);
  }
  if (zeroVal != null && zeroVal >= ymin && zeroVal <= ymax){
    ctx.strokeStyle = 'rgba(232,232,232,0.35)';
    ctx.beginPath();
    var zy = yFor(zeroVal, g, ymin, ymax);
    ctx.moveTo(g.l, zy); ctx.lineTo(g.r, zy); ctx.stroke();
  }
  ctx.strokeStyle = '#343C4A';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  hourTicks.forEach(function(tk){
    var x = xFor(tk.i, g);
    ctx.beginPath(); ctx.moveTo(x, g.t); ctx.lineTo(x, g.b); ctx.stroke();
    ctx.fillText(tk.label, x, g.b + 5);
  });
  ctx.restore();
}
function pathSeries(ctx, values, g, ymin, ymax, upto, xMap){
  ctx.beginPath();
  var pen = false;
  var last = Math.min(upto, values.length - 1);
  for (var i = 0; i <= last; i++){
    var v = values[i];
    var x = xMap ? xMap(i) : xFor(i, g);
    if (v == null || !isFinite(v)){ pen = false; continue; }
    var y = yFor(v, g, ymin, ymax);
    if (!pen){ ctx.moveTo(x, y); pen = true; }
    else ctx.lineTo(x, y);
  }
}
function dot(ctx, x, y, color, r){
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r || 3.5, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}
function playheadLine(ctx, g){
  var x = xFor(playhead, g);
  ctx.save();
  ctx.strokeStyle = 'rgba(255,176,32,0.95)';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(x, g.t); ctx.lineTo(x, g.b); ctx.stroke();
  ctx.restore();
}
function ghostAndReveal(ctx, values, g, ymin, ymax, color, width){
  ctx.save();
  ctx.strokeStyle = 'rgba(232,232,232,0.22)';
  ctx.lineWidth = 1;
  pathSeries(ctx, values, g, ymin, ymax, values.length - 1);
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width || 2;
  ctx.lineJoin = 'round';
  pathSeries(ctx, values, g, ymin, ymax, playhead);
  ctx.stroke();
  ctx.restore();
}

function tagColor(tag){
  var t = (tag || '').split('+')[0].trim();
  if (t.indexOf('REGIME') === 0) return '#2FE08A';
  if (t === 'CALL_COVERING' || t === 'OPEN_OI_SURGE' || t === 'UNWIND_BURST' || t === 'WRITING_SURGE') return '#63B3FF';
  if (t === 'PUT_COVERING' || t === 'TROUGH_GEX' || t === 'PCR_OI_MIN' || t.indexOf('WALL_TEST') === 0) return '#B79CFF';
  return '#FFB020';
}
function drawRegimeShading(ctx, g){
  ctx.save();
  for (var i = 0; i < N; i++){
    /* Wash = 5-frame majority regime (visual only; sign data elsewhere unchanged). */
    var pos = 0, neg = 0;
    for (var k2 = Math.max(0, i - 2); k2 <= Math.min(N - 1, i + 2); k2++){
      if (netGex[k2] > 0) pos++;
      else if (netGex[k2] < 0) neg++;
    }
    ctx.fillStyle = pos > neg ? 'rgba(47,224,138,0.08)' : (neg > pos ? 'rgba(255,92,108,0.08)' : 'rgba(232,232,232,0.03)');
    var x0 = xFor(Math.max(0, i - 0.5), g), x1 = xFor(Math.min(N - 1, i + 0.5), g);
    ctx.fillRect(x0, g.t, Math.max(1, x1 - x0), g.b - g.t);
  }
  ctx.restore();
}
function episodeFill(type){
  return type === 'PUT_COVERING' ? 'rgba(183,156,255,0.18)'
    : (type === 'WRITING_SURGE' ? 'rgba(255,176,32,0.18)' : 'rgba(99,179,255,0.18)');
}
function episodeEdge(type){
  return type === 'PUT_COVERING' ? '#B79CFF' : (type === 'WRITING_SURGE' ? '#FFB020' : '#63B3FF');
}
function drawEpisodeBands(ctx, g, withLabels){
  ctx.save();
  episodes.forEach(function(ep, bi){
    var x0 = xFor(ep.start, g), x1 = xFor(ep.end, g);
    ctx.fillStyle = episodeFill(ep.type);
    ctx.fillRect(x0, g.t, Math.max(2, x1 - x0), g.b - g.t);
    ctx.strokeStyle = episodeEdge(ep.type);
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, g.t); ctx.lineTo(x0, g.b);
    ctx.moveTo(x1, g.t); ctx.lineTo(x1, g.b);
    ctx.stroke();
    ctx.globalAlpha = 1;
  });
  ctx.restore();
}
function drawEpisodeLabels(ctx, g, collector){
  /* Labels are drawn last (after candles). At short plot heights (<120px)
     only the two largest episodes by |ΔOI| are labelled; the rest are
     colour-only bands (rail chips, tooltips and the static table carry them). */
  if (!episodes.length) return;
  function epMag(ep){
    return ep.type === 'PUT_COVERING' ? Math.abs(ep.dpe)
      : (ep.type === 'WRITING_SURGE' ? Math.abs(ep.dce + ep.dpe) : Math.abs(ep.dce));
  }
  var ranked = episodes.slice().sort(function(a, b){ return epMag(b) - epMag(a); });
  var topKeys = {};
  ranked.slice(0, 2).forEach(function(ep){ topKeys[ep.start + '_' + ep.end + '_' + ep.type] = true; });
  var shortPlot = (g.b - g.t) < 120;
  ctx.save();
  episodes.forEach(function(ep, bi){
    if (shortPlot && !topKeys[ep.start + '_' + ep.end + '_' + ep.type]) return;
    var x0 = xFor(ep.start, g);
    var short = ep.type === 'WRITING_SURGE' ? 'WRITE' : (ep.type === 'PUT_COVERING' ? 'COVER' : 'UNWIND');
    var lab = short + ' ' + ep.start_t + '–' + ep.end_t.slice(3);
    var lx = x0 + 3;
    if (!shortPlot && lx < g.l + 165) lx = g.l + 165;
    if (lx > g.r - 120) lx = g.r - 120;
    var ly = g.t + 10 + (bi % 2) * 11;
    if (x0 < g.l + 90) ly += 12; /* early bands: second row, clear of wall/diamond texts at the left edge */
    if (collector){
      collector.push({text:lab, x:lx, y:ly, align:'left', color:episodeEdge(ep.type),
        font:'600 9px ui-monospace, Menlo, Consolas, monospace', fontPx:9});
    } else {
      ctx.fillStyle = episodeEdge(ep.type);
      ctx.font = '600 9px ui-monospace, Menlo, Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(lab, lx, ly);
    }
  });
  ctx.restore();
}
function renderPanelALabels(ctx, g, labels){
  /* Single collision pass for every Panel A text (episode bands, wall
     diamonds, highlight markers, wall names, flip): sorted by y, any label
     whose x-range overlaps a placed label within 18px vertical is shifted
     down in 18px steps (18px fits the 12px aftermath pills). Labels with a
     `pill` field render as filled rounded pills; their width estimate
     includes the 12px horizontal pill padding. */
  if (!labels.length) return;
  labels.forEach(function(l){
    if (l.callout){
      l.w = l.boxW;
      l.x0 = l.x - l.w / 2;
    } else {
      l.w = l.text.length * (l.fontPx || 10) * 0.62 + (l.pill ? 12 : 0);
      l.x0 = l.align === 'right' ? l.x - l.w : l.x;
    }
    l.x1 = l.x0 + l.w;
  });
  labels.sort(function(a, b){ return a.y - b.y; });
  var placed = [];
  ctx.save();
  labels.forEach(function(l){
    var y = l.y;
    var guard = 0;
    while (guard++ < 14){
      var ly0 = l.callout ? y - l.boxH / 2 : y;
      var ly1 = l.callout ? y + l.boxH / 2 : y;
      var clash = placed.some(function(p){
        var vOverlap = !(ly1 + 18 <= p.y0 || p.y1 + 18 <= ly0);
        return vOverlap && l.x0 < p.x1 + 2 && p.x0 < l.x1 + 2;
      });
      if (!clash) break;
      y += 18;
    }
    if (l.pill && y < g.t + 9) y = g.t + 9;
    if (l.callout){
      if (y - l.boxH / 2 < g.t + 1) y = g.t + 1 + l.boxH / 2;
      if (y + l.boxH / 2 > g.b - 1) y = g.b - 1 - l.boxH / 2;
    }
    if (y > g.b - 2) y = g.b - 2;
    placed.push({x0:l.x0, x1:l.x1, y0:l.callout ? y - l.boxH / 2 : y, y1:l.callout ? y + l.boxH / 2 : y});
    if (l.callout){
      var bx = l.x - l.boxW / 2, by = y - l.boxH / 2, br = 6;
      ctx.save();
      ctx.strokeStyle = l.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      var lx2 = Math.max(bx, Math.min(bx + l.boxW, l.ax));
      ctx.moveTo(lx2, l.ay < y ? by : by + l.boxH);
      ctx.lineTo(l.ax, l.ay);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(bx + br, by);
      ctx.arcTo(bx + l.boxW, by, bx + l.boxW, by + l.boxH, br);
      ctx.arcTo(bx + l.boxW, by + l.boxH, bx, by + l.boxH, br);
      ctx.arcTo(bx, by + l.boxH, bx, by, br);
      ctx.arcTo(bx, by, bx + l.boxW, by, br);
      ctx.closePath();
      ctx.fillStyle = '#171B22';
      ctx.fill();
      ctx.strokeStyle = l.color;
      ctx.stroke();
      ctx.font = l.font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#E8E8E8';
      ctx.fillText(l.lines[0], l.x, y - 8);
      ctx.fillStyle = l.color;
      ctx.fillText(l.lines[1], l.x, y + 8);
      ctx.restore();
    } else if (l.pill){
      var pillW2 = pillWidth(ctx, l.text, l.font);
      var pillCx = l.align === 'center' ? l.x : (l.align === 'right' ? l.x - pillW2 / 2 : l.x + pillW2 / 2);
      drawPill(ctx, l.text, pillCx, y, l.pill[0], l.pill[1], l.font);
    } else {
      ctx.font = l.font;
      ctx.fillStyle = l.color;
      ctx.textAlign = l.align;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(l.text, l.x, y);
    }
  });
  ctx.restore();
}
function drawHighlightLines(ctx, g){
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  highlights.forEach(function(h){
    var x = xFor(h.frame, g);
    if (x < g.l || x > g.r) return;
    ctx.globalAlpha = 0.45;
    ctx.strokeStyle = tagColor(h.tag);
    ctx.beginPath(); ctx.moveTo(x, g.t); ctx.lineTo(x, g.b); ctx.stroke();
  });
  ctx.restore();
}
function drawHighlightDot(ctx, g, x, y, h, labelY, collector){
  var col = tagColor(h.tag);
  dot(ctx, x, y, col, 3.5);
  var label = h.marker || h.value;
  var ly = labelY != null ? labelY : y - 7;
  var right = x > g.r - 120;
  if (collector){
    collector.push({text:label, x:right ? x - 7 : x + 7, y:ly, align:right ? 'right' : 'left',
      color:col, font:'600 10px ui-monospace, Menlo, Consolas, monospace', fontPx:10});
    return;
  }
  ctx.save();
  ctx.font = '600 10px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillStyle = col;
  ctx.textBaseline = 'alphabetic';
  if (right){ ctx.textAlign = 'right'; ctx.fillText(label, x - 7, ly); }
  else { ctx.textAlign = 'left'; ctx.fillText(label, x + 7, ly); }
  ctx.restore();
}
function drawHighlightMarkers(ctx, g, ymin, ymax, panel, getY, collector){
  /* Panel A short heights: WALL_TEST marker text only on the closest
     approach per wall (88pts call / 233pts put); other dots stay bare. */
  var shortA = panel === 'A' && (g.b - g.t) < 120;
  var closestCallD = Infinity, closestPutD = Infinity;
  if (shortA){
    wallEpisodes.forEach(function(w){
      if (w.side === 'call') closestCallD = Math.min(closestCallD, w.distance);
      else closestPutD = Math.min(closestPutD, w.distance);
    });
  }
  var items = [];
  highlights.forEach(function(h){
    if (h.panel !== panel) return;
    var yv = getY ? getY(h) : h.y;
    if (yv == null || !isFinite(yv)) return;
    items.push({h:h, x:xFor(h.frame, g), y:yFor(yv, g, ymin, ymax)});
  });
  /* Collision avoidance: labels sorted by y, nudged to >=14px separation. */
  items.sort(function(a, b){ return a.y - b.y; });
  var lastY = -Infinity;
  items.forEach(function(it){
    var ly = it.y - 7;
    if (ly - lastY < 14) ly = lastY + 14;
    lastY = ly;
    var primary = it.h.tag.split('+')[0].trim();
    /* Dedupe: a WALL_TEST marker on a wall-episode extreme frame draws dot
       only (all modes) — the diamond pass owns that frame's distance text.
       Short mode additionally suppresses non-closest wall-test labels. */
    var hasDiamond = panel === 'A' && (primary === 'WALL_TEST_HIGH' || primary === 'WALL_TEST_LOW') &&
      wallEpisodes.some(function(w){ return w.extreme === it.h.frame; });
    if (hasDiamond ||
        (shortA && ((primary === 'WALL_TEST_HIGH' && it.h.marker !== closestCallD + 'pts') ||
                    (primary === 'WALL_TEST_LOW' && it.h.marker !== closestPutD + 'pts')))){
      dot(ctx, it.x, it.y, tagColor(it.h.tag), 3.5); /* bare dot, no text */
      return;
    }
    drawHighlightDot(ctx, g, it.x, it.y, it.h, ly, collector);
  });
}
function drawHover(ctx, g, canvasId, ymin, ymax, getY){
  if (hoverState.canvasId !== canvasId || hoverState.idx == null) return;
  var i = hoverState.idx;
  var x = xFor(i, g);
  ctx.save();
  ctx.strokeStyle = 'rgba(232,232,232,0.65)';
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x, g.t); ctx.lineTo(x, g.b); ctx.stroke();
  ctx.setLineDash([]);
  var yv = getY ? getY(i) : null;
  if (yv != null && isFinite(yv)) dot(ctx, x, yFor(yv, g, ymin, ymax), '#E8E8E8', 3);
  ctx.restore();
}
function drawSpark(id, values, color, includeZero){
  var cv = el(id);
  if (!cv || !cv.getContext) return;
  var fit = fitCanvas(cv, 16, 50);
  var ctx = fit.ctx;
  var g = {l:4, r:fit.w - 4, t:3, b:fit.h - 3};
  var d = domain(values, !!includeZero);
  ctx.save();
  if (includeZero && d.lo < 0 && d.hi > 0){
    ctx.strokeStyle = 'rgba(232,232,232,0.3)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    var zy = yFor(0, g, d.lo, d.hi);
    ctx.moveTo(g.l, zy); ctx.lineTo(g.r, zy); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(232,232,232,0.22)';
  ctx.lineWidth = 1;
  pathSeries(ctx, values, g, d.lo, d.hi, values.length - 1);
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  pathSeries(ctx, values, g, d.lo, d.hi, playhead);
  ctx.stroke();
  ctx.restore();
  dot(ctx, xFor(playhead, g), yFor(values[playhead], g, d.lo, d.hi), color, 2.5);
}
function drawSparks(){
  drawSpark('spark-spot', spots, '#FFB020', false);
  drawSpark('spark-gex', netGex, '#E8E8E8', true);
  drawSpark('spark-pcr', pcrOi, '#B79CFF', false);
  drawSpark('spark-ce', ceOi, '#FF8A5C', false);
  drawSpark('spark-pe', peOi, '#35D07F', false);
}

function drawGapBands(ctx, g, canvasId){
  var px = [];
  if (!gapBandsIdx.length) return px;
  ctx.save();
  gapBandsIdx.forEach(function(b){
    var x0 = xFor(Math.max(0, b.fromIdx), g);
    var x1 = xFor(b.toIdx, g);
    if (x1 - x0 < 1) return;
    ctx.fillStyle = 'rgba(174,182,193,0.10)';
    ctx.fillRect(x0, g.t, x1 - x0, g.b - g.t);
    ctx.beginPath();
    ctx.rect(x0, g.t, x1 - x0, g.b - g.t);
    ctx.clip();
    ctx.strokeStyle = 'rgba(174,182,193,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var lx = x0 - (g.b - g.t); lx < x1; lx += 6){
      ctx.moveTo(lx, g.b);
      ctx.lineTo(lx + (g.b - g.t), g.t);
    }
    ctx.stroke();
    px.push({x0:x0, x1:x1, label:b.label, nextIdx:b.toIdx});
  });
  ctx.restore();
  if (canvasId && hitInfo[canvasId]) hitInfo[canvasId].gapPx = px;
  return px;
}
function drawCompareGhost(ctx, g, ymin, ymax, kind){
  if (!compareOn || !compareFrames.length) return;
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.lineWidth = 1.2;
  if (kind === 'oi'){
    ctx.strokeStyle = 'rgba(255,138,92,0.45)';
    pathSeries(ctx, compareFrames.map(function(f){ return f.ce_oi / 1e6; }), g, ymin, ymax, compareFrames.length - 1);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(53,208,127,0.45)';
    pathSeries(ctx, compareFrames.map(function(f){ return f.pe_oi / 1e6; }), g, ymin, ymax, compareFrames.length - 1);
    ctx.stroke();
  } else {
    ctx.strokeStyle = 'rgba(174,182,193,0.65)';
    var vals = compareFrames.map(function(f){ return kind === 'spot' ? f.spot : f.net_gex; });
    pathSeries(ctx, vals, g, ymin, ymax, vals.length - 1);
    ctx.stroke();
  }
  ctx.restore();
}
function fmtCompactHM(v){
  var a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (a >= 1e3) return Math.round(v / 1e3) + 'k';
  return String(Math.round(v));
}
function fmtHeatVal(v){ return (v >= 0 ? '+' : '−') + fmtCompactHM(Math.abs(v)); }
function fmtCompactStrike(v){
  if (Math.abs(v) >= 10000){
    var s = (v / 1000).toFixed(1);
    if (s.slice(-2) === '.0') s = s.slice(0, -2);
    return s;
  }
  return String(v);
}
function fmtBandLabel(s0, s1){
  var suf = Math.abs(s1) >= 10000 ? 'k' : '';
  if (s0 === s1) return fmtCompactStrike(s0) + suf;
  return fmtCompactStrike(s0) + '–' + fmtCompactStrike(s1) + suf;
}
function heatColorCss(sign, frac){
  var f = Math.max(0, Math.min(1, frac));
  var a = 0.25 + 0.75 * Math.sqrt(f);
  return sign >= 0 ? 'rgba(45,180,220,' + a.toFixed(3) + ')' : 'rgba(255,110,60,' + a.toFixed(3) + ')';
}
function heatPosForFrac(frac){
  var a = Math.abs(frac);
  return frac < 0 ? 0.5 - 0.5 * Math.sqrt(a) : 0.5 + 0.5 * Math.sqrt(a);
}
function heatGradientCss(){
  var stops = [];
  [1, 9 / 16, 4 / 16, 1 / 16].forEach(function(f){
    stops.push(heatColorCss(-1, f) + ' ' + ((0.5 - 0.5 * Math.sqrt(f)) * 100).toFixed(1) + '%');
  });
  stops.push('#0B0D11 50%');
  [1 / 16, 4 / 16, 9 / 16, 1].forEach(function(f){
    stops.push(heatColorCss(1, f) + ' ' + ((0.5 + 0.5 * Math.sqrt(f)) * 100).toFixed(1) + '%');
  });
  return 'linear-gradient(90deg,' + stops.join(',') + ')';
}
function afterColor(ep){
  return ep.aftermath === 'FELL' ? '#FF5C6C' : (ep.aftermath === 'RALLY' ? '#2FE08A' : '#AEB6C2');
}
function afterGlyph(ep){
  return ep.aftermath === 'FELL' ? '▼' : (ep.aftermath === 'RALLY' ? '▲' : '◆');
}
function isCoveringEp(ep){
  return ep.type === 'CALL_COVERING' || ep.type === 'PUT_COVERING';
}
function afterPill(ep){
  return ep.aftermath === 'FELL' ? ['#FF5C6C', '#26040B']
    : (ep.aftermath === 'RALLY' ? ['#2FE08A', '#042117'] : ['#9AA3B2', '#12151B']);
}
function pillWidth(ctx, text, font){
  ctx.save(); ctx.font = font;
  var w = ctx.measureText(text).width + 12;
  ctx.restore();
  return w;
}
function drawPill(ctx, text, cx, cy, fill, fg, font){
  var m = /(\d+)px/.exec(font);
  var fs = m ? parseInt(m[1], 10) : 12;
  ctx.save();
  ctx.font = font;
  var pw = ctx.measureText(text).width + 12;
  var ph = fs + 6;
  var x = cx - pw / 2, y = cy - ph / 2, r = 4;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + pw, y, x + pw, y + ph, r);
  ctx.arcTo(x + pw, y + ph, x, y + ph, r);
  ctx.arcTo(x, y + ph, x, y, r);
  ctx.arcTo(x, y, x + pw, y, r);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy);
  ctx.restore();
  return {w:pw, h:ph};
}
function drawAftermathGlyph(ctx, x, y, ep){
  ctx.save();
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = afterColor(ep);
  ctx.fillText(afterGlyph(ep), x, y);
  ctx.restore();
}
function buildAftermathTooltip(ep){
  var endSpot = frames[ep.end] ? frames[ep.end].spot : 0;
  var s = '<b>' + ep.type + '</b> ' + ep.start_t + '–' + ep.end_t +
    '<br>ΔCE ' + fmtSigned(ep.dce / 1e6, 2) + 'M · ΔPE ' + fmtSigned(ep.dpe / 1e6, 2) + 'M' +
    '<br>spot ' + fmt2(endSpot) + ' → +15m ' + fmtSigned(ep.after15, 0) + ' pts · ' +
    afterGlyph(ep) + ' ' + ep.aftermath +
    ' <span class="tt-dim">(+30m ' + fmtSigned(ep.after30, 0) + ')</span>';
  if (ep.absorb_label) s += '<br><span class="tt-amber">' + ep.absorb_label + ' — ' + ep.absorb_reason + '</span>';
  return s;
}
function wallOiSeg(name, v, posWord, negWord){
  var s = name + ' ' + fmtSigned(v / 1e6, 2) + 'M after';
  if (v >= 1e6) s += ' (' + posWord + ')';
  else if (v <= -1e6) s += ' (' + negWord + ')';
  return s;
}
function wallOiLine(w){
  if (!w || w.ce_after30 == null || w.pe_after30 == null) return '';
  return '<br><span class="tt-dim">' +
    wallOiSeg('CE', w.ce_after30, 'resistance built', 'resistance covered') + ' · ' +
    wallOiSeg('PE', w.pe_after30, 'writing rebuilt lower', 'support unwound') + '</span>';
}
function heatForwardLine(idx){
  var j = Math.min(N - 1, idx + 15);
  return '<br><span class="tt-dim">spot ' + fmt2(frames[idx].spot) + ' · +15m ' +
    fmtSigned(spots[j] - spots[idx], 0) + ' pts</span>';
}
function drawHeat(){
  var cv = el('canvas-heat');
  if (!cv) return;
  var fit = fitCanvas(cv);
  var ctx = fit.ctx;
  var plotH0 = fit.h - 22;
  var useBands = plotH0 < 180 && grid.length > 12;
  var bandDefs = null;
  if (useBands){
    bandDefs = [];
    var nb = 12, baseN = Math.floor(grid.length / nb), remN = grid.length % nb, sIdx = 0;
    for (var bi2 = 0; bi2 < nb; bi2++){
      var cnt = baseN + (bi2 < remN ? 1 : 0);
      bandDefs.push({s0:sIdx, s1:sIdx + cnt - 1});
      sIdx += cnt;
    }
  }
  /* Band left pad measured from the longest compact label (min 64, cap 96)
     so right-aligned labels ending at g.l-5 never clip at the panel edge. */
  var leftPad = 52;
  if (useBands){
    ctx.save();
    ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
    var longestBandLab = 0;
    bandDefs.forEach(function(bd){ longestBandLab = Math.max(longestBandLab, ctx.measureText(fmtBandLabel(grid[bd.s0], grid[bd.s1])).width); });
    ctx.restore();
    leftPad = Math.max(64, Math.min(96, longestBandLab + 10));
  }
  var g = {l: leftPad, r:fit.w - 10, t:6, b:fit.h - 16};
  hitInfo['canvas-heat'] = {kind:'heat', g:g, ymin:0, ymax:1, useBands:useBands, bands:bandDefs};
  drawGapBands(ctx, g, 'canvas-heat');
  if (!(DS && DS.meta && DS.meta.has_chain)){
    ctx.save();
    ctx.fillStyle = '#AEB6C2';
    ctx.textAlign = 'center';
    ctx.font = '11px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText('unavailable: no chain file', (g.l + g.r) / 2, (g.t + g.b) / 2);
    ctx.restore();
    playheadLine(ctx, g);
    return;
  }
  var nS = grid.length;
  if (!nS || !ladder.length) return;
  var rowCount = useBands ? bandDefs.length : nS;
  var cellW = (g.r - g.l) / Math.max(1, N);
  var cellH = (g.b - g.t) / rowCount;
  /* Band mode (<180px plot): value = sum over band strikes of net ΔOI 5f,
     normalised by the band-panel max. Per-strike mode uses heatMax. */
  var rowVals = null;
  var rowMax = heatMode === 'since'
    ? ((DS && DS.meta && DS.meta.heat_since_open_max) || heatMax)
    : ((DS && DS.meta && DS.meta.heat_max) || heatMax);
  if (useBands){
    rowVals = [];
    rowMax = 1;
    for (var fi = 0; fi < N; fi++){
      var fb = heatMode === 'since' ? ladder[0] : ladder[Math.max(0, fi - 5)];
      var sums = new Array(rowCount).fill(0);
      for (var fs = 0; fs < nS; fs++){
        var c1 = ladder[fi][fs];
        var c0 = fb[fs];
        if (!c1 || !c0) continue;
        var brow = 0;
        while (fs > bandDefs[brow].s1) brow++;
        sums[brow] += (c1[0] - c0[0]) + (c1[1] - c0[1]);
      }
      rowVals.push(sums);
      for (var fr2 = 0; fr2 < rowCount; fr2++) rowMax = Math.max(rowMax, Math.abs(sums[fr2]));
    }
  }
  var extremeStroke = [], glowWrite = [], glowCover = [];
  ctx.save();
  for (var i = 0; i < N; i++){
    var base = heatMode === 'since' ? ladder[0] : ladder[Math.max(0, i - 5)];
    var x0 = g.l + i * cellW;
    for (var r = 0; r < rowCount; r++){
      var v;
      if (useBands){
        v = rowVals[i][r];
      } else {
        var cell = ladder[i][r];
        var bcell = base[r];
        if (!cell || !bcell) continue;
        v = (cell[0] - bcell[0]) + (cell[1] - bcell[1]);
      }
      if (!v) continue;
      var rawRatio = Math.min(1, Math.abs(v) / rowMax);
      if (rawRatio < 0.04) continue; /* deadband on the RAW ratio: <4% renders as background */
      ctx.fillStyle = heatColorCss(v > 0 ? 1 : -1, rawRatio); /* sqrt intensity */
      var yRow = g.t + (rowCount - 1 - r) * cellH;
      ctx.fillRect(x0, yRow, cellW + 0.5, cellH + 0.5);
      if (rawRatio >= 0.6){
        var exRect = [x0 + 0.75, yRow + 0.75, Math.max(1, cellW - 1.5), Math.max(1, cellH - 1.5)];
        extremeStroke.push(exRect);
        if (rawRatio >= 0.8) (v > 0 ? glowWrite : glowCover).push(exRect);
      }
    }
  }
  ctx.restore();
  /* Extreme-cell outlines at raw >=60% of rowMax, double-stroked (dark outer
     keyline + white core); the
     >=80% subset first gets a same-hue glow (shadowBlur 6), batched by sign. */
  function strokeHeatRects(rects, shadow, color, width){
    if (!rects.length) return;
    ctx.save();
    ctx.lineWidth = width || 1.5;
    ctx.strokeStyle = color || '#FFFFFF';
    if (shadow){ ctx.shadowColor = shadow; ctx.shadowBlur = 6; }
    ctx.beginPath();
    rects.forEach(function(rc){ ctx.rect(rc[0], rc[1], rc[2], rc[3]); });
    ctx.stroke();
    ctx.restore();
  }
  strokeHeatRects(glowWrite, 'rgba(45,180,220,0.85)');
  strokeHeatRects(glowCover, 'rgba(255,110,60,0.85)');
  /* Double stroke: dark outer keyline under the white core so the outline
     stays visible on bright teal/orange/white-plateau cells alike. */
  strokeHeatRects(extremeStroke, null, 'rgba(0,0,0,0.85)', 3);
  strokeHeatRects(extremeStroke, null, '#FFFFFF', 1.5);
  /* Gradient legend: built from the same sqrt colour function. Numeric
     labels only at -max / 0 / +max (ends sit outside the bar so they can
     never collide with it at narrow widths); the ±max/4 positions keep
     unlabelled tick marks, placed through the same sqrt mapping. */
  var hmGradEl = el('hm-grad');
  if (hmGradEl) hmGradEl.style.background = heatGradientCss();
  [['hm-min', -1], ['hm-mid', 0], ['hm-max', 1]].forEach(function(pair){
    var tick = el(pair[0]);
    if (!tick) return;
    if (pair[0] === 'hm-mid') tick.style.left = (heatPosForFrac(pair[1]) * 100) + '%';
    var tickVal = pair[1] * rowMax;
    tick.textContent = pair[1] === 0 ? '0' : ((tickVal < 0 ? '−' : '+') + fmtCompactHM(Math.abs(tickVal)));
  });
  [['hm-qneg', -0.25], ['hm-qpos', 0.25]].forEach(function(pair){
    var mark = el(pair[0]);
    if (!mark) return;
    mark.style.left = (heatPosForFrac(pair[1]) * 100) + '%';
    mark.textContent = '';
  });
  if (el('heat-unit')) el('heat-unit').textContent = heatMode === 'since' ? 'net ΔOI since open' : 'net ΔOI 5f';
  if (el('heat-title')) el('heat-title').textContent = heatMode === 'since'
    ? 'G · Strike×time ΔOI heatmap (net ΔOI since open)'
    : 'G · Strike×time ΔOI heatmap (net ΔOI, last 5 frames)';
  /* Stepped wall lines + white spot path over the cells (strike scale). */
  var loS = grid[0], hiS = grid[nS - 1];
  function ySpotHM(spotV){
    var fr3 = (spotV - loS) / Math.max(1, (hiS - loS));
    fr3 = Math.max(0, Math.min(1, fr3));
    return g.b - fr3 * (g.b - g.t);
  }
  function drawSteppedHM(arr, color){
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (var wi2 = 0; wi2 < N; wi2++){
      var xa = xFor(wi2, g);
      var xb = xFor(Math.min(N - 1, wi2 + 1), g);
      var ya = ySpotHM(arr[wi2]);
      if (wi2 === 0) ctx.moveTo(xa, ya);
      ctx.lineTo(xb, ya);
      if (wi2 + 1 < N) ctx.lineTo(xb, ySpotHM(arr[wi2 + 1]));
    }
    ctx.stroke();
    ctx.restore();
  }
  drawSteppedHM(callWalls, '#FFB020');
  drawSteppedHM(putWalls, '#2DD4BF');
  ctx.save();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  pathSeries(ctx, spots, g, loS, hiS, N - 1);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  pathSeries(ctx, spots, g, loS, hiS, playhead);
  ctx.stroke();
  ctx.restore();
  /* Right-edge wall micro-labels at playhead values (dark halo for legibility). */
  ctx.save();
  ctx.font = '600 11px ui-monospace, Menlo, Consolas, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  var cwY = ySpotHM(callWalls[playhead]);
  if (cwY >= g.t && cwY <= g.b){
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.lineWidth = 3;
    ctx.strokeText('CW ' + fmtInt(callWalls[playhead]), g.r - 3, cwY - 3);
    ctx.fillStyle = '#FFB020';
    ctx.fillText('CW ' + fmtInt(callWalls[playhead]), g.r - 3, cwY - 3);
  }
  var pwY = ySpotHM(putWalls[playhead]);
  if (pwY >= g.t && pwY <= g.b){
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.lineWidth = 3;
    ctx.strokeText('PW ' + fmtInt(putWalls[playhead]), g.r - 3, pwY - 3);
    ctx.fillStyle = '#2DD4BF';
    ctx.fillText('PW ' + fmtInt(putWalls[playhead]), g.r - 3, pwY - 3);
  }
  ctx.restore();
  /* ATM outline at the playhead (strike row / band containing spot). */
  var atmS = 0;
  for (var as2 = 1; as2 < nS; as2++){
    if (Math.abs(grid[as2] - spots[playhead]) < Math.abs(grid[atmS] - spots[playhead])) atmS = as2;
  }
  var atmRow = atmS;
  if (useBands){
    for (var ab = 0; ab < bandDefs.length; ab++){
      if (atmS >= bandDefs[ab].s0 && atmS <= bandDefs[ab].s1){ atmRow = ab; break; }
    }
  }
  ctx.save();
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1;
  ctx.strokeRect(g.l + playhead * cellW + 0.5, g.t + (rowCount - 1 - atmRow) * cellH + 0.5,
    Math.max(1, cellW - 1), Math.max(1, cellH - 1));
  ctx.restore();
  /* Pill placement planning (fit legibility): day-extreme pills are planned
     first with measured widths; in band mode the right 92px is reserved for
     CW/PW wall labels. Moment pills (Δ5f only) are then de-collided against
     the planned extreme pills (move the extreme pill below its marker) and
     against each other (stagger down a row), with >=8px gaps throughout. */
  var exPlans = [];
  var exModeHM = ((DS.meta && DS.meta.heat_extremes) || {})[heatMode === 'since' ? 'since' : 'd5'] || {};
  ['write', 'cover'].forEach(function(side){
    var exHM = exModeHM[side];
    if (!exHM) return;
    var exVal = exHM.value || 0;
    if (side === 'write' && !(exVal > 0)) return;
    if (side === 'cover' && !(exVal < 0)) return;
    var siHM = grid.indexOf(exHM.strike);
    if (siHM < 0) return;
    var rowHM = siHM;
    if (useBands){
      for (var bb2 = 0; bb2 < bandDefs.length; bb2++){
        if (siHM >= bandDefs[bb2].s0 && siHM <= bandDefs[bb2].s1){ rowHM = bb2; break; }
      }
    }
    var exX = g.l + (exHM.frame + 0.5) * cellW;
    var exY = g.t + (rowCount - 1 - rowHM + 0.5) * cellH;
    var exLab = fmtHeatVal(exVal);
    var exFont = '600 13px ui-monospace, Menlo, Consolas, monospace';
    var exPw = pillWidth(ctx, exLab, exFont);
    var exPh = 19;
    var exRight = useBands ? g.r - 92 : g.r - 1;
    var exCx = exX + exPw / 2 + 9;
    if (exCx + exPw / 2 > exRight) exCx = exX - exPw / 2 - 9;
    exCx = Math.max(g.l + exPw / 2 + 1, Math.min(exRight - exPw / 2 - 1, exCx));
    var exCy = exY - 14;
    if (exCy - exPh / 2 < g.t + 1) exCy = exY + 14;
    exCy = Math.max(g.t + exPh / 2 + 1, Math.min(g.b - exPh / 2 - 1, exCy));
    exPlans.push({side:side, x:exX, y:exY, lab:exLab, font:exFont, cx:exCx, cy:exCy, w:exPw, h:exPh});
  });
  function pillsOverlap(a, b){
    return Math.abs(a.cx - b.cx) < (a.w + b.w) / 2 + 8 && Math.abs(a.cy - b.cy) < (a.h + b.h) / 2 + 8;
  }
  /* Market-wide moment columns (Δ5f mode only): max/min column-summed net Δ5f. */
  var momentPlacedAll = [];
  if (heatMode === 'd5f'){
    var colExt = (DS.meta && DS.meta.heat_column_extremes) || [];
    var momentPlaced = momentPlacedAll;
    colExt.forEach(function(cm){
      if (!cm || cm.frame == null) return;
      var cmx = g.l + (cm.frame + 0.5) * cellW;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cmx, g.t); ctx.lineTo(cmx, g.b); ctx.stroke();
      ctx.restore();
      var cmFont = '600 12px ui-monospace, Menlo, Consolas, monospace';
      var cmLab = fmtHeatVal(cm.value);
      var cmPw = pillWidth(ctx, cmLab, cmFont);
      var cmPh = 18;
      var cmCx = Math.max(g.l + cmPw / 2 + 1, Math.min(g.r - cmPw / 2 - 1, cmx));
      var cmRect = {cx:cmCx, cy:g.t + 9, w:cmPw, h:cmPh};
      exPlans.forEach(function(pl){
        if (pillsOverlap(cmRect, pl)){
          pl.cy = Math.max(g.t + pl.h / 2 + 1, Math.min(g.b - pl.h / 2 - 1, pl.y + 14));
        }
      });
      var guardM = 0;
      while (guardM++ < 3 && momentPlaced.some(function(p){ return pillsOverlap(cmRect, p); })){
        cmRect.cy += 26;
      }
      cmRect.cy = Math.min(cmRect.cy, g.b - cmPh / 2 - 1);
      drawPill(ctx, cmLab, cmRect.cx, cmRect.cy, '#F2F4F8', '#11141A', cmFont);
      momentPlaced.push(cmRect);
    });
  }
  /* Day-extreme markers (r7 ◆ + signed pill) drawn from the de-collided
     plans; band mode marks the containing band cell. */
  exPlans.forEach(function(pl){
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pl.x, pl.y - 7); ctx.lineTo(pl.x + 7, pl.y); ctx.lineTo(pl.x, pl.y + 7); ctx.lineTo(pl.x - 7, pl.y);
    ctx.closePath();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
    drawPill(ctx, pl.lab, pl.cx, pl.cy,
      pl.side === 'write' ? '#2DD4BF' : '#FF7A45',
      pl.side === 'write' ? '#03252E' : '#2B0E02', pl.font);
  });
  /* Episode aftermath on the spot overlay (always drawn, recorded-day
     annotations — not gated by the playhead reveal). Heat plot >=180px
     (scroll/fullscreen): two-line callout boxes for every episode, leader
     to the end spot point, de-collided against one placed-rects list
     (◆ extreme pills, moment pills, CW/PW labels). Below 180px (fit/band):
     covering triangles + ±pts pills only. Hit-tested in showTooltipFor. */
  hitInfo['canvas-heat'].aftermath = [];
  hitInfo['canvas-heat'].callouts = [];
  var showHeatCallouts = (g.b - g.t) >= 180;
  if (showHeatCallouts){
    var placedRects = [];
    exPlans.forEach(function(pl){ placedRects.push({x0:pl.cx - pl.w / 2, y0:pl.cy - pl.h / 2, x1:pl.cx + pl.w / 2, y1:pl.cy + pl.h / 2}); });
    momentPlacedAll.forEach(function(mp){ placedRects.push({x0:mp.cx - mp.w / 2, y0:mp.cy - mp.h / 2, x1:mp.cx + mp.w / 2, y1:mp.cy + mp.h / 2}); });
    [['call', callWalls[playhead]], ['put', putWalls[playhead]]].forEach(function(wp){
      var wy3 = ySpotHM(wp[1]);
      if (wy3 < g.t || wy3 > g.b) return;
      ctx.save();
      ctx.font = '600 11px ui-monospace, Menlo, Consolas, monospace';
      var ww3 = ctx.measureText((wp[0] === 'call' ? 'CW ' : 'PW ') + fmtInt(wp[1])).width + 6;
      ctx.restore();
      placedRects.push({x0:g.r - 3 - ww3, y0:wy3 - 13, x1:g.r - 3, y1:wy3 + 1});
    });
    episodes.slice().sort(function(a, b){ return a.end - b.end; }).forEach(function(ep, epi2){
      var afX = g.l + (ep.end + 0.5) * cellW;
      var afY = ySpotHM(spots[ep.end]);
      drawAftermathGlyph(ctx, afX, afY, ep);
      var coFont2 = '600 11px ui-monospace, Menlo, Consolas, monospace';
      var coL1 = ep.type + ' ' + ep.end_t;
      var coL2 = (ep.absorb_label || ep.aftermath) + ' ' + fmtSigned(ep.after15, 0);
      ctx.save();
      ctx.font = coFont2;
      var coW2 = Math.min(200, Math.max(ctx.measureText(coL1).width, ctx.measureText(coL2).width) + 12);
      ctx.restore();
      var coH2 = 34;
      var coDir2 = ep.aftermath === 'RALLY' ? -1 : (ep.aftermath === 'FELL' ? 1 : ((epi2 % 2) ? 1 : -1));
      var coCx0 = Math.max(g.l + coW2 / 2 + 1, Math.min(g.r - coW2 / 2 - 1, afX));
      var coBase = coH2 / 2 + 10;
      var coStep = coH2 + 18;
      if (coDir2 < 0 && afY - coBase - coH2 / 2 < g.t + 1) coDir2 = 1;
      if (coDir2 > 0 && afY + coBase + coH2 / 2 > g.b - 1) coDir2 = -1;
      function coCand(cxV, tier){
        var cyV = afY + coDir2 * (coBase + tier * coStep);
        cyV = Math.max(g.t + coH2 / 2 + 1, Math.min(g.b - coH2 / 2 - 1, cyV));
        return {cx:cxV, cy:cyV, x0:cxV - coW2 / 2, y0:cyV - coH2 / 2, x1:cxV + coW2 / 2, y1:cyV + coH2 / 2};
      }
      function coFree(rc){
        return !placedRects.some(function(p){
          return !(rc.x1 + 8 <= p.x0 || p.x1 + 8 <= rc.x0) && !(rc.y1 + 18 <= p.y0 || p.y1 + 18 <= rc.y0);
        });
      }
      /* Tiers first (lowest free tier wins, in anchor-x order); only if every
         tier collides, slide along x in 12px steps (<=6 either way). */
      var coPick = null;
      for (var tCo = 0; tCo < 3 && !coPick; tCo++){
        var cand0 = coCand(coCx0, tCo);
        if (coFree(cand0)) coPick = cand0;
      }
      for (var sCo = 1; sCo <= 6 && !coPick; sCo++){
        for (var sgCo = -1; sgCo <= 1 && !coPick; sgCo += 2){
          var cxS = Math.max(g.l + coW2 / 2 + 1, Math.min(g.r - coW2 / 2 - 1, coCx0 + sgCo * 12 * sCo));
          for (var tCo2 = 0; tCo2 < 3 && !coPick; tCo2++){
            var candS = coCand(cxS, tCo2);
            if (coFree(candS)) coPick = candS;
          }
        }
      }
      if (!coPick) coPick = coCand(coCx0, 0);
      var coCx2 = coPick.cx, coCy2 = coPick.cy, coR = coPick;
      var coCol = afterColor(ep);
      ctx.save();
      ctx.strokeStyle = coCol;
      ctx.lineWidth = 1;
      ctx.beginPath();
      var lx3 = Math.max(coR.x0, Math.min(coR.x1, afX));
      ctx.moveTo(lx3, afY < coCy2 ? coR.y0 : coR.y1);
      ctx.lineTo(afX, afY);
      ctx.stroke();
      ctx.beginPath();
      var br2 = 6, bx2 = coR.x0, by2 = coR.y0;
      ctx.moveTo(bx2 + br2, by2);
      ctx.arcTo(bx2 + coW2, by2, bx2 + coW2, by2 + coH2, br2);
      ctx.arcTo(bx2 + coW2, by2 + coH2, bx2, by2 + coH2, br2);
      ctx.arcTo(bx2, by2 + coH2, bx2, by2, br2);
      ctx.arcTo(bx2, by2, bx2 + coW2, by2, br2);
      ctx.closePath();
      ctx.fillStyle = 'rgba(10,12,16,.92)';
      ctx.fill();
      ctx.strokeStyle = coCol;
      ctx.stroke();
      ctx.font = coFont2;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#E8E8E8';
      ctx.fillText(coL1, coCx2, coCy2 - 7);
      ctx.fillStyle = coCol;
      ctx.fillText(coL2, coCx2, coCy2 + 7);
      ctx.restore();
      placedRects.push(coR);
      hitInfo['canvas-heat'].callouts.push({x0:coR.x0, y0:coR.y0, x1:coR.x1, y1:coR.y1, episode:ep});
      hitInfo['canvas-heat'].aftermath.push({x:afX, y:afY, r:11, episode:ep});
    });
  } else {
  var afPlaced = [];
  episodes.forEach(function(ep, epi2){
    if (!isCoveringEp(ep)) return;
    var afX = g.l + (ep.end + 0.5) * cellW;
    var afY = ySpotHM(spots[ep.end]);
    drawAftermathGlyph(ctx, afX, afY, ep);
    var rally = ep.aftermath === 'RALLY';
    var fell = ep.aftermath === 'FELL';
    var afFont = '600 12px ui-monospace, Menlo, Consolas, monospace';
    var afLab = fmtSigned(ep.after15, 0);
    var afPw = pillWidth(ctx, afLab, afFont);
    var afPh = 18;
    var afDir = rally ? -1 : (fell ? 1 : ((epi2 % 2) ? 1 : -1));
    var afCx = Math.max(g.l + afPw / 2 + 1, Math.min(g.r - afPw / 2 - 1, afX));
    var afCy = afY + afDir * 17;
    for (var pgAf = 0; pgAf < 6; pgAf++){
      var clashAf = afPlaced.some(function(p){ return Math.abs(afCy - p.y) < 18 && Math.abs(afCx - p.x) < (afPw + p.w) / 2; });
      if (!clashAf) break;
      afCy += afDir * 18;
    }
    afCy = Math.max(g.t + afPh / 2 + 1, Math.min(g.b - afPh / 2 - 1, afCy));
    var afCols = afterPill(ep);
    drawPill(ctx, afLab, afCx, afCy, afCols[0], afCols[1], afFont);
    afPlaced.push({x:afCx, y:afCy, w:afPw});
    hitInfo['canvas-heat'].aftermath.push({x:afX, y:afY, r:11, episode:ep});
  });
  }
  /* strike tick labels (every ~8th strike) + hour ticks */
  ctx.save();
  var yLabPx = useBands ? 10 : ((g.b - g.t) >= 240 ? 10 : 9);
  ctx.font = yLabPx + 'px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillStyle = '#AEB6C2';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  if (useBands){
    var labelEvery = cellH >= 9 ? 1 : (cellH >= 5 ? 2 : 3); /* 10px labels: every band only if rows fit them */
    for (var b2 = 0; b2 < rowCount; b2 += labelEvery){
      var bd2 = bandDefs[b2];
      var yy2 = g.t + (rowCount - 1 - b2 + 0.5) * cellH;
      ctx.fillText(fmtBandLabel(grid[bd2.s0], grid[bd2.s1]), g.l - 5, yy2);
    }
  } else {
    var step = cellH >= 11 ? 1 : Math.ceil(11 / Math.max(1, cellH));
    for (var s2 = 0; s2 < nS; s2 += step){
      var yy = g.t + (nS - 1 - s2 + 0.5) * cellH;
      ctx.fillText(fmtInt(grid[s2]), g.l - 5, yy);
    }
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  hourTicks.forEach(function(tk){ ctx.fillText(tk.label, xFor(tk.i, g), g.b + 3); });
  ctx.restore();
  drawHover(ctx, g, 'canvas-heat', 0, 1, null);
  playheadLine(ctx, g);
}
function drawIV(){
  var cv = el('canvas-iv');
  if (!cv) return;
  var fit = fitCanvas(cv);
  var ctx = fit.ctx, g = geom(fit.w, fit.h);
  hitInfo['canvas-iv'] = {kind:'iv', g:g, ymin:0, ymax:1};
  var hasIv = DS && DS.meta && DS.meta.atm_iv_available;
  if (!hasIv){
    ctx.save();
    ctx.fillStyle = '#AEB6C2';
    ctx.textAlign = 'center';
    ctx.font = '11px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText('unavailable: no ATM IV fields', fit.w / 2, fit.h / 2);
    ctx.restore();
    playheadLine(ctx, g);
    return;
  }
  var ceIv = series('atm_ce_iv');
  var peIv = series('atm_pe_iv');
  var d = domain(ceIv.concat(peIv), false);
  hitInfo['canvas-iv'].ymin = d.lo;
  hitInfo['canvas-iv'].ymax = d.hi;
  drawAxes(ctx, g, d.lo, d.hi, function(v){ return v.toFixed(0); }, null);
  /* spread fill between CE/PE IV (revealed portion) */
  ctx.save();
  ctx.beginPath();
  for (var i0 = 0; i0 <= playhead; i0++){
    var xx = xFor(i0, g);
    if (i0 === 0) ctx.moveTo(xx, yFor(ceIv[i0], g, d.lo, d.hi)); else ctx.lineTo(xx, yFor(ceIv[i0], g, d.lo, d.hi));
  }
  for (var i1 = playhead; i1 >= 0; i1--) ctx.lineTo(xFor(i1, g), yFor(peIv[i1], g, d.lo, d.hi));
  ctx.closePath();
  ctx.fillStyle = 'rgba(99,179,255,0.18)';
  ctx.fill();
  ctx.restore();
  ghostAndReveal(ctx, ceIv, g, d.lo, d.hi, '#FFB020', 1.6);
  ghostAndReveal(ctx, peIv, g, d.lo, d.hi, '#B79CFF', 1.6);
  drawHover(ctx, g, 'canvas-iv', d.lo, d.hi, function(i){ return ceIv[i]; });
  playheadLine(ctx, g);
}

function drawSpot(){
  var fit = fitCanvas(el('canvas-spot'));
  var ctx = fit.ctx, g = geom(fit.w, fit.h);
  /* Static full-day domain from spot/walls/max-pain only (flip excluded, so
     the corridor stays readable); values embedded by the generator. */
  var pd = (DS && DS.meta && DS.meta.panel_a_domain) || null;
  var d;
  if (pd && pd.length === 2){ d = {lo:pd[0], hi:pd[1]}; }
  else {
    var lo = Infinity, hi = -Infinity;
    [spots, callWalls, putWalls, maxPains].forEach(function(arr){
      arr.forEach(function(v){ if (v != null && isFinite(v)){ lo = Math.min(lo, v); hi = Math.max(hi, v); } });
    });
    frames.forEach(function(fr){
      if (fr.ohlc){ lo = Math.min(lo, fr.ohlc[2]); hi = Math.max(hi, fr.ohlc[1]); }
    });
    d = {lo:lo - 60, hi:hi + 60};
  }
  hitInfo['canvas-spot'] = {kind:'spot', g:g, ymin:d.lo, ymax:d.hi, markers:[]};
  var aLabels = [];
  ctx.save();
  ctx.beginPath();
  for (var i = 0; i < N; i++){
    var x = xFor(i, g), y = yFor(callWalls[i], g, d.lo, d.hi);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  for (var j = N - 1; j >= 0; j--){
    ctx.lineTo(xFor(j, g), yFor(putWalls[j], g, d.lo, d.hi));
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(99,179,255,0.10)';
  ctx.fill();
  ctx.restore();
  /* Solid bright wall lines on the corridor edges. */
  ctx.save();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = '#FFB020';
  ctx.beginPath();
  for (var wi = 0; wi < N; wi++){
    var wx3 = xFor(wi, g), wy3 = yFor(callWalls[wi], g, d.lo, d.hi);
    if (wi === 0) ctx.moveTo(wx3, wy3); else ctx.lineTo(wx3, wy3);
  }
  ctx.stroke();
  ctx.strokeStyle = '#2DD4BF';
  ctx.beginPath();
  for (var wj = 0; wj < N; wj++){
    var wx4 = xFor(wj, g), wy4 = yFor(putWalls[wj], g, d.lo, d.hi);
    if (wj === 0) ctx.moveTo(wx4, wy4); else ctx.lineTo(wx4, wy4);
  }
  ctx.stroke();
  ctx.restore();
  drawRegimeShading(ctx, g);
  drawGapBands(ctx, g, 'canvas-spot');
  drawAxes(ctx, g, d.lo, d.hi, function(v){ return fmtInt(v); }, null);
  ctx.save();
  ctx.setLineDash([6, 5]);
  ctx.strokeStyle = '#F2F4F8';
  ctx.lineWidth = 1.4;
  pathSeries(ctx, maxPains, g, d.lo, d.hi, N - 1);
  ctx.stroke();
  ctx.setLineDash([1.5, 4]);
  ctx.strokeStyle = '#B79CFF';
  ctx.lineWidth = 1.4;
  /* Flip only where inside the domain; segments touching off-scale or null
     points are clipped (pen lifts), never drawn through the plot edge. */
  ctx.beginPath();
  var flipPen = false;
  for (var fi = 0; fi < N; fi++){
    var fv0 = flips[fi];
    if (fv0 == null || fv0 < d.lo || fv0 > d.hi){ flipPen = false; continue; }
    var fx = xFor(fi, g), fy = yFor(fv0, g, d.lo, d.hi);
    if (!flipPen){ ctx.moveTo(fx, fy); flipPen = true; }
    else ctx.lineTo(fx, fy);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
  /* Faint full-day spot ghost behind the candles. */
  ctx.save();
  ctx.strokeStyle = 'rgba(232,232,232,0.22)';
  ctx.lineWidth = 1;
  pathSeries(ctx, spots, g, d.lo, d.hi, N - 1);
  ctx.stroke();
  ctx.restore();
  drawCompareGhost(ctx, g, d.lo, d.hi, 'spot');
  drawEpisodeBands(ctx, g, true);
  /* Revealed 1-minute candles (idx <= playhead only). */
  ctx.save();
  var candleSpacing = (g.r - g.l) / Math.max(1, N - 1);
  var bodyW = Math.max(candleSpacing >= 2.2 ? 2 : 1, Math.min(4, candleSpacing * 0.72));
  for (var ci2 = 0; ci2 <= playhead; ci2++){
    var cfr = frames[ci2];
    var co = cfr.ohlc || [cfr.spot, cfr.spot, cfr.spot, cfr.spot];
    var cx2 = xFor(ci2, g);
    var ccol = co[3] >= co[0] ? '#2FE08A' : '#FF5C6C';
    ctx.strokeStyle = ccol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx2, yFor(co[1], g, d.lo, d.hi));
    ctx.lineTo(cx2, yFor(co[2], g, d.lo, d.hi));
    ctx.stroke();
    ctx.fillStyle = ccol;
    var by0 = yFor(Math.max(co[0], co[3]), g, d.lo, d.hi);
    var by1 = yFor(Math.min(co[0], co[3]), g, d.lo, d.hi);
    ctx.fillRect(cx2 - bodyW / 2, by0, bodyW, Math.max(1, by1 - by0));
  }
  ctx.restore();
  /* Wall-reaction diamonds at extreme candle high/low (labels nudged apart). */
  var wallItems = [];
  wallEpisodes.forEach(function(w){
    var wfr = frames[w.extreme];
    var wc = wfr.ohlc || [wfr.spot, wfr.spot, wfr.spot, wfr.spot];
    var wx = xFor(w.extreme, g);
    var wyv = w.side === 'call' ? wc[1] : wc[2];
    var wy = yFor(wyv, g, d.lo, d.hi);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(wx, wy - 5); ctx.lineTo(wx + 5, wy); ctx.lineTo(wx, wy + 5); ctx.lineTo(wx - 5, wy);
    ctx.closePath();
    ctx.fillStyle = '#B79CFF';
    ctx.fill();
    ctx.strokeStyle = '#E8E8E8';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
    wallItems.push({x:wx, y:wy, w:w});
    hitInfo['canvas-spot'].markers.push({x:wx, y:wy, r:11, episode:w});
  });
  wallItems.sort(function(a, b){ return a.y - b.y; });
  var closestCall = Infinity, closestPut = Infinity;
  wallItems.forEach(function(it){
    if (it.w.side === 'call') closestCall = Math.min(closestCall, it.w.distance);
    else closestPut = Math.min(closestPut, it.w.distance);
  });
  var shortWall = (g.b - g.t) < 120;
  var wallLastY = -Infinity;
  wallItems.forEach(function(it){
    /* Short plot: distance text only on the closest approach per wall. */
    if (shortWall && it.w.distance !== (it.w.side === 'call' ? closestCall : closestPut)) return;
    var ly3 = it.y + 14; /* below-right of the diamond, inside the corridor */
    if (ly3 - wallLastY < 14) ly3 = wallLastY + 14;
    wallLastY = ly3;
    var wRight = it.x > g.r - 90;
    aLabels.push({text:it.w.distance + 'pts', x:wRight ? it.x - 7 : it.x + 7, y:ly3,
      align:wRight ? 'right' : 'left', color:'#CBB9F0',
      font:'600 10px ui-monospace, Menlo, Consolas, monospace', fontPx:10});
  });
  drawHighlightLines(ctx, g);
  drawHighlightMarkers(ctx, g, d.lo, d.hi, 'A', null, aLabels);
  drawEpisodeLabels(ctx, g, aLabels);
  /* Episode aftermath markers + callouts on the spot line (always drawn,
     recorded-day annotations; callouts join the Panel A collision pass).
     Fit branch: boxes only when the plot is at least 140px tall (glyph
     markers and hit tooltips remain either way). */
  var showCallouts = (g.b - g.t) >= 140;
  episodes.forEach(function(ep, epi3){
    var afX2 = xFor(ep.end, g);
    var afY2 = yFor(spots[ep.end], g, d.lo, d.hi);
    drawAftermathGlyph(ctx, afX2, afY2, ep);
    if (showCallouts){
      var coFont = '600 11px ui-monospace, Menlo, Consolas, monospace';
      var coLine1 = ep.type + ' ' + ep.end_t;
      var coLine2 = (ep.absorb_label || ep.aftermath) + ' ' + fmtSigned(ep.after15, 0);
      ctx.save();
      ctx.font = coFont;
      var coW = Math.min(190, Math.max(ctx.measureText(coLine1).width, ctx.measureText(coLine2).width) + 16);
      ctx.restore();
      var coH = 40;
      var coCx = Math.max(g.l + coW / 2 + 1, Math.min(g.r - coW / 2 - 1, afX2));
      var coDir = ep.aftermath === 'RALLY' ? -1 : (ep.aftermath === 'FELL' ? 1 : ((epi3 % 2) ? 1 : -1));
      var coCy = afY2 + coDir * (coH / 2 + 14);
      aLabels.push({text:coLine1, lines:[coLine1, coLine2], callout:true,
        boxW:coW, boxH:coH, ax:afX2, ay:afY2, x:coCx, y:coCy,
        align:'center', color:afterColor(ep),
        font:coFont, fontPx:11});
    }
    hitInfo['canvas-spot'].markers.push({x:afX2, y:afY2, r:11, episode:ep, aftermath:true});
  });
  if (fit.h < 120){
    /* Short canvas: wall names at the right edge, queued into the collision pass. */
    aLabels.push({text:'call wall ' + fmtInt(callWalls[playhead]), x:g.r - 4, y:yFor(callWalls[playhead], g, d.lo, d.hi) - 3,
      align:'right', color:'#FFB020', font:'9px ui-monospace, Menlo, Consolas, monospace', fontPx:9});
    aLabels.push({text:'put wall ' + fmtInt(putWalls[playhead]), x:g.r - 4, y:yFor(putWalls[playhead], g, d.lo, d.hi) - 3,
      align:'right', color:'#FFB020', font:'9px ui-monospace, Menlo, Consolas, monospace', fontPx:9});
  } else {
    aLabels.push({text:'call wall ' + fmtInt(callWalls[playhead]), x:g.l + 6, y:yFor(callWalls[playhead], g, d.lo, d.hi) - 8,
      align:'left', color:'#FFB020', font:'11px ui-monospace, Menlo, Consolas, monospace', fontPx:11});
    aLabels.push({text:'put wall ' + fmtInt(putWalls[playhead]), x:g.l + 6, y:yFor(putWalls[playhead], g, d.lo, d.hi) + 12,
      align:'left', color:'#FFB020', font:'11px ui-monospace, Menlo, Consolas, monospace', fontPx:11});
  }
  dot(ctx, xFor(playhead, g), yFor(spots[playhead], g, d.lo, d.hi), '#FFB020', 4);
  /* Off-scale flip at the playhead: edge marker + level/distance label. */
  var pf = flips[playhead];
  if (pf != null && (pf > d.hi || pf < d.lo)){
    var above = pf > d.hi;
    var px = xFor(playhead, g);
    var ey = above ? g.t : g.b;
    var fdist = pf - spots[playhead];
    var flabel = 'flip ' + fmtInt(pf) + (above ? ' ↑+' + fmtInt(fdist) : ' ↓' + fmtInt(fdist));
    ctx.save();
    ctx.fillStyle = '#B79CFF';
    ctx.beginPath();
    if (above){ ctx.moveTo(px - 5, ey + 1); ctx.lineTo(px + 5, ey + 1); ctx.lineTo(px, ey + 8); }
    else { ctx.moveTo(px - 5, ey - 1); ctx.lineTo(px + 5, ey - 1); ctx.lineTo(px, ey - 8); }
    ctx.closePath();
    ctx.fill();
    var lx = px;
    var lalign = 'left';
    if (lx < g.l + 170) lx = g.l + 170;
    if (lx > g.r - 180){ lx = g.r - 6; lalign = 'right'; }
    aLabels.push({text:flabel, x:lx, y:above ? g.t + 22 : g.b - 8, align:lalign, color:'#B9AEE0',
      font:(fit.h < 120 ? '9px' : '11px') + ' ui-monospace, Menlo, Consolas, monospace',
      fontPx:(fit.h < 120 ? 9 : 11)});
    ctx.restore();
  }
  renderPanelALabels(ctx, g, aLabels);
  drawHover(ctx, g, 'canvas-spot', d.lo, d.hi, function(i){ return spots[i]; });
  playheadLine(ctx, g);
}

function drawGex(){
  var fit = fitCanvas(el('canvas-gex'));
  var ctx = fit.ctx, g = geom(fit.w, fit.h);
  var putNeg = putGex.map(function(v){ return -v; });
  var netOnlyB = gexMode === 'net';
  var d;
  if (netOnlyB){
    var nLo = Math.min.apply(null, netGex), nHi = Math.max.apply(null, netGex);
    var nPad = (nHi - nLo) * 0.15 || 1;
    d = {lo: Math.min(0, nLo - nPad), hi: Math.max(0, nHi + nPad)};
  } else {
    d = domain(netGex.concat(callGex, putNeg), true);
  }
  hitInfo['canvas-gex'] = {kind:'gex', g:g, ymin:d.lo, ymax:d.hi};
  var hasGreeks = !!(DS && DS.meta && DS.meta.has_greeks);
  var zy = yFor(0, g, d.lo, d.hi);
  ctx.save();
  for (var pass = 0; pass < 2; pass++){
    var upto = pass === 0 ? N - 2 : playhead - 1;
    for (var i = 0; i < upto; i++){
      var a = netGex[i], b = netGex[i + 1];
      if (a == null || b == null) continue;
      var positive = (a + b) / 2 >= 0;
      ctx.fillStyle = positive
        ? (pass === 0 ? 'rgba(47,224,138,0.18)' : 'rgba(47,224,138,0.50)')
        : (pass === 0 ? 'rgba(255,92,108,0.18)' : 'rgba(255,92,108,0.50)');
      ctx.beginPath();
      ctx.moveTo(xFor(i, g), yFor(a, g, d.lo, d.hi));
      ctx.lineTo(xFor(i + 1, g), yFor(b, g, d.lo, d.hi));
      ctx.lineTo(xFor(i + 1, g), zy);
      ctx.lineTo(xFor(i, g), zy);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
  drawAxes(ctx, g, d.lo, d.hi, function(v){ return v.toFixed(0); }, 0);
  ctx.save();
  ctx.strokeStyle = '#9AA3B2';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(g.l, zy); ctx.lineTo(g.r, zy); ctx.stroke();
  ctx.restore();
  drawGapBands(ctx, g, 'canvas-gex');
  /* Divergence fills: call-GEX filled above zero, put-GEX (mirrored) below;
     their separation at the zero line is net GEX. */
  if (hasGreeks && !netOnlyB){
  ctx.save();
  function divFill(vals, upto, fillCol){
    if (upto < 1) return;
    ctx.beginPath();
    ctx.moveTo(xFor(0, g), zy);
    for (var vi = 0; vi <= upto; vi++) ctx.lineTo(xFor(vi, g), yFor(vals[vi], g, d.lo, d.hi));
    ctx.lineTo(xFor(upto, g), zy);
    ctx.closePath();
    ctx.fillStyle = fillCol;
    ctx.fill();
  }
  divFill(callGex, N - 1, 'rgba(255,92,108,0.07)');
  divFill(putNeg, N - 1, 'rgba(47,224,138,0.07)');
  divFill(callGex, playhead, 'rgba(255,92,108,0.20)');
  divFill(putNeg, playhead, 'rgba(47,224,138,0.20)');
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,92,108,0.45)';
  pathSeries(ctx, callGex, g, d.lo, d.hi, N - 1); ctx.stroke();
  ctx.strokeStyle = 'rgba(47,224,138,0.45)';
  pathSeries(ctx, putNeg, g, d.lo, d.hi, N - 1); ctx.stroke();
  ctx.restore();
  } else if (!netOnlyB) {
    ctx.save();
    ctx.fillStyle = '#AEB6C2';
    ctx.textAlign = 'center';
    ctx.font = '11px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText('unavailable: no greeks file', (g.l + g.r) / 2, g.t + 14);
    ctx.restore();
  }
  drawCompareGhost(ctx, g, d.lo, d.hi, 'gex');
  ghostAndReveal(ctx, netGex, g, d.lo, d.hi, '#FFFFFF', 2.5);
  drawHighlightLines(ctx, g);
  drawHighlightMarkers(ctx, g, d.lo, d.hi, 'B', null);
  if (hasGreeks && !netOnlyB && (g.b - g.t) >= 120){
    ctx.save();
    ctx.fillStyle = '#FF5C6C';
    ctx.textAlign = 'left';
    ctx.fillText('call-GEX', g.l + 6, yFor(callGex[playhead], g, d.lo, d.hi) - 7);
    ctx.fillStyle = '#2FE08A';
    ctx.fillText('put-GEX', g.l + 6, yFor(putNeg[playhead], g, d.lo, d.hi) + 12);
    ctx.restore();
  }
  dot(ctx, xFor(playhead, g), yFor(netGex[playhead], g, d.lo, d.hi), netGex[playhead] >= 0 ? '#2FE08A' : '#FF5C6C', 4);
  drawHover(ctx, g, 'canvas-gex', d.lo, d.hi, function(i){ return netGex[i]; });
  playheadLine(ctx, g);
}

function drawOI(){
  var fit = fitCanvas(el('canvas-oi'));
  var ctx = fit.ctx, g = geom(fit.w, fit.h);
  var ceM = ceOi.map(function(v){ return v / 1e6; });
  var peM = peOi.map(function(v){ return v / 1e6; });
  var d = domain(ceM.concat(peM), false);
  var pd = domain(pcrOi, false);
  hitInfo['canvas-oi'] = {kind:'oi', g:g, ymin:d.lo, ymax:d.hi};
  drawAxes(ctx, g, d.lo, d.hi, function(v){ return v.toFixed(0) + 'M'; }, null);
  drawEpisodeBands(ctx, g, false);
  drawGapBands(ctx, g, 'canvas-oi');
  drawCompareGhost(ctx, g, d.lo, d.hi, 'oi');
  ghostAndReveal(ctx, ceM, g, d.lo, d.hi, '#FF8A5C', 2);
  ghostAndReveal(ctx, peM, g, d.lo, d.hi, '#35D07F', 2);
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = 'rgba(232,232,232,0.18)';
  ctx.lineWidth = 1;
  pathSeries(ctx, pcrOi, g, pd.lo, pd.hi, N - 1); ctx.stroke();
  ctx.strokeStyle = '#B79CFF';
  ctx.lineWidth = 1.6;
  pathSeries(ctx, pcrOi, g, pd.lo, pd.hi, playhead); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#B9AEE0';
  ctx.textAlign = 'right';
  if ((g.b - g.t) >= 120) ctx.fillText('PCR-OI ' + Number(pcrOi[playhead]).toFixed(2) + ' (own scale)', g.r - 6, g.t + 12);
  ctx.restore();
  if ((g.b - g.t) < 120){
    ctx.save();
    ctx.font = '9px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = '#B9A7FF';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(Number(pd.hi).toFixed(2), g.r - 4, g.t + 9);
    ctx.fillText(Number(pd.lo).toFixed(2), g.r - 4, g.b - 4);
    ctx.restore();
  }
  /* End labels at the playhead (skipped on short fit strips). */
  if ((g.b - g.t) >= 70){
    ctx.save();
    ctx.font = '600 11px ui-monospace, Menlo, Consolas, monospace';
    ctx.textBaseline = 'middle';
    var endItemsC = [
      {text:'CE ' + ceM[playhead].toFixed(2) + 'M', y:yFor(ceM[playhead], g, d.lo, d.hi), col:'#FF8A5C'},
      {text:'PE ' + peM[playhead].toFixed(2) + 'M', y:yFor(peM[playhead], g, d.lo, d.hi), col:'#35D07F'},
      {text:'PCR ' + Number(pcrOi[playhead]).toFixed(2), y:yFor(pcrOi[playhead], g, pd.lo, pd.hi), col:'#B79CFF'}
    ];
    endItemsC.sort(function(a, b){ return a.y - b.y; });
    var endXc = xFor(playhead, g);
    var eRightC = endXc > g.r - 110;
    ctx.textAlign = eRightC ? 'right' : 'left';
    var lastYC = -Infinity;
    endItemsC.forEach(function(it){
      var lyC = it.y;
      if (lyC - lastYC < 14) lyC = lastYC + 14;
      lyC = Math.max(g.t + 6, Math.min(g.b - 6, lyC));
      lastYC = lyC;
      ctx.fillStyle = it.col;
      ctx.fillText(it.text, eRightC ? endXc - 7 : endXc + 7, lyC);
    });
    ctx.restore();
  }
  dot(ctx, xFor(playhead, g), yFor(ceM[playhead], g, d.lo, d.hi), '#FF8A5C', 3.5);
  dot(ctx, xFor(playhead, g), yFor(peM[playhead], g, d.lo, d.hi), '#35D07F', 3.5);
  drawHighlightLines(ctx, g);
  var cItems = [];
  highlights.forEach(function(h){
    if (h.panel !== 'C') return;
    var primary = h.tag.split('+')[0].trim();
    var hy = (primary === 'PCR_OI_MIN' || primary === 'PCR_OI_MAX')
      ? yFor(h.y, g, pd.lo, pd.hi) : yFor(h.y, g, d.lo, d.hi);
    cItems.push({h:h, x:xFor(h.frame, g), y:hy});
  });
  cItems.sort(function(a, b){ return a.y - b.y; });
  var cLastY = -Infinity;
  cItems.forEach(function(it){
    var ly2 = it.y - 7;
    if (ly2 - cLastY < 14) ly2 = cLastY + 14;
    cLastY = ly2;
    drawHighlightDot(ctx, g, it.x, it.y, it.h, ly2);
  });
  drawHover(ctx, g, 'canvas-oi', d.lo, d.hi, function(i){ return ceM[i]; });
  playheadLine(ctx, g);
}

function drawVol(){
  var fit = fitCanvas(el('canvas-vol'));
  var ctx = fit.ctx, g = geom(fit.w, fit.h);
  var ceB = ceVol.map(function(v){ return v / 1e9; });
  var peB = peVol.map(function(v){ return v / 1e9; });
  var d = domain(ceB.concat(peB), true);
  d.lo = Math.max(0, d.lo); /* cumulative volume is never negative */
  if (d.hi <= d.lo) d.hi = d.lo + 1;
  hitInfo['canvas-vol'] = {kind:'vol', g:g, ymin:d.lo, ymax:d.hi};
  drawAxes(ctx, g, d.lo, d.hi, function(v){ return v.toFixed(1) + 'B'; }, 0);
  drawGapBands(ctx, g, 'canvas-vol');
  ghostAndReveal(ctx, ceB, g, d.lo, d.hi, '#FF8A5C', 2);
  ghostAndReveal(ctx, peB, g, d.lo, d.hi, '#35D07F', 2);
  dot(ctx, xFor(playhead, g), yFor(ceB[playhead], g, d.lo, d.hi), '#FF8A5C', 3.5);
  dot(ctx, xFor(playhead, g), yFor(peB[playhead], g, d.lo, d.hi), '#35D07F', 3.5);
  /* End labels: cumulative totals at the playhead, nudged ≥12px apart. */
  ctx.save();
  ctx.font = '600 10px ui-monospace, Menlo, Consolas, monospace';
  var yCeE = yFor(ceB[playhead], g, d.lo, d.hi);
  var yPeE = yFor(peB[playhead], g, d.lo, d.hi);
  if (Math.abs(yCeE - yPeE) < 12){
    var midE = (yCeE + yPeE) / 2;
    var ceAbove = yCeE <= yPeE;
    yCeE = midE + (ceAbove ? -6 : 6);
    yPeE = midE + (ceAbove ? 6 : -6);
  }
  var endX = xFor(playhead, g);
  var eRight = endX > g.r - 76;
  ctx.textAlign = eRight ? 'right' : 'left';
  ctx.fillStyle = '#FF8A5C';
  ctx.fillText(fmt2(ceVol[playhead] / 1e9) + 'B', eRight ? endX - 6 : endX + 6, yCeE);
  ctx.fillStyle = '#35D07F';
  ctx.fillText(fmt2(peVol[playhead] / 1e9) + 'B', eRight ? endX - 6 : endX + 6, yPeE);
  ctx.restore();
  drawHighlightLines(ctx, g);
  drawHighlightMarkers(ctx, g, d.lo, d.hi, 'D', null);
  drawHover(ctx, g, 'canvas-vol', d.lo, d.hi, function(i){ return ceB[i]; });
  playheadLine(ctx, g);
}

function hatchBar(ctx, x, y, w, h, color){
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.strokeStyle = color; ctx.lineWidth = 1;
  ctx.beginPath();
  for (var hx = x - h; hx < x + w; hx += 5){
    ctx.moveTo(hx, y + h);
    ctx.lineTo(hx + h, y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawLadder(){
  var fit = fitCanvas(el('canvas-ladder'));
  var ctx = fit.ctx;
  var g = {l:64, r:fit.w - 14, t:14, b:fit.h - 30};
  var nS = grid.length;
  if (!nS || !ladder[playhead]) return;
  var centre = (g.l + g.r) / 2;
  var plotH = g.b - g.t;
  var rowH = plotH / Math.max(1, nS);
  var barH = Math.max(2, rowH * 0.62);
  var loStrike = grid[0], hiStrike = grid[nS - 1];
  hitInfo['canvas-ladder'] = {kind:'ladder', g:g, centre:centre, rowH:rowH, plotT:g.t, plotH:plotH, topStrike:hiStrike, botStrike:loStrike};
  function yStrike(s){
    if (hiStrike === loStrike) return g.t + plotH / 2;
    return g.t + ((hiStrike - s) / (hiStrike - loStrike)) * (plotH - rowH) + rowH / 2;
  }
  var frame = frames[playhead];
  var cell = ladder[playhead];
  var openL = ladder[0];
  var scale = ladderMode === 'level' ? ladderMax : deltaMax;
  var halfW = Math.max(1, ((g.r - g.l) / 2) - 8);
  if ((ladderMode === 'gex' && !(DS && DS.meta && DS.meta.has_greeks)) || !(DS && DS.meta && DS.meta.has_chain)){
    ctx.save();
    ctx.fillStyle = '#AEB6C2';
    ctx.textAlign = 'center';
    ctx.font = '11px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText(ladderMode === 'gex' && !(DS.meta && DS.meta.has_greeks) ? 'unavailable: no greeks file' : 'unavailable: no chain file', centre, g.t + 16);
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.strokeStyle = 'rgba(232,232,232,0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(centre, g.t); ctx.lineTo(centre, g.b); ctx.stroke();
  ctx.textBaseline = 'middle';
  ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
  for (var i = 0; i < nS; i++){
    var s = grid[i];
    var y = yStrike(s);
    var isCallWall = s === Math.round(frame.call_wall);
    var isPutWall = s === Math.round(frame.put_wall);
    var ceV = cell[i] ? cell[i][0] : 0;
    var peV = cell[i] ? cell[i][1] : 0;
    var ceDelta = ceV - (openL[i] ? openL[i][0] : 0);
    var peDelta = peV - (openL[i] ? openL[i][1] : 0);
    var prev5 = ladder[Math.max(0, playhead - 5)];
    var ceD5 = ceV - (prev5[i] ? prev5[i][0] : 0);
    var peD5 = peV - (prev5[i] ? prev5[i][1] : 0);
    var ceLen, peLen, ceNeg = false, peNeg = false;
    if (ladderMode === 'level'){
      ceLen = (ceV / scale) * halfW;
      peLen = (peV / scale) * halfW;
    } else if (ladderMode === 'volume'){
      ceLen = ((cell[i] ? cell[i][3] : 0) / volMax) * halfW;
      peLen = ((cell[i] ? cell[i][4] : 0) / volMax) * halfW;
    } else if (ladderMode === 'd5'){
      ceNeg = ceD5 < 0; peNeg = peD5 < 0;
      ceLen = (Math.abs(ceD5) / d5Max) * halfW;
      peLen = (Math.abs(peD5) / d5Max) * halfW;
    } else {
      ceNeg = ceDelta < 0; peNeg = peDelta < 0;
      ceLen = (Math.abs(ceDelta) / scale) * halfW;
      peLen = (Math.abs(peDelta) / scale) * halfW;
    }
    var top = y - barH / 2;
    /* Strike-GEX mode: one signed bar per strike (green right / red left). */
    if (ladderMode === 'gex'){
      var gv = cell[i] ? (cell[i][2] || 0) : 0;
      var glen = (Math.abs(gv) / gexMax) * halfW;
      if (glen > 0.5){
        if (gv >= 0){
          ctx.fillStyle = 'rgba(47,224,138,0.95)';
          ctx.fillRect(centre, top, glen, barH);
          if (isCallWall || isPutWall){ ctx.strokeStyle = '#E8E8E8'; ctx.lineWidth = 1.4; ctx.strokeRect(centre, top, glen, barH); ctx.lineWidth = 1; }
        } else {
          ctx.fillStyle = 'rgba(255,92,108,0.95)';
          ctx.fillRect(centre - glen, top, glen, barH);
          if (isCallWall || isPutWall){ ctx.strokeStyle = '#E8E8E8'; ctx.lineWidth = 1.4; ctx.strokeRect(centre - glen, top, glen, barH); ctx.lineWidth = 1; }
        }
      }
    }
    /* CE bar to the left of centre */
    if (ladderMode !== 'gex' && ceLen > 0.5){
      if (ladderMode === 'delta' && ceNeg){
        ctx.fillStyle = 'rgba(242,102,92,0.16)';
        ctx.fillRect(centre - ceLen, top, ceLen, barH);
        hatchBar(ctx, centre - ceLen, top, ceLen, barH, 'rgba(242,102,92,0.9)');
        ctx.strokeStyle = 'rgba(242,102,92,0.95)';
        ctx.strokeRect(centre - ceLen, top, ceLen, barH);
      } else {
        ctx.fillStyle = isCallWall ? '#FF8A75' : '#F2665C';
        ctx.fillRect(centre - ceLen, top, ceLen, barH);
      }
      if (isCallWall){
        ctx.save();
        ctx.shadowColor = '#FFB020'; ctx.shadowBlur = 8;
        ctx.strokeStyle = '#FFB020'; ctx.lineWidth = 2;
        ctx.strokeRect(centre - ceLen, top, ceLen, barH);
        ctx.restore();
      }
      if ((ladderMode === 'delta' || ladderMode === 'd5') && ceD5 <= -coverThresh){
        ctx.strokeStyle = '#FFD27A'; ctx.lineWidth = 2;
        ctx.strokeRect(centre - ceLen, top, ceLen, barH);
        ctx.lineWidth = 1;
      }
    }
    /* PE bar to the right of centre */
    if (ladderMode !== 'gex' && peLen > 0.5){
      if (ladderMode === 'delta' && peNeg){
        ctx.fillStyle = 'rgba(47,191,113,0.16)';
        ctx.fillRect(centre, top, peLen, barH);
        hatchBar(ctx, centre, top, peLen, barH, 'rgba(47,191,113,0.9)');
        ctx.strokeStyle = 'rgba(47,191,113,0.95)';
        ctx.strokeRect(centre, top, peLen, barH);
      } else {
        ctx.fillStyle = isPutWall ? '#4BE3A7' : '#2FBF71';
        ctx.fillRect(centre, top, peLen, barH);
      }
      if (isPutWall){
        ctx.save();
        ctx.shadowColor = '#2DD4BF'; ctx.shadowBlur = 8;
        ctx.strokeStyle = '#2DD4BF'; ctx.lineWidth = 2;
        ctx.strokeRect(centre, top, peLen, barH);
        ctx.restore();
      }
      if ((ladderMode === 'delta' || ladderMode === 'd5') && peD5 <= -coverThresh){
        ctx.strokeStyle = '#FFD27A'; ctx.lineWidth = 2;
        ctx.strokeRect(centre, top, peLen, barH);
        ctx.lineWidth = 1;
      }
    }
    var showLabel = rowH > 9 || (i % 2 === 0);
    if (showLabel){
      ctx.fillStyle = isCallWall ? '#F0A0A6' : (isPutWall ? '#86D6A9' : '#AEB6C2');
      ctx.textAlign = 'right';
      ctx.fillText(fmtInt(s), g.l - 7, y);
    }
  }
  /* hovered strike row highlight */
  if (hoverState.canvasId === 'canvas-ladder' && hoverState.ladderStrike != null){
    ctx.fillStyle = 'rgba(232,232,232,0.08)';
    ctx.fillRect(g.l, yStrike(hoverState.ladderStrike) - rowH / 2, g.r - g.l, rowH);
  }
  /* spot marker */
  var sy = yStrike(frame.spot);
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = '#FFB020';
  ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.moveTo(g.l, sy); ctx.lineTo(g.r, sy); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#FFB020';
  ctx.textAlign = 'left';
  ctx.fillText('SPOT ' + fmtInt(frame.spot), g.r - 118, Math.max(g.t + 7, sy - 9));
  ctx.fillStyle = '#AEB6C2';
  ctx.textAlign = 'center';
  ctx.fillText(ladderMode === 'level' ? 'CE OI ← centre → PE OI'
    : (ladderMode === 'gex' ? 'strike net GEX  − ← centre → +'
    : (ladderMode === 'volume' ? 'cum CE vol ← centre → cum PE vol'
    : (ladderMode === 'd5' ? 'Δ5f CE OI ← centre → Δ5f PE OI'
    : 'ΔCE OI since open ← centre → ΔPE OI since open'))), centre, g.b + 12);
  /* Dataset-global scale note for the active mode (bottom-left, dim). */
  var noteH = modeMaxNote[ladderMode];
  if (noteH){
    var noteTxt = ladderMode === 'level' ? 'max OI ' + fmtInt(noteH.s) + ' ' + fmtInt(noteH.v)
      : ladderMode === 'gex' ? 'max |GEX| ' + fmtInt(noteH.s) + ' ' + fmtSigned(noteH.v, 2)
      : ladderMode === 'volume' ? 'max vol ' + fmtInt(noteH.s) + ' ' + fmtInt(noteH.v)
      : ladderMode === 'd5' ? 'max |Δ5f| ' + fmtInt(noteH.s) + ' ' + fmtInt(noteH.v)
      : 'max |ΔOI| ' + fmtInt(noteH.s) + ' ' + fmtInt(noteH.v);
    ctx.save();
    ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = '#9AA3B2';
    ctx.textAlign = 'left';
    ctx.fillText(noteTxt, g.l + 2, g.b + 12);
    ctx.restore();
  }
  ctx.restore();
}

function drawFuturesReal(){
  var cv = el('canvas-futures');
  var fit = fitCanvas(cv);
  var ctx = fit.ctx, g = geom(fit.w, fit.h);
  var data = (DS && DS.futures) || [];
  if (!data.length){
    ctx.save(); ctx.fillStyle = '#AEB6C2'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText((DS && DS.meta && DS.meta.has_futures) ? 'No futures basis rows for this date.' : 'unavailable: no futures file', fit.w / 2, fit.h / 2); ctx.restore(); return;
  }
  var vals = data.map(function(p){ return p[1]; });
  var d = domain(vals, false);
  hitInfo['canvas-futures'] = {kind:'futures', g:g, ymin:d.lo, ymax:d.hi};
  drawAxes(ctx, g, d.lo, d.hi, function(v){ return v.toFixed(0); }, null);
  function xm(idx){ return g.l + (idx / Math.max(1, N - 1)) * (g.r - g.l); }
  ctx.save();
  ctx.strokeStyle = 'rgba(232,232,232,0.22)'; ctx.lineWidth = 1; ctx.beginPath();
  data.forEach(function(p, i){ var x = xm(p[0]), y = yFor(p[1], g, d.lo, d.hi); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
  ctx.stroke();
  ctx.strokeStyle = '#63B3FF'; ctx.lineWidth = 1.8; ctx.beginPath();
  var pen = false, lastPt = null;
  data.forEach(function(p){ if (p[0] <= playhead){ var x = xm(p[0]), y = yFor(p[1], g, d.lo, d.hi); if (!pen){ ctx.moveTo(x, y); pen = true; } else ctx.lineTo(x, y); lastPt = p; } });
  ctx.stroke(); ctx.restore();
  if (lastPt) dot(ctx, xm(lastPt[0]), yFor(lastPt[1], g, d.lo, d.hi), '#63B3FF', 3.5);
  drawHighlightLines(ctx, g);
  drawHighlightMarkers(ctx, g, d.lo, d.hi, 'F', null);
  drawHover(ctx, g, 'canvas-futures', d.lo, d.hi, function(i){
    var best = null;
    data.forEach(function(p){ if (p[0] <= i) best = p; });
    return best ? best[1] : null;
  });
  playheadLine(ctx, g);
}

function drawConfluence(){
  var cv = el('canvas-nifty');
  var fit = fitCanvas(cv);
  var ctx = fit.ctx, g = geom(fit.w, fit.h);
  var data = (DS && DS.confluence) || [];
  if (!data.length){
    ctx.save(); ctx.fillStyle = '#AEB6C2'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('No confluence rows for this date.', fit.w / 2, fit.h / 2); ctx.restore(); return;
  }
  var vals = data.map(function(p){ return p[1]; });
  var d = domain(vals, false);
  hitInfo['canvas-nifty'] = {kind:'nifty', g:g, ymin:d.lo, ymax:d.hi};
  drawAxes(ctx, g, d.lo, d.hi, function(v){ return fmtInt(v); }, null);
  function xm(idx){ return g.l + (idx / Math.max(1, N - 1)) * (g.r - g.l); }
  ctx.save();
  ctx.strokeStyle = 'rgba(232,232,232,0.22)'; ctx.lineWidth = 1; ctx.beginPath();
  data.forEach(function(p, i){ var x = xm(p[0]), y = yFor(p[1], g, d.lo, d.hi); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
  ctx.stroke();
  ctx.strokeStyle = '#B79CFF'; ctx.lineWidth = 1.8; ctx.beginPath();
  var pen = false, lastPt = null;
  data.forEach(function(p){ if (p[0] <= playhead){ var x = xm(p[0]), y = yFor(p[1], g, d.lo, d.hi); if (!pen){ ctx.moveTo(x, y); pen = true; } else ctx.lineTo(x, y); lastPt = p; } });
  ctx.stroke(); ctx.restore();
  if (lastPt){
    var col = lastPt[2] >= 0 ? '#2FE08A' : '#FF5C6C';
    dot(ctx, xm(lastPt[0]), yFor(lastPt[1], g, d.lo, d.hi), col, 4);
    ctx.save();
    ctx.fillStyle = '#B9AEE0'; ctx.textAlign = 'left';
    ctx.fillText('net GEX ' + fmtSigned(lastPt[2], 2), Math.min(xm(lastPt[0]) + 8, g.r - 120), yFor(lastPt[1], g, d.lo, d.hi) - 8);
    ctx.restore();
  }
  drawHighlightLines(ctx, g);
  drawHover(ctx, g, 'canvas-nifty', d.lo, d.hi, function(i){
    var best = null;
    data.forEach(function(p){ if (p[0] <= i) best = p; });
    return best ? best[1] : null;
  });
  playheadLine(ctx, g);
}

function drawAll(){
  drawSparks();
  drawSpot();
  drawGex();
  drawOI();
  drawVol();
  drawLadder();
  drawFuturesReal();
  drawConfluence();
  drawIV();
  drawHeat();
}

function render(){
  var f = frames[playhead];
  if (!f) return;
  scrub.value = String(playhead);
  el('clock').childNodes[0].textContent = f.t;
  el('framecount').textContent = 'frame ' + (playhead + 1) + '/' + N;
  el('kpi-spot').textContent = fmt2(f.spot);
  el('kpi-spot-delta').textContent = 'Δ vs open ' + fmtSigned(f.spot - openSpot, 2) + ' pts';
  el('kpi-call-dist').textContent = fmtInt(f.call_wall - f.spot) + ' pts';
  el('kpi-call-wall').textContent = 'call wall ' + fmtInt(f.call_wall);
  el('kpi-put-dist').textContent = fmtInt(f.spot - f.put_wall) + ' pts';
  el('kpi-put-wall').textContent = 'put wall ' + fmtInt(f.put_wall);
  el('kpi-maxpain-dist').textContent = fmtSigned(f.spot - f.max_pain, 0) + ' pts';
  el('kpi-maxpain').textContent = 'max pain ' + fmtInt(f.max_pain);
  if (f.flip == null){
    el('kpi-flip-dist').textContent = '—';
    el('kpi-flip').textContent = 'no flip this frame';
  } else {
    el('kpi-flip-dist').textContent = fmtSigned(f.flip - f.spot, 0) + ' pts';
    el('kpi-flip').textContent = 'flip ' + fmtInt(f.flip);
  }
  el('kpi-gex').textContent = fmtSigned(f.net_gex, 2);
  var pill = el('kpi-regime');
  var regime = Math.abs(f.net_gex) < 1 ? 'Flat' : (f.net_gex > 0 ? 'Long gamma' : 'Short gamma');
  pill.textContent = regime;
  pill.className = 'pill ' + (regime === 'Flat' ? 'pill-flat' : (regime === 'Long gamma' ? 'pill-long' : 'pill-short'));
  el('kpi-gex-sub').textContent = 'call-GEX ' + fmt2(f.call_gex) + ' · put-GEX ' + fmt2(f.put_gex);
  el('kpi-pcr-oi').textContent = Number(f.pcr_oi).toFixed(2);
  el('kpi-pcr-vol').textContent = Number(f.pcr_vol).toFixed(2);
  el('kpi-ce-oi').textContent = (f.ce_oi / 1e6).toFixed(2) + 'M';
  el('kpi-ce-oi-sub').textContent = fmtInt(f.ce_oi);
  el('kpi-pe-oi').textContent = (f.pe_oi / 1e6).toFixed(2) + 'M';
  el('kpi-pe-oi-sub').textContent = fmtInt(f.pe_oi);
  var ch = currentChapter();
  if (ch){
    el('chapter-time').textContent = ch.t;
    el('chapter-title').textContent = ch.label;
    el('chapter-expl').textContent = ch.expl;
    el('chapter-watch').innerHTML = '<b>Watch:</b> ';
    el('chapter-watch').appendChild(document.createTextNode(ch.watch));
    chapters.forEach(function(c, i){ chipEls[i].className = 'chip' + (c === ch ? ' is-active' : ''); });
  }
  /* Balance bar: CE share of CE+PE OI. */
  var totOi = f.ce_oi + f.pe_oi;
  var ceShare = totOi > 0 ? (f.ce_oi / totOi) * 100 : 50;
  if (el('bb-ce')) el('bb-ce').style.width = ceShare.toFixed(1) + '%';
  if (el('bb-ce-pct')) el('bb-ce-pct').textContent = ceShare.toFixed(1) + '%';
  if (el('bb-pe-pct')) el('bb-pe-pct').textContent = (100 - ceShare).toFixed(1) + '%';
  if (el('bb-mid')) el('bb-mid').textContent = 'CE−PE ' + fmtSigned((f.ce_oi - f.pe_oi) / 1e6, 2) + 'M';
  /* Highlights rail active state + chapter-card badge near a highlight. */
  var activeH = null;
  highlights.forEach(function(h){ if (h.frame <= playhead) activeH = h; });
  hlChipEls.forEach(function(chipEl, hi2){
    chipEl.className = 'chip hl-chip' + (highlights[hi2] === activeH ? ' is-active' : '');
  });
  epChipEls.forEach(function(rec){
    var inside = playhead >= rec.ep.start && playhead <= rec.ep.end;
    rec.el.className = 'chip hl-chip' + (inside ? ' is-active' : '');
  });
  var badge = el('hl-badge');
  if (badge){
    var nearH = null, nearDist = Infinity;
    highlights.forEach(function(h){
      var dd = Math.abs(h.frame - playhead);
      if (dd < nearDist){ nearDist = dd; nearH = h; }
    });
    if (nearH && nearDist <= 1){
      badge.hidden = false;
      badge.textContent = nearH.tag + ' · ' + (nearH.marker || nearH.value);
      badge.style.borderColor = tagColor(nearH.tag);
      badge.style.color = tagColor(nearH.tag);
    } else {
      badge.hidden = true;
      badge.textContent = '';
    }
  }
  /* Pin-gravity gauge: spot vs max pain, clamped ±300pts. */
  var pgDist = f.spot - f.max_pain;
  var pgPct = 50 + (Math.max(-300, Math.min(300, pgDist)) / 600) * 100;
  if (el('pg-dot')) el('pg-dot').style.left = 'calc(' + pgPct.toFixed(1) + '% - 4px)';
  if (el('pg-val')) el('pg-val').textContent = fmtSigned(pgDist, 0);
  writeHash();
  drawAll();
}

/* ---- Tooltips: hover/tap inspects, click on a time chart jumps. ---- */
var tooltipEl = el('tooltip');
function episodeAt(idx){
  for (var i = 0; i < episodes.length; i++){
    if (idx >= episodes[i].start && idx <= episodes[i].end) return episodes[i];
  }
  return null;
}
function wallAt(idx){
  for (var i = 0; i < wallEpisodes.length; i++){
    if (Math.abs(idx - wallEpisodes[i].extreme) <= 1) return wallEpisodes[i];
  }
  return null;
}
function d5(arr, i){ return arr[i] - arr[Math.max(0, i - 5)]; }
function regimeWord(g){ return Math.abs(g) < 1 ? 'Flat' : (g > 0 ? 'Long gamma' : 'Short gamma'); }
function ctxPointAt(data, idx){
  var best = null;
  (data || []).forEach(function(p){ if (p[0] <= idx) best = p; });
  return best;
}
function epLine(idx){
  var ep = episodeAt(idx);
  if (!ep) return '';
  var dv = ep.type === 'PUT_COVERING' ? ep.dpe : (ep.type === 'WRITING_SURGE' ? ep.dce + ep.dpe : ep.dce);
  return '<br><span class="tt-amber">' + ep.type + ' ' + ep.start_t + '–' + ep.end_t +
    ' · Δ ' + (dv / 1e6).toFixed(2) + 'M · spot ' + fmtSigned(ep.spot_delta, 0) + ' pts</span>';
}
function buildWallTooltip(w){
  return '<b>' + w.side.toUpperCase() + ' WALL ' + w.verdict + '</b> ' + w.extreme_t +
    '<br>extreme spot ' + fmt2(w.extreme_spot) +
    '<br>distance ' + w.distance + ' pts from wall ' + fmtInt(w.wall) +
    '<br>reaction +5m ' + fmtSigned(w.reaction5, 0) + ' · +15m ' + fmtSigned(w.reaction15, 0) +
    ' · +30m ' + fmtSigned(w.reaction30, 0) + ' pts' +
    '<br><span class="tt-dim">window ' + w.start_t + '–' + w.end_t + '</span>' + wallOiLine(w);
}
function heatWallLine(idx){
  var w = wallAt(idx);
  return w ? wallOiLine(w) : '';
}
function buildTooltip(kind, idx, info){
  var f = frames[idx];
  var head = '<b>' + f.t.slice(0, 5) + '</b> <span class="tt-dim">frame ' + (idx + 1) + '/' + N + '</span>';
  if (kind === 'spot'){
    var c = f.ohlc || [f.spot, f.spot, f.spot, f.spot];
    var prevClose = idx > 0 ? (frames[idx - 1].ohlc ? frames[idx - 1].ohlc[3] : frames[idx - 1].spot) : c[0];
    var cd = idx > 0 ? fmtSigned(c[3] - prevClose, 2) + ' vs prev close' : 'first candle';
    var flipTxt = f.flip == null ? 'flip —' : ('flip ' + fmtInt(f.flip) +
      ((f.flip > info.ymax || f.flip < info.ymin) ? ' (off-scale)' : ' (' + fmtSigned(f.flip - f.spot, 0) + ' pts)'));
    var s = head + '<br>O ' + fmt2(c[0]) + ' H ' + fmt2(c[1]) + '<br>L ' + fmt2(c[2]) + ' C ' + fmt2(c[3]) +
      ' <span class="tt-dim">' + cd + '</span><br>call wall −' + fmtInt(f.call_wall - f.spot) +
      ' pts · put wall +' + fmtInt(f.spot - f.put_wall) + ' pts<br>vs max pain ' +
      fmtSigned(f.spot - f.max_pain, 0) + ' pts · ' + flipTxt;
    s += epLine(idx);
    var w = wallAt(idx);
    if (w) s += '<br><span class="tt-amber">◆ wall ' + w.extreme_t + ' · ' + w.distance + 'pts · ' + w.verdict + '</span>';
    return s;
  }
  if (kind === 'gex'){
    return head + '<br>net GEX <b>' + fmtSigned(f.net_gex, 2) + '</b> Cr/pt · ' + regimeWord(f.net_gex) +
      '<br>call-GEX ' + fmt2(f.call_gex) + ' · put-GEX ' + fmt2(f.put_gex);
  }
  if (kind === 'oi'){
    var so = head + '<br>CE OI ' + (f.ce_oi / 1e6).toFixed(2) + 'M <span class="tt-dim">Δ5f ' +
      fmtSigned(d5(ceOi, idx) / 1e6, 2) + 'M</span><br>PE OI ' + (f.pe_oi / 1e6).toFixed(2) +
      'M <span class="tt-dim">Δ5f ' + fmtSigned(d5(peOi, idx) / 1e6, 2) + 'M</span><br>PCR-OI ' +
      Number(f.pcr_oi).toFixed(2);
    return so + epLine(idx);
  }
  if (kind === 'vol'){
    return head + '<br>cum CE vol ' + fmt2(f.ce_vol / 1e9) + 'B <span class="tt-dim">Δ5f ' +
      fmtSigned(d5(ceVol, idx) / 1e9, 2) + 'B</span><br>cum PE vol ' + fmt2(f.pe_vol / 1e9) +
      'B <span class="tt-dim">Δ5f ' + fmtSigned(d5(peVol, idx) / 1e9, 2) + 'B</span>';
  }
  if (kind === 'futures'){
    var p = ctxPointAt((DS && DS.futures) || [], idx);
    if (!p) return head + '<br><span class="tt-dim">no futures row yet</span>';
    return head + '<br>futures close ' + fmt2(p[2] || 0) + '<br>basis ' + fmt2(p[1]) +
      ' pts<br>futures OI ' + fmtInt(p[3] || 0);
  }
  if (kind === 'nifty'){
    var p2 = ctxPointAt((DS && DS.confluence) || [], idx);
    if (!p2) return head + '<br><span class="tt-dim">no confluence row yet</span>';
    return head + '<br>' + otherSymbol() + ' spot ' + fmt2(p2[1]) +
      '<br>net GEX ' + fmtSigned(p2[2], 2) + ' Cr/pt · PCR-OI ' + (p2[3] != null ? Number(p2[3]).toFixed(2) : '—');
  }
  if (kind === 'iv'){
    if (f.atm_ce_iv == null || f.atm_pe_iv == null) return head + '<br><span class="tt-dim">ATM IV unavailable this frame</span>';
    return head + '<br>CE IV ' + fmt2(f.atm_ce_iv) + ' · PE IV ' + fmt2(f.atm_pe_iv) +
      '<br>spread (CE−PE) ' + fmtSigned(f.atm_ce_iv - f.atm_pe_iv, 2);
  }
  return head;
}
function buildHeatTooltip(idx, info, y){
  var nS = grid.length;
  if (!nS || !ladder[idx]) return '';
  var metaHM = (DS && DS.meta) || {};
  var rowMaxTip = info.useBands
    ? (heatMode === 'since' ? metaHM.heat_band_since_open_max : metaHM.heat_band_max)
    : (heatMode === 'since' ? metaHM.heat_since_open_max : metaHM.heat_max);
  if (!(rowMaxTip > 0)) rowMaxTip = heatMax || 1;
  function heatTag(av){
    var pctHM = metaHM[info.useBands ? 'heat_pct_band' : 'heat_pct'] || {};
    var arrHM = pctHM[heatMode === 'since' ? 'since' : 'd5'] || [];
    var tag = '';
    if (arrHM.length >= 5){
      if (av >= arrHM[4]) tag += ' · top 1%';
      else if (av >= arrHM[3]) tag += ' · top 5%';
      else if (av >= arrHM[2]) tag += ' · ≥p90';
      else if (av >= arrHM[1]) tag += ' · ≥p75';
    }
    if (av >= 0.6 * rowMaxTip) tag += ' · EXTREME';
    return tag ? ' <span class="tt-amber">' + tag + '</span>' : '';
  }
  if (info.useBands && info.bands){
    var nB = info.bands.length;
    var fracB = (y - info.g.t) / Math.max(1, (info.g.b - info.g.t));
    var rowTop = Math.max(0, Math.min(nB - 1, Math.floor(fracB * nB)));
    var bd = info.bands[nB - 1 - rowTop];
    var bbase = heatMode === 'since' ? ladder[0] : ladder[Math.max(0, idx - 5)];
    var dceS = 0, dpeS = 0;
    for (var ss = bd.s0; ss <= bd.s1; ss++){
      var cc = ladder[idx][ss];
      var cb = bbase[ss];
      if (cc && cb){ dceS += cc[0] - cb[0]; dpeS += cc[1] - cb[1]; }
    }
    var ff2 = frames[idx];
    return '<b>' + ff2.t.slice(0, 5) + '</b> <span class="tt-dim">frame ' + (idx + 1) + '/' + N + '</span>' +
      '<br>band <b>' + fmtInt(grid[bd.s0]) + '–' + fmtInt(grid[bd.s1]) + '</b>' +
      '<br>ΔCE ' + (heatMode === 'since' ? 'since open' : '5f') + ' ' + fmtSigned(dceS, 0) + ' · ΔPE ' + (heatMode === 'since' ? 'since open' : '5f') + ' ' + fmtSigned(dpeS, 0) +
      '<br>net ΔOI ' + (heatMode === 'since' ? 'since open' : '5f') + ' ' + fmtSigned(dceS + dpeS, 0) +
      heatTag(Math.abs(dceS + dpeS)) + heatForwardLine(idx) + heatWallLine(idx);
  }
  var frac = (y - info.g.t) / Math.max(1, (info.g.b - info.g.t));
  var si = Math.max(0, Math.min(nS - 1, Math.round((1 - frac) * (nS - 1))));
  var base = (heatMode === 'since' ? ladder[0] : ladder[Math.max(0, idx - 5)])[si] || [0, 0];
  var cell = ladder[idx][si] || [0, 0];
  var dce = cell[0] - base[0];
  var dpe = cell[1] - base[1];
  var f = frames[idx];
  return '<b>' + f.t.slice(0, 5) + '</b> <span class="tt-dim">frame ' + (idx + 1) + '/' + N + '</span>' +
    '<br>strike <b>' + fmtInt(grid[si]) + '</b>' +
    '<br>ΔCE ' + (heatMode === 'since' ? 'since open' : '5f') + ' ' + fmtSigned(dce, 0) + ' · ΔPE ' + (heatMode === 'since' ? 'since open' : '5f') + ' ' + fmtSigned(dpe, 0) +
    '<br>net ΔOI ' + (heatMode === 'since' ? 'since open' : '5f') + ' ' + fmtSigned(dce + dpe, 0) +
    heatTag(Math.abs(dce + dpe)) + heatForwardLine(idx) + heatWallLine(idx);
}
function buildLadderTooltip(strike){
  var idx = playhead;
  var f = frames[idx];
  var si = grid.indexOf(strike);
  if (si < 0 || !ladder[idx]) return '';
  var cell = ladder[idx][si] || [0, 0, 0, 0, 0];
  var openC = ladder[0][si] || cell;
  var prevC = ladder[Math.max(0, idx - 5)][si] || cell;
  var spacing = grid.length > 1 ? grid[1] - grid[0] : 100;
  var dist = f.spot - strike;
  function cls(isCall){
    if (Math.abs(dist) <= spacing / 2) return 'ATM';
    var itm = isCall ? dist > 0 : dist < 0;
    return itm ? 'ITM' : 'OTM';
  }
  var dce5 = cell[0] - prevC[0];
  var dpe5 = cell[1] - prevC[1];
  var cover = '';
  if (dce5 <= -coverThresh) cover += '<br><span class="tt-amber">CE covering ' + fmtSigned(dce5 / 1000, 0) + 'k in 5m</span>';
  if (dpe5 <= -coverThresh) cover += '<br><span class="tt-amber">PE covering ' + fmtSigned(dpe5 / 1000, 0) + 'k in 5m</span>';
  return '<b>' + fmtInt(strike) + '</b> <span class="tt-dim">' + fmtSigned(dist, 0) + ' pts vs spot</span>' +
    '<br>CE ' + cls(true) + ' · PE ' + cls(false) +
    '<br>CE OI ' + fmtInt(cell[0]) + ' · PE OI ' + fmtInt(cell[1]) +
    '<br>Δ open CE ' + fmtSigned(cell[0] - openC[0], 0) + ' · PE ' + fmtSigned(cell[1] - openC[1], 0) +
    '<br>Δ5f CE ' + fmtSigned(dce5, 0) + ' · PE ' + fmtSigned(dpe5, 0) +
    '<br>strike vol CE ' + fmtInt(cell[3] || 0) + ' · PE ' + fmtInt(cell[4] || 0) +
    '<br>strike net GEX ' + fmtSigned(cell[2] || 0, 2) + ' Cr/pt' + cover;
}
function idxFromX(info, x){
  if (!info || !info.g || x < info.g.l || x > info.g.r) return null;
  return clampIdx(Math.round(((x - info.g.l) / (info.g.r - info.g.l)) * (N - 1)));
}
function strikeFromY(info, y){
  var denom = info.plotH - info.rowH;
  if (denom <= 0 || !grid.length) return grid.length ? grid[0] : null;
  var frac = (y - (info.plotT + info.rowH / 2)) / denom;
  var sFloat = info.topStrike - frac * (info.topStrike - info.botStrike);
  var spacing = grid.length > 1 ? grid[1] - grid[0] : 100;
  var si = Math.round((sFloat - grid[0]) / spacing);
  si = Math.max(0, Math.min(grid.length - 1, si));
  return grid[si];
}
var drawerById = {
  'canvas-spot': drawSpot, 'canvas-gex': drawGex, 'canvas-oi': drawOI,
  'canvas-vol': drawVol, 'canvas-ladder': drawLadder,
  'canvas-futures': drawFuturesReal, 'canvas-nifty': drawConfluence,
  'canvas-iv': drawIV, 'canvas-heat': drawHeat
};
function positionTooltip(cx, cy){
  if (!tooltipEl) return;
  var tw = tooltipEl.offsetWidth || 260;
  var th = tooltipEl.offsetHeight || 120;
  var vw = window.innerWidth || 1200;
  var vh = window.innerHeight || 800;
  var left = cx + 14;
  if (left + tw > vw - 8) left = cx - tw - 14;
  var top = cy + 14;
  if (top + th > vh - 8) top = cy - th - 14;
  tooltipEl.style.left = Math.max(8, left) + 'px';
  tooltipEl.style.top = Math.max(8, top) + 'px';
}
function hideTooltip(){
  var prev = hoverState.canvasId;
  hoverState.canvasId = null;
  hoverState.idx = null;
  hoverState.ladderStrike = null;
  if (tooltipEl) tooltipEl.hidden = true;
  if (prev && drawerById[prev]) drawerById[prev]();
}
function showTooltipFor(canvasId, clientX, clientY, x, y){
  var info = hitInfo[canvasId];
  if (!info || !tooltipEl) return;
  var prev = hoverState.canvasId;
  var idx = null;
  var html = '';
  if (info.kind === 'heat'){
    var afHit = false;
    if (info.callouts){
      for (var ci3 = 0; ci3 < info.callouts.length; ci3++){
        var cr3 = info.callouts[ci3];
        if (x >= cr3.x0 && x <= cr3.x1 && y >= cr3.y0 && y <= cr3.y1){
          html = buildAftermathTooltip(cr3.episode);
          idx = cr3.episode.end;
          afHit = true;
          break;
        }
      }
    }
    if (!afHit && info.aftermath){
      for (var ai = 0; ai < info.aftermath.length; ai++){
        var am = info.aftermath[ai];
        var adx = x - am.x, ady = y - am.y;
        if (adx * adx + ady * ady <= am.r * am.r){
          html = buildAftermathTooltip(am.episode);
          idx = am.episode.end;
          afHit = true;
          break;
        }
      }
    }
    if (!afHit){
      var hIdx = idxFromX(info, x);
      if (hIdx == null){ hideTooltip(); return; }
      idx = hIdx;
      html = buildHeatTooltip(idx, info, y);
    }
  } else if (info.kind === 'ladder'){
    var strike = strikeFromY(info, y);
    if (strike == null){ hideTooltip(); return; }
    hoverState.ladderStrike = strike;
    idx = playhead;
    html = buildLadderTooltip(strike);
  } else {
    hoverState.ladderStrike = null;
    if (info.markers){
      for (var mi = 0; mi < info.markers.length; mi++){
        var mk = info.markers[mi];
        var dx = x - mk.x, dy = y - mk.y;
        if (dx * dx + dy * dy <= mk.r * mk.r){
          if (mk.aftermath){
            html = buildAftermathTooltip(mk.episode);
            idx = mk.episode.end;
          } else {
            html = buildWallTooltip(mk.episode);
            idx = mk.episode.extreme;
          }
          break;
        }
      }
    }
    if (!html && info.gapPx){
      for (var gi = 0; gi < info.gapPx.length; gi++){
        var gb = info.gapPx[gi];
        if (x >= gb.x0 && x <= gb.x1){
          html = '<b>' + gb.label + '</b><br>no tape frame — recorder gap';
          idx = gb.nextIdx;
          break;
        }
      }
    }
    if (!html){
      idx = idxFromX(info, x);
      if (idx == null){ hideTooltip(); return; }
      html = buildTooltip(info.kind, idx, info);
    }
  }
  if (!html){ hideTooltip(); return; }
  hoverState.canvasId = canvasId;
  hoverState.idx = idx;
  tooltipEl.innerHTML = html;
  tooltipEl.hidden = false;
  positionTooltip(clientX, clientY);
  if (prev && prev !== canvasId && drawerById[prev]) drawerById[prev]();
  if (drawerById[canvasId]) drawerById[canvasId]();
}
['canvas-spot', 'canvas-gex', 'canvas-oi', 'canvas-vol', 'canvas-futures', 'canvas-nifty', 'canvas-ladder', 'canvas-iv', 'canvas-heat'].forEach(function(id){
  var cv = el(id);
  if (!cv || !cv.addEventListener) return;
  cv.addEventListener('mousemove', function(e){
    var r = cv.getBoundingClientRect();
    showTooltipFor(id, e.clientX, e.clientY, e.clientX - r.left, e.clientY - r.top);
  });
  cv.addEventListener('mouseleave', function(){ hideTooltip(); });
  cv.addEventListener('touchstart', function(e){
    if (e.touches && e.touches[0]){
      var t = e.touches[0];
      var r = cv.getBoundingClientRect();
      showTooltipFor(id, t.clientX, t.clientY, t.clientX - r.left, t.clientY - r.top);
    }
  }, {passive:true});
  if (id !== 'canvas-ladder'){
    cv.addEventListener('click', function(e){
      var info = hitInfo[id];
      if (!info) return;
      var r = cv.getBoundingClientRect();
      var jumped = idxFromX(info, e.clientX - r.left);
      if (jumped != null) setFrame(jumped);
    });
  }
});

/* ---- Per-panel fullscreen (⛶): Fullscreen API with overlay fallback.
   The tooltip node is reparented into the fullscreen panel (it would
   otherwise be hidden by the top layer) and restored on exit. ---- */
var tooltipHomeParent = null;
var tooltipHomeNext = null;
function moveTooltipInto(panelEl){
  if (!tooltipEl || !panelEl || !panelEl.appendChild) return;
  if (!tooltipHomeParent){
    tooltipHomeParent = tooltipEl.parentNode || null;
    tooltipHomeNext = tooltipEl.nextSibling || null;
  }
  panelEl.appendChild(tooltipEl);
}
function restoreTooltipHome(){
  if (!tooltipEl || !tooltipHomeParent) return;
  if (tooltipHomeNext && tooltipHomeNext.parentNode === tooltipHomeParent) tooltipHomeParent.insertBefore(tooltipEl, tooltipHomeNext);
  else if (tooltipHomeParent.appendChild) tooltipHomeParent.appendChild(tooltipEl);
  tooltipHomeParent = null;
  tooltipHomeNext = null;
}
function clearFallbacks(){
  document.querySelectorAll('.fs-target.fs-fallback').forEach(function(p){
    if (p.classList) p.classList.remove('fs-fallback');
  });
}
function setFsButtonStates(){
  document.querySelectorAll('.fs-btn').forEach(function(b){
    var t = document.getElementById(b.getAttribute('data-fs-target'));
    var active = !!t && (document.fullscreenElement === t || (t.classList && t.classList.contains('fs-fallback')));
    b.textContent = active ? '✕' : '⛶';
    if (b.setAttribute){
      b.setAttribute('aria-pressed', String(active));
      b.setAttribute('aria-label', (active ? 'Exit fullscreen: ' : 'Fullscreen: ') + (b.getAttribute('data-fs-label') || 'panel'));
    }
  });
}
function enterFallback(elmt){
  if (elmt.classList) elmt.classList.add('fs-fallback');
  moveTooltipInto(elmt);
  setFsButtonStates();
  scheduleRedraw();
}
function toggleFullscreen(elmt){
  if (!elmt) return;
  var isFs = document.fullscreenElement === elmt || (elmt.classList && elmt.classList.contains('fs-fallback'));
  if (isFs){
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen();
    else { elmt.classList.remove('fs-fallback'); restoreTooltipHome(); setFsButtonStates(); scheduleRedraw(); }
    return;
  }
  if (elmt.requestFullscreen){
    var p = null;
    try { p = elmt.requestFullscreen(); } catch (err) { enterFallback(elmt); return; }
    if (p && p.catch) p.catch(function(){ enterFallback(elmt); });
  } else enterFallback(elmt);
}
document.querySelectorAll('.fs-btn').forEach(function(btn){
  btn.addEventListener('click', function(){
    toggleFullscreen(document.getElementById(btn.getAttribute('data-fs-target')));
  });
});
document.addEventListener('fullscreenchange', function(){
  var fsEl = document.fullscreenElement;
  if (fsEl) moveTooltipInto(fsEl);
  else { restoreTooltipHome(); clearFallbacks(); }
  setFsButtonStates();
  scheduleRedraw();
});
document.addEventListener('keydown', function(e){
  if (e.key !== 'Escape') return;
  var any = false;
  document.querySelectorAll('.fs-target.fs-fallback').forEach(function(p){
    if (p.classList) p.classList.remove('fs-fallback');
    any = true;
  });
  if (any){ restoreTooltipHome(); setFsButtonStates(); scheduleRedraw(); }
});
setFsButtonStates();

/* Initial dataset + live hash navigation share one apply path: hash
   deep-link (#f=<idx>&s=<SYM>[&fit=1]) wins, else primary frame 0 / scroll.
   writeHash() uses replaceState (never fires hashchange), so scrub-driven
   updates cannot loop; applying a hash equal to current state is idempotent
   (same frame/symbol/fit re-rendered, no visible jump). */
var datasetLoaded = false;
function applyHash(){
  var h = parseHash();
  var targetSym = (h.s && DATA.symbols && DATA.symbols[h.s]) ? h.s : primarySym;
  if (targetSym !== activeSym || !datasetLoaded) loadDataset(targetSym);
  var wantFit = h.fit === 1;
  if (wantFit !== fitOn) setFit(wantFit, false);
  playhead = clampIdx(h.f != null && isFinite(h.f) ? h.f : 0);
  render();
}
applyHash();
if (typeof window !== 'undefined' && window.addEventListener){
  window.addEventListener('hashchange', function(){ applyHash(); });
}

render();
})();
</script>
</body>
</html>
"""


def build_verdict_cards(tape, dts, five):
    n = len(tape)
    spots = [num(r.get("spot")) for r in tape]
    gexs = [num(r.get("net_gex")) for r in tape]
    pos = sum(1 for g in gexs if g > 0)
    call_mode, call_n = Counter(r.get("call_wall") for r in tape).most_common(1)[0]
    put_mode, put_n = Counter(r.get("put_wall") for r in tape).most_common(1)[0]
    last = tape[-1]
    i_ce = first_argmax(tape, "ce_oi")
    i_pe = first_argmax(tape, "pe_oi")
    ce_peak, pe_peak = num(tape[i_ce].get("ce_oi")), num(tape[i_pe].get("pe_oi"))
    ce_end, pe_end = num(last.get("ce_oi")), num(last.get("pe_oi"))
    ce_pct = 100.0 * (ce_end - ce_peak) / ce_peak if ce_peak else 0.0
    pe_pct = 100.0 * (pe_end - pe_peak) / pe_peak if pe_peak else 0.0

    def bucket_text(key):
        b = five[key]
        return f"{fmt_pts(b['mean'])} pts (n={b['n']})" if b["mean"] is not None else "—"

    gt5 = five["gt5"]["mean"]
    lt0 = five["lt0"]["mean"]
    if gt5 is not None and lt0 is not None:
        diff_text = (
            f"the short-gamma (GEX&lt;0) bucket averages {fmt_signed(lt0 - gt5)} pts "
            f"more per 5-frame move than the strong long-gamma bucket"
            if lt0 >= gt5 else
            f"the strong long-gamma bucket averages {fmt_signed(gt5 - lt0)} pts "
            f"more per 5-frame move than the short-gamma bucket"
        )
    else:
        diff_text = "one or more GEX buckets are empty for this session"

    card_gamma = (
        '<div class="corr good"><h4>Gamma pin — spot never left the wall corridor</h4>'
        f"<p>Spot ranged <b>{fmt_pts(min(spots))}–{fmt_pts(max(spots))}</b>, always "
        f"below the call wall <b>{fmt_int(call_mode)}</b> (the call wall in all {n} frames) "
        f"and above the modal put wall <b>{fmt_int(put_mode)}</b> (put wall in {put_n}/{n} frames). "
        f"Net GEX was positive in <b>{pos}/{n} frames ({100.0 * pos / n:.1f}%)</b>, ranging "
        f"<b>{fmt_signed(min(gexs))} to {fmt_signed(max(gexs))} Cr/pt</b> and ending at "
        f"<b>{fmt_signed(last.get('net_gex'))} Cr/pt</b> (spot {fmt_pts(last.get('spot'))}). "
        f"Under the recorder convention (positive = long gamma), the day reads as a pinned, "
        f"mean-reverting session inside the corridor rather than a breakout through either wall. "
        f"Max pain closed at {fmt_int(last.get('max_pain'))}.</p></div>"
    )
    card_caveat = (
        '<div class="corr warn"><h4>Caveats — the 5-frame move test is weak evidence</h4>'
        f"<p>Mean |spot[t+5] − spot[t]| by tape GEX sign at t: "
        f"<b>GEX&gt;5: {bucket_text('gt5')}</b>, <b>0&lt;GEX≤5: {bucket_text('zero_to5')}</b>, "
        f"<b>GEX&lt;0: {bucket_text('lt0')}</b>. In other words, {diff_text} — "
        f"a small gap from one 1-DTE session with overlapping windows, not a controlled test, "
        f"so it neither proves nor refutes pinning on its own.</p>"
        f"<p style=\"margin-top:8px\"><b>Sign convention:</b> recorder net GEX = "
        f"Σ(γ<sub>CE</sub>·CE_OI − γ<sub>PE</sub>·PE_OI)·spot/10<sup>7</sup> Cr/pt, so positive "
        f"means call gamma exceeds put gamma in OI-weighted terms. Other vendors flip this sign, "
        f"and OI-weighted gamma is a positioning proxy — not proof of dealer inventory or hedging "
        f"flow. Treat the Long/Short gamma labels as recorder-internal.</p></div>"
    )
    card_unwind = (
        '<div class="corr bad"><h4>Late OI unwind — afternoon peaks did not hold to the close</h4>'
        f"<p>CE OI peaked at <b>{fmt_int(ce_peak)} ({fmt_m(ce_peak)})</b> at "
        f"<b>{fmt_time(dts[i_ce])}</b> and ended at <b>{fmt_int(ce_end)}</b> "
        f"(<b>{ce_pct:+.1f}%</b> from peak). PE OI peaked at <b>{fmt_int(pe_peak)} "
        f"({fmt_m(pe_peak)})</b> at <b>{fmt_time(dts[i_pe])}</b> and ended at "
        f"<b>{fmt_int(pe_end)}</b> (<b>{pe_pct:+.1f}%</b> from peak). Spot ended at "
        f"<b>{fmt_pts(last.get('spot'))}</b> ({fmt_signed(num(last.get('spot')) - spots[0])} pts "
        f"vs the open) with PCR-OI {num(last.get('pcr_oi')):.2f} — both sides of the book unwound "
        f"into the close rather than building fresh directional OI.</p></div>"
    )
    return f'<div class="corr-grid">{card_gamma}{card_caveat}{card_unwind}</div>'


def main(argv=None):
    ap = argparse.ArgumentParser(description="Build the recorder replay HTML for one session.")
    ap.add_argument("--date", default=None,
                    help="session date YYYY-MM-DD (default: latest available tape date ≤ today IST for --symbol)")
    ap.add_argument("--symbol", default="SENSEX",
                    help="primary symbol (SENSEX/NIFTY legacy layouts; any other symbol uses the generic layout)")
    ap.add_argument("--out", default=None,
                    help="output HTML path (default: reports/<symbol>_<date>/recorder-replay.html)")
    ap.add_argument("--embed-symbols", default="SENSEX,NIFTY",
                    help="comma list of symbols to embed as tabs (filtered to tape present for the date)")
    ap.add_argument("--compare", default="auto",
                    help="prev-day compare ghost: auto (latest tape date < chosen) | off | YYYY-MM-DD")
    ap.add_argument("--episode-min-oi", type=int, default=1500000,
                    help="5-frame ΔOI magnitude (contracts) at which covering episodes trigger (default 1500000)")
    ap.add_argument("--list-dates", action="store_true",
                    help="print available tape dates per symbol and exit")
    args = ap.parse_args(argv)
    args.symbol = str(args.symbol).upper()

    if args.list_dates:
        for sym in dict.fromkeys([args.symbol, "SENSEX", "NIFTY"]):
            dates = tape_dates(sym)
            if dates:
                print(f"{sym}: {len(dates)} dates {dates[0]}..{dates[-1]}")
                print(f"  {' '.join(dates)}")
            else:
                print(f"{sym}: no tape dates found under {rel(symbol_paths(sym)['tape'].parent)}")
        return 0

    if args.date:
        date_str = args.date
    else:
        date_str = latest_tape_date(args.symbol)
        if not date_str:
            print(f"error: no tape dates ≤ today IST for {args.symbol} under "
                  f"{rel(symbol_paths(args.symbol)['tape'].parent)}; use --date or --list-dates",
                  file=sys.stderr)
            return 2
    args.date = date_str

    paths = symbol_paths(args.symbol, date_str)

    embed_candidates = [s.strip().upper() for s in str(args.embed_symbols).split(",") if s.strip()]
    embed_symbols = []
    for s in embed_candidates:
        if s not in embed_symbols and symbol_paths(s, date_str)["tape"].exists():
            embed_symbols.append(s)
    if args.symbol not in embed_symbols:
        embed_symbols.insert(0, args.symbol)
    else:
        embed_symbols = [args.symbol] + [s for s in embed_symbols if s != args.symbol]

    compare_dates = {}
    for s in embed_symbols:
        if args.compare == "off":
            compare_dates[s] = None
        elif args.compare and args.compare != "auto":
            compare_dates[s] = args.compare if symbol_paths(s, args.compare)["tape"].exists() else None
        else:
            compare_dates[s] = latest_tape_date(s, before=date_str)

    tape_path = paths["tape"]
    if not tape_path.exists():
        looked = symbol_paths(args.symbol, date_str)
        print(f"error: tape file is missing for {args.symbol} on {date_str}; looked for:", file=sys.stderr)
        for k in ("tape", "chain", "greeks", "futures", "gaps"):
            print(f"  {k}: {rel(looked[k])}", file=sys.stderr)
        return 2

    tape_raw = load_jsonl(tape_path)
    if not tape_raw:
        print(f"error: tape file is empty: {rel(tape_path)}", file=sys.stderr)
        return 2
    pairs = sorted(((parse_ts(r["t"]), r) for r in tape_raw), key=lambda p: p[0])
    dts = [p[0] for p in pairs]
    tape = [p[1] for p in pairs]
    n = len(tape)

    chain_path, greeks_path = paths["chain"], paths["greeks"]
    chain = load_jsonl(chain_path) if chain_path.exists() else []
    greeks = load_jsonl(greeks_path) if greeks_path.exists() else []
    chain_dts = [parse_ts(r["t"]) for r in chain] if chain else []
    greeks_dts = [parse_ts(r["t"]) for r in greeks] if greeks else []

    median_spot = statistics.median(num(r.get("spot")) for r in tape)
    all_strikes = []
    for fr in chain:
        all_strikes.extend(num(row[0]) for row in fr.get("rows", []))
    if not all_strikes:
        for fr in greeks:
            all_strikes.extend(num(row.get("strike")) for row in fr.get("rows", []))
    grid = derive_grid(all_strikes, median_spot, count=41)
    grid_spacing = float(statistics.median([grid[i + 1] - grid[i] for i in range(len(grid) - 1)])) if len(grid) > 1 else 0.0

    # OHLC per IST minute from chain10s spot snapshots grouped by minute.
    spots_by_minute = {}
    for fr, fdt in sorted(zip(chain, chain_dts), key=lambda p: p[1]):
        if fr.get("spot") is None:
            continue
        spots_by_minute.setdefault(fmt_hm(fdt), []).append(num(fr["spot"]))
    ohlc_synthesized = 0

    frames = []
    ladder = []
    max_gex_err = 0.0
    gex_checked = 0
    for idx, (dt, r) in enumerate(zip(dts, tape)):
        spot = num(r.get("spot"))
        minute_vals = spots_by_minute.get(fmt_hm(dt))
        if minute_vals:
            ohlc = [round(minute_vals[0], 2), round(max(minute_vals), 2),
                    round(min(minute_vals), 2), round(minute_vals[-1], 2)]
        else:
            ohlc_synthesized += 1
            ohlc = [round(spot, 2)] * 4
        ci = bisect.bisect_right(chain_dts, dt) - 1 if chain_dts else -1
        gi = bisect.bisect_right(greeks_dts, dt) - 1 if greeks_dts else -1
        cmap = {}
        if 0 <= ci < len(chain):
            for row in chain[ci].get("rows", []):
                cmap[int(round(num(row[0])))] = (num(row[2]), num(row[5]), num(row[3]), num(row[6]))
        gmap = {}
        if 0 <= gi < len(greeks):
            for row in greeks[gi].get("rows", []):
                ce = row.get("ce") or {}
                pe = row.get("pe") or {}
                gmap[int(round(num(row.get("strike"))))] = (num(ce.get("gamma")), num(pe.get("gamma")))

        frame_ladder = []
        for s in grid:
            ce_oi, pe_oi, ce_vol_s, pe_vol_s = cmap.get(s, (0.0, 0.0, 0.0, 0.0))
            gc, gp = gmap.get(s, (0.0, 0.0))
            net = round((gc * ce_oi - gp * pe_oi) * spot / 1e7, 2) if (s in cmap and s in gmap) else 0.0
            frame_ladder.append([int(round(ce_oi)), int(round(pe_oi)), net,
                                 int(round(ce_vol_s)), int(round(pe_vol_s))])
        ladder.append(frame_ladder)

        call_gex = 0.0
        put_gex = 0.0
        for s, (gc, gp) in gmap.items():
            if s not in cmap:
                continue
            ce_oi, pe_oi = cmap[s][0], cmap[s][1]
            call_gex += gc * ce_oi * spot / 1e7
            put_gex += gp * pe_oi * spot / 1e7
        if gmap and cmap:
            recomputed = round(call_gex - put_gex, 2)
            err = abs(recomputed - num(r.get("net_gex")))
            max_gex_err = max(max_gex_err, err)
            gex_checked += 1

        flip = r.get("flip")
        frames.append({
            "t": fmt_time(dt),
            "spot": round(spot, 2),
            "ce_oi": int(round(num(r.get("ce_oi")))),
            "pe_oi": int(round(num(r.get("pe_oi")))),
            "ce_vol": int(round(num(r.get("ce_vol")))),
            "pe_vol": int(round(num(r.get("pe_vol")))),
            "pcr_oi": round(num(r.get("pcr_oi")), 4),
            "pcr_vol": round(num(r.get("pcr_vol")), 4),
            "max_pain": round(num(r.get("max_pain")), 2),
            "flip": (round(num(flip), 2) if flip is not None else None),
            "net_gex": round(num(r.get("net_gex")), 2),
            "call_gex": round(call_gex, 2),
            "put_gex": round(put_gex, 2),
            "call_wall": round(num(r.get("call_wall")), 2),
            "put_wall": round(num(r.get("put_wall")), 2),
            "atm_ce_iv": (round(num(r.get("atm_ce_iv")), 2) if r.get("atm_ce_iv") is not None else None),
            "atm_pe_iv": (round(num(r.get("atm_pe_iv")), 2) if r.get("atm_pe_iv") is not None else None),
            "ohlc": ohlc,
        })

    if greeks and max_gex_err >= 0.15:
        print(f"error: recomputed net_gex diverges from tape "
              f"(max |error| = {max_gex_err:.3f} Cr/pt over {gex_checked} frames, tolerance 0.15)",
              file=sys.stderr)
        return 2

    episodes = compute_episodes(tape, dts, ladder, grid, args.episode_min_oi)
    wall_episodes = compute_wall_episodes(tape, dts, grid)

    chapters = build_chapters(tape, dts)
    hourly = compute_hourly(tape, dts)
    five = compute_five_min(tape)

    # Missing minutes on the 09:15-15:39 session grid.
    present = {dt.hour * 60 + dt.minute for dt in dts}
    grid_minutes = list(range(9 * 60 + 15, 15 * 60 + 39 + 1))
    missing = [m for m in grid_minutes if m not in present]
    missing_labels = [f"{m // 60:02d}:{m % 60:02d}" for m in missing]
    missing_ranges = group_ranges(missing)

    # Futures basis strip (optional).
    futures = []
    futures_path = paths["futures"]
    futures_rows = load_jsonl(futures_path) if futures_path.exists() else []
    futures_basis_n = 0
    for r in futures_rows:
        basis = r.get("basis")
        if basis is None and r.get("close") is not None and r.get("spot") is not None:
            basis = num(r["close"]) - num(r["spot"])
        if basis is None:
            continue
        futures_basis_n += 1
        try:
            fdt = parse_ts(r["t"])
        except Exception:
            continue
        futures.append([frame_index_at_or_before(dts, fdt), round(num(basis), 2),
                        round(num(r.get("close")), 2), int(round(num(r.get("oi"))))])

    # Confluence mini-lane (optional): spot + net GEX of the other index.
    confluence = []
    conf_path = paths["confluence"]
    conf_rows = load_jsonl(conf_path) if conf_path.exists() else []
    for r in conf_rows:
        if r.get("spot") is None:
            continue
        try:
            cdt = parse_ts(r["t"])
        except Exception:
            continue
        confluence.append([
            frame_index_at_or_before(dts, cdt),
            round(num(r.get("spot")), 2),
            round(num(r.get("net_gex")), 2),
            round(num(r.get("pcr_oi")), 4),
        ])

    gaps_path = paths["gaps"]
    gaps_n = 0
    if gaps_path.exists():
        gaps_n = sum(1 for line in gaps_path.read_text().splitlines() if line.strip())
    degraded_n = sum(1 for r in tape if r.get("gex_degraded"))

    highlights = compute_highlights(tape, dts, futures_rows, episodes, wall_episodes)
    checkpoints = compute_checkpoints(tape, dts, frames)
    for c in checkpoints:
        print(f"checkpoint: frame={c['frame']} {c['time']} {c['label']} {c['result']}")
    if any(c["result"] != "PASS" for c in checkpoints):
        print("error: checkpoint self-verification FAILED (tape vs embedded frame mismatch "
              "beyond rounding); refusing to write output", file=sys.stderr)
        return 2

    expiry = tape[0].get("expiry") or (chain[0].get("expiry") if chain else None) or "—"
    try:
        dte_days = (date.fromisoformat(str(expiry)) - date.fromisoformat(args.date)).days
        dte_label = f"{dte_days}-DTE" if dte_days >= 0 else "expiry passed"
    except Exception:
        dte_label = "expiry —"

    spots = [num(r.get("spot")) for r in tape]
    gexs = [num(r.get("net_gex")) for r in tape]
    pos_n = sum(1 for g in gexs if g > 0)
    call_mode, _call_n = Counter(r.get("call_wall") for r in tape).most_common(1)[0]
    put_mode, put_n = Counter(r.get("put_wall") for r in tape).most_common(1)[0]
    i_ce = first_argmax(tape, "ce_oi")
    i_pe = first_argmax(tape, "pe_oi")
    i_pcr = first_argmin(tape, "pcr_oi")
    i_gex_min, i_gex_max = first_argmin(tape, "net_gex"), first_argmax(tape, "net_gex")

    # Panel A static domain: full-day candle high/low + walls/max-pain only
    # (flip excluded, clipped/off-scale-marked in the canvas).
    candle_hi = max(f["ohlc"][1] for f in frames) if frames else max(spots)
    candle_lo = min(f["ohlc"][2] for f in frames) if frames else min(spots)
    panel_a_lo = min(
        candle_lo,
        min(num(r.get("put_wall")) for r in tape),
        min(num(r.get("max_pain")) for r in tape),
    ) - 60
    panel_a_hi = max(
        candle_hi,
        max(num(r.get("call_wall")) for r in tape),
        max(num(r.get("max_pain")) for r in tape),
    ) + 60
    panel_a_domain = [round(panel_a_lo, 2), round(panel_a_hi, 2)]
    heat_meta = compute_heat_maxes(ladder, grid)
    heat_extra = compute_heat_extremes(ladder, grid, dts)
    # (margin ±60: corridor fills more of Panel A; flip stays clipped/off-scale-marked)

    meta = {
        "symbol": args.symbol,
        "date": args.date,
        "expiry": str(expiry),
        "frames": n,
        "panel_a_domain": panel_a_domain,
        **heat_meta,
        **heat_extra,
        "chain_frames": len(chain), "greeks_frames": len(greeks),
        "futures_rows": len(futures_rows), "futures_basis_n": futures_basis_n,
        "has_chain": bool(chain), "has_greeks": bool(greeks),
        "has_futures": futures_basis_n > 0,
        "atm_iv_available": any(r.get("atm_ce_iv") is not None for r in tape),
        "first_t": fmt_time(dts[0]) if dts else "—", "last_t": fmt_time(dts[-1]) if dts else "—",
        "ohlc_day_high": round(candle_hi, 2),
        "ohlc_day_low": round(candle_lo, 2),
        "ohlc_synthesized": ohlc_synthesized,
        "median_spot": round(median_spot, 2),
        "spot_min": round(min(spots), 2),
        "spot_max": round(max(spots), 2),
        "net_gex_min": round(min(gexs), 2),
        "net_gex_max": round(max(gexs), 2),
        "net_gex_positive": pos_n,
        "call_wall_mode": round(num(call_mode), 2),
        "put_wall_mode": round(num(put_mode), 2),
        "put_wall_frames": put_n,
        "ce_oi_peak": int(round(num(tape[i_ce].get("ce_oi")))),
        "ce_oi_peak_t": fmt_time(dts[i_ce]),
        "pe_oi_peak": int(round(num(tape[i_pe].get("pe_oi")))),
        "pe_oi_peak_t": fmt_time(dts[i_pe]),
        "pcr_oi_min": round(num(tape[i_pcr].get("pcr_oi")), 4),
        "pcr_oi_min_t": fmt_time(dts[i_pcr]),
        "gex_min_t": fmt_time(dts[i_gex_min]),
        "gex_max_t": fmt_time(dts[i_gex_max]),
        "degraded": degraded_n,
        "gaps": gaps_n,
        "missing_minutes": missing_labels,
        "missing_ranges": missing_ranges,
        "max_gex_err": round(max_gex_err, 4),
        "five_min": five,
    }

    data = {
        "meta": meta,
        "strikes": grid,
        "frames": frames,
        "ladder": ladder,
        "chapters": chapters,
        "highlights": highlights,
        "checkpoints": checkpoints,
        "episodes": episodes,
        "wall_episodes": wall_episodes,
        "hourly": hourly,
        "futures": futures,
        "confluence": confluence,
        "confluence_symbol": (SYMBOL_PATHS.get(args.symbol, {}).get("confluence_symbol")
                              or ("NIFTY" if args.symbol != "NIFTY" else "SENSEX")),
    }
    # Embed other symbols (tabs) + prev-day compare ghosts per symbol.
    symbols_data = {args.symbol: data}
    for _sym in embed_symbols:
        if _sym == args.symbol:
            continue
        try:
            _ds = build_embed_dataset(_sym, date_str, args.episode_min_oi, args.symbol)
        except BuildError as exc:
            print(f"error: embed symbol {_sym}: {exc}", file=sys.stderr)
            return 2
        if _ds is not None:
            symbols_data[_sym] = _ds
    compare_map = {}
    for _sym in embed_symbols:
        _cd = compare_dates.get(_sym)
        compare_map[_sym] = build_compare_frames(_sym, _cd) if _cd else []
    final_data = {
        "primary": args.symbol, "date": date_str,
        "episode_min_oi": args.episode_min_oi,
        "embed_symbols": [s for s in embed_symbols if s in symbols_data],
        "compare_dates": compare_dates,
        "symbols": symbols_data, "compare": compare_map,
        "confluence_symbol": data["confluence_symbol"],
    }
    data_json = json.dumps(final_data, separators=(",", ":"), ensure_ascii=False)
    data_json = data_json.replace("</script>", "<\\/script>")

    # ---- static sections -------------------------------------------------
    hourly_tbody = "".join(
        "<tr>"
        f"<td><strong>{html.escape(h['hour'])}</strong></td>"
        f"<td class=\"num\">{fmt_pts(h['open'])}</td>"
        f"<td class=\"num\">{fmt_pts(h['close'])}</td>"
        f"<td class=\"num\">{fmt_pts(h['low'])}–{fmt_pts(h['high'])} <span class=\"muted\">({fmt_pts(h['high'] - h['low'], 0)} pts)</span></td>"
        f"<td class=\"num\">{fmt_signed(h['mean_gex'])}</td>"
        f"<td class=\"num\">{h['pct_pos']:.1f}% <span class=\"muted\">(n={h['n']})</span></td>"
        f"<td class=\"num\">{fmt_m(h['ce_oi_end'])} <span class=\"muted\">({fmt_int(h['ce_oi_end'])})</span></td>"
        f"<td class=\"num\">{fmt_m(h['pe_oi_end'])} <span class=\"muted\">({fmt_int(h['pe_oi_end'])})</span></td>"
        f"<td class=\"num\">{h['pcr_oi_end']:.2f}</td>"
        f"<td class=\"num\">{h['pcr_vol_end']:.2f}</td>"
        "</tr>"
        for h in hourly
    )

    highlights_tbody = "".join(
        "<tr>"
        f"<td class=\"num\"><strong>{html.escape(h['time'])}</strong> "
        f"<span class=\"muted\">(frame {h['frame']})</span></td>"
        f"<td><strong>{html.escape(h['tag'])}</strong></td>"
        f"<td class=\"num\">{html.escape(h['value'])}</td>"
        f"<td>{html.escape(h['explain'])}</td>"
        f"<td>{html.escape(h['falsify'])}</td>"
        "</tr>"
        for h in highlights
    )

    def _vals_cell(v):
        return (f"{fmt_pts(v['spot'])} / {fmt_signed(v['net_gex'])} / {v['pcr_oi']:.2f} / "
                f"{fmt_int(v['ce_oi'])} / {fmt_int(v['pe_oi'])}")

    checkpoints_tbody = "".join(
        "<tr>"
        f"<td><strong>{html.escape(c['label'])}</strong> — {html.escape(c['time'])} "
        f"<span class=\"muted\">(frame {c['frame']})</span></td>"
        f"<td class=\"num\">{_vals_cell(c['tape'])}</td>"
        f"<td class=\"num\">{_vals_cell(c['embedded'])}</td>"
        f"<td class=\"{'pass' if c['result'] == 'PASS' else 'fail'}\">{c['result']}</td>"
        "</tr>"
        for c in checkpoints
    )

    def _absorb_chip(e):
        lab = e.get("absorb_label", "")
        if lab.startswith(("ABSORBED", "SQUEEZE", "WRITING")):
            cls = "after-rally"
        elif lab.startswith(("NO ABSORPTION", "UNWIND")):
            cls = "after-fell"
        else:
            cls = "after-flat"
        return (f"<span class=\"mini-chip {cls}\">{html.escape(lab)}</span>"
                f"<div class=\"muted\">{html.escape(e.get('absorb_reason', ''))}</div>")

    def _after_chip(e):
        cls = {"FELL": "after-fell", "RALLY": "after-rally"}.get(e.get("aftermath"), "after-flat")
        glyph = {"FELL": "▼", "RALLY": "▲"}.get(e.get("aftermath"), "◆")
        return (f"<span class=\"mini-chip {cls}\">{glyph} {html.escape(e.get('aftermath', 'FLAT'))}</span>"
                + (" <span class=\"muted\">(clamped)</span>" if e.get("clamped") else ""))

    episodes_tbody = "".join(
        "<tr>"
        f"<td class=\"num\"><strong>{html.escape(e['start_t'])}–{html.escape(e['end_t'])}</strong> "
        f"<span class=\"muted\">(frames {e['start']}–{e['end']})</span></td>"
        f"<td><strong>{html.escape(e['type'])}</strong></td>"
        f"<td class=\"num\">{fmt_signed(e['dce'] / 1e6)}M</td>"
        f"<td class=\"num\">{fmt_signed(e['dpe'] / 1e6)}M</td>"
        f"<td class=\"num\">{fmt_signed(e['spot_delta'], 0)} pts</td>"
        f"<td class=\"num\">{fmt_signed(e['after15'], 0)} pts</td>"
        f"<td class=\"num\">{fmt_signed(e['after30'], 0)} pts</td>"
        f"<td>{_after_chip(e)}</td>"
        f"<td>{_absorb_chip(e)}</td>"
        f"<td>{html.escape(e['top_label'])}</td>"
        f"<td>{html.escape(e['read'])} <span class=\"muted\">{html.escape(e['honesty'])}</span></td>"
        "</tr>"
        for e in episodes
    )

    # Heatmap extremes table (all embedded symbols; rows carry data-* for the
    # click-jump binding that switches symbol/mode and pauses).
    _heat_rows = []
    for _sym, _ds in symbols_data.items():
        _events = _ds["meta"].get("heat_events") or {}
        for _mode_key, _mode_label in (("d5", "Δ5f"), ("since", "Since open")):
            for _side_key, _side_label in (("write", "writing"), ("cover", "covering")):
                for _ev in (_events.get(_mode_key) or {}).get(_side_key) or []:
                    _heat_rows.append(
                        f"<tr class=\"heat-ext-row\" tabindex=\"0\" data-sym=\"{html.escape(_sym, quote=True)}\" "
                        f"data-frame=\"{_ev['frame']}\" data-mode=\"{'d5f' if _mode_key == 'd5' else 'since'}\" "
                        f"title=\"Jump to frame {_ev['frame']} ({html.escape(_sym)} {_mode_label})\">"
                        f"<td><strong>{html.escape(_sym)}</strong></td>"
                        f"<td>{html.escape(_mode_label)} — {_side_label}</td>"
                        f"<td class=\"num\"><strong>{html.escape(_ev['time'])}</strong> "
                        f"<span class=\"muted\">(frame {_ev['frame']})</span></td>"
                        f"<td class=\"num\">{fmt_int(_ev['strike'])}</td>"
                        f"<td class=\"num\">{fmt_signed(_ev['value'], 0)}</td>"
                        "</tr>"
                    )
    heat_extremes_tbody = "".join(_heat_rows)

    wall_tbody = "".join(
        "<tr>"
        f"<td class=\"num\"><strong>{html.escape(w['start_t'])}–{html.escape(w['end_t'])}</strong></td>"
        f"<td><strong>{html.escape(w['side'].upper())}</strong> {html.escape(w['verdict'])}</td>"
        f"<td class=\"num\">{html.escape(w['extreme_t'])} · {fmt_pts(w['extreme_spot'])}</td>"
        f"<td class=\"num\">{w['distance']} pts from {fmt_int(w['wall'])}</td>"
        f"<td class=\"num\">{fmt_signed(w['reaction5'], 0)} / {fmt_signed(w['reaction15'], 0)} / {fmt_signed(w['reaction30'], 0)}</td>"
        "</tr>"
        for w in wall_episodes
    )

    chapters_tbody = "".join(
        "<tr>"
        f"<td class=\"num\"><strong>{html.escape(c['t'])}</strong> <span class=\"muted\">(frame {c['i']})</span></td>"
        f"<td><strong>{html.escape(c['label'])}</strong></td>"
        f"<td>{html.escape(c['expl'])}</td>"
        f"<td>{html.escape(c['watch'])}</td>"
        "</tr>"
        for c in chapters
    )

    def file_row(label, path, rows_n, extra=""):
        val = f"{rows_n} rows" if rows_n is not None else "absent"
        if extra:
            val += f" · {extra}"
        return (
            f"<tr><td><strong>{html.escape(label)}</strong><br>"
            f"<code>{html.escape(rel(path))}</code></td>"
            f"<td>{html.escape(val)}</td></tr>"
        )

    chain_span = ""
    if chain:
        chain_span = f"{fmt_time(parse_ts(chain[0]['t']))}–{fmt_time(parse_ts(chain[-1]['t']))}"
    greeks_span = ""
    if greeks:
        greeks_span = f"{fmt_time(parse_ts(greeks[0]['t']))}–{fmt_time(parse_ts(greeks[-1]['t']))}"
    health_tbody = "".join([
        file_row("Tape (hero)", tape_path, n,
                 f"{fmt_time(dts[0])}–{fmt_time(dts[-1])} IST, expiry {expiry}"),
        file_row("Chain 10s", chain_path, len(chain) if chain else None, chain_span),
        file_row("Greeks 10s", greeks_path, len(greeks) if greeks else None, greeks_span),
        file_row(f"Futures ({args.symbol})", futures_path,
                 len(futures_rows) if futures_rows else None,
                 f"{futures_basis_n} rows with a basis value" if futures_rows else ""),
        file_row(f"Confluence tape ({data['confluence_symbol']})", conf_path,
                 len(conf_rows) if conf_rows else None),
        file_row("Recorder gaps log", gaps_path, gaps_n if gaps_path.exists() else None),
        "<tr><td><strong>GEX degraded frames</strong></td>"
        f"<td>{degraded_n} of {n} tape frames flagged <code>gex_degraded</code></td></tr>",
        "<tr><td><strong>Missing tape minutes</strong></td>"
        f"<td>{len(missing_labels)} minutes on the 09:15–15:39 grid: "
        f"{html.escape(', '.join(missing_ranges) if missing_ranges else 'none')}</td></tr>",
        "<tr><td><strong>Walls (mode)</strong></td>"
        f"<td>Call wall {fmt_int(call_mode)} in {_call_n}/{n} frames; "
        f"put wall {fmt_int(put_mode)} in {put_n}/{n} frames</td></tr>",
        "<tr><td><strong>Day extremes</strong></td>"
        f"<td>Spot {fmt_pts(min(spots))}–{fmt_pts(max(spots))}; net GEX "
        f"{fmt_signed(min(gexs))}…{fmt_signed(max(gexs))} Cr/pt "
        f"(positive in {pos_n}/{n}); CE OI peak {fmt_int(tape[i_ce].get('ce_oi'))} at "
        f"{fmt_time(dts[i_ce])}; PE OI peak {fmt_int(tape[i_pe].get('pe_oi'))} at "
        f"{fmt_time(dts[i_pe])}; PCR-OI min {num(tape[i_pcr].get('pcr_oi')):.2f} at "
        f"{fmt_time(dts[i_pcr])}</td></tr>",
    ])

    missing_note = (
        f"Missing tape minutes on the 09:15–15:39 session grid "
        f"({len(missing_labels)} of {len(grid_minutes)}): "
        f"<b>{html.escape(', '.join(missing_ranges) if missing_ranges else 'none')}</b>. "
        f"The gaps log records {gaps_n} recorder gap events for this date. "
        f"Frames before the first tape row (09:15–{fmt_hm(dts[0])}) have no hero tape; "
        f"the replay starts at the first recorded frame."
    )

    source_items = [
        ("Tape", tape_path, n),
        ("Chain 10s", chain_path, len(chain)),
        ("Greeks 10s", greeks_path, len(greeks)),
        ("Futures", futures_path, len(futures_rows)),
        (f"Confluence ({data['confluence_symbol']} tape)", conf_path, len(conf_rows)),
        ("Gaps log", gaps_path, gaps_n),
    ]
    source_list = "".join(
        f"<li><b>{html.escape(label)}:</b> <code>{html.escape(rel(p))}</code> — "
        f"{rows_n} rows" + (" (absent for this date)" if p.exists() is False else "") + "</li>"
        for label, p, rows_n in source_items
    )

    # Auto per-symbol source section (paths/rows/first–last actually used).
    _sym_blocks = []
    for _sym, _ds in symbols_data.items():
        _m = _ds["meta"]
        _p = symbol_paths(_sym, date_str)
        _unavail = []
        if not _m.get("has_chain"):
            _unavail.append("chain/ladder unavailable")
        if not _m.get("has_greeks"):
            _unavail.append("greeks (Panel B components + ladder GEX mode unavailable)")
        if not _m.get("has_futures"):
            _unavail.append("futures basis lane unavailable")
        if not _m.get("atm_iv_available"):
            _unavail.append("ATM IV lane unavailable")
        _cd = compare_dates.get(_sym)
        _sym_blocks.append(
            f"<li><b>{html.escape(_sym)}</b> ({html.escape(_m.get('date', date_str))}): "
            f"tape <code>{html.escape(rel(_p['tape']))}</code> — {_m['frames']} rows "
            f"{html.escape(str(_m.get('first_t', '—')))}–{html.escape(str(_m.get('last_t', '—')))} IST; "
            f"chain <code>{html.escape(rel(_p['chain']))}</code> — {_m.get('chain_frames', 0)} frames; "
            f"greeks <code>{html.escape(rel(_p['greeks']))}</code> — {_m.get('greeks_frames', 0)} frames; "
            f"futures <code>{html.escape(rel(_p['futures']))}</code> — {_m.get('futures_rows', 0)} rows; "
            f"grid {len(_ds['strikes'])} strikes; gaps {_m.get('gaps', 0)}; "
            f"compare prev-day: {html.escape(_cd or 'none')}"
            + (f"; unavailable: {html.escape(', '.join(_unavail))}" if _unavail else "") + "</li>"
        )
    symbol_sources = "".join(_sym_blocks)

    lede = (
        f"One trading day of {args.symbol} options positioning, replayed frame by frame. "
        f"Spot opened the recording at <b>{fmt_pts(spots[0])}</b> and ranged "
        f"<b>{fmt_pts(min(spots))}–{fmt_pts(max(spots))}</b> between the "
        f"<b>{fmt_int(put_mode)}</b> put wall and <b>{fmt_int(call_mode)}</b> call wall; "
        f"net GEX ran <b>{fmt_signed(min(gexs))} to {fmt_signed(max(gexs))} Cr/pt</b> and was "
        f"positive in <b>{pos_n} of {n}</b> frames."
    )

    out_path = Path(args.out) if args.out else ROOT / "reports" / f"{args.symbol.lower()}_{args.date}" / "recorder-replay.html"
    if not out_path.is_absolute():
        out_path = ROOT / out_path
    index_target = ROOT / "reports" / "index.html"
    try:
        index_link = Path(os.path.relpath(index_target, out_path.parent)).as_posix()
    except ValueError:
        index_link = "../index.html"

    first_ch = chapters[0] if chapters else {"t": "—", "label": "—", "expl": "", "watch": ""}
    grid_window = (
        f"{fmt_int(grid[0])}–{fmt_int(grid[-1])}" if grid else "no strikes"
    )

    page = PAGE_TEMPLATE
    replacements = {
        "__TITLE__": html.escape(f"{args.symbol} options recorder replay — {args.date}"),
        "__SYMBOL__": html.escape(args.symbol),
        "__CONF_SYMBOL__": html.escape(data["confluence_symbol"]),
        "__DATE__": html.escape(args.date),
        "__EXPIRY__": html.escape(str(expiry)),
        "__DTE__": html.escape(dte_label),
        "__NFRAMES__": str(n),
        "__NSTRIKES__": str(len(grid)),
        "__MAX_FRAME__": str(n - 1),
        "__MEDIAN_SPOT__": fmt_pts(median_spot),
        "__GRID_WINDOW__": html.escape(grid_window),
        "__GRID_SPACING__": (f"{grid_spacing:.0f}" if float(grid_spacing).is_integer() else f"{grid_spacing:.2f}"),
        "__EPISODE_MIN_OI_M__": f"{args.episode_min_oi / 1e6:.2f}M",
        "__SYMBOL_SOURCES__": symbol_sources,
        "__MAX_GEX_ERR__": f"{max_gex_err:.2f}",
        "__PANEL_A_DOMAIN__": f"{fmt_pts(panel_a_domain[0])}–{fmt_pts(panel_a_domain[1])}",
        "__INDEX_LINK__": html.escape(index_link, quote=True),
        "__LEDE__": lede,
        "__INIT_CHAPTER_TIME__": html.escape(first_ch["t"]),
        "__INIT_CHAPTER_TITLE__": html.escape(first_ch["label"]),
        "__INIT_CHAPTER_EXPL__": html.escape(first_ch["expl"]),
        "__INIT_CHAPTER_WATCH__": html.escape(first_ch["watch"]),
        "__HIGHLIGHTS_TBODY__": highlights_tbody,
        "__CHAPTERS_TBODY__": chapters_tbody,
        "__CHECKPOINTS_TBODY__": checkpoints_tbody,
        "__EPISODES_TBODY__": episodes_tbody,
        "__HEAT_EXTREMES_TBODY__": heat_extremes_tbody,
        "__WALL_TBODY__": wall_tbody,
        "__N_HIGHLIGHTS__": str(len(highlights)),
        "__VERDICT_CARDS__": build_verdict_cards(tape, dts, five),
        "__HOURLY_TBODY__": hourly_tbody,
        "__HEALTH_TBODY__": health_tbody,
        "__MISSING_NOTE__": missing_note,
        "__SOURCE_LIST__": source_list,
        "__DATA_JSON__": data_json,
    }
    for token, value in replacements.items():
        if token not in page:
            print(f"error: template token missing: {token}", file=sys.stderr)
            return 2
        page = page.replace(token, value)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(page, encoding="utf-8")
    size = out_path.stat().st_size
    print(f"rows: tape={n} chain_frames={len(chain)} greeks_frames={len(greeks)} "
          f"futures_rows={len(futures_rows)} gaps={gaps_n}")
    print(f"frames: {n} (one per tape row), grid: {len(grid)} strikes "
          f"({grid[0] if grid else '—'}–{grid[-1] if grid else '—'}), "
          f"ladder cells: {n * len(grid)} x5 [ce_oi,pe_oi,net_gex,ce_vol,pe_vol]")
    print(f"max |recomputed-tape net_gex|: {max_gex_err:.2f} Cr/pt over {gex_checked} frames "
          f"(tolerance 0.15)")
    print(f"panel_a_domain: {panel_a_domain[0]:.2f}–{panel_a_domain[1]:.2f}")
    print(f"chapters: {len(chapters)} ({', '.join(c['t'] for c in chapters)})")
    for h in highlights:
        print(f"highlight: frame={h['frame']} {h['time']} {h['tag']} {h['value']} (panel {h['panel']})")
    print(f"ohlc: candles={n} day_high={candle_hi:.2f} day_low={candle_lo:.2f} synthesized={ohlc_synthesized}")
    for e in episodes:
        print(f"episode: {e['start_t']}->{e['end_t']} frames {e['start']}-{e['end']} {e['type']} "
              f"dCE={e['dce'] / 1e6:+.2f}M dPE={e['dpe'] / 1e6:+.2f}M spotD={e['spot_delta']:+.0f} "
              f"top: {e['top_label']}")
    for w in wall_episodes:
        print(f"wall_episode: {w['start_t']}->{w['end_t']} {w['side'].upper()} extreme frame={w['extreme']} "
              f"{w['extreme_t']} spot={w['extreme_spot']:.2f} dist={w['distance']}pts "
              f"react5/15/30={w['reaction5']:+.0f}/{w['reaction15']:+.0f}/{w['reaction30']:+.0f} verdict={w['verdict']}")
    for _sym, _ds in symbols_data.items():
        _m = _ds["meta"]
        _sp = float(statistics.median([_ds["strikes"][i + 1] - _ds["strikes"][i]
                                        for i in range(len(_ds["strikes"]) - 1)])) if len(_ds["strikes"]) > 1 else 0.0
        _emb = len(json.dumps(_ds, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
        print(f"symbol {_sym}: rows={_m.get('frames')} frames={_m.get('frames')} grid={len(_ds['strikes'])} "
              f"spacing={_sp:.0f} gaps={_m.get('gaps')} max|gex_err|={_m.get('max_gex_err')} "
              f"heatMax={_m.get('heat_max')} heatBandMax={_m.get('heat_band_max')} "
              f"heatSinceMax={_m.get('heat_since_open_max')} embedded_bytes~{_emb}")
    for _sym, _ds in symbols_data.items():
        _hx = _ds["meta"].get("heat_extremes") or {}
        _cols = _ds["meta"].get("heat_column_extremes") or []
        def _hx_str(mode, side):
            _e = (_hx.get(mode) or {}).get(side) or {}
            return f"{_e.get('value', 0):+}@{_e.get('strike', '—')} f{_e.get('frame', '—')}"
        _col_str = ", ".join(f"{c.get('value', 0):+} f{c.get('frame')}" for c in _cols)
        print(f"heat_extremes {_sym}: d5 write {_hx_str('d5', 'write')} cover {_hx_str('d5', 'cover')} | "
              f"since write {_hx_str('since', 'write')} cover {_hx_str('since', 'cover')} | "
              f"column_extremes {_col_str} | pct_d5={_ds['meta'].get('heat_pct', {}).get('d5')} "
              f"pct_since={_ds['meta'].get('heat_pct', {}).get('since')}")
        for _ep in _ds.get("episodes") or []:
            print(f"aftermath {_sym}: {_ep['type']} {_ep['start_t']}->{_ep['end_t']} end={_ep['end']} "
                  f"after5={_ep['after5']:+.0f} after15={_ep['after15']:+.0f} after30={_ep['after30']:+.0f} "
                  f"verdict={_ep['aftermath']}{' clamped' if _ep.get('clamped') else ''}")
            print(f"absorb {_sym}: {_ep['type']} {_ep['end_t']} after15={_ep['after15']:+.0f} "
                  f"ce_after30={_ep['ce_after30']:+d} pe_after30={_ep['pe_after30']:+d} "
                  f"wallPE={_ep['wall_pe_delta']:+d} wallCE={_ep['wall_ce_delta']:+d} "
                  f"gexMinWin={_ep['gex_min_window']:+.1f} label={_ep['absorb_label']} reason={_ep['absorb_reason']}")
    print(f"compare: {compare_dates}")
    if size > 2_500_000:
        print(f"WARNING: total HTML {size} bytes exceeds 2.5MB target (still produced)")
    print(f"output: {rel(out_path)} ({size} bytes, {size / 1e6:.2f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
