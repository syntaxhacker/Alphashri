#!/usr/bin/env python3
"""Real-MNQ exemplar gallery for reversal, cup/curve, gap and harmonic patterns.

Reads the cached MNQ=F bars used by the MNQ W report (read-only) plus the daily
CSV cached by the pattern-research lane, re-runs the real detectors from
``chart_patterns.detectors`` at anchors where the research lanes recorded a
detection, and renders one dark candlestick chart per pattern. Every chart shows
only the detector's actual geometry: trendlines, swing pivots, breakout level,
measured-move target and stop, plus the shaded detection span and the breakout
bar. The footer reports the signed +5/+10/+20-bar move after the breakout close
against a direction-matched all-bars baseline.

No synthetic data is used. Patterns that never fired in the cached data are
skipped and listed in the run log / manifest notes.

Writes only:
  figures/gallery/{rev_,cup_,gap_,harm_,wiw_}*.png
  figures/gallery/manifest_rev_cup_harm.json
"""
from __future__ import annotations

import json
import math
import re
from pathlib import Path
from zoneinfo import ZoneInfo

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from matplotlib.patches import Rectangle

from chart_patterns import features as F
from chart_patterns.detectors import curve_cup, gaps, harmonics, reversal

ROOT = Path(__file__).resolve().parents[4]
DATA = ROOT / "reports" / "MNQ_W_PATTERN" / "data"
W_FIGS = ROOT / "reports" / "MNQ_W_PATTERN" / "figures" / "patterns"
W_EVENTS = ROOT / "reports" / "MNQ_W_PATTERN" / "events.csv"
ART = Path("/workspaces/test-rag/.agent-artifacts/mnq-pattern-research")
DAILY_CSV = ART / "mnq-60m-daily" / "MNQ_daily_yf.csv"
OUT = ROOT / "reports" / "MNQ_PATTERN_RESEARCH" / "figures" / "gallery"
OUT.mkdir(parents=True, exist_ok=True)

IST = ZoneInfo("Asia/Kolkata")

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
YEL, BLUE, TEAL = "#D29922", "#58A6FF", "#39D2C0"
GRID = "#21262D"
STOP_COL = "#F0883E"

plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "savefig.facecolor": BG,
    "text.color": FG, "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": "#30363D", "font.size": 8,
})

FOLLOW = {"5m": 36, "15m": 22, "30m": 16, "60m": 12, "1d": 8}
TF_LABEL = {"5m": "5m", "15m": "15m", "30m": "30m", "60m": "60m", "1d": "1D"}
TF_MIN = {"5m": 5, "15m": 15, "30m": 30, "60m": 60, "1d": 1440}


# ----------------------------------------------------------------- data ----
def load_tf(tf: str) -> pd.DataFrame:
    if tf == "1d":
        df = pd.read_csv(DAILY_CSV)
        df["datetime"] = pd.to_datetime(df["datetime"], utc=True)
        df = df.set_index("datetime")
    else:
        df = pd.read_csv(DATA / f"MNQ_{tf}_UTC.csv", index_col=0, parse_dates=True)
        df.index = pd.to_datetime(df.index, utc=True)
    return F.normalize_ohlcv(df.rename(columns=str.lower))


FRAMES: dict[str, pd.DataFrame] = {tf: load_tf(tf) for tf in ("5m", "15m", "30m", "60m", "1d")}


def pos_of(df: pd.DataFrame, ts) -> int:
    """Last bar index at or before ``ts`` (clamped to the frame)."""
    t = pd.Timestamp(ts)
    idx = df.index
    if t.tzinfo is None:
        if idx.tz is not None:
            t = t.tz_localize("UTC")
    else:
        t = t.tz_convert("UTC")
        if idx.tz is None:
            t = t.tz_localize(None)
    p = int(idx.searchsorted(t, side="right") - 1)
    return max(0, min(p, len(df) - 1))


