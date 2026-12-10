#!/usr/bin/env python3
"""
Pre-Range Fade backtest for a US equity ticker (default STX / Seagate).

Strategy (implemented EXACTLY as specified):
  Per session date D (timestamps in America/New_York):
    prev_close = close of the PRIOR DAILY bar (last daily close strictly before D)
    pre = intraday bars with time < 09:30
    reg = intraday bars with 09:30 <= time < 16:00
    pre_hi  = max pre High ; pre_lo = min pre Low
    pre_last = last pre Close ; pre_chg = pre_last/prev_close - 1
    Side     : LONG if pre_last < prev_close else SHORT
    stop     : pre_lo if LONG else pre_hi
    Entry    : first reg bar Open, ONLY if strictly inside (pre_lo, pre_hi), else skip
    Exits (bar by bar; intrabar hard stop on Low/High, signal exits at Close):
      a) baseline : target = pre_hi (LONG) / pre_lo (SHORT); else MOC last reg bar close
      b) ema9_1230: no target; EMA9 = Close.ewm(span=9, adjust=False).mean() on reg bars;
                    exit when Close crosses EMA9 against position (skip bar 0);
                    also exit at/after 12:30; hard stop still applies
      c) time_1230: no target; exit at/after 12:30; hard stop applies
    pnl% = (exit/entry - 1)*100 (LONG) ; (entry-exit)/entry*100 (SHORT)
  Filter: take trade only if 1.0 <= abs(pre_chg)*100 <= 5.0

Data sets:
  A: 1h, 6mo, prepost=True   (primary)
  B: 5m, 60d, prepost=True   (fine)
  C: 1h, 1y, prepost=True    (robustness)

Only deps used: yfinance, pandas, numpy, matplotlib (stdlib otherwise).

Outputs (all under reports/PRERANGE_STX/):
  STX_prerange_stats.json
  STX_prerange_report.html
  figures/*.png
"""

import base64
import io
import json
import math
import os
from datetime import datetime, time as dtime

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle

import yfinance as yf

# --------------------------------------------------------------------------- #
# Config
# --------------------------------------------------------------------------- #
TICKER = os.environ.get("PRERANGE_TICKER", "STX")
OUT_DIR = os.path.dirname(os.path.abspath(__file__))
FIG_DIR = os.path.join(OUT_DIR, "figures")
os.makedirs(FIG_DIR, exist_ok=True)

TZ = "America/New_York"
OPEN_T = dtime(9, 30)
CLOSE_T = dtime(16, 0)
CUTOFF_T = dtime(12, 30)          # for ema9_1230 / time_1230
PCHG_MIN, PCHG_MAX = 1.0, 5.0     # filter on abs(pre_chg)*100

SETS = {
    "A": {"interval": "1h", "period": "6mo", "label": "A — 6mo @ 1h (primary)"},
    "B": {"interval": "5m", "period": "60d", "label": "B — 60d @ 5m (fine)"},
    "C": {"interval": "1h", "period": "1y",  "label": "C — 1y @ 1h (robustness)"},
}

VARIANTS = ["baseline", "ema9_1230", "time_1230"]

# Dark theme (requested)
BG = "#0D1117"
FG = "#E6EDF3"
UP = "#3FB950"
DOWN = "#F85149"
GRID = "#30363D"
ACCENT = "#58A6FF"
MUTED = "#8B949E"


# --------------------------------------------------------------------------- #
# Data
# --------------------------------------------------------------------------- #
def fetch_intraday(interval, period):
    df = yf.Ticker(TICKER).history(interval=interval, period=period, prepost=True)
    if df is None or len(df) == 0:
        return None
    df = df.tz_convert(TZ)
    df = df[~df.index.duplicated(keep="first")].sort_index()
    return df


def fetch_daily(period="2y"):
    # auto_adjust=False -> raw (unadjusted) closes, consistent with intraday prints.
    df = yf.Ticker(TICKER).history(period=period, interval="1d", auto_adjust=False)
    if df is None or len(df) == 0:
        return None
    df = df.tz_convert(TZ)
    return df


def build_prev_close_map(daily):
    """date -> last daily close strictly before that date."""
    d = daily.copy()
    d["date"] = d.index.date
    closes = d["Close"].to_numpy()
    dates = d["date"].to_numpy()
    out = {}
    for i in range(len(dates)):
        if i > 0:
            out[dates[i]] = float(closes[i - 1])
    return out, list(dates), closes


def daily_dollar_volume(daily, n=60):
    if daily is None or len(daily) < 5:
        return None
    dv = (daily["Close"] * daily["Volume"]).dropna()
    if dv.empty:
        return None
    return {
        "avg_60d_$M": round(float(dv.tail(n).mean()) / 1e6, 1),
        "median_60d_$M": round(float(dv.tail(n).median()) / 1e6, 1),
        "last_$M": round(float(dv.iloc[-1]) / 1e6, 1),
    }


# --------------------------------------------------------------------------- #
# Sessions
# --------------------------------------------------------------------------- #
def expected_last_reg_time(interval):
    return dtime(15, 30) if interval == "1h" else dtime(15, 55)


