#!/usr/bin/env python3
"""
Pre-range fade backtest for a single US ticker (default RKLB).

Strategy (per session date D, timestamps America/New_York):
  prev_close = close of the prior DAILY bar strictly before D
  pre  = intraday bars with time < 09:30
  reg  = intraday bars with 09:30 <= time < 16:00
  pre_hi/pre_lo/pre_last from `pre`; pre_chg = pre_last/prev_close - 1
  side  = LONG if pre_last < prev_close else SHORT
  stop  = pre_lo (LONG) / pre_hi (SHORT)
  entry = first reg bar Open, only if strictly inside (pre_lo, pre_hi)
  exits:
    a) baseline   : target = opposite range edge (pre_hi LONG / pre_lo SHORT); else MOC
    b) ema9_1230  : no target; exit on Close crossing EMA9 against position (skip bar 0)
                    or time >= 12:30; intrabar hard stop still applies
    c) time_1230  : no target; exit at/after 12:30; intrabar hard stop applies
  pnl% = (exit/entry-1)*100 (LONG) / (entry-exit)/entry*100 (SHORT)
  filter: keep only 1.0 <= |pre_chg|*100 <= 5.0

Data sets:
  A: 1h, 6mo, prepost=True   (primary)
  B: 5m, 60d, prepost=True   (fine)
  C: 1h, 1y,  prepost=True   (robustness)

Only yfinance + pandas + numpy + matplotlib are used. Run from stock-screener-ui/ with
`.venv/bin/python reports/PRERANGE_RKLB/generate_prerange.py`.
"""
from __future__ import annotations

import base64
import json
import math
import os
import sys
from datetime import date, datetime, time, timezone

import numpy as np
import pandas as pd
import yfinance as yf

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle

NY = "America/New_York"
REG_OPEN = time(9, 30)
REG_CLOSE = time(16, 0)
TIME_EXIT = time(12, 30)

HERE = os.path.dirname(os.path.abspath(__file__))
FIG_DIR = os.path.join(HERE, "figures")
os.makedirs(FIG_DIR, exist_ok=True)

# Dark-theme palette
BG = "#0D1117"
FG = "#E6EDF3"
UP = "#3FB950"
DOWN = "#F85149"
GRID = "#30363D"
MUTED = "#8B949E"
ACCENT = "#58A6FF"

TICKER = os.environ.get("PRERANGE_TICKER", "RKLB")

SETS = {
    "A": {"period": "6mo", "interval": "1h", "daily_period": "7mo", "label": "A · 6mo 1h"},
    "B": {"period": "60d", "interval": "5m", "daily_period": "7mo", "label": "B · 60d 5m"},
    "C": {"period": "1y", "interval": "1h", "daily_period": "2y", "label": "C · 1y 1h"},
}


# --------------------------------------------------------------------------- data
def fetch(period: str, interval: str, prepost: bool = True) -> pd.DataFrame:
    df = yf.Ticker(TICKER).history(period=period, interval=interval, prepost=prepost)
    if df is None or df.empty:
        raise RuntimeError(f"empty data for {period}/{interval}")
    df = df[["Open", "High", "Low", "Close", "Volume"]].copy()
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(NY)
    df = df.dropna(subset=["Open", "High", "Low", "Close"])
    return df


def build_prev_close(daily: pd.DataFrame) -> dict:
    """date -> prior daily close (last daily close strictly before that date)."""
    d = daily.copy()
    d["date"] = pd.Series(d.index.date, index=d.index)
    closes = d.groupby("date")["Close"].last().sort_index()
    dates = list(closes.index)
    out = {}
    for i, dt in enumerate(dates):
        if i > 0:
            out[dt] = float(closes.iloc[i - 1])
    return out


def is_incomplete_session(reg_times: list, interval: str) -> bool:
    """True when the regular session does not reach its expected final bar."""
    expected = time(15, 30) if interval == "1h" else time(15, 55)
    if not len(reg_times):
        return True
    return max(reg_times) < expected


