"""Per-stock 5m ICT charts for the 27 Nov 2026 defence report.

Usage (from the repo root):
    .venv/bin/python reports/DEFENCE_2026-11-27/charts.py
    .venv/bin/python reports/DEFENCE_2026-11-27/charts.py --html   # also print the HTML section

Data: yfinance NSE 5m bars, last session 2026-11-27, Asia/Kolkata.
Events: scripts/research/ict_pine.compute_ict with strict_fvg=False (the bare
3-bar imbalance; Pine's strict displacement gate hides the opening FVGs on
bars 0-4 of a 74-bar session).
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import date
from pathlib import Path
from zoneinfo import ZoneInfo

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import yfinance as yf
from matplotlib.colors import to_rgba
from matplotlib.patches import Rectangle

OUT = Path(__file__).resolve().parent
FIG = OUT / "figures"
IST = ZoneInfo("Asia/Kolkata")
DATE = "2026-11-27"
SESSION = date(2026, 11, 27)
ORB_BARS = 7  # 09:15 through 09:45 inclusive on 5m bars
GUTTER = 7  # reserve bars on the right for structure level labels

SYMBOLS = [
    "HAL", "BEL", "BDL", "BEML", "MAZDOCK", "GRSE", "COCHINSHIP", "SOLARINDS",
    "DATAPATTNS", "ASTRAMICRO", "PARAS", "MIDHANI", "DYNAMATECH", "IDEAFORGE",
    "ZENTEC", "KRISHNADEF",
]

# Fallback only when the 1d history call fails; these are the close-to-close
# numbers already published in index.html so the chart title stays consistent.
TABLE_CHG = {
    "BEML": 14.99, "IDEAFORGE": 7.94, "KRISHNADEF": 7.16, "SOLARINDS": 6.58,
    "PARAS": 5.04, "DYNAMATECH": 4.94, "GRSE": 4.46, "DATAPATTNS": 4.39,
    "BDL": 4.13, "MAZDOCK": 4.02, "HAL": 3.35, "ASTRAMICRO": 2.86,
    "MIDHANI": 2.13, "COCHINSHIP": 2.09, "BEL": 1.72, "ZENTEC": 1.42,
}

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
GRID, YEL, TEAL, BLUE, PUR = "#21262D", "#D29922", "#39D2C0", "#58A6FF", "#A371F7"

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "research"))
from ict_pine import compute_ict  # noqa: E402

plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": DIM, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": "#30363D", "savefig.facecolor": BG,
})


def fetch(symbol: str) -> tuple[pd.DataFrame, float, str]:
    """Return the session's 5m OHLCV frame and the daily close-to-close change."""
    ticker = yf.Ticker(f"{symbol}.NS")
    bars = None
    error = ""
    for attempt in range(2):
        try:
            bars = ticker.history(period="5d", interval="5m", auto_adjust=False)
            break
        except Exception as exc:  # retry once; a live-data hiccup must not kill the report
            error = f"{type(exc).__name__}: {exc}"
            if attempt == 0:
                time.sleep(1)
    if bars is None or bars.empty:
        raise RuntimeError(f"5m history unavailable ({error or 'empty response'})")

    bars.columns = [str(c).lower() for c in bars.columns]
    day = bars[bars.index.date == SESSION].copy()
    if day.empty:
        raise RuntimeError("no 5m bars for 2026-11-27")
    day.index = day.index.tz_convert(IST)
    day = day.sort_index()
    day = day[(day.index.time >= pd.Timestamp("09:15").time())
              & (day.index.time <= pd.Timestamp("15:30").time())]
    if len(day) < ORB_BARS + 5:
        raise RuntimeError(f"only {len(day)} session bars")

    chg = TABLE_CHG[symbol]
    try:
        daily = ticker.history(period="5d", interval="1d", auto_adjust=False)
        daily = daily[daily.index.date <= SESSION]
        closes = daily["Close"]
        # yfinance currently returns NaN for the 27 Nov daily close, so only
        # override the published table value with a complete pair of rows.
        if (len(closes) >= 2 and daily.index[-1].date() == SESSION
                and np.isfinite(closes.iloc[-1]) and np.isfinite(closes.iloc[-2])):
            chg = float(closes.iloc[-1] / closes.iloc[-2] - 1) * 100
    except Exception:
        pass  # the table value is authoritative for the published title
    return day, chg, error


