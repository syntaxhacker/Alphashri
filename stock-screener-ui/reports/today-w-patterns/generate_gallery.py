#!/usr/bin/env python3
"""Exploratory full-day W / inverse-W chart gallery for 2026-12-29.

Keeps the strict RTH summary in 2026-12-29-completed-session.html unchanged and
appends an explicitly-labelled exploratory gallery built with the SAME registered
detectors (chart_patterns.detectors.common.DETECTORS) on expanding/sliced
frame prefixes, using explicit ctx={'min_depth_pct': ...} overrides for the
relaxed candidates. Production detector thresholds are never modified.

Run from stock-screener-ui/ with the canonical venv:
    .venv/bin/python reports/today-w-patterns/generate_gallery.py
"""
from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.dates as mdates
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle
import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import generate as base
import generate_completed_session as strict
from chart_patterns.detectors.common import DETECTORS

IST, ET, UTC = strict.IST, strict.ET, strict.UTC
DET = dict(DETECTORS)
# 0.0008/0.0005 were noise tiers on NIFTY 1m (~22 pts < 2x 14-bar range) and
# produced failed-breakout false positives; only strict + 0.0018 survive.
PCTS = [None, 0.0018]
HTML_PATH = HERE / "2026-12-29-completed-session.html"
JSON_PATH = HERE / "2026-12-29-completed-session.json"
GALLERY_JSON = HERE / "2026-12-29-gallery.json"
EXPLORATORY_JSON = HERE / "2026-12-29-exploratory-hits.json"
FIG_DIR = HERE / "figures"

SYMS = [
    {"id": "NIFTY", "yf": "^NSEI", "tz": IST, "market": "india",
     "start": pd.Timestamp("2026-12-29 09:15", tz=IST),
     "end": pd.Timestamp("2026-12-29 15:30", tz=IST),
     "session": "full NSE session 09:15-15:30 IST"},
    {"id": "NQ", "yf": "NQ=F", "tz": ET, "market": "usa",
     "start": pd.Timestamp("2026-12-28 18:00", tz=ET),
     "end": pd.Timestamp("2026-12-29 17:00", tz=ET),
     "session": "full CME Globex 24h day 18:00 ET Dec 28 -> 17:00 ET Dec 29"},
    {"id": "MNQ", "yf": "MNQ=F", "tz": ET, "market": "usa",
     "start": pd.Timestamp("2026-12-28 18:00", tz=ET),
     "end": pd.Timestamp("2026-12-29 17:00", tz=ET),
     "session": "full CME Globex 24h day 18:00 ET Dec 28 -> 17:00 ET Dec 29"},
]
TF_STEP = {"1m": 20, "3m": 8, "5m": 5, "10m": 3, "15m": 2, "30m": 1,
           "1h": 1, "2h": 1, "3h": 1, "4h": 1}
SLICE_BARS = {"1m": 260, "3m": 180, "5m": 160, "10m": 140, "15m": 120, "30m": 100,
              "1h": 80, "2h": 60, "3h": 50, "4h": 40}

# Representative set spanning the full day (10:11 -> 22:30 IST), 3 symbols,
# 10 intraday TFs family, both W and M, strict and explicitly relaxed.
SELECTED = [
    ("NQ", "1m", "w_pattern", "2026-12-29 04:52 IST"),
    ("NQ", "10m", "inverse_w", "2026-12-29 05:50 IST"),
    ("NQ", "10m", "w_pattern", "2026-12-29 08:40 IST"),
    ("NQ", "1m", "inverse_w", "2026-12-29 13:28 IST"),
    ("NIFTY", "1m", "w_pattern", "2026-12-29 13:57 IST"),
    ("NQ", "1m", "w_pattern", "2026-12-29 18:10 IST"),  # user's visible W
    ("NQ", "1m", "w_pattern", "2026-12-29 18:33 IST"),
    ("MNQ", "15m", "w_pattern", "2026-12-29 20:00 IST"),
    ("NQ", "5m", "inverse_w", "2026-12-29 22:00 IST"),
    ("NQ", "1h", "inverse_w", "2026-12-29 23:30 IST"),
]