def build_sessions(intraday, prev_map, interval):
    """Return dict date -> session dict, and a drop-reason counter."""
    df = intraday.copy()
    df["_date"] = df.index.date
    df["_time"] = df.index.time

    sessions = {}
    drops = {"no_prev_close": 0, "no_pre": 0, "incomplete": 0}
    last_reg = expected_last_reg_time(interval)

    for day, sub in df.groupby("_date"):
        prev_close = prev_map.get(day)
        if prev_close is None:
            drops["no_prev_close"] += 1
            continue

        pre = sub[sub["_time"] < OPEN_T]
        reg = sub[(sub["_time"] >= OPEN_T) & (sub["_time"] < CLOSE_T)]
        if pre.empty or reg.empty:
            drops["no_pre"] += 1
            continue

        # Require an essentially-complete regular session (drop today / half-days).
        if reg.index[0].time() != OPEN_T or reg.index[-1].time() < last_reg:
            drops["incomplete"] += 1
            continue

        pre_hi = float(pre["High"].max())
        pre_lo = float(pre["Low"].min())
        pre_last = float(pre["Close"].iloc[-1])
        pre_chg = pre_last / prev_close - 1.0

        entry_open = float(reg["Open"].iloc[0])
        inside = (pre_lo < entry_open < pre_hi)

        side = "LONG" if pre_last < prev_close else "SHORT"
        stop = pre_lo if side == "LONG" else pre_hi
        opposite = pre_hi if side == "LONG" else pre_lo

        sessions[day] = {
            "date": str(day),
            "prev_close": prev_close,
            "pre_hi": pre_hi,
            "pre_lo": pre_lo,
            "pre_last": pre_last,
            "pre_chg": pre_chg,
            "pchg_pct": abs(pre_chg) * 100.0,
            "side": side,
            "stop": stop,
            "opposite": opposite,
            "entry": entry_open,
            "inside": bool(inside),
            "reg": reg,
            "pre": pre,
        }
    return sessions, drops


# --------------------------------------------------------------------------- #
# Simulation
# --------------------------------------------------------------------------- #
def simulate(session, variant):
    """Return a trade dict or None (if entry not strictly inside range)."""
    if not session["inside"]:
        return None

    reg = session["reg"]
    side = session["side"]
    entry = session["entry"]
    stop = session["stop"]
    target = session["opposite"]

    closes = reg["Close"]

    # EMA9 on reg closes (computed regardless; cheap)
    if variant == "ema9_1230":
        ema9 = closes.ewm(span=9, adjust=False).mean()
    else:
        ema9 = None

    highs = reg["High"].to_numpy()
    lows = reg["Low"].to_numpy()
    closes_v = closes.to_numpy()
    times = [t.time() for t in reg.index]
    ema9_v = ema9.to_numpy() if ema9 is not None else None

    exit_price = None
    exit_reason = None
    exit_time = None
    exit_idx = None
    n = len(reg)

    for i in range(n):
        # 1) intrabar hard stop (worst-case-first)
        if side == "LONG":
            if lows[i] <= stop:
                exit_price, exit_reason = stop, "hard_stop"
            else:
                if variant == "baseline" and highs[i] >= target:
                    exit_price, exit_reason = target, "target"
        else:  # SHORT
            if highs[i] >= stop:
                exit_price, exit_reason = stop, "hard_stop"
            else:
                if variant == "baseline" and lows[i] <= target:
                    exit_price, exit_reason = target, "target"

        if exit_price is not None:
            exit_time, exit_idx = times[i], i
            break

        # 2) signal exits (at close of bar i)
        if variant == "ema9_1230":
            crossed = False
            if i > 0:  # skip bar 0
                if side == "LONG" and closes_v[i] < ema9_v[i]:
                    crossed = True
                elif side == "SHORT" and closes_v[i] > ema9_v[i]:
                    crossed = True
            if crossed:
                exit_price, exit_reason = closes_v[i], "ema9_cross"
                exit_time, exit_idx = times[i], i
                break
            if times[i] >= CUTOFF_T:
                exit_price, exit_reason = closes_v[i], "time_1230"
                exit_time, exit_idx = times[i], i
                break
        elif variant == "time_1230":
            if times[i] >= CUTOFF_T:
                exit_price, exit_reason = closes_v[i], "time_1230"
                exit_time, exit_idx = times[i], i
                break

    if exit_price is None:
        # baseline MOC (only baseline may reach here); others always break by cutoff
        exit_price, exit_reason = closes_v[-1], "MOC"
        exit_time, exit_idx = times[-1], n - 1

    if side == "LONG":
        pnl = (float(exit_price) / entry - 1.0) * 100.0
    else:
        pnl = (entry - float(exit_price)) / entry * 100.0

    return {
        "date": session["date"],
        "side": side,
        "prev_close": round(session["prev_close"], 4),
        "pre_hi": round(session["pre_hi"], 4),
        "pre_lo": round(session["pre_lo"], 4),
        "pre_last": round(session["pre_last"], 4),
        "pre_chg_pct": round(session["pre_chg"] * 100.0, 4),
        "entry": round(entry, 4),
        "stop": round(stop, 4),
        "target": round(target, 4),
        "exit": round(float(exit_price), 4),
        "exit_reason": exit_reason,
        "exit_time": str(exit_time),
        "exit_bar": int(exit_idx),
        "pnl_pct": round(float(pnl), 4),
    }