def summarise(day: pd.DataFrame, ict: dict) -> dict:
    """Counts plus one key event time; IFVG is derived, not ported by ict_pine."""
    broken = {e["fvg_idx"]: e["break_idx"] for e in ict["fvg_breaks"]}
    closes = day["close"].to_numpy(dtype=float)
    ifvg = set()
    for zone in ict["fvg"]:
        bar = broken.get(zone["idx"])
        if bar is None:
            continue
        flipped = (closes[bar] < zone["bottom"] if zone["dir"] == "bull"
                   else closes[bar] > zone["top"])
        if flipped:
            ifvg.add(zone["idx"])

    mss, bos = ict["structure"]["mss"], ict["structure"]["bos"]
    structure = [(int(e["idx"]), "MSS", e) for e in mss] + [
        (int(e["idx"]), "BOS", e) for e in bos
    ]
    structure.sort(key=lambda item: item[0])
    first = structure[0] if structure else None
    key = (f"first {first[1]} {day.index[first[0]].strftime('%H:%M')} "
           f"at {first[2]['level']:.2f}") if first else "no MSS/BOS"

    events = []
    for kind, rows in (("MSS", mss), ("BOS", bos)):
        events.extend(f"{kind} {day.index[int(e['idx'])].strftime('%H:%M')}" for e in rows)
    return {
        "fvg": len(ict["fvg"]),
        "ifvg": len(ifvg),
        "mss": len(mss),
        "bos": len(bos),
        "ob": sum(len(v) for v in ict["order_blocks"].values()),
        "key": key,
        "events": ", ".join(events) or "no MSS/BOS",
    }