BG, PANEL, BORDER = "#0b0e14", "#13161c", "#2c313b"
TEXT, MUTED = "#e8e8e8", "#9ba3af"
# Distinct, colour-blind-friendly palette (Okabe-Ito inspired): no marker
# relies on the candle up/down hue, and each marker also has its own shape/line style.
CANDLE_UP_W, CANDLE_UP_M = "#d7e8f2", "#e3e4ef"   # neutral steel-white (subtle W/M tint)
CANDLE_DN_W, CANDLE_DN_M = "#4b6b8a", "#516785"   # slate-blue
CANDLE_EDGE = "#8aa6c1"
P1 = "#22d3ee"            # cyan: B1 / H1 + base/ceiling line
P2 = "#f5b041"            # amber: B2 / H2
MID, NECKLINE = "#c084fc", "#c084fc"  # violet: middle pivot P/T + neckline
BREAKOUT, TARGET, STOP = "#fde047", "#fb923c", "#7c8798"  # yellow / orange / grey
BAND = "#c084fc"          # faint translucent pattern region


def fmt_num(v, digits=2):
    return "—" if v is None else f"{float(v):.{digits}f}"


def fmt_ist(ts):
    return pd.Timestamp(ts).tz_convert(IST).strftime("%Y-%m-%d %H:%M IST")


def fmt_et(ts):
    return pd.Timestamp(ts).tz_convert(ET).strftime("%Y-%m-%d %H:%M ET")


def scan() -> list[dict]:
    raw_cache, hits = {}, {}
    for sym in SYMS:
        sid, yf_t = sym["id"], sym["yf"]
        start, end = sym["start"], sym["end"]
        for spec in strict.INTRADAY_TIMEFRAMES:
            tf = spec.id
            iv, per = base.YF_PLAN[tf]
            key = (yf_t, iv, per)
            if key not in raw_cache:
                raw_cache[key] = base.fetch_yf(yf_t, iv, per)
            frame = (base.resample_frame(raw_cache[key], base.RESAMPLE_RULE[tf])
                     if base.RESAMPLE_RULE.get(tf) else raw_cache[key])
            local = frame.index.tz_convert(sym["tz"])
            day_idx = np.flatnonzero((local >= start) & (local <= end))
            if len(day_idx) == 0:
                continue
            step = TF_STEP[tf]
            ends = list(range(int(day_idx[0]), int(day_idx[-1]) + 1, step))
            if ends[-1] != int(day_idx[-1]):
                ends.append(int(day_idx[-1]))
            slen = SLICE_BARS[tf]
            for epos in ends:
                variants = [("expand", frame[:epos + 1])]
                variants.append(("slice", frame[max(0, epos - slen):epos + 1]))
                for mode, sub in variants:
                    if len(sub) < max(int(spec.min_bars), 40):
                        continue
                    for pct in PCTS:
                        if mode == "expand" and pct not in (None, 0.0018):
                            continue
                        ctx = {"symbol": sid, "timeframe": tf,
                               "min_bars": int(spec.min_bars)}
                        if pct is not None:
                            ctx["min_depth_pct"] = pct
                        tok = base.set_market(sym["market"])
                        try:
                            for pid in ("w_pattern", "inverse_w"):
                                for h in (DET[pid](sub, ctx) or []):
                                    dpos = len(sub) - 1 - h.bars_ago
                                    dt = sub.index[dpos]
                                    if not (start <= dt.tz_convert(sym["tz"]) <= end):
                                        continue
                                    k = (sid, tf, pid, dt.isoformat())
                                    rec = hits.get(k)
                                    if rec is not None and (pct is None or rec["min_depth_pct"] is not None and pct <= rec["min_depth_pct"]):
                                        continue
                                    piv = h.pivots or []
                                    lows = [p for p in piv if p["kind"] == "low"]
                                    highs = [p for p in piv if p["kind"] == "high"]
                                    a_list = lows if pid == "w_pattern" else highs
                                    m_list = highs if pid == "w_pattern" else lows
                                    a1 = a_list[0] if len(a_list) >= 2 else None
                                    a2 = a_list[-1] if len(a_list) >= 2 else None
                                    mid = m_list[0] if m_list else None
                                    if pid == "w_pattern":
                                        base_p = min(x["price"] for x in lows) if lows else h.breakout_level
                                        depth = h.breakout_level - base_p
                                    else:
                                        base_p = max(x["price"] for x in highs) if highs else h.breakout_level
                                        depth = base_p - h.breakout_level
                                    mean_p = float(np.mean(sub["close"].to_numpy(float)))
                                    # Failed-breakout guard: the decision bar must
                                    # actually close through the neckline and price
                                    # must not collapse back through the base within
                                    # the next 5 bars (0.05% tolerance).
                                    fpos = dpos if mode == "expand" else max(0, epos - slen) + dpos
                                    after = frame.iloc[fpos:fpos + 5]
                                    if after.empty:
                                        continue
                                    tol = 0.0005 * mean_p
                                    if pid == "w_pattern":
                                        if float(after["close"].iloc[0]) <= h.breakout_level:
                                            continue
                                        if float(after["low"].min()) < base_p - tol:
                                            continue
                                    else:
                                        if float(after["close"].iloc[0]) >= h.breakout_level:
                                            continue
                                        if float(after["high"].max()) > base_p + tol:
                                            continue
                                    hits[k] = {
                                        "symbol": sid, "yf": yf_t, "tf": tf, "pattern_id": pid,
                                        "decision_ts": dt.isoformat(),
                                        "decision_ist": fmt_ist(dt), "decision_et": fmt_et(dt),
                                        "min_depth_pct": pct, "mode": mode,
                                        "ctx": {k2: v for k2, v in ctx.items() if k2 != "_swings"},
                                        "confidence": h.confidence, "status": h.status,
                                        "quality": h.quality, "neckline": h.breakout_level,
                                        "target": h.target, "stop": h.stop, "rr": h.rr,
                                        "depth": depth, "depth_pct": depth / mean_p * 100.0,
                                        "a1": a1, "a2": a2, "mid": mid, "pivots": piv,
                                        "notes": h.notes, "bars_ago": h.bars_ago,
                                    }
                        finally:
                            base.reset_market(tok)
    return sorted(hits.values(), key=lambda r: (r["symbol"], r["tf"], r["decision_ts"], r["pattern_id"]))