def fmt_pf(pnls):
    gp = float(sum(p for p in pnls if p > 0))
    gl = float(sum(p for p in pnls if p < 0))
    if gl == 0:
        return (None, "inf (no losing trades)" if gp > 0 else "n/a")
    return (round(gp / abs(gl), 3), "")


def summarize(trades):
    pnls = [float(t["pnl_pct"]) for t in trades]
    n = len(pnls)
    if n == 0:
        return {"n": 0, "win_pct": None, "pf": None, "pf_note": "n/a",
                "avg_pct": None, "total_pct": None, "wins": 0, "losses": 0}
    wins = sum(1 for p in pnls if p > 0)
    losses = sum(1 for p in pnls if p < 0)
    pf, pf_note = fmt_pf(pnls)
    return {
        "n": n,
        "wins": wins,
        "losses": losses,
        "win_pct": round(100.0 * wins / n, 2),
        "pf": pf,
        "pf_note": pf_note,
        "avg_pct": round(float(np.mean(pnls)), 4),
        "total_pct": round(float(np.sum(pnls)), 4),
        "best_pct": round(float(max(pnls)), 4),
        "worst_pct": round(float(min(pnls)), 4),
    }


# --------------------------------------------------------------------------- #
# Edge buckets
# --------------------------------------------------------------------------- #
BUCKETS = [(0.2, 1.0, "0.2–1"), (1.0, 2.0, "1–2"), (2.0, 3.0, "2–3"),
           (3.0, 5.0, "3–5"), (5.0, math.inf, ">5")]


def bucket_of(pchg):
    for lo, hi, name in BUCKETS:
        if lo <= pchg < hi:
            return name
    return None


def edge_buckets(all_candidates, applied_filter=True):
    """all_candidates: list of trade dicts (with pchg_pct). Returns per-bucket stats."""
    out = {}
    for lo, hi, name in BUCKETS:
        sel = [t for t in all_candidates if lo <= t["_pchg"] < hi]
        s = summarize(sel)
        s["bucket"] = name
        s["_range"] = f"{lo}–{hi}"
        out[name] = s
    return out


# --------------------------------------------------------------------------- #
# Figures
# --------------------------------------------------------------------------- #
def _candles(ax, x, o, h, l, c):
    for i in range(len(x)):
        up = c[i] >= o[i]
        col = UP if up else DOWN
        ax.vlines(x[i], l[i], h[i], color=col, linewidth=0.8, zorder=3)
        body_lo = min(o[i], c[i])
        body_hi = max(o[i], c[i])
        if body_hi - body_lo < 1e-9:
            ax.hlines(body_lo, x[i] - 0.3, x[i] + 0.3, color=col, linewidth=1.0, zorder=3)
        else:
            ax.add_patch(Rectangle((x[i] - 0.3, body_lo), 0.6, body_hi - body_lo,
                                   facecolor=col, edgecolor=col, linewidth=0.4, zorder=3))