def draw(symbol: str, day: pd.DataFrame, ict: dict, chg: float, s: dict) -> str:
    n = len(day)
    xs = np.arange(n)
    open_, high, low, close = (day[c].to_numpy(dtype=float)
                               for c in ("open", "high", "low", "close"))
    vol = day["volume"].to_numpy(dtype=float)
    tp = (high + low + close) / 3
    # The 09:15 bar carries zero volume in this feed; seed VWAP with its close
    # instead of dividing by zero and poisoning the whole line with NaN.
    vwap = np.empty(n, dtype=float)
    vwap[0] = close[0]
    if n > 1:
        numerator = np.cumsum(tp[1:] * vol[1:])
        denominator = np.cumsum(vol[1:])
        vwap[1:] = np.divide(numerator, denominator,
                             out=np.full(n - 1, close[0]), where=denominator > 0)

    fig, (ax, axv) = plt.subplots(
        2, 1, figsize=(12, 6.4), sharex=True,
        gridspec_kw=dict(height_ratios=[5, 1.15], hspace=0.07),
    )
    fig.subplots_adjust(left=0.075, right=0.985, top=0.885, bottom=0.105)
    for x, o, h, l, c, v in zip(xs, open_, high, low, close, vol):
        col = UP if c >= o else DN
        ax.vlines(x, l, h, color=col, lw=0.75, zorder=3)
        ax.add_patch(Rectangle((x - 0.32, min(o, c)), 0.64, max(abs(c - o), day["close"].std() * 0.01),
                               facecolor=col, edgecolor=col, lw=0, zorder=3))
        axv.bar(x, v, width=0.7, color=col, alpha=0.7, zorder=3)

    orb_hi, orb_lo = float(high[:ORB_BARS].max()), float(low[:ORB_BARS].min())
    ax.axvspan(-0.5, ORB_BARS - 0.5, color="#161B22", zorder=0)
    axv.axvspan(-0.5, ORB_BARS - 0.5, color="#161B22", zorder=0)
    for level in (orb_hi, orb_lo):
        ax.axhline(level, color=YEL, ls=":", lw=1.0, alpha=0.85, zorder=4)
    ax.text(0.05, 0.97, f"ORB 09:15–09:45  H {orb_hi:,.2f}  L {orb_lo:,.2f}",
            transform=ax.get_xaxis_transform(), color=DIM, fontsize=7,
            va="top", zorder=8)

    lo_v, hi_v = float(low.min()), float(high.max())
    pad = max((hi_v - lo_v) * 0.08, hi_v * 0.001)
    broken = {e["fvg_idx"] for e in ict["fvg_breaks"]}
    for zone in ict["fvg"]:
        col = UP if zone["dir"] == "bull" else DN
        ax.add_patch(Rectangle(
            (zone["start_idx"] - 0.45, zone["bottom"]),
            (zone["idx"] - zone["start_idx"]) + 0.9,
            max(zone["top"] - zone["bottom"], pad * 0.02),
            facecolor=to_rgba(col, 0.16 if zone["idx"] not in broken else 0.09),
            edgecolor=to_rgba(col, 0.75), lw=0.8,
            ls="--" if zone["idx"] in broken else "-", zorder=2,
        ))
    for side in ("bullish", "bearish"):
        col = UP if side == "bullish" else DN
        for block in ict["order_blocks"][side]:
            left, right = int(block["idx"]) - 0.5, int(block["confirmed_idx"]) + 0.5
            ax.add_patch(Rectangle(
                (left, block["bottom"]), max(right - left, 1.0),
                max(block["top"] - block["bottom"], pad * 0.02),
                facecolor=to_rgba(col, 0.10), edgecolor=to_rgba(col, 0.5),
                lw=0.8, zorder=1,
            ))

    ax.plot(xs, vwap, color=TEAL, lw=1.0, alpha=0.9, zorder=5)
    for x in ict["displacement"]["disp_up_idx"]:
        ax.plot(x, low[x] - pad * 0.35, marker="^", color=UP, ms=4.5, zorder=6)
    for x in ict["displacement"]["disp_dn_idx"]:
        ax.plot(x, high[x] + pad * 0.35, marker="v", color=DN, ms=4.5, zorder=6)

    labels = []
    for kind, rows, col in (("MSS", ict["structure"]["mss"], BLUE),
                            ("BOS", ict["structure"]["bos"], PUR)):
        for event in rows:
            labels.append({
                "level": float(event["level"]),
                "text": f"{kind} {day.index[int(event['idx'])].strftime('%H:%M')} "
                        f"{event['level']:,.2f}",
                "color": col,
            })
    ax.set_xlim(-1.0, n + GUTTER)
    ax.set_ylim(lo_v - pad, hi_v + pad)
    labels.sort(key=lambda item: item["level"])
    prev_px = None
    top_px = ax.transData.transform((0, hi_v + pad))[1] - 7
    for item in labels:
        # Stack level labels in display pixels: two structure levels can be
        # barely 2 points apart, which reads as one illegible string in data units.
        y_px = ax.transData.transform((0, item["level"]))[1]
        if prev_px is not None:
            y_px = max(y_px, prev_px + 12)
        y_px = min(y_px, top_px)
        prev_px = y_px
        label_y = ax.transData.inverted().transform((0, y_px))[1]
        ax.axhline(item["level"], color=item["color"], ls="--", lw=1.1,
                   alpha=0.9, zorder=4)
        ax.text(n + 0.6, label_y, item["text"], color=item["color"], fontsize=6.5,
                va="center", zorder=8,
                bbox=dict(facecolor=BG, edgecolor="none", alpha=0.75, pad=0.12))

    axv.set_xlim(-1.0, n + GUTTER)
    ticks = list(range(0, n, 12))
    ax.set_xticks(ticks)
    ax.set_xticklabels([day.index[i].strftime("%H:%M") for i in ticks], fontsize=7.5)
    ax.grid(color=GRID, lw=0.5, alpha=0.6, zorder=0)
    axv.grid(color=GRID, lw=0.5, alpha=0.6, axis="y", zorder=0)
    axv.yaxis.set_major_formatter(
        lambda v, _: f"{v / 1e6:.1f}M" if v >= 1e6 else f"{v / 1e3:.0f}K"
    )
    axv.set_ylabel("vol", fontsize=7)
    axv.set_yticks([float(np.nanmax(vol)) * 0.5])

    fig.text(0.072, 0.962, f"{DATE} · {symbol} 5m · {chg:+.2f}%",
             fontsize=12.5, color=UP if chg >= 0 else DN, weight="bold")
    caption = (f"FVG {s['fvg']} · IFVG* {s['ifvg']} · MSS {s['mss']} · "
               f"BOS {s['bos']} · OB {s['ob']} · {s['key']}")
    fig.text(0.072, 0.931, caption, fontsize=8.2, color=DIM)

    name = f"ict_5m_{symbol}.png"
    fig.savefig(FIG / name, dpi=110)
    plt.close(fig)
    return name