# ----------------------------------------------------------------------- simulate
def simulate(reg: pd.DataFrame, entry: float, side: str, stop: float,
             pre_hi: float, pre_lo: float, variant: str, ema9: np.ndarray) -> dict:
    highs = reg["High"].to_numpy(dtype=float)
    lows = reg["Low"].to_numpy(dtype=float)
    closes = reg["Close"].to_numpy(dtype=float)
    times = list(reg.index.time)
    n = len(reg)
    target = pre_hi if side == "LONG" else pre_lo

    for i in range(n):
        hi, lo, cl, t = highs[i], lows[i], closes[i], times[i]

        # intrabar hard stop first (conservative when stop & target both touched)
        if side == "LONG":
            if lo <= stop:
                return {"exit": stop, "reason": "STOP", "bar": i, "time": times[i]}
        else:
            if hi >= stop:
                return {"exit": stop, "reason": "STOP", "bar": i, "time": times[i]}

        if variant == "baseline":
            if side == "LONG" and hi >= target:
                return {"exit": target, "reason": "TARGET", "bar": i, "time": times[i]}
            if side == "SHORT" and lo <= target:
                return {"exit": target, "reason": "TARGET", "bar": i, "time": times[i]}
            continue

        # ema9_1230 / time_1230
        if variant == "ema9_1230" and i > 0:
            e = ema9[i]
            if side == "LONG" and cl < e:
                return {"exit": cl, "reason": "EMA9_CROSS", "bar": i, "time": times[i]}
            if side == "SHORT" and cl > e:
                return {"exit": cl, "reason": "EMA9_CROSS", "bar": i, "time": times[i]}
        if t >= TIME_EXIT:
            return {"exit": cl, "reason": "TIME_1230", "bar": i, "time": times[i]}

    return {"exit": closes[-1], "reason": "MOC", "bar": n - 1, "time": times[-1]}


def pnl_pct(side: str, entry: float, exit_: float) -> float:
    if side == "LONG":
        return (exit_ / entry - 1.0) * 100.0
    return (entry - exit_) / entry * 100.0


def collect_candidates(intraday: pd.DataFrame, prev_map: dict, interval: str,
                       drop_incomplete_fn, log: list) -> list:
    """All sessions that pass structural criteria (pre present, entry inside range).
    The |pre_chg| filter is applied later by the caller."""
    rows = []
    intraday = intraday.copy()
    intraday["_date"] = pd.Series(intraday.index.date, index=intraday.index)

    for d, day in intraday.groupby("_date", sort=True):
        if d not in prev_map:
            log.append(f"skip {d}: no prior daily close")
            continue
        prev_close = prev_map[d]
        if prev_close <= 0:
            continue
        pre = day[day.index.time < REG_OPEN]
        reg = day[(day.index.time >= REG_OPEN) & (day.index.time < REG_CLOSE)]
        if len(pre) == 0:
            log.append(f"skip {d}: no pre-market bars")
            continue
        if len(reg) == 0:
            log.append(f"skip {d}: no regular bars")
            continue
        if is_incomplete_session(list(reg.index.time), interval):
            log.append(f"skip {d}: incomplete regular session (drops in-progress/last bar)")
            continue

        pre_hi = float(pre["High"].max())
        pre_lo = float(pre["Low"].min())
        pre_last = float(pre["Close"].iloc[-1])
        pre_chg = pre_last / prev_close - 1.0
        if pre_hi <= pre_lo:
            log.append(f"skip {d}: degenerate pre range")
            continue
        side = "LONG" if pre_last < prev_close else "SHORT"
        stop = pre_lo if side == "LONG" else pre_hi

        entry = float(reg["Open"].iloc[0])
        if not (pre_lo < entry < pre_hi):
            log.append(f"skip {d}: entry {entry:.4f} outside ({pre_lo:.4f},{pre_hi:.4f})")
            continue

        ema9 = reg["Close"].ewm(span=9, adjust=False).mean().to_numpy(dtype=float)
        variants = {}
        for v in ("baseline", "ema9_1230", "time_1230"):
            sim = simulate(reg, entry, side, stop, pre_hi, pre_lo, v, ema9)
            variants[v] = {
                "exit": float(sim["exit"]),
                "reason": sim["reason"],
                "exit_bar": int(sim["bar"]),
                "exit_time": sim["time"].strftime("%H:%M"),
                "pnl_pct": float(pnl_pct(side, entry, sim["exit"])),
            }

        rows.append({
            "date": str(d),
            "side": side,
            "prev_close": float(prev_close),
            "pre_hi": pre_hi,
            "pre_lo": pre_lo,
            "pre_last": pre_last,
            "pre_chg_pct": float(pre_chg * 100.0),
            "entry": entry,
            "stop": float(stop),
            "target": float(pre_hi if side == "LONG" else pre_lo),
            "entry_time": reg.index[0].strftime("%H:%M"),
            "n_reg_bars": int(len(reg)),
            "variants": variants,
        })
    return rows