# --------------------------------------------------------------- events ----
QUAL_RANK = {"textbook": 4, "strong": 3, "fair": 2, "marginal": 1}
STATUS_RANK = {"confirmed": 3, "forming": 2, "marginal": 1}


def _cand(src, tf, pattern, anchor, status, quality, conf, end=None):
    return {
        "src": src, "tf": tf, "pattern": pattern, "anchor": int(anchor),
        "status": str(status or ""), "quality": str(quality or ""),
        "conf": float(conf) if conf is not None and not pd.isna(conf) else 0.0,
        "end": str(end or ""),
    }


def load_candidates() -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}

    def add(c):
        out.setdefault(c["pattern"], []).append(c)

    # reversal-patterns-intraday (wedge / diamond / rounding / 1-2-3)
    p = ART / "reversal-patterns-intraday" / "events.csv"
    if p.exists():
        ev = pd.read_csv(p)
        for _, r in ev.iterrows():
            add(_cand("rev", r.tf, r.pattern_id, r.anchor_pos, r.status, r.quality,
                      r.confidence, r.end_date))
    # reversal-core-intraday (H&S / double / triple)
    p = ART / "reversal-core-intraday" / "events.csv"
    if p.exists():
        ev = pd.read_csv(p)
        for _, r in ev.iterrows():
            tf = r.timeframe
            if tf not in FRAMES:
                continue
            add(_cand("core", tf, r.pattern_id, pos_of(FRAMES[tf], r.detect_time),
                      r.status, r.quality, r.confidence, r.pattern_end_time))
    # cup / gaps / harmonics intraday
    p = ART / "cup-gaps-harmonics-intraday" / "events.csv"
    if p.exists():
        ev = pd.read_csv(p)
        for _, r in ev.iterrows():
            add(_cand("cgh", r.tf, r.pattern, r.signal_idx, r.status, "",
                      r.get("confidence", 0), r.end_time))
    # daily lane (v_bottom / v_top / gartley / daily cup etc.)
    p = ART / "mnq-60m-daily" / "events.csv"
    if p.exists():
        ev = pd.read_csv(p)
        dfd = FRAMES["1d"]
        for _, r in ev.iterrows():
            anchor = min(len(dfd) - 1, pos_of(dfd, r.end_date) + 3)
            add(_cand("daily", "1d", r.pattern_id, anchor, r.status_last,
                      r.quality, r.confidence, r.end_date))

    for lst in out.values():
        lst.sort(key=lambda c: (STATUS_RANK.get(c["status"], 0),
                                QUAL_RANK.get(c["quality"], 0),
                                c["conf"]), reverse=True)
    return out


# ------------------------------------------------------------- baseline ----
_BASE_CACHE: dict[tuple[str, int, int], float] = {}


def baseline(tf: str, sign: int, h: int) -> float | None:
    key = (tf, sign, h)
    if key in _BASE_CACHE:
        return _BASE_CACHE[key]
    c = FRAMES[tf]["close"].to_numpy(float)
    if len(c) <= h:
        return None
    r = (c[h:] / c[:-h] - 1.0) * 100.0
    val = float(np.mean(sign * r)) if sign else float(np.mean(r))
    _BASE_CACHE[key] = val
    return val


# --------------------------------------------------------------- render ----
def _x(df: pd.DataFrame, pos: int) -> int:
    return int(pos)


def _fmt_ts(df: pd.DataFrame, pos: int, tf: str) -> str:
    ts = df.index[pos]
    if tf == "1d":
        return f"{ts.strftime('%Y-%m-%d')} (daily)"
    return f"{ts.tz_convert(IST).strftime('%Y-%m-%d %H:%M')} IST"


def _iter_points(hit):
    for line in hit.trendlines or []:
        for p in line:
            if "t" in p and "price" in p:
                yield p["t"], float(p["price"]), "line"
    for p in hit.pivots or []:
        if "t" in p and "price" in p:
            yield p["t"], float(p["price"]), "pivot"