def html_section(results: list[dict]) -> str:
    figures = []
    for item in results:
        s = item["summary"]
        figures.append(
            f'    <figure class="ict-figure" id="ict-chart-{item["symbol"]}">\n'
            f'      <figcaption><span class="ict-sym">{item["symbol"]}</span> '
            f'{item["chg"]:+.2f}% — FVG {s["fvg"]} · IFVG* {s["ifvg"]} · '
            f'MSS {s["mss"]} · BOS {s["bos"]} · OB {s["ob"]} — '
            f'{s["key"]}</figcaption>\n'
            f'      <img src="figures/{item["file"]}" width="1320" height="704" '
            f'loading="lazy" alt="{item["symbol"]} 5m ICT chart, 27 November 2026, '
            f'{item["chg"]:+.2f} percent">\n'
            f'    </figure>'
        )
    return (
        '<section class="panel" id="ict-charts" aria-labelledby="ict-charts-h">\n'
        '  <h2 id="ict-charts-h">5m ICT charts — all 16 names</h2>\n'
        '  <p class="caption">\n'
        '    One 5-minute session chart per name (27 Nov 2026, 09:15–15:30 IST), built from yfinance '
        '<code>TICKER.NS</code> bars. Candles, session VWAP, the 09:15–09:45 opening range '
        '(yellow dotted high/low), fair value gaps (green/red; dashed = first wick through), '
        'MSS/BOS breaks (blue/purple dashed with level labels), displacement triangles and '
        'order-block bands are computed by <code>ict_pine.compute_ict</code> '
        '(swing_length=5, ob_length=10, <code>strict_fvg=False</code>) — the pure three-bar '
        'imbalance, because Pine’s strict displacement gate hides the opening FVGs on bars 0–4. '
        'FVG labels are deliberately omitted: the opening cluster overlaps, so only the counted '
        'rectangles are drawn. <b>IFVG*</b> is derived here (a gap whose break bar also closed '
        'past the opposite edge); Pine’s IFVG mode is not ported by <code>ict_pine</code>. '
        '“no MSS/BOS” means the engine found neither event.\n'
        '  </p>\n'
        '  <div class="ict-grid">\n' + "\n".join(figures) + "\n"
        '  </div>\n'
        '</section>'
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--html", action="store_true", help="print the ready-to-paste HTML section")
    args = parser.parse_args()
    FIG.mkdir(parents=True, exist_ok=True)

    results, failed = [], []
    for symbol in SYMBOLS:
        try:
            day, chg, warning = fetch(symbol)
            ict = compute_ict(day[["open", "high", "low", "close"]],
                              swing_length=5, ob_length=10, strict_fvg=False)
            summary = summarise(day, ict)
            name = draw(symbol, day, ict, chg, summary)
            results.append({"symbol": symbol, "chg": chg, "summary": summary, "file": name})
            print(f"{symbol:12} {len(day):3} bars  {chg:+6.2f}%  "
                  f"FVG {summary['fvg']:2} IFVG {summary['ifvg']:2} "
                  f"MSS {summary['mss']} BOS {summary['bos']} OB {summary['ob']}  "
                  f"{summary['key']}" + (f"  warn={warning}" if warning else ""))
        except Exception as exc:
            failed.append((symbol, f"{type(exc).__name__}: {exc}"))
            print(f"{symbol:12} FAILED: {type(exc).__name__}: {exc}", file=sys.stderr)

    print(f"generated {len(results)}/{len(SYMBOLS)} charts in {FIG}")
    for symbol, why in failed:
        print(f"  missing {symbol}: {why}")
    if args.html:
        print("=== HTML SECTION BEGIN ===")
        print(html_section(results))
        print("=== HTML SECTION END ===")


if __name__ == "__main__":
    main()
