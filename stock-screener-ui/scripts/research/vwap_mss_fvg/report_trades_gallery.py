#!/usr/bin/env python
"""Static per-trade gallery for the VWAP / MSS / FVG study (research artifact only).

Reads the committed best-cell trade list and the same 1m parquet the study used,
then draws one RTH candlestick chart per trade with the strategy's own FVG helper
and VWAP. Nothing here is a live position or a tradeable signal: the study verdict
is NO VALIDATED EDGE.
"""
from __future__ import annotations

import hashlib
import html
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from matplotlib.patches import Rectangle

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.ict_pine import imbalance
from scripts.research.vwap_mss_fvg import strategy as S

SRC = Path(ROOT) / "reports" / "VWAP_MSS_FVG"
OUT = SRC / "TRADES_GALLERY"
FIG = OUT / "figures"
TRADES_CSV = SRC / "trades.csv"
SOURCE_SUMMARY = SRC / "summary.json"

BEST_CELL = "sl5_htf15_strict_edge_vwapon"
WIN_MIN = 40
RTH_LO, RTH_HI = S.RTH_OPEN, 15 * 60 + 59  # 09:30 .. 15:59 ET

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
BLUE, YEL, VWAP_C = "#58A6FF", "#D29922", "#39D2C0"
GRID = "#21262D"

plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": "#30363D", "savefig.facecolor": BG,
})


def minute_label(minute_of_day: int) -> str:
    return f"{minute_of_day // 60:02d}:{minute_of_day % 60:02d}"


def load_inputs() -> tuple[pd.DataFrame, dict, pd.DataFrame, dict]:
    trades = pd.read_csv(TRADES_CSV)
    if trades.empty:
        raise ValueError("trades.csv is empty")
    bad = trades[trades.cell_id != BEST_CELL]
    if len(bad):
        raise ValueError(f"trades.csv contains {len(bad)} rows outside {BEST_CELL}")
    bars = S.load_bars()
    days = {d.date: d for d in S.build_days(bars)}
    summary = json.loads(SOURCE_SUMMARY.read_text())
    return trades, days, bars, summary


def reconstruct(trade: pd.Series) -> dict:
    """Recover entry/stop/target from the CSV's exit price, gross and risk."""
    side = int(trade.side)
    entry = float(trade.exit_px - trade.gross * side)
    risk = float(trade.risk)
    stop = entry - side * risk  # LONG stop below, SHORT stop above
    target = entry + side * risk
    return {
        "side": side, "entry": entry, "stop": stop, "target": target,
        "risk": risk, "entry_t": int(trade.entry_t), "exit_t": int(trade.exit_t),
        "exit_px": float(trade.exit_px), "R": float(trade.R),
        "exit_kind": str(trade.exit), "bars_held": int(trade.bars),
        "fvg_idx": int(trade.fvg_idx), "date": pd.Timestamp(trade.date).date(),
    }


def locate_indices(day: object, rec: dict) -> tuple[int, int]:
    t = day.t
    candidates = [j for j in range(len(t)) if j > rec["fvg_idx"] and t[j] == rec["entry_t"]]
    if not candidates:
        raise ValueError(f"no entry bar for {rec['date']} @ {rec['entry_t']}")
    entry_idx = candidates[0]
    exits = [j for j in range(entry_idx, len(t)) if t[j] == rec["exit_t"]]
    exit_idx = exits[0] if exits else len(t) - 1
    return entry_idx, exit_idx


def fvg_zone(bars: pd.DataFrame, date: object, fvg_idx: int) -> dict | None:
    frame = bars[bars.index.date == date][["o", "h", "l", "c"]].rename(
        columns={"o": "open", "h": "high", "l": "low", "c": "close"}
    )
    zones = imbalance.fvg(frame, strict=True)
    matched = [z for z in zones if z["idx"] == fvg_idx]
    return matched[0] if matched else None


def draw_candles(ax, axv, x, o, h, l, c, vol) -> None:
    for i in range(len(x)):
        color = UP if c[i] >= o[i] else DN
        ax.vlines(i, l[i], h[i], color=color, lw=0.85)
        ax.add_patch(Rectangle(
            (i - 0.32, min(o[i], c[i])), 0.64, max(abs(c[i] - o[i]), 0.01),
            facecolor=color, edgecolor=color, lw=0,
        ))
        axv.bar(i, vol[i], width=0.7, color=color, alpha=0.65)