def render(hit, tf: str, fname: str, sign: int, end_pos: int) -> dict | None:
    df = FRAMES[tf]
    n = len(df)
    end_pos = int(end_pos)
    if end_pos < 0 or end_pos >= n:
        return None

    line_pts, piv_pts = [], []
    for t, price, kind in _iter_points(hit):
        p = pos_of(df, t)
        (line_pts if kind == "line" else piv_pts).append((p, price))

    all_pos = [p for p, _ in line_pts + piv_pts] + [end_pos]
    start_pos = max(0, min(all_pos))
    span = max(1, end_pos - start_pos)
    x0 = max(0, start_pos - max(4, int(span * 0.08)))
    x1 = min(n - 1, end_pos + max(FOLLOW[tf], int(span * 0.15)))
    if x1 - x0 < 24:
        x1 = min(n - 1, x0 + 24)
        x0 = max(0, x1 - 24)
    sub = df.iloc[x0:x1 + 1]
    xs = np.arange(len(sub))
    o = sub["open"].to_numpy(float)
    h = sub["high"].to_numpy(float)
    l = sub["low"].to_numpy(float)
    c = sub["close"].to_numpy(float)
    up = c >= o
    colors = np.where(up, UP, DN)

    col = UP if sign > 0 else (DN if sign < 0 else BLUE)
    fig, ax = plt.subplots(figsize=(11.5, 5.0))
    ax.vlines(xs, l, h, color=colors, lw=0.75, alpha=0.9, zorder=2)
    body_bottom = np.minimum(o, c)
    body_h = np.maximum(np.abs(c - o), np.maximum((h - l) * 0.015, 0.01))
    for x, y, hgt, cc in zip(xs, body_bottom, body_h, colors):
        ax.add_patch(Rectangle((x - 0.32, y), 0.64, hgt, facecolor=cc,
                               edgecolor=cc, lw=0, alpha=0.95, zorder=3))

    # shaded detection span
    ax.axvspan(start_pos - x0, end_pos - x0, color=col, alpha=0.055, zorder=0, linewidth=0)

    # detector trendlines
    for k, line in enumerate(hit.trendlines or []):
        pts = [(pos_of(df, p["t"]) - x0, float(p["price"]))
               for p in line if "t" in p and "price" in p]
        if len(pts) < 2:
            continue
        pts.sort()
        ax.plot([p[0] for p in pts], [p[1] for p in pts], color=TEAL,
                lw=1.7 if len(pts) < 6 else 1.4, alpha=0.95, zorder=6,
                label="detector boundary" if k == 0 else None)

    # swing pivots (+ harmonic point letters)
    if piv_pts:
        ax.scatter([p - x0 for p, _ in piv_pts], [q for _, q in piv_pts],
                   s=26, color=FG, edgecolor=BG, linewidth=0.7, zorder=7,
                   label="swing pivot")
    if hit.family == "harmonic":
        letters = ["X", "A", "B", "C", "D"] if len(hit.pivots or []) == 5 else ["A", "B", "C", "D"]
        for (p, q), kind, lab in zip(piv_pts, [pp.get("kind", "") for pp in hit.pivots], letters):
            above = kind == "high"
            ax.annotate(lab, (p - x0, q), xytext=(0, 9 if above else -9),
                        textcoords="offset points", ha="center",
                        va="bottom" if above else "top", fontsize=7.2,
                        color=FG, fontweight="bold", zorder=9,
                        bbox=dict(boxstyle="round,pad=0.12", fc=BG, ec="none", alpha=0.75))

    # limits first
    yvals = np.concatenate([l, h, np.array([hit.breakout_level, hit.target, hit.stop])])
    lo_v, hi_v = float(np.min(yvals)), float(np.max(yvals))
    ypad = max((hi_v - lo_v) * 0.10, 1.0)
    ax.set_ylim(lo_v - ypad, hi_v + ypad)
    # extra right margin keeps the T/S/BO labels inside the axes
    ax.set_xlim(-0.8, len(sub) - 0.2 + max(6, int(len(sub) * 0.04)))

    bx = end_pos - x0
    # breakout level
    ax.plot([0, len(sub) - 1], [hit.breakout_level] * 2, color=col, lw=1.0,
            ls="--", alpha=0.8, zorder=5, label="breakout level")
    # target / stop
    ax.plot([bx, len(sub) - 1], [hit.target] * 2, color=YEL, lw=0.9, ls=":",
            alpha=0.8, zorder=4, label="target (measured move)")
    ax.plot([bx, len(sub) - 1], [hit.stop] * 2, color=STOP_COL, lw=0.9, ls=":",
            alpha=0.8, zorder=4, label="stop")

    # breakout / entry marker
    marker = "^" if sign > 0 else ("v" if sign < 0 else "o")
    ax.scatter([bx], [c[bx]], marker=marker, s=95, color=col, edgecolor=BG,
               linewidth=1.0, zorder=10, label="breakout close")
    dy = 16 if sign >= 0 else -16
    va = "bottom" if sign >= 0 else "top"
    bo_ann = ax.annotate("BO", (bx, c[bx]), xytext=(8, dy), textcoords="offset points",
                        ha="left", va=va, fontsize=6.8, color=FG, fontweight="bold",
                        zorder=11,
                        bbox=dict(boxstyle="round,pad=0.18", fc="#161B22", ec=col, lw=0.7, alpha=0.95))

    # T/S labels live in the empty right margin (xlim extends past the last
    # bar) and avoid each other / the BO callout by rendered-bbox collision.
    fig.subplots_adjust(left=0.062, right=0.988, top=0.79, bottom=0.17)
    fig.canvas.draw()
    _r = fig.canvas.get_renderer()
    _placed = [tuple(bo_ann.get_window_extent(renderer=_r).extents)]

    def _ov(a, b):
        return (max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
                * max(0.0, min(a[3], b[3]) - max(a[1], b[1])))

    def _place_level(text, level, color):
        xy = (len(sub) - 1, level)
        cands = [(4, 3, "left", "bottom"), (4, -3, "left", "top"),
                 (4, 15, "left", "bottom"), (4, -15, "left", "top"),
                 (4, 27, "left", "bottom"), (4, -27, "left", "top"),
                 (-4, 3, "right", "bottom"), (-4, -3, "right", "top")]
        best = None
        for dx, dyy, ha, vaa in cands:
            ann = ax.annotate(text, xy, xytext=(dx, dyy), textcoords="offset points",
                              ha=ha, va=vaa, fontsize=6.4, color=color, zorder=9,
                              annotation_clip=False)
            bb = tuple(ann.get_window_extent(renderer=_r).extents)
            score = sum(_ov(bb, p) for p in _placed)
            if score <= 0:
                _placed.append(bb)
                return ann
            if best is None or score < best[0]:
                best = (score, ann, bb)
            ann.remove()
        _, ann, bb = best
        _placed.append(bb)
        return ann

    _place_level(f"T {hit.target:,.2f}", hit.target, YEL)
    _place_level(f"S {hit.stop:,.2f}", hit.stop, STOP_COL)

    # ticks
    nt = min(8, len(sub))
    ticks = sorted({int(round(v)) for v in np.linspace(0, len(sub) - 1, nt)})
    labs, prev = [], None
    for ti, t in enumerate(ticks):
        ts = sub.index[t]
        if tf == "1d":
            labs.append(ts.strftime("%Y-%m-%d"))
        else:
            ts = ts.tz_convert(IST)
            d = ts.strftime("%Y-%m-%d")
            labs.append(ts.strftime("%d %H:%M") if (ti == 0 or d != prev) else ts.strftime("%H:%M"))
            prev = d
    ax.set_xticks(ticks)
    ax.set_xticklabels(labs, fontsize=6.8)
    ax.yaxis.set_major_formatter(lambda v, _: f"{v:,.0f}")
    ax.tick_params(axis="y", labelsize=6.8)
    ax.grid(color=GRID, lw=0.45, alpha=0.65, zorder=0)
    for spine in ax.spines.values():
        spine.set_color("#30363D")

    # outcome vs direction-matched baseline
    entry = float(c[bx])
    out, base = {}, {}
    for hz in (5, 10, 20):
        if end_pos + hz < n:
            raw = (float(df["close"].iloc[end_pos + hz]) / entry - 1.0) * 100.0
            out[hz] = sign * raw if sign else raw
            base[hz] = baseline(tf, sign, hz)
        else:
            out[hz] = None
            base[hz] = None

    def _pair(hz):
        if out[hz] is None:
            return f"+{hz} n/a"
        b = base[hz]
        return f"+{hz} {out[hz]:+.2f}%" + (f" (base {b:+.2f}%)" if b is not None else "")

    t_ist = _fmt_ts(df, end_pos, tf)
    title = (f"{df.index[end_pos].tz_convert(IST).strftime('%Y-%m-%d') if tf != '1d' else df.index[end_pos].strftime('%Y-%m-%d')}"
             f" · {TF_LABEL[tf]} · {hit.pattern_name} · {hit.status} · {hit.direction}")
    ax.set_title(title, fontsize=10.6, color=FG, loc="left",
                 fontweight="bold", pad=30)
    ax.legend(
        handles=[
            plt.Line2D([], [], color=TEAL, lw=1.7, label="detector boundary"),
            plt.Line2D([], [], marker="o", color=FG, lw=0, markersize=5, label="swing pivot"),
            plt.Line2D([], [], color=col, lw=1.0, ls="--", label="breakout level"),
            plt.Line2D([], [], color=YEL, lw=1.0, ls=":", label="target"),
            plt.Line2D([], [], color=STOP_COL, lw=1.0, ls=":", label="stop"),
            plt.Line2D([], [], marker=marker, color=col, lw=0, markersize=7, label="breakout close"),
        ],
        loc="lower left", bbox_to_anchor=(0, 1.005), fontsize=6.4, ncol=6,
        framealpha=0.9, handlelength=1.5, columnspacing=1.1,
        borderaxespad=0, facecolor="#161B22", edgecolor="#30363D", labelcolor=FG,
    )
    fig.subplots_adjust(left=0.062, right=0.988, top=0.79, bottom=0.17)
    cap1 = "After breakout close: " + " · ".join(_pair(hz) for hz in (5, 10, 20))
    cap2 = "Detector example on real MNQ=F bars; not evidence of edge."
    fig.text(0.062, 0.055, cap1, fontsize=6.6, color=FG)
    fig.text(0.062, 0.022, cap2, fontsize=6.4, color=DIM)
    fig.savefig(OUT / fname, dpi=110)
    plt.close(fig)

    alt = (f"Dark candlestick chart of MNQ=F {TF_LABEL[tf]} bars around {t_ist} showing a "
           f"detected {hit.pattern_name} ({hit.status}, {hit.direction}); shaded detection span, "
           f"detector trendlines, swing pivots, breakout level, measured-move target and stop, "
           f"and the breakout close marked.")
    return {
        "file": fname,
        "pattern": hit.pattern_id,
        "family": hit.family,
        "timeframe": TF_LABEL[tf],
        "time_ist": t_ist,
        "status": hit.status,
        "direction": hit.direction,
        "title": title,
        "caption": cap1 + " " + cap2,
        "alt": alt,
        "outcome": {
            "entry": round(entry, 2),
            "signed_pct": {f"h{hz}": (round(out[hz], 4) if out[hz] is not None else None) for hz in (5, 10, 20)},
            "baseline_signed_pct": {f"h{hz}": (round(base[hz], 4) if base[hz] is not None else None) for hz in (5, 10, 20)},
            "sign": sign,
        },
    }