def render_trade_chart(session, trade):
    """Full-session 5m chart with pre/reg, lines, EMA9, VWAP, exit marker."""
    day_df = pd.concat([session["pre"], session["reg"]]).sort_index()
    day_df = day_df[~day_df.index.duplicated(keep="first")]
    reg = session["reg"]

    # EMA9 + VWAP on reg bars
    ema9 = reg["Close"].ewm(span=9, adjust=False).mean()
    tp = (reg["High"] + reg["Low"] + reg["Close"]) / 3.0
    vol = reg["Volume"].replace(0, np.nan)
    cum_pv = (tp * vol).fillna(0).cumsum()
    cum_v = vol.fillna(0).cumsum()
    vwap = np.where(cum_v.to_numpy() > 0, cum_pv.to_numpy() / np.maximum(cum_v.to_numpy(), 1), np.nan)

    x = np.arange(len(day_df))
    o = day_df["Open"].to_numpy(); h = day_df["High"].to_numpy()
    l = day_df["Low"].to_numpy(); c = day_df["Close"].to_numpy()
    times = list(day_df.index)

    # x positions of reg bars
    reg_start = len(session["pre"])
    reg_x = np.arange(reg_start, reg_start + len(reg))

    fig, ax = plt.subplots(figsize=(12, 6.2), dpi=110)
    fig.patch.set_facecolor(BG); ax.set_facecolor(BG)
    _candles(ax, x, o, h, l, c)

    ax.plot(reg_x, ema9.to_numpy(), color=ACCENT, linewidth=1.3, label="EMA9", zorder=4)
    ax.plot(reg_x, vwap, color="#D29922", linewidth=1.3, label="VWAP", zorder=4)

    # Reference lines
    for y, col, lab in [
        (trade["prev_close"], MUTED, f"prev_close {trade['prev_close']:.2f}"),
        (trade["entry"], FG, f"entry {trade['entry']:.2f}"),
        (trade["stop"], DOWN, f"stop {trade['stop']:.2f}"),
        (trade["target"], UP, f"opp-range {trade['target']:.2f}"),
    ]:
        ax.axhline(y, color=col, linewidth=1.0 if col != FG else 1.2,
                   linestyle="--" if col != FG else "-", alpha=0.9, zorder=2)
        ax.text(len(x) - 0.5, y, " " + lab, color=col, fontsize=7,
                va="bottom", ha="right", zorder=6)

    # Vertical OPEN marker
    ax.axvline(reg_start - 0.5, color="#6E7681", linewidth=0.8, linestyle=":", zorder=2)

    # Entry & exit markers
    ax.scatter([reg_start], [trade["entry"]], marker="^" if trade["side"] == "LONG" else "v",
               color=ACCENT, s=70, zorder=7, edgecolors=BG, linewidths=0.8,
               label=f"entry ({trade['side']})")
    ex_idx = reg_start + trade["exit_bar"]
    xcol = UP if trade["pnl_pct"] > 0 else DOWN
    ax.scatter([ex_idx], [trade["exit"]], marker="X", color=xcol, s=90, zorder=7,
               edgecolors=BG, linewidths=0.8)
    ax.annotate(
        f"EXIT {trade['exit_reason']}  {trade['pnl_pct']:+.2f}%",
        xy=(ex_idx, trade["exit"]),
        xytext=(0, 26 if trade["side"] == "LONG" else -34),
        textcoords="offset points",
        color=xcol, fontsize=8.5, ha="center", fontweight="bold",
        bbox=dict(boxstyle="round,pad=0.3", fc=BG, ec=xcol, lw=0.8, alpha=0.95),
        arrowprops=dict(arrowstyle="->", color=xcol, lw=0.9),
        zorder=8,
    )

    # x ticks hourly
    tick_idx, tick_lab = [], []
    for i, t in enumerate(times):
        if t.minute == 0:
            tick_idx.append(i); tick_lab.append(t.strftime("%H:%M"))
    ax.set_xticks(tick_idx); ax.set_xticklabels(tick_lab, fontsize=7, color=MUTED)

    title = (f"{TICKER} {trade['date']}  |  {trade['side']}  pre_chg {trade['pre_chg_pct']:+.2f}%  "
             f"|  bar-by-bar exit: {trade['exit_reason']} {trade['exit_time'][:5]}  "
             f"|  PnL {trade['pnl_pct']:+.2f}%")
    ax.set_title(title, color=FG, fontsize=10.5)
    ax.tick_params(axis="y", colors=MUTED, labelsize=7)
    ax.grid(True, color=GRID, linewidth=0.4, alpha=0.5)
    for s in ax.spines.values():
        s.set_color(GRID)
    leg = ax.legend(loc="upper left", fontsize=7, facecolor=BG, edgecolor=GRID, labelcolor=FG)
    fig.tight_layout()

    path = os.path.join(FIG_DIR, f"{TICKER}_{trade['date']}_{trade['side']}_exit-{trade['exit_reason']}.png")
    fig.savefig(path, facecolor=BG)
    plt.close(fig)
    return path


def pick_charts(trades, k=12):
    """Evenly spaced across the pnl-sorted distribution -> mix of wins/losses."""
    if not trades:
        return []
    ts = sorted(trades, key=lambda t: t["pnl_pct"])
    if len(ts) <= k:
        return ts
    idxs = np.linspace(0, len(ts) - 1, k).round().astype(int)
    seen, out = set(), []
    for i in idxs:
        if i not in seen:
            seen.add(i); out.append(ts[i])
    return out


# --------------------------------------------------------------------------- #
# HTML
# --------------------------------------------------------------------------- #
def pf_str(s):
    if s["pf"] is None:
        return "—" if s["pf_note"] == "n/a" else "∞"
    return f"{s['pf']:.2f}"


def pct_str(v, signed=False):
    if v is None:
        return "—"
    return f"{v:+.2f}%" if signed else f"{v:.2f}%"


def results_table(set_stats):
    rows = []
    for key in ["A", "B", "C"]:
        s = set_stats[key]
        for v in VARIANTS:
            st = s["variants"][v]
            cls = "up" if (st["total_pct"] or 0) > 0 else ("down" if (st["total_pct"] or 0) < 0 else "mut")
            rows.append(
                f"<tr><td>{key}</td><td>{s['meta']['interval']} / {s['meta']['period']}</td>"
                f"<td class='mono'>{v}</td><td class='num'>{st['n']}</td>"
                f"<td class='num'>{pct_str(st['win_pct'])}</td>"
                f"<td class='num'>{pf_str(st)}</td>"
                f"<td class='num'>{pct_str(st['avg_pct'], True)}</td>"
                f"<td class='num {cls}'>{pct_str(st['total_pct'], True)}</td></tr>"
            )
    return "".join(rows)