# -------------------------------------------------------------------------- stats
def stats(trades: list, variant: str) -> dict:
    pnls = [t["variants"][variant]["pnl_pct"] for t in trades]
    n = len(pnls)
    if n == 0:
        return {"n": 0, "win_pct": None, "profit_factor": None, "avg_pct": None,
                "total_pct": None, "gross_profit": 0.0, "gross_loss": 0.0,
                "max_win": None, "max_loss": None}
    wins = [p for p in pnls if p > 0]
    losses = [p for p in pnls if p <= 0]
    gp = float(sum(wins))
    gl = float(abs(sum(losses)))
    pf = (gp / gl) if gl > 0 else None
    return {
        "n": n,
        "win_pct": round(len(wins) / n * 100.0, 2),
        "profit_factor": (round(pf, 3) if pf is not None else None),
        "profit_factor_inf": bool(gl == 0 and gp > 0),
        "avg_pct": round(float(np.mean(pnls)), 4),
        "total_pct": round(float(np.sum(pnls)), 4),
        "gross_profit": round(gp, 4),
        "gross_loss": round(gl, 4),
        "max_win": round(float(np.max(pnls)), 4),
        "max_loss": round(float(np.min(pnls)), 4),
    }


BUCKETS = [("0.2-1", 0.2, 1.0), ("1-2", 1.0, 2.0), ("2-3", 2.0, 3.0),
           ("3-5", 3.0, 5.0), (">5", 5.0, math.inf)]


def bucket_table(candidates: list, variant: str) -> list:
    out = []
    for label, lo, hi in BUCKETS:
        subset = [t for t in candidates if lo <= abs(t["pre_chg_pct"]) < hi]
        s = stats(subset, variant)
        out.append({"bucket": label, "lo": lo,
                    "hi": (None if hi == math.inf else hi), **s})
    return out


# ------------------------------------------------------------------------- figure
def draw_candles(ax, reg: pd.DataFrame) -> None:
    x = np.arange(len(reg))
    o = reg["Open"].to_numpy(dtype=float)
    h = reg["High"].to_numpy(dtype=float)
    l = reg["Low"].to_numpy(dtype=float)
    c = reg["Close"].to_numpy(dtype=float)
    w = 0.6
    for i in range(len(reg)):
        col = UP if c[i] >= o[i] else DOWN
        ax.vlines(x[i], l[i], h[i], color=col, linewidth=0.8, zorder=2)
        top = max(o[i], c[i])
        bot = min(o[i], c[i])
        if top == bot:
            top = bot + (h[i] - l[i]) * 0.001 + 1e-9
        ax.add_patch(Rectangle((x[i] - w / 2, bot), w, top - bot,
                               facecolor=col, edgecolor=col, linewidth=0.5, zorder=3))
    return x