def plot_trade(rec: dict, day: object, bars: pd.DataFrame, fig_path: Path) -> dict:
    entry_idx, exit_idx = locate_indices(day, rec)
    t = day.t
    lo_t = max(RTH_LO, min(rec["entry_t"], rec["exit_t"], t[entry_idx]) - WIN_MIN)
    hi_t = min(RTH_HI, max(rec["entry_t"], rec["exit_t"], t[exit_idx]) + WIN_MIN)
    mask = np.asarray([lo_t <= m <= hi_t for m in t])
    idxs = np.flatnonzero(mask)
    if len(idxs) < 5:
        raise ValueError(f"window too small for {rec['date']}")
    local = {int(g): k for k, g in enumerate(idxs)}
    x = np.arange(len(idxs))
    o, h, l, c = (day.o[idxs], day.h[idxs], day.l[idxs], day.c[idxs])
    vwap = day.vwap[idxs]

    zone = fvg_zone(bars, rec["date"], rec["fvg_idx"])
    fig, (ax, axv) = plt.subplots(
        2, 1, figsize=(11, 4.4), sharex=True,
        gridspec_kw={"height_ratios": [5, 1], "hspace": 0.05},
    )
    draw_candles(ax, axv, x, o, h, l, c, day.vol[idxs])

    if zone is not None:
        ax.axhspan(
            float(zone["bottom"]), float(zone["top"]), color=BLUE, alpha=0.13, zorder=0,
            label=f"FVG {zone['dir']} {zone['bottom']:.2f}–{zone['top']:.2f}",
        )
    if np.isfinite(vwap).any():
        ax.plot(x, vwap, color=VWAP_C, lw=1.25, alpha=0.9, label="session VWAP")

    side = rec["side"]
    for y, color, ls, label in [
        (rec["entry"], FG, "-", f"entry {rec['entry']:.2f}"),
        (rec["stop"], DN, "--", f"stop {rec['stop']:.2f}"),
        (rec["target"], UP, "--", f"target {rec['target']:.2f}"),
    ]:
        ax.axhline(y, color=color, ls=ls, lw=1.0, alpha=0.85, label=label)

    ex = local.get(entry_idx, 0)
    xx = local.get(exit_idx, len(x) - 1)
    ax.scatter([ex], [rec["entry"]], marker="^" if side > 0 else "v",
               color=FG, s=85, zorder=6, edgecolor=BG)
    ax.scatter([xx], [rec["exit_px"]], marker="X", color=YEL, s=105, zorder=7, edgecolor=BG)

    near_right = xx > len(x) * 0.72
    ax.annotate(
        f"{rec['exit_kind']}  {rec['R']:+.2f}R  ({rec['bars_held']} bars)",
        (xx, rec["exit_px"]), color=FG, fontsize=8,
        xytext=(-8, 13) if near_right else (8, 13),
        ha="right" if near_right else "left", textcoords="offset points",
        bbox=dict(boxstyle="round,pad=0.3", fc="#161B22", ec=YEL, lw=0.7),
    )

    ax.legend(loc="upper left", fontsize=6.8, framealpha=0.85, labelcolor=FG, ncol=2)
    ax.set_title(
        f"{rec['date']} | {'LONG' if side > 0 else 'SHORT'} | "
        f"R={rec['R']:+.2f} | {rec['exit_kind']}",
        fontsize=10.5, color=UP if rec["R"] > 0 else DN,
    )
    ticks = [i for i in range(len(x)) if i % 10 == 0]
    ax.set_xticks(ticks)
    stamps = [
        pd.Timestamp(rec["date"]) + pd.Timedelta(minutes=int(t[idxs[i]])) for i in ticks
    ]
    ax.set_xticklabels([ts.strftime("%H:%M") for ts in stamps], fontsize=7)
    ax.set_xlim(-0.5, len(x) - 0.5)

    lows = np.r_[l, rec["stop"], rec["target"], rec["entry"],
                 zone["bottom"] if zone else rec["entry"]]
    highs = np.r_[h, rec["stop"], rec["target"], rec["entry"],
                  zone["top"] if zone else rec["entry"]]
    pad = (float(np.max(highs)) - float(np.min(lows))) * 0.06
    ax.set_ylim(float(np.min(lows)) - pad, float(np.max(highs)) + pad)
    ax.grid(color=GRID, lw=0.5, alpha=0.6)
    axv.grid(color=GRID, lw=0.5, alpha=0.6, axis="y")
    axv.set_ylabel("vol", fontsize=7)
    axv.yaxis.set_major_formatter(
        lambda v, _: f"{v/1e6:.1f}M" if v >= 1e6 else f"{v/1e3:.0f}K"
    )
    fig.subplots_adjust(left=0.075, right=0.985, top=0.89, bottom=0.11)
    fig.savefig(fig_path, dpi=110)
    plt.close(fig)
    return {"zone_top": zone["top"] if zone else None,
            "zone_bottom": zone["bottom"] if zone else None,
            "window": [minute_label(int(t[idxs[0]])), minute_label(int(t[idxs[-1]]))]}