# ---------------------------------------------------------------- main -----
SPECS = [
    # reversal
    ("head_shoulders", reversal.detect_head_shoulders, "rev"),
    ("inverse_head_shoulders", reversal.detect_inverse_head_shoulders, "rev"),
    ("double_bottom", reversal.detect_double_bottom, "rev"),
    ("triple_bottom", reversal.detect_triple_bottom, "rev"),
    ("triple_top", reversal.detect_triple_top, "rev"),
    ("falling_wedge", reversal.detect_falling_wedge, "rev"),
    ("rising_wedge", reversal.detect_rising_wedge, "rev"),
    ("diamond_bottom", reversal.detect_diamond_bottom, "rev"),
    ("diamond_top", reversal.detect_diamond_top, "rev"),
    ("rounding_bottom", reversal.detect_rounding_bottom, "rev"),
    ("v_bottom", reversal.detect_v_bottom, "rev"),
    ("v_top", reversal.detect_v_top, "rev"),
    ("one_two_three_reversal", reversal.detect_one_two_three_reversal, "rev"),
    # cup / curve
    ("curve_bearish", curve_cup.detect_curve_bearish, "cup"),
    ("cup_handle", curve_cup.detect_cup_handle, "cup"),
    ("inverse_cup_handle", curve_cup.detect_inverse_cup_handle, "cup"),
    # gaps
    ("breakaway_gap", gaps.detect_breakaway_gap, "gap"),
    # harmonics
    ("abcd", harmonics.detect_abcd, "harm"),
    ("gartley", harmonics.detect_gartley, "harm"),
    ("bat", harmonics.detect_bat, "harm"),
    ("butterfly", harmonics.detect_butterfly, "harm"),
]