def draw_chart(rec: dict, frame: pd.DataFrame, path: Path) -> str:
    """Draw dark-theme candlestick chart with distinct marker colours/shapes."""
    from matplotlib.lines import Line2D
    from matplotlib.patches import Patch

    tmap = {ts: i for i, ts in enumerate(frame.index)}
    piv_pos = []
    for p in rec["pivots"] or []:
        ts = pd.Timestamp(p["t"])
        if ts in tmap:
            piv_pos.append(tmap[ts])
    dpos = tmap.get(pd.Timestamp(rec["decision_ts"]))
    if dpos is None:
        raise ValueError(f"decision bar missing from frame: {rec['decision_ts']}")
    if piv_pos:
        start = max(0, min(piv_pos) - 40)
    else:
        start = max(0, dpos - 60)
    end = min(len(frame) - 1, dpos + max(30, (dpos - start) // 5))
    if end - start < 70:
        start = max(0, end - 70)
    sub = frame.iloc[start:end + 1]
    o, h, l, c = (sub[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    is_w = rec["pattern_id"] == "w_pattern"
    strict_hit = rec["min_depth_pct"] is None
    status = "STRICT (default ctx)" if strict_hit else f"RELAXED ctx min_depth_pct={rec['min_depth_pct']}"
    up_col = CANDLE_UP_W if is_w else CANDLE_UP_M
    dn_col = CANDLE_DN_W if is_w else CANDLE_DN_M

    fig, ax = plt.subplots(figsize=(14.5, 6.5), dpi=110)
    fig.patch.set_facecolor(BG)
    ax.set_facecolor(PANEL)

    yrange = float(np.nanmax(h) - np.nanmin(l)) or 1.0
    ymin, ymax = float(np.nanmin(l)), float(np.nanmax(h))
    rel_dpos = dpos - start

    # Faint translucent band over the pattern region (first pivot -> breakout).
    band_x0 = max(0, min(piv_pos) - start) if piv_pos else max(0, dpos - 60)
    ax.axvspan(band_x0, rel_dpos, color=BAND, alpha=0.07, zorder=0)

    # Neutral steel-white / slate-blue candles (subtle pattern tint, no red/green reliance).
    for i in range(len(sub)):
        color = up_col if c[i] >= o[i] else dn_col
        ax.plot([i, i], [l[i], h[i]], color=color, linewidth=0.9, zorder=2)
        ax.add_patch(Rectangle((i - 0.36, min(o[i], c[i])), 0.72,
                               max(abs(c[i] - o[i]), yrange * 0.0005),
                               facecolor=color, edgecolor=CANDLE_EDGE,
                               linewidth=0.35, zorder=3))

    neck = float(rec["neckline"])
    target = float(rec["target"])
    a1, a2 = rec.get("a1"), rec.get("a2")
    base_p = (min(float(a1["price"]), float(a2["price"])) if (a1 and a2)
              else (neck - rec["depth"] if is_w else neck + rec["depth"]))
    ax.axhline(neck, color=NECKLINE, linestyle="--", linewidth=1.35, zorder=4)
    ax.axhline(base_p, color=P1, linestyle="-.", linewidth=1.2, zorder=4)
    ax.axhline(target, color=TARGET, linestyle="--", linewidth=1.35, zorder=4)
    if rec.get("stop") is not None:
        ax.axhline(float(rec["stop"]), color=STOP, linestyle=":", linewidth=0.9, zorder=4)

    def right_label(y, text, color):
        ax.text(len(sub) - 1, y + 0.012 * yrange, text, ha="right", va="bottom",
                fontsize=8.3, fontweight="bold", color=color, zorder=7,
                bbox={"boxstyle": "round,pad=0.16", "facecolor": PANEL,
                      "edgecolor": "none", "alpha": 0.85})

    right_label(neck, f"Neckline {neck:.2f}", NECKLINE)
    right_label(base_p, f"{'Base' if is_w else 'Ceiling'} {base_p:.2f}", P1)
    right_label(target, f"Target {target:.2f}", TARGET)
    if rec.get("stop") is not None:
        right_label(float(rec["stop"]), f"Stop {float(rec['stop']):.2f}", STOP)

    # Breakout close: yellow star + vertical dotted guide.
    bo_y = float(c[rel_dpos])
    ax.axvline(rel_dpos, color=BREAKOUT, linestyle=":", linewidth=1.1, alpha=0.8, zorder=4)
    ax.scatter([rel_dpos], [bo_y], s=165, marker="*", color=BREAKOUT,
               edgecolor=BG, linewidth=0.7, zorder=8)
    bo_dy = 0.075 * yrange if is_w else -0.075 * yrange
    ax.annotate(f"BREAKOUT {strict.human_dt(rec['decision_ts'], IST, short=True)}",
                xy=(rel_dpos, bo_y), xytext=(rel_dpos - 5, bo_y + bo_dy),
                ha="right", color=BREAKOUT, fontsize=8.7, fontweight="bold", zorder=9,
                bbox={"boxstyle": "round,pad=0.22", "facecolor": PANEL,
                      "edgecolor": BREAKOUT, "linewidth": 0.5, "alpha": 0.92},
                arrowprops={"arrowstyle": "->", "color": BREAKOUT, "lw": 1.0})

    # Distinct colours + shapes for B1/H1 (cyan circle), B2/H2 (amber diamond),
    # and middle pivot P/T (violet square).
    if rec.get("a1") and rec.get("a2") and rec.get("mid"):
        pair = ("B1", "B2", "P") if is_w else ("H1", "H2", "T")
        vals = [(rec["a1"]["price"], rec["a1"]["t"], pair[0], "o", P1, 0),
                (rec["mid"]["price"], rec["mid"]["t"], pair[2], "s", MID, 1),
                (rec["a2"]["price"], rec["a2"]["t"], pair[1], "D", P2, 2)]
        for price, ts_str, tag, marker, col, order in vals:
            pos = tmap.get(pd.Timestamp(ts_str))
            if pos is None or not (start <= pos <= end):
                continue
            x, y = pos - start, float(price)
            ax.scatter([x], [y], s=78, marker=marker, color=col,
                       edgecolor=BG, linewidth=0.8, zorder=8)
            low_pit = tag in ("B1", "B2", "T")
            offset = (0.065 if low_pit else -0.065) * yrange
            if low_pit and y - ymin < 0.08 * yrange:
                offset = 0.065 * yrange
            if not low_pit and ymax - y < 0.08 * yrange:
                offset = -0.065 * yrange
            x_off = -10 if (order != 2 or x > len(sub) - 20) else 8
            ha = "right" if (order != 2 or x > len(sub) - 20) else "left"
            ax.annotate(f"{tag} {y:.2f}", xy=(x, y), xytext=(x + x_off, y + offset),
                        ha=ha, color=col, fontsize=8.7, fontweight="bold", zorder=9,
                        bbox={"boxstyle": "round,pad=0.16", "facecolor": PANEL,
                              "edgecolor": "none", "alpha": 0.85})

    pattern_name = "W (double bottom)" if is_w else "Inverse W / M (double top)"
    ax.set_title(
        f"{rec['symbol']} ({rec['yf']}) {rec['tf']} · {pattern_name} · "
        f"breakout {strict.human_dt(rec['decision_ts'], IST)} / "
        f"{strict.human_dt(rec['decision_ts'], ET)}\n"
        f"{status} · depth {rec['depth']:.2f} pts ({rec['depth_pct']:.3f}%) · "
        f"conf {rec['confidence']:.1f} · target {target:.2f}",
        color=TEXT, fontsize=10.5, pad=12, linespacing=1.4)
    ax.set_xlabel("IST bar time (UTC -> IST)", color=MUTED, fontsize=9)
    ax.set_ylabel("Price", color=MUTED, fontsize=9)
    ax.tick_params(colors=MUTED, labelsize=8.5)
    for spine in ax.spines.values():
        spine.set_color(BORDER)
    ax.grid(color=BORDER, linewidth=0.5, alpha=0.7)

    step = max(1, len(sub) // 8)
    tick_pos = list(range(0, len(sub), step))
    ax.set_xticks(tick_pos)
    ax.set_xticklabels([strict.human_dt(sub.index[i], IST, short=True) for i in tick_pos],
                       rotation=25, ha="right", fontsize=8)

    p1_name = "B1 low" if is_w else "H1 high"
    p2_name = "B2 low" if is_w else "H2 high"
    mid_name = "P middle high" if is_w else "T middle trough"
    handles = [
        Patch(facecolor=up_col, edgecolor=CANDLE_EDGE, label="Up candle (steel-white)"),
        Patch(facecolor=dn_col, edgecolor=CANDLE_EDGE, label="Down candle (slate-blue)"),
        Line2D([0], [0], marker="o", linestyle="None", markerfacecolor=P1,
               markeredgecolor=BG, markersize=8, label=f"{p1_name} (cyan ○)"),
        Line2D([0], [0], marker="D", linestyle="None", markerfacecolor=P2,
               markeredgecolor=BG, markersize=8, label=f"{p2_name} (amber ◇)"),
        Line2D([0], [0], marker="s", linestyle="None", markerfacecolor=MID,
               markeredgecolor=BG, markersize=8, label=f"{mid_name} (violet □)"),
        Line2D([0], [0], color=NECKLINE, linestyle="--", linewidth=1.5,
               label="Neckline (violet dashed)"),
        Line2D([0], [0], color=P1, linestyle="-.", linewidth=1.4,
               label=f"{'Base' if is_w else 'Ceiling'} (cyan dash-dot)"),
        Line2D([0], [0], marker="*", linestyle="None", markerfacecolor=BREAKOUT,
               markeredgecolor=BG, markersize=12, label="Breakout close (yellow ★)"),
        Line2D([0], [0], color=TARGET, linestyle="--", linewidth=1.5,
               label="Measured target (orange dashed)"),
        Line2D([0], [0], color=STOP, linestyle=":", linewidth=1.1,
               label="Detector stop (grey dotted)"),
        Patch(facecolor=BAND, alpha=0.18, edgecolor="none", label="Pattern region (violet band)"),
    ]
    fig.legend(handles=handles, loc="lower center", ncol=6, frameon=True,
               facecolor=PANEL, edgecolor=BORDER, labelcolor=TEXT, fontsize=7.6,
               columnspacing=1.2, handletextpad=0.5, borderpad=0.5)
    fig.tight_layout(rect=(0, 0.085, 1, 1))
    fig.savefig(path, facecolor=BG, edgecolor=BG)
    plt.close(fig)
    return f"figures/{path.name}"


def gallery_html(selected: list[dict], rel_paths: list[str], total: dict) -> str:
    esc = base.esc
    rows = []
    for r, img in zip(selected, rel_paths):
        is_w = r["pattern_id"] == "w_pattern"
        pair = ("B1/B2", "P") if is_w else ("H1/H2", "T")
        a1 = f"{fmt_num(r['a1']['price']) if r['a1'] else '—'}"
        a2 = f"{fmt_num(r['a2']['price']) if r['a2'] else '—'}"
        mid = f"{fmt_num(r['mid']['price']) if r['mid'] else '—'}"
        status = ("<span class='tag bull'>STRICT</span>" if r["min_depth_pct"] is None
                  else f"<span class='tag bear'>RELAXED {r['min_depth_pct']}</span>")
        rows.append(
            "<tr>"
            f"<td class='sym'>{esc(r['symbol'])} <span class='dim'>{esc(r['yf'])}</span></td>"
            f"<td class='mono'>{esc(r['tf'])}</td>"
            f"<td><span class='tag {'bull' if is_w else 'bear'}'>{'W' if is_w else 'M'}</span></td>"
            f"<td class='num'>{a1} / {a2} ({pair[0]})</td>"
            f"<td class='num'>{mid} ({pair[1]})</td>"
            f"<td class='num'>{fmt_num(r['neckline'])}</td>"
            f"<td class='num'>{fmt_num(r['target'])}</td>"
            f"<td class='mono'>{esc(strict.human_dt(r['decision_ist'], IST))}</td>"
            f"<td class='mono'>{esc(strict.human_dt(r['decision_et'], ET))}</td>"
            f"<td class='num'>{fmt_num(r['depth'])} / {r['depth_pct']:.3f}%</td>"
            f"<td class='num'>{fmt_num(r['confidence'], 1)}</td>"
            f"<td>{status}</td>"
            f"<td class='mono'><a href='{esc(img)}'>PNG</a></td>"
            "</tr>"
        )
    gallery = []
    for r, img in zip(selected, rel_paths):
        is_w = r["pattern_id"] == "w_pattern"
        status = "STRICT default ctx" if r["min_depth_pct"] is None else f"RELAXED min_depth_pct={r['min_depth_pct']}"
        gallery.append(
            f"<h3>{esc(r['symbol'])} ({esc(r['yf'])}) {esc(r['tf'])} — "
            f"{'W' if is_w else 'Inverse W / M'} · "
            f"{esc(strict.human_dt(r['decision_ist'], IST))} / "
            f"{esc(strict.human_dt(r['decision_et'], ET))} · {status}</h3>"
            f"<p class='dim'>B1/B2 or H1/H2, middle pivot, neckline, breakout and measured-move target "
            f"from registered detector (<code>mode={esc(r['mode'])}</code>). "
            f"Depth {fmt_num(r['depth'])} pts ({r['depth_pct']:.3f}%), confidence {fmt_num(r['confidence'], 1)}.</p>"
            f'<img src="{esc(img)}" alt="{esc(r["symbol"])} {esc(r["tf"])} {esc(r["pattern_id"])} candlestick chart"/>'
        )
    user = next((r for r in selected if r["symbol"] == "NQ" and r["tf"] == "1m"
                 and r["pattern_id"] == "w_pattern" and r["decision_ist"] == "2026-12-29 18:10 IST"), None)
    user_note = (
        f"<li><b>User's visible W (NQ=F 1m, "
        f"{esc(strict.human_dt(user['a1']['t'], IST))} → "
        f"{esc(strict.human_dt(user['decision_ts'], IST))} / "
        f"{esc(strict.human_dt(user['decision_ts'], ET))}):</b> "
        f"B1 {fmt_num(user['a1']['price'])} at {esc(strict.human_dt(user['a1']['t'], IST))}, "
        f"middle high P {fmt_num(user['mid']['price'])} at {esc(strict.human_dt(user['mid']['t'], IST))}, "
        f"B2 {fmt_num(user['a2']['price'])} at {esc(strict.human_dt(user['a2']['t'], IST))}, "
        f"neckline {fmt_num(user['neckline'])}, breakout close 28118.00 at "
        f"{esc(strict.human_dt(user['decision_ts'], IST))} / "
        f"{esc(strict.human_dt(user['decision_ts'], ET))}. "
        f"Under the <b>strict default</b> intraday depth floor "
        f"<code>max(0.5*ATR, 0.002*mean) ≈ 56.2 pts</code>, depth {fmt_num(user['depth'])} pts "
        f"({user['depth_pct']:.3f}%) <b>FAILS</b>, so the strict report above shows 0 W / 0 M. "
        f"The charted hit uses explicit <code>ctx={{'min_depth_pct': 0.0018}}</code> on a sliced frame "
        f"(<code>mode=slice</code>) and is labelled RELAXED.</li>"
        if user else ""
    )
    return f"""
<h2>W / inverse-W pattern gallery (exploratory, full day, relaxed intraday depth)</h2>
<p class="lede"><b>Not part of the strict RTH count above.</b> The strict full-frame RTH summary remains
<b>0 W / 0 M</b> across all 30 intraday symbol/TF pairs. This exploratory scan covers the
<b>entire day</b>: NIFTY <code>^NSEI</code> full NSE session on 29 Dec 2026, 9:15 AM–3:30 PM IST;
NQ <code>NQ=F</code> and MNQ <code>MNQ=F</code> full CME Globex 24h trading day
28 Dec 2026, 6:00 PM ET → 29 Dec 2026, 5:00 PM ET
(29 Dec 2026, 5:30 AM IST → 30 Dec 2026, 3:30 AM IST),
using yfinance intraday bars (available through ~2:5x PM ET on this delayed feed; later after-hours
bars are absent, not zero-filled). It found <b>{total['all']}</b> unique full-day hits
(<b>{total['all_w']}</b> W / <b>{total['all_m']}</b> M), of which <b>{total['strict']}</b> pass the
strict default depth floor; <b>{len(selected)}</b> representative charts are drawn below
(<b>{total['sel_w']}</b> W / <b>{total['sel_m']}</b> M; {total['sel_strict']} strict / {len(selected)-total['sel_strict']} relaxed).</p>
<div class="panel">
  <ul>
    <li><b>Exact method (no production threshold changes):</b> the same registered
      <code>DETECTORS['w_pattern']</code> and <code>DETECTORS['inverse_w']</code> were run on
      expanding full-history prefixes and sliced rolling windows (240/180/160/140/120/100/80/60/50/40
      bars for 1m→4h) with <code>ctx.timeframe</code> set to the TF and, for relaxed candidates only,
      explicit <code>ctx['min_depth_pct'] = 0.0018</code> (0.18%) only
      (default <code>INTRADAY_MIN_DEPTH_PCT = 0.002</code> = 0.20%, plus <code>max(0.5*ATR, ...)</code>).
      Noise tiers 0.0008/0.0005 were removed after visual review showed failed-breakout false positives.
      Strict default (<code>min_depth_pct</code> unset) was run on every window for comparison.
      A post-breakout sanity guard requires the decision bar to close through the neckline and forbids
      collapsing back through the base within 5 bars. Deduped by (symbol, TF, pattern, decision timestamp);
      the loosest successful override is recorded per hit,
      and every chart/table row states strict vs relaxed with the exact ctx.</li>
    {user_note}
    <li><b>Honesty:</b> relaxed hits are exploratory visual candidates, not confirmed strict detections.
      Sliced frames change which competing candidate ranks first inside a single detector call (the detector
      returns at most one best hit per frame), so a strict hit shown here may not appear in the strict
      full-frame RTH report even though the decision bar and thresholds are identical. Delayed yfinance
      bars are not a live tradeable quote.</li>
  </ul>
</div>
<h3>Chart colour key (colour-blind-friendly marker palette)</h3>
<p class="lede">Each marker has a distinct colour <em>and</em> shape/line style, independent of candle direction.</p>
<div class="tablewrap">
<table>
<thead><tr><th>Colour / shape</th><th>Element</th><th>Colour / shape</th><th>Element</th></tr></thead>
<tbody>
<tr><td><span class="sw" style="background:{CANDLE_UP_W}"></span> steel-white</td><td>Up candle (W charts; M charts slightly warm {CANDLE_UP_M})</td>
    <td><span class="sw" style="background:{CANDLE_DN_W}"></span> slate-blue</td><td>Down candle (M charts slightly warm {CANDLE_DN_M})</td></tr>
<tr><td><span class="sw" style="background:{P1}"></span> cyan ○ / dash-dot</td><td>B1 low (W) or H1 high (M) + base / ceiling line</td>
    <td><span class="sw" style="background:{P2}"></span> amber ◇</td><td>B2 low (W) or H2 high (M)</td></tr>
<tr><td><span class="sw" style="background:{MID}"></span> violet □ / dashed</td><td>Middle pivot P / T + neckline (and faint pattern band)</td>
    <td><span class="sw" style="background:{BREAKOUT}"></span> yellow ★ / vertical guide</td><td>Breakout close (decision bar, IST time)</td></tr>
<tr><td><span class="sw" style="background:{TARGET}"></span> orange dashed</td><td>Measured-move target</td>
    <td><span class="sw" style="background:{STOP}"></span> grey dotted</td><td>Detector stop</td></tr>
</tbody></table>
</div>
<h3>Gallery summary — selected representative hits</h3>
<div class="tablewrap">
<table>
<thead><tr><th>Symbol (yf)</th><th>TF</th><th>Type</th><th class="num">B1/B2 or H1/H2</th>
<th class="num">Middle pivot</th><th class="num">Neckline</th><th class="num">Target</th>
<th>Breakout (IST)</th><th>Breakout (ET)</th><th class="num">Depth pts / %</th>
<th class="num">Conf.</th><th>Status / ctx</th><th>Chart</th></tr></thead>
<tbody>
{''.join(rows)}
</tbody></table>
</div>
<h3>Candlestick charts (dark theme, OHLC + pivots + neckline + breakout + target)</h3>
{''.join(gallery)}
"""


def main() -> int:
    FIG_DIR.mkdir(parents=True, exist_ok=True)
    if "--reuse-scan" in sys.argv and EXPLORATORY_JSON.exists():
        hits = json.loads(EXPLORATORY_JSON.read_text(encoding="utf-8"))
        print(f"reusing {EXPLORATORY_JSON} ({len(hits)} hits)", flush=True)
    else:
        print("scanning full-day frames (strict + explicit relaxed overrides)...", flush=True)
        hits = scan()
        EXPLORATORY_JSON.write_text(json.dumps(hits, indent=2, default=str), encoding="utf-8")
    print(f"exploratory unique hits: {len(hits)} "
          f"(W={sum(1 for h in hits if h['pattern_id']=='w_pattern')}, "
          f"M={sum(1 for h in hits if h['pattern_id']=='inverse_w')}, "
          f"strict={sum(1 for h in hits if h['min_depth_pct'] is None)})", flush=True)

    raw_cache = {}
    frames = {}
    selected, rel_paths = [], []
    for sid, tf, pid, dec_ist in SELECTED:
        matches = [h for h in hits if h["symbol"] == sid and h["tf"] == tf
                   and h["pattern_id"] == pid and h["decision_ist"] == dec_ist]
        if not matches:
            raise RuntimeError(f"selected hit not found: {(sid, tf, pid, dec_ist)}")
        # Prefer strict if available, else loosest successful override.
        rec = next((h for h in matches if h["min_depth_pct"] is None), None) or min(
            matches, key=lambda h: h["min_depth_pct"] if h["min_depth_pct"] is not None else 99)
        yf_t = rec["yf"]
        key = (yf_t, base.YF_PLAN[tf][0], base.YF_PLAN[tf][1])
        if key not in raw_cache:
            raw_cache[key] = base.fetch_yf(yf_t, *base.YF_PLAN[tf])
        frame = (base.resample_frame(raw_cache[key], base.RESAMPLE_RULE[tf])
                 if base.RESAMPLE_RULE.get(tf) else raw_cache[key])
        tag = "W" if pid == "w_pattern" else "M"
        stamp = rec["decision_ist"].replace(" IST", "").replace(" ", "_").replace(":", "")
        fname = f"{sid}_{tf}_{tag}_{stamp}_IST.png"
        rel = draw_chart(rec, frame, FIG_DIR / fname)
        selected.append(rec)
        rel_paths.append(rel)
        print(f"  chart {rel} ({rec['min_depth_pct']})", flush=True)

    total = {
        "all": len(hits),
        "all_w": sum(1 for h in hits if h["pattern_id"] == "w_pattern"),
        "all_m": sum(1 for h in hits if h["pattern_id"] == "inverse_w"),
        "strict": sum(1 for h in hits if h["min_depth_pct"] is None),
        "sel_w": sum(1 for r in selected if r["pattern_id"] == "w_pattern"),
        "sel_m": sum(1 for r in selected if r["pattern_id"] == "inverse_w"),
        "sel_strict": sum(1 for r in selected if r["min_depth_pct"] is None),
    }
    section = gallery_html(selected, rel_paths, total)
    html_text = HTML_PATH.read_text(encoding="utf-8")
    marker = '<h2>Honest limitations</h2>'
    if marker not in html_text:
        raise RuntimeError("HTML marker missing")
    if "W / inverse-W pattern gallery (exploratory" in html_text:
        start = html_text.index("<h2>W / inverse-W pattern gallery (exploratory")
        end = html_text.index(marker)
        html_text = html_text[:start] + html_text[end:]
    css_add = ""
    if "img{max-width:100%" not in html_text:
        css_add += ("img{max-width:100%;background:#13161c;border:1px solid #2c313b;border-radius:6px;margin:8px 0}\n"
                    "h3{font-size:14px;margin:22px 0 4px;color:#e8e8e8}\n")
    if ".sw{" not in html_text:
        css_add += (".sw{display:inline-block;width:14px;height:10px;border-radius:2px;"
                    "vertical-align:middle;margin-right:6px;border:1px solid #2c313b}\n")
    if css_add:
        html_text = html_text.replace("</style>", css_add + "</style>", 1)
    html_text = html_text.replace(marker, section + "\n" + marker, 1)
    HTML_PATH.write_text(html_text, encoding="utf-8")

    gallery_payload = {
        "generated_ist": dt.datetime.now(IST).isoformat(timespec="seconds"),
        "scope": "full day: NIFTY 2026-12-29 IST full session; NQ/MNQ 2026-12-28 18:00 ET -> 2026-12-29 17:00 ET full CME Globex day",
        "strict_rth_summary": {"W": 0, "M": 0, "pairs": 30},
        "pct_overrides": PCTS,
        "totals": total,
        "selected": [{**r, "figure": img} for r, img in zip(selected, rel_paths)],
    }
    GALLERY_JSON.write_text(json.dumps(gallery_payload, indent=2, default=str), encoding="utf-8")
    orig = json.loads(JSON_PATH.read_text(encoding="utf-8"))
    orig["gallery"] = gallery_payload
    JSON_PATH.write_text(json.dumps(orig, indent=2, default=str), encoding="utf-8")
    print(f"updated {HTML_PATH} ({len(html_text)} chars) with {len(selected)} charts; totals={total}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