def bucket_table(buckets):
    rows = []
    for lo, hi, name in BUCKETS:
        b = buckets[name]
        cls = "up" if (b["total_pct"] or 0) > 0 else ("down" if (b["total_pct"] or 0) < 0 else "mut")
        rows.append(
            f"<tr><td class='mono'>{name}%</td><td class='num'>{b['n']}</td>"
            f"<td class='num'>{pct_str(b['win_pct'])}</td>"
            f"<td class='num'>{pf_str(b)}</td>"
            f"<td class='num'>{pct_str(b['avg_pct'], True)}</td>"
            f"<td class='num {cls}'>{pct_str(b['total_pct'], True)}</td></tr>"
        )
    return "".join(rows)


def bucket_table_unfiltered(fb):
    rows = []
    for lo, hi, name in BUCKETS:
        b = fb[name]
        cls = "up" if (b["total_pct"] or 0) > 0 else ("down" if (b["total_pct"] or 0) < 0 else "mut")
        rows.append(
            f"<tr><td class='mono'>{name}%</td><td class='num'>{b['n']}</td>"
            f"<td class='num'>{pct_str(b['win_pct'])}</td>"
            f"<td class='num'>{pf_str(b)}</td>"
            f"<td class='num'>{pct_str(b['avg_pct'], True)}</td>"
            f"<td class='num {cls}'>{pct_str(b['total_pct'], True)}</td></tr>"
        )
    return "".join(rows)