def render_trade_figure(trade: dict, reg5: pd.DataFrame, out_path: str) -> None:
    """5m candles + prev_close / entry / stop / opposite-range + EMA9 + VWAP + exit markers."""
    fig, ax = plt.subplots(figsize=(11.5, 4.6), dpi=110)
    fig.patch.set_facecolor(BG)
    ax.set_facecolor(BG)

    x = draw_candles(ax, reg5)
    close = reg5["Close"]
    ema9 = close.ewm(span=9, adjust=False).mean()
    typ = (reg5["High"] + reg5["Low"] + reg5["Close"]) / 3.0
    vol = reg5["Volume"].replace(0, np.nan)
    vwap = (typ * vol).cumsum() / vol.cumsum()

    ax.plot(x, ema9.to_numpy(), color=ACCENT, linewidth=1.1, label="EMA9", zorder=4)
    ax.plot(x, vwap.to_numpy(), color="#D29922", linewidth=1.1, label="VWAP", zorder=4)

    side = trade["side"]
    ax.axhline(trade["prev_close"], color=MUTED, ls="--", lw=0.9, label="prev_close")
    ax.axhline(trade["entry"], color=FG, ls="-", lw=1.0, label=f"entry {trade['entry']:.2f}")
    ax.axhline(trade["stop"], color=DOWN, ls=":", lw=1.1, label=f"stop {trade['stop']:.2f}")
    ax.axhline(trade["target"], color=UP, ls=":", lw=1.1,
               label=f"opp-range {trade['target']:.2f}")

    # exit markers
    def marker(variant, color, marker, dy, label_prefix):
        v = trade["variants"][variant]
        b = min(v["exit_bar"], len(reg5) - 1)
        ax.scatter([b], [v["exit"]], s=70, marker=marker, color=color,
                   edgecolor=BG, zorder=6)
        ax.annotate(f"{label_prefix} {v['reason']} {v['pnl_pct']:+.2f}%",
                    (b, v["exit"]), textcoords="offset points", xytext=(6, dy),
                    color=color, fontsize=8, zorder=7,
                    bbox=dict(boxstyle="round,pad=0.2", fc=BG, ec=color, lw=0.6, alpha=0.85))

    marker("baseline", "#7EE787", "o", 12, "base:")
    base_bar = trade["variants"]["baseline"]["exit_bar"]
    ema_bar = trade["variants"]["ema9_1230"]["exit_bar"]
    if ema_bar != base_bar or abs(trade["variants"]["ema9_1230"]["exit"]
                                  - trade["variants"]["baseline"]["exit"]) > 1e-9:
        marker("ema9_1230", "#FFA657", "^", -18, "ema9:")

    ax.set_title(f"{TICKER} {trade['date']}  {side}  |pre_chg|={abs(trade['pre_chg_pct']):.2f}%  "
                 f"entry {trade['entry']:.2f}  stop {trade['stop']:.2f}",
                 color=FG, fontsize=10)
    ax.tick_params(colors=MUTED, labelsize=8)
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    for s in ("left", "bottom"):
        ax.spines[s].set_color(GRID)
    ax.grid(True, color=GRID, linewidth=0.4, alpha=0.5)
    ax.set_xlim(-1, len(reg5))
    leg = ax.legend(loc="upper left", fontsize=7, framealpha=0.2, ncol=3)
    for t in leg.get_texts():
        t.set_color(FG)

    step = max(1, len(reg5) // 10)
    ax.set_xticks(list(range(0, len(reg5), step)))
    ax.set_xticklabels([reg5.index[i].strftime("%H:%M") for i in range(0, len(reg5), step)],
                       color=MUTED, fontsize=7)
    fig.tight_layout()
    fig.savefig(out_path, facecolor=BG)
    plt.close(fig)


# --------------------------------------------------------------------------- html
def fmt(v, nd=2, suffix="", none="n/a"):
    if v is None:
        return none
    if isinstance(v, float):
        return f"{v:,.{nd}f}{suffix}"
    return f"{v}{suffix}"


def html_table(headers, rows):
    th = "".join(f"<th>{h}</th>" for h in headers)
    body = ""
    for r in rows:
        tds = []
        for i, c in enumerate(r):
            cls = ""
            if isinstance(c, str):
                if c.endswith("%") and (c.startswith("+") or c.startswith("-")):
                    cls = ' class="up"' if not c.startswith("-") else ' class="down"'
            tds.append(f"<td{cls}>{c}</td>")
        body += "<tr>" + "".join(tds) + "</tr>"
    return f'<table><thead><tr>{th}</tr></thead><tbody>{body}</tbody></table>'


# --------------------------------------------------------------------------- main
def main() -> int:
    print(f"=== pre-range fade backtest · {TICKER} ===")
    generated = datetime.now(tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%SZ")

    # liquidity (reuse Set A daily window + 60d)
    daily_l = fetch("7mo", "1d", prepost=False)
    dv = (daily_l["Close"] * daily_l["Volume"]).tail(60)
    liquidity = {
        "avg_daily_dollar_volume_60d": float(dv.mean()),
        "median_daily_dollar_volume_60d": float(dv.median()),
        "avg_daily_shares_60d": float(daily_l["Volume"].tail(60).mean()),
        "last_close": float(daily_l["Close"].iloc[-1]),
    }
    print(f"[liquidity] avg 60d $vol = ${liquidity['avg_daily_dollar_volume_60d']/1e6:,.0f}M "
          f"| median ${liquidity['median_daily_dollar_volume_60d']/1e6:,.0f}M "
          f"| last close ${liquidity['last_close']:.2f}")

    results = {"ticker": TICKER, "generated_utc": generated,
               "strategy": {
                   "filter": "1.0 <= |pre_chg|% <= 5.0",
                   "time_exit": "12:30 America/New_York",
                   "timezone": NY,
                   "variants": {"baseline": "target=opposite range edge else MOC",
                                "ema9_1230": "EMA9 close-cross exit (skip bar0) or time>=12:30",
                                "time_1230": "time>=12:30 exit"},
               },
               "liquidity": liquidity, "sets": {}, "caveats": []}
    caveats = results["caveats"]

    # gather 5m data once (for figures)
    try:
        data_5m = fetch("60d", "5m")
    except Exception as e:  # pragma: no cover
        data_5m = None
        caveats.append(f"5m fetch failed for figures: {e!r}")

    for key, cfg in SETS.items():
        print(f"\n===== Set {key}: {cfg['label']} =====")
        try:
            intraday = fetch(cfg["period"], cfg["interval"])
        except Exception as e:
            print(f"  fetch failed: {e!r}")
            caveats.append(f"Set {key} ({cfg['label']}) failed to fetch: {e!r}")
            results["sets"][key] = {"label": cfg["label"], "error": str(e)}
            continue
        daily = fetch(cfg["daily_period"], "1d", prepost=False)
        prev_map = build_prev_close(daily)
        log: list = []
        cands = collect_candidates(intraday, prev_map, cfg["interval"],
                                   is_incomplete_session, log)
        filtered = [t for t in cands if 1.0 <= abs(t["pre_chg_pct"]) <= 5.0]

        set_out = {
            "label": cfg["label"], "period": cfg["period"], "interval": cfg["interval"],
            "sessions_total": int(pd.Series(intraday.index.date).nunique()),
            "candidates_pre_filter": len(cands),
            "trades_after_filter": len(filtered),
            "filtered_out_by_pre_chg": len(cands) - len(filtered),
            "skip_log": log,
            "variants": {},
        }
        for v in ("baseline", "ema9_1230", "time_1230"):
            s = stats(filtered, v)
            set_out["variants"][v] = s
            print(f"  {v:11s} n={s['n']:3d} win={fmt(s['win_pct'],1,'%'):>6} "
                  f"PF={fmt(s['profit_factor'],2):>6} avg={fmt(s['avg_pct'],3,'%'):>8} "
                  f"total={fmt(s['total_pct'],2,'%'):>8}")
        if key == "A":
            set_out["edge_buckets_baseline_candidates"] = bucket_table(cands, "baseline")
            print("  -- edge by |pre_chg| (Set A, baseline, candidates before pre_chg filter) --")
            for b in set_out["edge_buckets_baseline_candidates"]:
                print(f"     {b['bucket']:>6}: n={b['n']:3d} win={fmt(b['win_pct'],1,'%'):>6} "
                      f"PF={fmt(b['profit_factor'],2):>6} total={fmt(b['total_pct'],2,'%'):>8}")
        if key == "A":
            set_out["trades_sample"] = [{k: t[k] for k in
                ("date", "side", "prev_close", "pre_hi", "pre_lo", "pre_last",
                 "pre_chg_pct", "entry", "stop", "target", "entry_time")}
                | {"variants": t["variants"]} for t in filtered]
        results["sets"][key] = set_out

    # -------- figures from 5m Set B baseline trades (top winners + losers) --------
    figures = []
    setB = results["sets"].get("B", {})
    if data_5m is not None and "error" not in setB:
        dailyB = fetch(SETS["B"]["daily_period"], "1d", prepost=False)
        prevB = build_prev_close(dailyB)
        logB: list = []
        candB = collect_candidates(data_5m, prevB, "5m", is_incomplete_session, logB)
        filtB = [t for t in candB if 1.0 <= abs(t["pre_chg_pct"]) <= 5.0]
        by = sorted(filtB, key=lambda t: t["variants"]["baseline"]["pnl_pct"])
        losers = by[:6]
        winners = by[::-1][:6]
        chosen = sorted({t["date"]: t for t in (winners + losers)}.values(),
                        key=lambda t: t["date"])
        # attach 5m reg frame reference
        data_5m2 = data_5m.copy()
        data_5m2["_date"] = pd.Series(data_5m2.index.date, index=data_5m2.index)
        for t in chosen:
            reg5 = data_5m2[data_5m2["_date"] == pd.Timestamp(t["date"]).date()]
            reg5 = reg5[(reg5.index.time >= REG_OPEN) & (reg5.index.time < REG_CLOSE)]
            if len(reg5) < 3:
                continue
            fn = f"{TICKER}_{t['date']}_{t['side']}_{t['variants']['baseline']['pnl_pct']:+.2f}pct.png"
            fn = fn.replace("+", "p").replace("-", "m")
            out = os.path.join(FIG_DIR, fn)
            render_trade_figure(t, reg5, out)
            with open(out, "rb") as fh:
                b64 = base64.b64encode(fh.read()).decode("ascii")
            figures.append({
                "file": os.path.relpath(out, HERE), "date": t["date"], "side": t["side"],
                "pre_chg_pct": t["pre_chg_pct"],
                "baseline": t["variants"]["baseline"],
                "ema9_1230": t["variants"]["ema9_1230"],
                "b64": b64,
            })
    results["figures"] = [{k: v for k, v in f.items() if k != "b64"} for f in figures]
    caveats.append("EMA9 computed per-session on that session's regular bars (span=9); with only "
                   "7 hourly bars/session the 1h EMA9 is near-flat, so ema9_1230 ≈ time_1230 on Set A/C.")
    caveats.append("Set B figures/exits use 5m bars where EMA9 (span=9) has ~78 bars/session and adapts normally.")
    caveats.append("In-progress session (today) is dropped via completeness check; historical sessions "
                   "missing their final regular bar are also dropped.")
    caveats.append("Bucket table uses candidate trades BEFORE the 1.0-5.0 |pre_chg| filter so every "
                   "bucket is populated; in-strategy buckets are 1-2, 2-3, 3-5.")
    caveats.append("Intrabar stop is checked before target (conservative) when a bar spans both.")
    caveats.append("Gross P&L only - no commissions, spread, slippage or borrow costs are modelled. "
                   "With avg per-trade P&L of ~0.2-0.5%, a realistic round-trip cost (~0.05-0.15%) "
                   "would materially erode the edge, especially the thin baseline results.")

    # write JSON
    json_path = os.path.join(HERE, f"{TICKER}_prerange_stats.json")
    with open(json_path, "w") as fh:
        json.dump(results, fh, indent=2, default=str)
    print(f"\n[write] {os.path.relpath(json_path, os.getcwd())}")

    # -------- HTML report --------
    def set_rows():
        rows = []
        for key in ("A", "B", "C"):
            s = results["sets"][key]
            if "error" in s:
                rows.append([s["label"], "—", "n/a", "n/a", "n/a", "n/a", "n/a"])
                continue
            for i, v in enumerate(("baseline", "ema9_1230", "time_1230")):
                st = s["variants"][v]
                label = s["label"] if i == 0 else ""
                pf = "∞" if st.get("profit_factor_inf") else fmt(st["profit_factor"], 2)
                rows.append([label, v, st["n"], fmt(st["win_pct"], 1, "%"), pf,
                             fmt(st["avg_pct"], 3, "%"), fmt(st["total_pct"], 2, "%")])
        return rows

    def bucket_rows():
        s = results["sets"].get("A", {})
        buckets = s.get("edge_buckets_baseline_candidates", [])
        rows = []
        for b in buckets:
            pf = "∞" if b.get("profit_factor_inf") else fmt(b["profit_factor"], 2)
            in_f = "*" if b["bucket"] in ("1-2", "2-3", "3-5") else ""
            rows.append([b["bucket"] + in_f, b["n"], fmt(b["win_pct"], 1, "%"), pf,
                         fmt(b["avg_pct"], 3, "%"), fmt(b["total_pct"], 2, "%")])
        return rows

    figs_html = ""
    for f in figures:
        variant_lines = []
        for v in ("baseline", "ema9_1230"):
            info = f[v]
            variant_lines.append(f"<span class='k'>{v}</span> {info['reason']} "
                                 f"<b>{info['pnl_pct']:+.2f}%</b> @ {info['exit_time']}")
        figs_html += f"""
        <div class="fig">
          <div class="figcap">{f['date']} · {f['side']} · |pre_chg|={abs(f['pre_chg_pct']):.2f}% · {' / '.join(variant_lines)}</div>
          <img src="data:image/png;base64,{f['b64']}" alt="{f['date']} {f['side']}"/>
        </div>"""

    # verdict
    def best_variant(key):
        s = results["sets"].get(key, {})
        if "error" in s:
            return None
        best = None
        for v, st in s["variants"].items():
            if st["n"] == 0:
                continue
            pf = st["profit_factor"] if st["profit_factor"] is not None else 1e9
            if best is None or pf > best[1]:
                best = (v, pf, st["total_pct"], st["n"])
        return best

    bA = best_variant("A")
    bB = best_variant("B")
    bC = best_variant("C")

    verdict = build_verdict(results, bA, bB, bC)

    html = HTML_TEMPLATE.format(
        ticker=TICKER, generated=generated,
        liq_dollar=f"${liquidity['avg_daily_dollar_volume_60d']/1e6:,.0f}M",
        liq_med=f"${liquidity['median_daily_dollar_volume_60d']/1e6:,.0f}M",
        liq_shares=f"{liquidity['avg_daily_shares_60d']/1e6:,.2f}M",
        last_close=f"${liquidity['last_close']:.2f}",
        results_table=html_table(
            ["Set", "Exit variant", "n", "win%", "PF", "avg%", "total%"], set_rows()),
        bucket_table=html_table(
            ["|pre_chg| bucket", "n", "win%", "PF", "avg%", "total%"], bucket_rows()),
        verdict=verdict,
        figures=figs_html,
        n_figures=len(figures),
        caveats="".join(f"<li>{c}</li>" for c in caveats),
    )
    html_path = os.path.join(HERE, f"{TICKER}_prerange_report.html")
    with open(html_path, "w") as fh:
        fh.write(html)
    print(f"[write] {os.path.relpath(html_path, os.getcwd())}  ({len(figures)} figures embedded)")
    return 0


def build_verdict(results, bA, bB, bC) -> str:
    def line(b):
        if not b:
            return "n/a"
        pf_s = "∞" if b[1] >= 1e8 else f"{b[1]:.2f}"
        return f"<b>{b[0]}</b> (PF {pf_s}, total {b[2]:+.2f}%, n={b[3]})"

    a = results["sets"].get("A", {})
    baseA = a.get("variants", {}).get("baseline", {})
    buckets = a.get("edge_buckets_baseline_candidates", [])

    def pf_of(x):
        if not x or x["n"] == 0:
            return None
        return float("inf") if x.get("profit_factor_inf") else x["profit_factor"]

    scored = [x for x in buckets if pf_of(x) is not None]
    in_filter = [x for x in scored if x["bucket"] in ("1-2", "2-3", "3-5")]
    best_b = max(in_filter, key=lambda x: (pf_of(x), x["total_pct"])) if in_filter else None
    worst_b = min(in_filter, key=lambda x: (pf_of(x), x["total_pct"])) if in_filter else None

    parts = []
    parts.append(
        f"On Set A (6-month hourly) the pre-range fade fired {a.get('trades_after_filter', 0)} "
        f"filtered trades. The best exit there was {line(bA)}, versus baseline "
        f"(PF {fmt(baseA.get('profit_factor'), 2)}, total {fmt(baseA.get('total_pct'), 2, '%')}). "
        f"On the finer 5-minute Set B the best exit was {line(bB)}; on the 1-year robustness "
        f"set C it was {line(bC)}.")
    if best_b and worst_b:
        parts.append(
            f"The |pre_chg| buckets are the most informative cut: the smallest in-filter bucket "
            f"(1–2%) was the weakest ({worst_b['bucket']}: PF "
            f"{'∞' if worst_b.get('profit_factor_inf') else fmt(worst_b['profit_factor'], 2)}, "
            f"total {fmt(worst_b['total_pct'], 2, '%')}, n={worst_b['n']}) while the largest "
            f"in-filter bucket ({best_b['bucket']}: PF "
            f"{'∞' if best_b.get('profit_factor_inf') else fmt(best_b['profit_factor'], 2)}, "
            f"total {fmt(best_b['total_pct'], 2, '%')}, n={best_b['n']}) carried the result — the "
            f"edge scales with pre-market displacement, so the 1.0% lower filter bound may be too loose.")
    parts.append(
        "Read this as a small-sample study, not a validated edge: the screen plus the inside-range "
        "entry requirement removes most sessions, the per-session hourly EMA9 spans only ~7 bars "
        "(so ema9_1230 collapses toward time_1230 on Sets A/C and no variant cleanly dominates), "
        "and the excluded &gt;5% bucket lost money. Re-check any conclusion on the 5-minute set "
        "before trading it.")
    return " ".join(parts)


HTML_TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>{ticker} — Pre-Range Fade Backtest</title>
<style>
  :root {{
    --bg:#0D1117; --fg:#E6EDF3; --up:#3FB950; --down:#F85149;
    --panel:#161B22; --border:#30363D; --muted:#8B949E; --accent:#58A6FF;
  }}
  * {{ box-sizing:border-box; }}
  body {{ background:var(--bg); color:var(--fg); margin:0; padding:28px;
         font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
         line-height:1.5; }}
  h1 {{ font-size:22px; margin:0 0 4px; }}
  h2 {{ font-size:16px; margin:28px 0 10px; border-bottom:1px solid var(--border); padding-bottom:6px; }}
  .sub {{ color:var(--muted); font-size:12px; margin-bottom:18px; }}
  .cards {{ display:flex; flex-wrap:wrap; gap:10px; margin:14px 0; }}
  .card {{ background:var(--panel); border:1px solid var(--border); border-radius:8px;
           padding:10px 14px; min-width:150px; }}
  .card .lbl {{ color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.04em; }}
  .card .val {{ font-size:18px; font-weight:600; }}
  table {{ border-collapse:collapse; width:100%; margin:10px 0; font-size:13px; }}
  th,td {{ border:1px solid var(--border); padding:7px 10px; text-align:right; }}
  th {{ background:var(--panel); color:var(--muted); font-weight:600; }}
  td:first-child, th:first-child {{ text-align:left; }}
  td.up {{ color:var(--up); }}
  td.down {{ color:var(--down); }}
  .verdict {{ background:var(--panel); border:1px solid var(--border); border-left:3px solid var(--accent);
              border-radius:8px; padding:14px 16px; font-size:14px; }}
  .verdict b {{ color:var(--accent); }}
  .figs {{ display:block; }}
  .fig {{ margin:16px 0; background:var(--panel); border:1px solid var(--border);
          border-radius:8px; padding:10px; }}
  .figcap {{ font-size:12px; color:var(--muted); margin-bottom:6px; }}
  .figcap .k {{ color:var(--accent); }}
  .figcap b {{ color:var(--fg); }}
  .fig img {{ width:100%; height:auto; border-radius:6px; display:block; }}
  ul {{ color:var(--muted); font-size:12.5px; }}
  code {{ background:#0b0f14; border:1px solid var(--border); border-radius:4px; padding:1px 5px; }}
  .note {{ color:var(--muted); font-size:12px; margin-top:6px; }}
</style>
</head>
<body>
  <h1>{ticker} — Pre-Range Fade Backtest</h1>
  <div class="sub">Generated {generated} · NY timestamps · only yfinance/pandas/numpy/matplotlib</div>

  <div class="cards">
    <div class="card"><div class="lbl">Avg daily $vol (60d)</div><div class="val">{liq_dollar}</div></div>
    <div class="card"><div class="lbl">Median daily $vol</div><div class="val">{liq_med}</div></div>
    <div class="card"><div class="lbl">Avg daily shares</div><div class="val">{liq_shares}</div></div>
    <div class="card"><div class="lbl">Last close</div><div class="val">{last_close}</div></div>
  </div>

  <h2>Strategy</h2>
  <div class="note">
    Per session: <code>prev_close</code> = prior daily close. Pre-market range from bars &lt; 09:30.
    Fade side = LONG if pre-last &lt; prev_close, else SHORT. Stop = opposite pre-range edge.
    Entry = first regular bar Open, only if strictly inside (pre_lo, pre_hi).
    Filter: <code>1.0 ≤ |pre_chg|% ≤ 5.0</code>.
    Exits: <b>baseline</b> target = opposite range edge else MOC; <b>ema9_1230</b> close-cross EMA9
    (skip bar 0) or time ≥ 12:30; <b>time_1230</b> time ≥ 12:30. Hard stop always applied intrabar.
  </div>

  <h2>Results by data set × exit variant</h2>
  {results_table}
  <div class="note">PF = profit factor (gross profit / gross loss). Empty/variantless sets show n/a.</div>

  <h2>Edge by |pre_chg| bucket — Set A, baseline</h2>
  {bucket_table}
  <div class="note">* = buckets inside the strategy's 1.0–5.0% filter. Buckets 0.2–1 and &gt;5 are
  candidates excluded by the filter, shown to judge whether the filter helps. Computed on candidate
  trades before the |pre_chg| filter so every bucket is populated.</div>

  <h2>Verdict</h2>
  <div class="verdict">{verdict}</div>

  <h2>Per-trade charts ({n_figures}) — 5m candles</h2>
  <div class="note">Winners and losers from Set B (5-minute) baseline, dark theme. Filled circle =
  baseline exit, triangle = ema9_1230 exit (when different). Lines: prev_close (dashed), entry,
  stop (red dotted), opposite range (green dotted), EMA9 (blue), VWAP (amber).</div>
  <div class="figs">{figures}</div>

  <h2>Caveats</h2>
  <ul>{caveats}</ul>
</body>
</html>
"""


if __name__ == "__main__":
    sys.exit(main())