SKIP_NOTES = {
    "double_top": "no registered detector (only a probe in the core lane); not charted",
    "island_reversal": "zero detections at every TF in the cached MNQ data",
    "exhaustion_gap": "zero detections at every TF in the cached MNQ data",
    "crab": "zero detections at every TF in the cached MNQ data",
}


def main():
    cands = load_candidates()
    manifest, made, skipped = [], [], dict(SKIP_NOTES)

    for pattern, detect, prefix in SPECS:
        rows = cands.get(pattern, [])
        if pattern == "head_shoulders":
            rows = cands.get("head_shoulders", [])
        if pattern == "inverse_head_shoulders":
            rows = cands.get("inverse_head_shoulders", [])
        if not rows:
            skipped[pattern] = "no recorded detection in the cached lanes"
            continue
        chosen = None
        best_key = None
        for r in rows[:80]:
            tf = r["tf"]
            if tf not in FRAMES:
                continue
            df = FRAMES[tf]
            sub = df.iloc[: r["anchor"] + 1]
            try:
                hits = detect(sub, {"timeframe": tf}) or []
            except Exception:
                continue
            if not hits:
                continue
            hit = max(hits, key=lambda h: h.confidence)
            # bars_ago is relative to the slice end (the anchor), not the frame
            end_pos = r["anchor"] - int(hit.bars_ago)
            pts = [pos_of(df, t) for t, _, _ in _iter_points(hit)]
            span = end_pos - min(pts + [end_pos])
            if end_pos < 0 or span < 5:
                continue
            key = (STATUS_RANK.get(hit.status, 0), QUAL_RANK.get(hit.quality, 0),
                   hit.confidence)
            if best_key is None or key > best_key:
                best_key = key
                chosen = (r, tf, hit, end_pos)
            if hit.status == "confirmed" and hit.quality == "textbook":
                break
        if chosen is None:
            skipped[pattern] = "detector did not reproduce a hit at the recorded anchors"
            continue
        r, tf, hit, end_pos = chosen
        sign = 1 if hit.direction == "bullish" else (-1 if hit.direction == "bearish" else 0)
        day = (hit.end_date.split()[0] if hit.end_date else "x")
        fname = f"{prefix}_{pattern}_{tf}_{day}.png"
        meta = render(hit, tf, fname, sign, end_pos)
        if meta is None:
            skipped[pattern] = "hit had no usable window"
            continue
        manifest.append(meta)
        made.append(pattern)
        print(f"[{prefix}] {pattern:26s} {tf:3s} {hit.status:10s} {hit.direction:8s} conf={hit.confidence:5.1f} -> {fname}")

    # W / Inverse W: curated real exemplars copied from the W report gallery.
    w_ev = pd.read_csv(W_EVENTS)
    picks = [("W", "2026-12-04", "15m"), ("Inverse W", "2026-12-04", "15m")]
    for variant, day, tf in picks:
        row = w_ev[(w_ev.selected_primary == True) & (w_ev.day == day) & (w_ev.tf == tf)  # noqa: E712
                   & (w_ev.variant == variant)]
        if row.empty:
            skipped[f"wiw_{variant}"] = "no selected exemplar in W events"
            continue
        r = row.iloc[0]
        # The report HTML embeds only the selected primary figure per
        # day x tf x variant; match that exact filename when possible.
        html_txt = (ROOT / "reports" / "MNQ_W_PATTERN" / "MNQ_W_PATTERN_report.html").read_text()
        pat = re.compile(rf"MNQ_{re.escape(day)}_\d+_{re.escape(tf)}_{re.escape(variant.replace(' ', '_'))}\.png")
        found = sorted(set(pat.findall(html_txt)))
        if found:
            src = W_FIGS / found[0]
        else:
            matches = sorted(W_FIGS.glob(f"MNQ_{day}_*_{tf}_{variant.replace(' ', '_')}.png"))
            if not matches:
                skipped[f"wiw_{variant}"] = "W report PNG not found"
                continue
            src = matches[-1]
        if not src.exists():
            skipped[f"wiw_{variant}"] = f"W report PNG missing: {src.name}"
            continue
        fname = f"wiw_{variant.replace(' ', '')}_{tf}_{day}.png"
        (OUT / fname).write_bytes(src.read_bytes())
        title = f"{day} · {TF_LABEL[tf]} · {variant} · confirmed · {'bullish' if variant == 'W' else 'bearish'}"
        caption = ("Curated from the MNQ W report gallery (same cached bars); "
                   "full L-B1-P-B2-R structure drawn by the W scanner. "
                   "Detector example; not evidence of edge.")
        manifest.append({
            "file": fname, "pattern": "w_pattern" if variant == "W" else "inverse_w",
            "family": "reversal", "timeframe": TF_LABEL[tf],
            "time_ist": str(r.conf_time), "status": "confirmed",
            "direction": "bullish" if variant == "W" else "bearish",
            "title": title, "caption": caption,
            "alt": f"Dark candlestick chart of MNQ=F {TF_LABEL[tf]} bars showing the five-point {variant} structure with neckline and target.",
            "outcome": {"source": "MNQ_W_PATTERN/events.csv", "after5_pct": float(r.after5_pct)},
        })
        made.append(f"wiw_{variant}")
        print(f"[wiw ] {variant:26s} {tf:3s} copied {src.name} -> {fname}")

    made_files = {e["file"] for e in manifest}
    superseded = sorted(
        p.name for p in OUT.glob("*.png")
        if p.name not in made_files and p.name.split("_")[0] in {"rev", "cup", "gap", "harm", "wiw"}
    )
    (OUT / "manifest_rev_cup_harm.json").write_text(json.dumps({
        "generated_from": "cached MNQ=F bars (MNQ_W_PATTERN/data) + chart_patterns detectors",
        "figures": manifest,
        "covered": made,
        "skipped": skipped,
        "superseded_files": superseded,
        "superseded_note": ("Earlier renders from the same run with different exemplar anchors; "
                            "kept per the never-delete-report-artifacts rule, NOT part of the gallery set."),
    }, indent=2))

    print("\nCOVERED:", ", ".join(made))
    print("SKIPPED:")
    for k, v in skipped.items():
        print(f"  {k}: {v}")
    print(f"\nmanifest: {OUT / 'manifest_rev_cup_harm.json'}")


if __name__ == "__main__":
    main()