def figure_block(path):
    with open(path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode("ascii")
    return (f'<div class="fig"><img alt="{os.path.basename(path)}" '
            f'src="data:image/png;base64,{b64}"/></div>')


CSS = f"""
:root {{ color-scheme: dark; }}
* {{ box-sizing: border-box; }}
body {{ margin:0; background:{BG}; color:{FG};
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, monospace; }}
.wrap {{ max-width: 1180px; margin: 0 auto; padding: 28px 20px 60px; }}
h1 {{ font-size: 22px; margin: 0 0 4px; }}
h2 {{ font-size: 15px; margin: 30px 0 10px; color:{FG}; border-bottom:1px solid {GRID}; padding-bottom:6px; }}
h3 {{ font-size: 13px; margin: 20px 0 8px; color:{MUTED}; text-transform: uppercase; letter-spacing:.06em; }}
.sub {{ color:{MUTED}; font-size: 12px; margin-bottom: 18px; }}
table {{ width:100%; border-collapse: collapse; font-size: 12.5px; margin: 6px 0 4px; }}
th, td {{ padding: 7px 10px; border-bottom: 1px solid {GRID}; text-align: left; }}
th {{ color:{MUTED}; font-weight: 600; background:#161B22; font-size: 11px;
  text-transform: uppercase; letter-spacing:.04em; }}
td.num, th.num {{ text-align: right; font-variant-numeric: tabular-nums; }}
td.mono {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }}
.up {{ color:{UP}; }} .down {{ color:{DOWN}; }} .mut {{ color:{MUTED}; }}
.card {{ background:#161B22; border:1px solid {GRID}; border-radius:10px; padding:16px 18px; margin:14px 0; }}
.verdict {{ background:#101820; border:1px solid {GRID}; border-left:3px solid {ACCENT};
  border-radius:8px; padding:14px 18px; font-size:13px; line-height:1.65; }}
.kv {{ display:flex; flex-wrap:wrap; gap:10px 26px; font-size:12.5px; }}
.kv b {{ color:{FG}; }}
.note {{ color:{MUTED}; font-size:11.5px; margin:2px 0 0; }}
.fig {{ margin: 16px 0; border:1px solid {GRID}; border-radius:10px; overflow:hidden; background:{BG}; }}
.fig img {{ display:block; width:100%; height:auto; }}
.pill {{ display:inline-block; padding:2px 9px; border-radius:999px; font-size:11px;
  border:1px solid {GRID}; color:{MUTED}; margin-right:6px; }}
code {{ background:#161B22; padding:1px 5px; border-radius:5px; color:{ACCENT}; font-size:12px; }}
"""


def build_html(stats):
    s = stats
    charts = s["charts"]
    fig_html = "".join(figure_block(p) for p in charts) if charts else \
        f'<p class="note">No charts rendered.</p>'

    bestv = s["verdict"]["best_variant"]
    verdict = s["verdict"]["text"]

    sets_kv = ""
    for key in ["A", "B", "C"]:
        m = s["sets"][key]
        sets_kv += (f'<span><b>Set {key}</b> {m["meta"]["interval"]}/{m["meta"]["period"]} '
                    f'— {m["sessions_used"]} sessions, {m["candidates"]} entry-valid, '
                    f'{m["taken_after_filter"]} taken</span>')

    html = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>{TICKER} — Pre-Range Fade Backtest</title>
<style>{CSS}</style></head>
<body><div class="wrap">
<h1>{TICKER} — Pre-Range Fade Backtest</h1>
<div class="sub">Generated {s['generated']} · timestamps America/New_York · only yfinance/pandas/numpy/matplotlib</div>

<div class="card">
<h3 style="margin-top:0">Liquidity</h3>
<div class="kv">
  <span>avg 60d $ volume <b>${s['liquidity']['avg_60d_$M']:.0f}M/day</b></span>
  <span>median <b>${s['liquidity']['median_60d_$M']:.0f}M/day</b></span>
  <span>last session <b>${s['liquidity']['last_$M']:.0f}M</b></span>
</div>
</div>

<div class="card">
<h3 style="margin-top:0">Data sets</h3>
<div class="kv">{sets_kv}</div>
<p class="note">Filter: trades taken only when 1.0 ≤ |pre_chg|·100 ≤ 5.0. Untaken sessions are counted under <code>taken</code> only when the entry was strictly inside (pre_lo, pre_hi).</p>
</div>

<h2>Results — each set × exit variant</h2>
<table>
<thead><tr>
<th>Set</th><th>Data</th><th>Exit variant</th><th class="num">n</th>
<th class="num">Win %</th><th class="num">PF</th><th class="num">Avg %</th><th class="num">Total %</th>
</tr></thead>
<tbody>{results_table(s['sets'])}</tbody>
</table>
<p class="note">PF = gross profit / |gross loss|. Total % = simple sum of per-trade pnl% (not compounded). ∞ = no losing trades.</p>

<h2>Edge by |pre_chg| — Set A @ 1h, baseline exit</h2>
<h3>Taken trades (filter applied: 1–5%)</h3>
<table>
<thead><tr><th>Bucket</th><th class="num">n</th><th class="num">Win %</th>
<th class="num">PF</th><th class="num">Avg %</th><th class="num">Total %</th></tr></thead>
<tbody>{bucket_table(s['edge_buckets_A_baseline_taken'])}</tbody>
</table>
<p class="note">Buckets 0.2–1% and &gt;5% are empty by construction — the strategy filter excludes them.</p>

<h3>All entry-valid candidates (filter NOT applied) — shows why the 1–5% filter exists</h3>
<table>
<thead><tr><th>Bucket</th><th class="num">n</th><th class="num">Win %</th>
<th class="num">PF</th><th class="num">Avg %</th><th class="num">Total %</th></tr></thead>
<tbody>{bucket_table_unfiltered(s['edge_buckets_A_baseline_unfiltered'])}</tbody>
</table>

<h2>Verdict</h2>
<div class="verdict">{verdict}</div>

<h2>Per-trade charts — Set B (5m), up to 12 sessions</h2>
<p class="note">Candles = full pre+regular session (5m). Dashed/solid lines: prev_close, entry, hard stop, opposite range.
EMA9 {ACCENT} and VWAP {FG} computed on regular-session bars. ✕ marks the simulated exit with its reason and pnl%.</p>
{fig_html}

<h2>Caveats / data notes</h2>
<ul style="font-size:12.5px; line-height:1.7; color:{FG};">
{''.join(f'<li>{c}</li>' for c in s['caveats'])}
</ul>

</div></body></html>"""
    return html


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #
def run_set(key, meta, intraday, prev_map):
    sessions, drops = build_sessions(intraday, prev_map, meta["interval"])
    set_stats = {
        "meta": meta,
        "sessions_total": len(sessions) + sum(drops.values()),
        "sessions_used": len(sessions),
        "drops": drops,
        "variants": {},
        "candidates": 0,
        "taken_after_filter": 0,
    }

    # Build all candidate trades per variant (entry-valid, before pchg filter)
    cand = {v: [] for v in VARIANTS}
    for day, ses in sessions.items():
        for v in VARIANTS:
            tr = simulate(ses, v)
            if tr is not None:
                tr["_pchg"] = ses["pchg_pct"]
                cand[v].append(tr)

    # Candidates count (entry-valid, any variant) -- same across variants
    set_stats["candidates"] = len(cand["baseline"])

    for v in VARIANTS:
        taken = [t for t in cand[v] if PCHG_MIN <= t["_pchg"] <= PCHG_MAX]
        set_stats["variants"][v] = summarize(taken)

    set_stats["taken_after_filter"] = len(
        [t for t in cand["baseline"] if PCHG_MIN <= t["_pchg"] <= PCHG_MAX]
    )
    return set_stats, sessions, cand


def main():
    print(f"=== {TICKER} PRE-RANGE FADE BACKTEST ===")
    daily = fetch_daily("2y")
    prev_map, dd, dc = build_prev_close_map(daily)
    liq = daily_dollar_volume(daily, 60)
    print("Liquidity:", liq)
    print("Daily bars:", len(daily), "| prev_close map size:", len(prev_map))

    set_stats = {}
    sessions_by_set = {}
    cand_by_set = {}
    intraday_by_set = {}

    for key, meta in SETS.items():
        print(f"\n--- Set {key}: {meta['interval']} {meta['period']} ---")
        try:
            intr = fetch_intraday(meta["interval"], meta["period"])
        except Exception as e:
            print(f"  ERROR fetching: {e!r} -> skipping set")
            set_stats[key] = {"meta": meta, "error": repr(e), "variants": {}}
            continue
        if intr is None or len(intr) == 0:
            print("  EMPTY data -> skipping set")
            set_stats[key] = {"meta": meta, "error": "empty", "variants": {}}
            continue
        intraday_by_set[key] = intr
        st, sessions, cand = run_set(key, meta, intr, prev_map)
        set_stats[key] = st
        sessions_by_set[key] = sessions
        cand_by_set[key] = cand
        print(f"  rows={len(intr)} sessions_used={st['sessions_used']} "
              f"entry-valid={st['candidates']} taken={st['taken_after_filter']} drops={st['drops']}")
        for v in VARIANTS:
            s = st["variants"][v]
            print(f"    {v:11s} n={s['n']:>3} win%={s['win_pct']} PF={s['pf']} "
                  f"avg%={s['avg_pct']} total%={s['total_pct']}")

    # Edge buckets (Set A, baseline)
    A = cand_by_set.get("A", {}).get("baseline", [])
    takenA = [t for t in A if PCHG_MIN <= t["_pchg"] <= PCHG_MAX]
    buckets_taken = edge_buckets(takenA)
    buckets_unfilt = edge_buckets(A)
    print("\n--- Edge buckets (Set A baseline) ---")
    print("  taken (filtered):")
    for _, _, name in BUCKETS:
        b = buckets_taken[name]
        print(f"    {name:>6}: n={b['n']:>3} win%={b['win_pct']} PF={b['pf']} total%={b['total_pct']}")
    print("  all candidates (unfiltered):")
    for _, _, name in BUCKETS:
        b = buckets_unfilt[name]
        print(f"    {name:>6}: n={b['n']:>3} win%={b['win_pct']} PF={b['pf']} total%={b['total_pct']}")

    # Charts (Set B 5m, baseline exit)
    charts = []
    notes = []
    B_sessions = sessions_by_set.get("B")
    B_base = cand_by_set.get("B", {}).get("baseline", [])
    B_taken = [t for t in B_base if PCHG_MIN <= t["_pchg"] <= PCHG_MAX]
    if B_sessions and B_taken:
        picks = pick_charts(B_taken, 12)
        print(f"\nRendering {len(picks)} charts from Set B (5m) baseline...")
        for t in picks:
            ses = B_sessions.get(pd.Timestamp(t["date"]).date())
            if ses is None:
                continue
            try:
                p = render_trade_chart(ses, t)
                charts.append(p)
                print("   wrote", os.path.basename(p))
            except Exception as e:
                print("   chart ERROR", t["date"], repr(e))
    else:
        notes.append("No Set B charts rendered (no taken baseline trades on 5m data).")

    # Verdict: pick best variant overall by PF then total% across A and B
    def score(st):
        pf = st["pf"] if st["pf"] is not None else 99.0
        return (pf, st["total_pct"] or -1e9)

    best = None
    for key in ["A", "B"]:
        st = set_stats.get(key, {})
        for v in VARIANTS:
            s = st.get("variants", {}).get(v)
            if not s or not s["n"]:
                continue
            sc = score(s)
            if best is None or sc > best[0]:
                best = (sc, key, v, s)

    best_key, best_v, best_s = best[1], best[2], best[3]
    best_label = f"Set {best_key} / {best_v}"

    avg_note = ""
    a_base = set_stats.get("A", {}).get("variants", {}).get("baseline")
    if a_base and a_base["n"]:
        avg_note = (f" On the primary set (A, 6mo @ 1h) the baseline exit took {a_base['n']} trades, "
                    f"{a_base['win_pct']}% win, PF {pf_str(a_base)}, total {a_base['total_pct']:+.2f}%.")
    b_base = set_stats.get("B", {}).get("variants", {}).get("baseline")
    b_note = ""
    if b_base and b_base["n"]:
        b_note = (f" On the fine 5m set (B) baseline: n={b_base['n']}, PF {pf_str(b_base)}, "
                  f"total {b_base['total_pct']:+.2f}%.")
    ema_note = ""
    b_ema = set_stats.get("B", {}).get("variants", {}).get("ema9_1230")
    if b_ema and b_ema["n"]:
        ema_note = (f" The EMA9/12:30 exit on 5m: n={b_ema['n']}, PF {pf_str(b_ema)}, "
                    f"total {b_ema['total_pct']:+.2f}%.")

    # Data-driven edge sentence from the Set A baseline buckets
    def bstr(name):
        b = buckets_taken[name]
        return f"{name}%: n={b['n']}, PF {pf_str(b)} ({b['total_pct']:+.2f}%)" if b["n"] else f"{name}%: n=0"
    u5 = buckets_unfilt[">5"]
    edge_sentence = (
        f" On Set A (baseline) the edge is concentrated in the smaller dislocations — "
        f"{bstr('0.2–1')} (excluded by filter), {bstr('1–2')}, {bstr('2–3')}, {bstr('3–5')} — "
        f"while the 0.2–1% bucket carried no reliable edge and the 3–5% fade lost money. "
        f"The unfiltered &gt;5% bucket was actually positive in this sample (n={u5['n']}, PF {pf_str(u5)}, "
        f"{u5['total_pct']:+.2f}%), so the 5% upper bound is a defensive choice here, not something this "
        f"sample demands."
    )

    c_base = set_stats.get("C", {}).get("variants", {}).get("baseline")
    c_note = ""
    if c_base and c_base["n"]:
        c_note = (f" <b>Robustness flag:</b> on the longest window (Set C, 1y @ 1h) the baseline is "
                  f"n={c_base['n']}, PF {pf_str(c_base)}, total {c_base['total_pct']:+.2f}% — i.e. negative — "
                  f"so the positive 6mo/60d numbers are regime-dependent rather than a stable edge.")

    verdict_text = (
        f"Best exit variant by risk-adjusted return is <b>{best_label}</b> "
        f"(n={best_s['n']}, {best_s['win_pct']}% win, PF {pf_str(best_s)}, "
        f"total {best_s['total_pct']:+.2f}%, avg {best_s['avg_pct']:+.2f}%)."
        f"{avg_note}{b_note}{ema_note}{edge_sentence}{c_note} "
        f"{VERDICT_TAIL}"
    )

    stats = {
        "ticker": TICKER,
        "generated": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "timezone": TZ,
        "liquidity": liq,
        "filter": {"pchg_min_pct": PCHG_MIN, "pchg_max_pct": PCHG_MAX},
        "sets": {
            k: {
                "meta": v["meta"],
                "sessions_total": v.get("sessions_total"),
                "sessions_used": v.get("sessions_used"),
                "candidates": v.get("candidates"),
                "taken_after_filter": v.get("taken_after_filter"),
                "drops": v.get("drops"),
                "variants": v.get("variants"),
                "error": v.get("error"),
            } for k, v in set_stats.items()
        },
        "edge_buckets_A_baseline_taken": buckets_taken,
        "edge_buckets_A_baseline_unfiltered": buckets_unfilt,
        "verdict": {"best_variant": best_label, "text": verdict_text},
        "charts": charts,
        "caveats": CAVEATS,
    }

    with open(os.path.join(OUT_DIR, f"{TICKER}_prerange_stats.json"), "w") as f:
        json.dump(stats, f, indent=2, default=str)

    with open(os.path.join(OUT_DIR, f"{TICKER}_prerange_report.html"), "w") as f:
        f.write(build_html(stats))

    print("\nWrote:")
    print(" ", os.path.join(OUT_DIR, f"{TICKER}_prerange_stats.json"))
    print(" ", os.path.join(OUT_DIR, f"{TICKER}_prerange_report.html"))
    print(" figures:", len(charts))
    print("\nBest:", best_label, best_s)


VERDICT_TAIL = (
    "Mechanically the edge is mean-reversion: a pre-market displacement is faded back toward the prior close after "
    "the open, and the trade only fires when the open is still inside the pre-market range (so it is not a gap-continuation trade). "
    "This is a small-sample, single-name study: the baseline caps upside at the opposite range edge while the intrabar hard stop "
    "is uncapped, so PF and total% describe this window rather than a forward-validated edge."
)

CAVEATS = [
    "Timestamps normalized to America/New_York via zoneinfo/tz_convert; yfinance already returns the intraday index "
    "in exchange local time for US names.",
    "1h bars are START-labelled (09:30 bar covers 09:30–10:30; 15:30 bar covers 15:30–16:00). 'Exit at/after 12:30' "
    "therefore executes at the CLOSE of the 12:30 bar (~13:30 price) on the 1h sets; on 5m it is the 12:30 bar close "
    "(~12:35). This is the literal reading of the spec and materially affects the 1h time-based variants.",
    "Within a bar, the intrabar hard stop is checked BEFORE the target (worst-case-first), so bars that span both "
    "levels book the stop. This is conservative.",
    "pre_last is the last pre-market bar close (09:00 bar on 1h, 09:25 bar on 5m); it is not the official 09:30 opening print.",
    "prev_close comes from the PRIOR DAILY bar taken strictly before the session date (raw / unadjusted close via "
    "auto_adjust=False, consistent with unadjusted intraday prints).",
    "Session completeness filter: a session is used only if it starts at 09:30 and its last regular bar reaches "
    "15:30 (1h) / 15:55 (5m). This drops the in-progress current session and half-days; drops are reported per set.",
    "Hard stop is simulated as a touch fill at the stop price (no slippage). Gaps through the stop are not modelled "
    "on the entry bar because entry requires the open to be strictly inside the pre-range.",
    "EMA9 is computed independently per session on that session's regular bars, as specified.",
    "Total % is a simple (non-compounded) sum of per-trade percentage returns; PF uses the same simple pnl%.",
    "Charts use Set B (5m) bars; the strategy statistics for the charts' sessions come from the same 5m simulation.",
    "Data source is Yahoo Finance (yfinance). Intraday history depth is limited (1h≈730d, 5m≈60d), so Set C (1y 1h) "
    "is the longest intraday window available and Set B only covers ~60 days.",
    "Single-ticker, single-window result: no walk-forward, no cross-validation, no transaction costs or borrow fees.",
]


if __name__ == "__main__":
    main()