def stats_for(rows: pd.DataFrame) -> dict:
    r = rows["R"].to_numpy(float)
    return {
        "n": int(len(r)),
        "win_rate": round(100.0 * float((r > 0).mean()), 3),
        "mean_R": round(float(r.mean()), 5),
        "total_R": round(float(r.sum()), 4),
    }


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_summary(trades: pd.DataFrame, figures: list[dict], source: dict) -> dict:
    segments = {
        seg: stats_for(trades[trades.segment == seg]) for seg in ("train", "holdout")
    }
    return {
        "artifact": "VWAP/MSS/FVG study — per-trade gallery (research only)",
        "verdict": "NO VALIDATED EDGE",
        "classification_from_source": source["verdict"]["classification"],
        "verdict_text": source["verdict"]["text"],
        "baseline_caveat": (
            "The source verdict's 'above that risk-matched baseline' line is descriptive "
            "only (see reports/VWAP_MSS_FVG/AUDIT.md finding F2); it is not a validation "
            "and is not repeated on the gallery page."
        ),
        "best_cell": BEST_CELL,
        "trade_count": int(len(trades)),
        "segments": segments,
        "all": stats_for(trades),
        "biggest_win_R": round(float(trades.R.max()), 5),
        "biggest_loss_R": round(float(trades.R.min()), 5),
        "source_summary_numbers": {
            "train": source["best_by_train"]["train"],
            "holdout": source["best_by_train"]["holdout"],
        },
        "figures": figures,
        "data_provenance": {
            "trades": "reports/VWAP_MSS_FVG/trades.csv",
            "bars": S.BARS.replace(ROOT + os.sep, ""),
            "summary": "reports/VWAP_MSS_FVG/summary.json",
            "fvg_helper": "scripts.research.ict_pine.imbalance.fvg(strict=True)",
            "vwap_helper": "scripts.research.vwap_mss_fvg.strategy.session_vwap",
            "timezone": S.TZ,
            "display_window": "RTH 09:30-15:59 ET, entry +/- 40 minutes",
        },
        "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


CSS = (
    "body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;"
    "max-width:1180px;margin:0 auto;padding:24px;line-height:1.55}"
    "h1,h2{border-bottom:1px solid #30363D;padding-bottom:6px}"
    "h2{border-left:4px solid #1F6FEB;padding-left:10px}"
    "h3{margin:18px 0 4px}"
    "table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px}"
    "th,td{border:1px solid #30363D;padding:5px 8px;text-align:right;"
    "font-variant-numeric:tabular-nums}"
    "th:first-child,td:first-child{text-align:left}th{background:#161B22}"
    "img{max-width:100%;background:#0D1117;border:1px solid #30363D;"
    "border-radius:6px;margin:8px 0;display:block}"
    ".up{color:#3FB950}.dn{color:#F85149}.dim{color:#8B949E}"
    ".warn{background:#161B22;border-left:3px solid #D29922;padding:10px 14px;margin:14px 0}"
    ".verdict{background:#161B22;border-left:4px solid #F85149;padding:10px 14px;margin:14px 0}"
    ".good{background:#161B22;border-left:3px solid #3FB950;padding:8px 12px;margin:12px 0}"
    "td.pos{color:#3FB950;font-weight:600}td.neg{color:#F85149;font-weight:600}"
    ".num{font-variant-numeric:tabular-nums}"
)


def render_html(trades: pd.DataFrame, figures: list[dict], summary: dict) -> str:
    tr = summary["segments"]["train"]
    ho = summary["segments"]["holdout"]
    alls = summary["all"]
    warn = (
        "Study trades — NOT live positions. Overall verdict "
        "<b>NO VALIDATED EDGE</b>; 80 trades from the best of 48 cells; "
        "train/holdout numbers from <code>summary.json</code>."
    )
    verdict_text = summary["verdict_text"].replace(
        "The strategy holdout is above that risk-matched baseline.",
        "Any comparison with that baseline is descriptive only, not a validation.",
    )
    summary_rows = (
        f"<tr><td>Train</td><td>{tr['n']}</td><td>{tr['win_rate']:.2f}%</td>"
        f"<td class=\"{'pos' if tr['mean_R']>0 else 'neg'}\">{tr['mean_R']:+.5f}</td>"
        f"<td class=\"{'pos' if tr['total_R']>0 else 'neg'}\">{tr['total_R']:+.4f}</td></tr>"
        f"<tr><td>Holdout</td><td>{ho['n']}</td><td>{ho['win_rate']:.2f}%</td>"
        f"<td class=\"{'pos' if ho['mean_R']>0 else 'neg'}\">{ho['mean_R']:+.5f}</td>"
        f"<td class=\"{'pos' if ho['total_R']>0 else 'neg'}\">{ho['total_R']:+.4f}</td></tr>"
        f"<tr><td>All {alls['n']} study trades</td><td>{alls['n']}</td>"
        f"<td>{alls['win_rate']:.2f}%</td>"
        f"<td class=\"{'pos' if alls['mean_R']>0 else 'neg'}\">{alls['mean_R']:+.5f}</td>"
        f"<td class=\"{'pos' if alls['total_R']>0 else 'neg'}\">{alls['total_R']:+.4f}</td></tr>"
        f"<tr><td>Biggest win (R)</td><td colspan=\"4\" class=\"pos\">"
        f"{summary['biggest_win_R']:+.5f}</td></tr>"
        f"<tr><td>Biggest loss (R)</td><td colspan=\"4\" class=\"neg\">"
        f"{summary['biggest_loss_R']:+.5f}</td></tr>"
    )
    sections = []
    for seg, title in (("train", "Train"), ("holdout", "Holdout")):
        rows = []
        blocks = []
        group = trades[trades.segment == seg]
        for _, t in group.iterrows():
            rec = reconstruct(t)
            fid = next(f["id"] for f in figures if f["row"] == int(t.name))
            cls = "pos" if rec["R"] > 0 else "neg"
            rows.append(
                f"<tr><td>{html.escape(str(rec['date']))}</td>"
                f"<td>{'LONG' if rec['side']>0 else 'SHORT'}</td>"
                f"<td>{minute_label(rec['entry_t'])}</td>"
                f"<td>{int(t.bars)}</td>"
                f"<td>{html.escape(str(rec['exit_kind']))}</td>"
                f"<td class=\"{cls}\">{rec['R']:+.4f}</td></tr>"
            )
            blocks.append(
                f"<h3 class=\"{'up' if rec['R']>0 else 'dn'}\">{fid} · "
                f"{rec['date']} {'LONG' if rec['side']>0 else 'SHORT'} · "
                f"R={rec['R']:+.4f} · {rec['exit_kind']}</h3>"
                f"<img loading=\"lazy\" src=\"figures/{html.escape(fid)}.png\" "
                f"alt=\"1m chart for {fid}\"/>"
            )
        sections.append(
            f"<h2>{title} — {len(group)} trades</h2>"
            "<table><tr><th>Date</th><th>Side</th><th>Entry ET</th><th>Bars</th>"
            "<th>Exit</th><th>R</th></tr>" + "".join(rows) + "</table>"
            + "".join(blocks)
        )
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>VWAP / MSS / FVG — study trades gallery</title><style>{CSS}</style></head><body>
<h1>VWAP / MSS / FVG — per-trade study gallery</h1>
<div class="warn">{warn}</div>
<div class="verdict"><b>NO VALIDATED EDGE.</b> {html.escape(verdict_text)}</div>
<p class="dim">Source cell <code>{html.escape(BEST_CELL)}</code> — the best of 48 tested
cells, selected on train expectancy only. Train expectancy is negative and the holdout
95% CI spans zero at n=20. This page is a research artifact: every chart below is a
simulated study trade, not a position that was ever held.</p>

<h2>Summary</h2>
<table><tr><th>Segment</th><th>n</th><th>Win rate</th><th>Mean R</th><th>Total R</th></tr>
{summary_rows}</table>
<div class="warn"><b>Same-bar / near-bar target artifact.</b> The stop sits at the opposite
FVG edge and the target is exactly 1× risk away (entry ± FVG width). Profit exits on the
entry bar are forbidden, but with a tight 1:1 target 27 of 43 target exits still land on
the very next bar (bars=1), and 18 of 37 stops fill on the entry bar itself (bars=0).
Under the <code>edge</code> fill many wins therefore reflect the immediate bar range
around the FVG rather than sustained follow-through; do not read them as repeatable
edge. The round-turn spread is charged once per trade, so the largest losses exceed −1R
on narrow zones.</div>

<h2>How to read</h2>
<p class="dim">Each chart is 1-minute OHLC around one trade, clipped to NY RTH 09:30–15:59 ET
(entry ±40 min). Teal = session VWAP; blue band = the FVG zone used for entry
(top/bottom from <code>ict_pine.imbalance.fvg</code>, strict); white marker = entry at the
near edge; red dashed = stop at the opposite edge; green dashed = 1:1 target; yellow X =
actual exit. A green title is a win (R&gt;0), a red title a loss. Volume is shown in the
lower panel. Figures are static PNGs — no external scripts or CDN.</p>

{''.join(sections)}
<p class="dim">Generated {html.escape(summary['generated_at_utc'])} UTC ·
{summary['trade_count']} figures · verdict: NO VALIDATED EDGE.</p>
</body></html>"""


def main() -> int:
    trades, days, bars, source = load_inputs()
    OUT.mkdir(parents=True, exist_ok=True)
    FIG.mkdir(parents=True, exist_ok=True)

    figures: list[dict] = []
    for row_num, trade in trades.iterrows():
        rec = reconstruct(trade)
        day = days.get(rec["date"])
        if day is None:
            raise ValueError(f"no session frame for {rec['date']}")
        fid = f"trade_{int(row_num)+1:03d}_{rec['date']}_{'LONG' if rec['side']>0 else 'SHORT'}"
        path = FIG / f"{fid}.png"
        geom = plot_trade(rec, day, bars, path)
        figures.append({
            "id": fid,
            "row": int(row_num),
            "date": str(rec["date"]),
            "segment": str(trade.segment),
            "side": "LONG" if rec["side"] > 0 else "SHORT",
            "R": rec["R"],
            "exit": rec["exit_kind"],
            "path": f"figures/{fid}.png",
            "sha256": sha256_file(path),
            "bytes": path.stat().st_size,
            **geom,
        })

    summary = build_summary(trades, figures, source)
    (OUT / "index.html").write_text(render_html(trades, figures, summary))
    (OUT / "summary.json").write_text(json.dumps(summary, indent=2, allow_nan=False) + "\n")
    (OUT / "manifest.json").write_text(json.dumps({
        "trade_count": summary["trade_count"],
        "figures": [f["path"] for f in figures],
        "sha256": {f["path"]: f["sha256"] for f in figures},
    }, indent=2) + "\n")
    print(f"wrote {len(figures)} figures + index.html + summary.json to {OUT}")
    print(f"verdict: {summary['verdict']} | train {summary['segments']['train']} "
          f"| holdout {summary['segments']['holdout']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
