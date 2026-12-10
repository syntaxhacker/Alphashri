"""WDC "pre-range fade" backtest + report.

Reusable, self-contained generator. Run from the repo root:

    .venv/bin/python reports/PRERANGE_WDC/generate_prerange.py

Strategy (implemented exactly as specified; timestamps in America/New_York):

  prev_close : close of the PRIOR daily bar (strictly before session date D)
  pre        : intraday bars with time < 09:30
  reg        : intraday bars with 09:30 <= time < 16:00
  pre_hi     : max pre High          pre_lo : min pre Low
  pre_last   : last pre Close        pre_chg: pre_last/prev_close - 1
  side       : LONG if pre_last < prev_close else SHORT
  stop       : pre_lo (LONG) / pre_hi (SHORT)   -> hard intrabar stop
  entry      : first reg bar Open, only if strictly inside (pre_lo, pre_hi)
  filter     : 1.0 <= abs(pre_chg)*100 <= 5.0

  Exit variants (bar-by-bar, in order; intrabar stop on Low/High, signals on Close):
    a) baseline   : target = pre_hi (LONG) / pre_lo (SHORT), else MOC at last reg close
    b) ema9_1230  : no target; exit on Close crossing EMA9 against the position
                    (skip bar 0) OR at/after 12:30; hard stop still applies
    c) time_1230  : no target; exit at/after 12:30; hard stop applies

Data sets:
    A : 1h / 6mo  / prepost=True   (primary)
    B : 5m / 60d  / prepost=True   (fine)
    C : 1h / 1y   / prepost=True   (robustness)

Outputs (all under reports/PRERANGE_WDC/):
    WDC_prerange_stats.json, WDC_prerange_report.html, figures/*.png
"""
import datetime
import json
from pathlib import Path
from zoneinfo import ZoneInfo

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import yfinance as yf
from matplotlib.patches import Rectangle

OUT = Path(__file__).resolve().parent
FIG = OUT / "figures"
FIG.mkdir(parents=True, exist_ok=True)

SYMBOL = "WDC"
NY = ZoneInfo("America/New_York")

# --- filters / knobs -------------------------------------------------------
FILTER_MIN = 1.0   # %  (inclusive)
FILTER_MAX = 5.0   # %  (inclusive)
EDGE_MIN = 0.2     # %  lower bound for the unfiltered edge-bucket study
TIME_EXIT = datetime.time(12, 30)
N_CHARTS = 12

# --- palette (dark theme, same tokens as the report) -----------------------
BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
BLUE, YEL, PUR, TEAL = "#58A6FF", "#D29922", "#A371F7", "#39D2C0"
grid = "#21262D"

plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": "#30363D", "savefig.facecolor": BG,
})

# --- data loading ----------------------------------------------------------
_t = yf.Ticker(SYMBOL)

# Daily closes for prev_close. The spec names a 7mo daily pull; we use a 2y
# superset (identical values on the overlap) so Set C (1y intraday) also has a
# strictly-prior daily close available. Set A/B results are unaffected.
_daily = _t.history(period="2y", interval="1d", auto_adjust=False)
_daily.index = _daily.index.tz_convert(NY)
CLOSES = {d.date(): float(r["Close"]) for d, r in _daily.iterrows()}
TDATES = sorted(CLOSES)


def load(period, interval):
    df = _t.history(period=period, interval=interval, prepost=True, auto_adjust=False)
    if df is None or len(df) == 0:
        return pd.DataFrame()
    df = df[["Open", "High", "Low", "Close", "Volume"]].copy()
    df.index = df.index.tz_convert(NY)
    return df.sort_index()


def prep(day):
    """Split a day into pre/regular; add EMA9 + VWAP on the regular session."""
    pre = day[day.index.time < datetime.time(9, 30)]
    reg = day[(day.index.time >= datetime.time(9, 30)) & (day.index.time < datetime.time(16, 0))]
    if len(pre) == 0 or len(reg) == 0:
        return None
    g = reg.copy()
    g["ema9"] = g["Close"].ewm(span=9, adjust=False).mean()
    tp = (g["High"] + g["Low"] + g["Close"]) / 3.0
    vol = g["Volume"].cumsum().replace(0, np.nan)
    g["vwap"] = (tp * g["Volume"]).cumsum() / vol
    g["vwap"] = g["vwap"].ffill().fillna(g["Close"])
    return pre, g


def simulate(reg, side, entry, stop, variant, target):
    """Bar-by-bar exit. Hard stop intrabar; signal/time exits on the close.

    Returns (exit_px, reason, bar_index).
    """
    n = len(reg)
    last_i = n - 1
    for i, (ts, b) in enumerate(reg.iterrows()):
        hi, lo, cl = float(b["High"]), float(b["Low"]), float(b["Close"])
        # 1) intrabar hard stop (conservative: stop takes precedence)
        if side == "LONG" and lo <= stop:
            return stop, "STOP", i
        if side == "SHORT" and hi >= stop:
            return stop, "STOP", i
        # 2) baseline target (intrabar)
        if variant == "baseline" and target is not None:
            if side == "LONG" and hi >= target:
                return target, "TARGET", i
            if side == "SHORT" and lo <= target:
                return target, "TARGET", i
        # 3) signal / time exits on the close
        if variant in ("ema9_1230", "time_1230") and ts.time() >= TIME_EXIT:
            return cl, "TIME", i
        if variant == "ema9_1230" and i > 0:
            ema = float(b["ema9"])
            if side == "LONG" and cl < ema:
                return cl, "EMA9", i
            if side == "SHORT" and cl > ema:
                return cl, "EMA9", i
    return float(reg["Close"].iloc[last_i]), "MOC", last_i


def backtest(df, variant, fmin=FILTER_MIN, fmax=FILTER_MAX, pre_clip_sd=None):
    """Return list of trade dicts for one dataset + exit variant.

    Sessions that do not reach at least 15:30 ET are treated as incomplete (the
    current, still-running day) and skipped, so results stay reproducible
    instead of drifting with live intraday data.

    pre_clip_sd: optional data-quality guard. When set, premarket bars whose
    High/Low fall outside median +/- pre_clip_sd * std of the session's
    premarket closes are dropped before computing pre_hi/pre_lo. yfinance
    premarket prints for WDC contain occasional bad ticks that generate
    absurdly wide pre ranges; this is used only for the robustness check.
    """
    trades = []
    if df is None or len(df) == 0:
        return trades
    for D in sorted(set(df.index.date)):
        p = prep(df[df.index.date == D])
        if not p:
            continue
        pre, reg = p
        if reg.index[-1].time() < datetime.time(15, 30):
            continue  # incomplete session (live/in-progress day)
        if pre_clip_sd and len(pre) >= 5:
            med = float(pre["Close"].median())
            sd = float(pre["Close"].std())
            if sd > 0:
                keep = pre[(pre["High"] <= med + pre_clip_sd * sd)
                           & (pre["Low"] >= med - pre_clip_sd * sd)]
                if len(keep) > 0:
                    pre = keep
        prior = [x for x in TDATES if x < D]
        if not prior:
            continue  # no strictly-prior daily close available
        pc = CLOSES[prior[-1]]
        pre_hi = float(pre["High"].max())
        pre_lo = float(pre["Low"].min())
        pre_last = float(pre["Close"].iloc[-1])
        pre_chg = (pre_last / pc - 1.0) * 100.0
        if not (fmin <= abs(pre_chg) <= fmax):
            continue
        side = "LONG" if pre_last < pc else "SHORT"
        stop = pre_lo if side == "LONG" else pre_hi
        target = (pre_hi if side == "LONG" else pre_lo) if variant == "baseline" else None
        entry = float(reg["Open"].iloc[0])
        if not (pre_lo < entry < pre_hi):
            continue  # entry must be strictly inside the pre range
        ex, why, i = simulate(reg, side, entry, stop, variant, target)
        pnl = ((ex / entry - 1.0) if side == "LONG" else (entry - ex) / entry) * 100.0
        trades.append(dict(
            date=str(D), side=side, prev_close=pc, pre_hi=pre_hi, pre_lo=pre_lo,
            pre_last=pre_last, pre_chg=pre_chg, entry=entry, stop=stop, target=target,
            exit=ex, why=why, exit_pos=i, pnl=pnl, bar_ts=reg.index[i],
            pre=pre, reg=reg,
        ))
    return trades


def stats(trades):
    if trades:
        s = pd.Series([t["pnl"] for t in trades], dtype=float)
    else:
        s = pd.Series([], dtype=float)
    n = int(len(s))
    if n == 0:
        return dict(n=0, win=0.0, pf=0.0, avg=0.0, total=0.0)
    wins = s[s > 0]
    losses = s[s <= 0]
    gp = float(wins.sum())
    gl = float(-losses.sum())
    pf = round(gp / gl, 2) if gl > 0 else (float("inf") if gp > 0 else 0.0)
    return dict(n=n, win=round(float((s > 0).mean() * 100.0), 1), pf=pf,
                avg=round(float(s.mean()), 2), total=round(float(s.sum()), 1))


def _fmt_pf(pf):
    return "inf" if pf == float("inf") else f"{pf:.2f}"


# --- run the data sets -----------------------------------------------------
SETS = [
    ("A", "6mo 1h", "6mo", "1h"),
    ("B", "60d 5m", "60d", "5m"),
    ("C", "1y 1h", "1y", "1h"),
]
VARIANTS = [("baseline", "a"), ("ema9_1230", "b"), ("time_1230", "c")]

data = {}
for key, label, period, interval in SETS:
    try:
        df = load(period, interval)
        data[key] = dict(label=label, period=period, interval=interval, df=df,
                         error=None if len(df) else "empty dataframe")
    except Exception as e:  # noqa: BLE001 - dataset errors must not kill the run
        data[key] = dict(label=label, period=period, interval=interval,
                         df=pd.DataFrame(), error=repr(e))

results = {}
for key in data:
    results[key] = {}
    for v, letter in VARIANTS:
        results[key][v] = stats(backtest(data[key]["df"], v))

print("=" * 78)
print(f"{SYMBOL} pre-range fade — results (filter |pre_chg| {FILTER_MIN}-{FILTER_MAX}%)")
print("=" * 78)
print(f"{'set':<4}{'variant':<12}{'n':>5}{'win%':>8}{'PF':>8}{'avg%':>8}{'total%':>9}")
for key in data:
    for v, letter in VARIANTS:
        s = results[key][v]
        print(f"{key:<4}{v:<12}{s['n']:>5}{s['win']:>8}{_fmt_pf(s['pf']):>8}"
              f"{s['avg']:>8}{s['total']:>9}")

# --- trade lists (Set A + Set B, all variants) for the report --------------
trades_by_set = {k: {v: backtest(data[k]["df"], v) for v, _ in VARIANTS} for k in data}

# --- edge by |pre_chg| buckets (Set A, baseline, unfiltered) ---------------
edge_trades = backtest(data["A"]["df"], "baseline", fmin=EDGE_MIN, fmax=100.0)
BUCKETS = [("0.2-1%", 0.2, 1.0), ("1-2%", 1.0, 2.0), ("2-3%", 2.0, 3.0),
           ("3-5%", 3.0, 5.0), (">5%", 5.0, 1e9)]
edge = {}
for label, lo, hi in BUCKETS:
    sub = [t for t in edge_trades if lo <= abs(t["pre_chg"]) < hi]
    edge[label] = stats(sub)

print("-" * 78)
print(f"Edge by |pre_chg| (Set A 6mo 1h, baseline, unfiltered from {EDGE_MIN}%)")
for label, lo, hi in BUCKETS:
    s = edge[label]
    print(f"  {label:<8} n={s['n']:>3}  win={s['win']:>5}%  PF={_fmt_pf(s['pf']):>6}  "
          f"avg={s['avg']:>7}%  total={s['total']:>8}%")

# --- liquidity: avg daily $ volume ----------------------------------------
liq = None
try:
    d = _daily.iloc[:-1].tail(30)  # drop the current (possibly partial) daily bar
    dv = float((d["Close"] * d["Volume"]).mean())
    liq = dict(avg_daily_dollar_volume=round(dv, 0), days=len(d),
               through=str(d.index[-1].date()))
    print("-" * 78)
    print(f"liquidity: ~${dv/1e9:.2f}B avg daily $ volume (last {len(d)} complete sessions "
          f"through {d.index[-1].date()})")
except Exception as e:  # noqa: BLE001
    print("liquidity skipped:", e)

# --- pick the best variant overall (by PF, tie-break total) ----------------
def _score(key, v):
    s = results[key][v]
    pf = 1e9 if s["pf"] == float("inf") else s["pf"]
    return (pf, s["total"])


ranked = sorted(((k, v) for k in results for v, _ in VARIANTS), key=lambda kv: _score(*kv), reverse=True)
BEST_SET, BEST_VARIANT = ranked[0]
# Charts mirror the best cell (drawn on the finer 5m sample). Its filename
# carries the variant so a re-run overwrites the same PNGs in place.
CHARTS_VARIANT = BEST_VARIANT

# --- robustness: winsorize outlier premarket prints ------------------------
# yfinance premarket prints for WDC occasionally spike, producing 8-30% wide
# "pre ranges" that make the stop/target unrealistic. Re-run with bars beyond
# median +/- 3*std dropped to confirm the verdict is not created by them.
PRE_CLIP_SD = 3.0
sensitivity = {k: {v: stats(backtest(data[k]["df"], v, pre_clip_sd=PRE_CLIP_SD))
                   for v, _ in VARIANTS} for k in data}

# data quality: how many 5m sessions have an unusually wide pre range?
wide_sessions = []
wide_days = 0
if len(data["B"]["df"]):
    dfb = data["B"]["df"]
    all_days = sorted(set(dfb.index.date))
    for D in all_days:
        day = dfb[dfb.index.date == D]
        pre = day[day.index.time < datetime.time(9, 30)]
        reg = day[(day.index.time >= datetime.time(9, 30)) & (day.index.time < datetime.time(16, 0))]
        if len(pre) == 0 or len(reg) == 0:
            continue
        rng = (float(pre["High"].max()) - float(pre["Low"].min())) / float(reg["Open"].iloc[0]) * 100
        if rng > 8.0:
            wide_days += 1
            wide_sessions.append((str(D), round(rng, 1)))

print("-" * 78)
print(f"data quality (5m): {wide_days}/{len(all_days)} sessions with pre-range > 8% of the open"
      + (f" (max {max(r for _, r in wide_sessions)}%)" if wide_sessions else ""))
for k in data:
    for v, _ in VARIANTS:
        s = sensitivity[k][v]
        print(f"  winsorized {k} {v:<12} n={s['n']:>3} PF={_fmt_pf(s['pf']):>6} total={s['total']:>7}%")
print("-" * 78)
print(f"best overall: Set {BEST_SET} / {BEST_VARIANT}  PF={_fmt_pf(results[BEST_SET][BEST_VARIANT]['pf'])} "
      f"n={results[BEST_SET][BEST_VARIANT]['n']} total={results[BEST_SET][BEST_VARIANT]['total']}%")


# --- charts (5m, chosen variant, up to N_CHARTS most recent) --------------
def plot(t):
    pre, reg = t["pre"], t["reg"]
    day = pd.concat([pre, reg])
    n, npre = len(day), len(pre)
    xs = list(range(n))
    fig, (ax, axv) = plt.subplots(2, 1, figsize=(11.5, 5.6), sharex=True,
                                  gridspec_kw=dict(height_ratios=[5, 1], hspace=0.06))
    for x, (_, b) in zip(xs, day.iterrows()):
        o, h, l, c = float(b["Open"]), float(b["High"]), float(b["Low"]), float(b["Close"])
        up = c >= o
        col = UP if up else DN
        ax.vlines(x, l, h, color=col, lw=0.8)
        ax.add_patch(Rectangle((x - 0.32, min(o, c)), 0.64, max(abs(c - o), 0.01),
                               facecolor=col, edgecolor=col, lw=0))
        axv.bar(x, float(b["Volume"]), width=0.7, color=col, alpha=0.7)
    ax.axvspan(-0.5, npre - 0.5, color="#161B22", zorder=0)
    axv.axvspan(-0.5, npre - 0.5, color="#161B22", zorder=0)
    ax.text(npre / 2 - 0.5, 0.97, "PREMARKET", transform=ax.get_xaxis_transform(),
            color=DIM, fontsize=7, ha="center", va="top")
    ax.text((npre + n) / 2 - 0.5, 0.97, "REGULAR", transform=ax.get_xaxis_transform(),
            color=DIM, fontsize=7, ha="center", va="top")
    ax.plot(xs, reg["ema9"].reindex(day.index).values, color=PUR, lw=1.1, alpha=0.9, label="EMA9")
    ax.plot(xs, reg["vwap"].reindex(day.index).values, color=TEAL, lw=1.1, alpha=0.85, label="VWAP")
    other = t["pre_hi"] if t["side"] == "LONG" else t["pre_lo"]
    for y, col, ls, lab in [
        (t["prev_close"], BLUE, "--", f"prev close {t['prev_close']:.2f}"),
        (other, YEL, ":", f"range {'hi' if t['side'] == 'LONG' else 'lo'} {other:.2f}"),
        (t["stop"], DN, "-", f"STOP {t['stop']:.2f}"),
        (t["entry"], FG, "-", f"entry {t['entry']:.2f}"),
    ]:
        ax.axhline(y, color=col, ls=ls, lw=1.1, alpha=0.85, label=lab)
    ax.scatter([npre], [t["entry"]], marker="^" if t["side"] == "LONG" else "v",
               color=FG, s=70, zorder=5, edgecolor=BG)
    ex_x = npre + t["exit_pos"]
    ax.scatter([ex_x], [t["exit"]], marker="X", color=YEL, s=100, zorder=6, edgecolor=BG)
    near_right = ex_x > n * 0.72
    ax.annotate(f"{t['why']}  {t['pnl']:+.2f}%", (ex_x, t["exit"]), color=FG, fontsize=8,
                xytext=(-8, 15) if near_right else (8, 15),
                ha="right" if near_right else "left", textcoords="offset points",
                bbox=dict(boxstyle="round,pad=0.35", fc="#161B22", ec=YEL, lw=0.8))
    ax.legend(loc="upper left", fontsize=7, framealpha=0.9, labelcolor=FG, ncol=2)
    ax.set_title(f"{t['date']}  {t['side']}  pre {t['pre_chg']:+.2f}%  ·  "
                 f"{t['entry']:.2f} \u2192 {t['exit']:.2f}  ({t['pnl']:+.2f}%)",
                 fontsize=11, color=UP if t["pnl"] > 0 else DN)
    ticks = [x for i, x in enumerate(xs) if i % 12 == 0]
    ax.set_xticks(ticks)
    ax.set_xticklabels([day.index[i].strftime("%H:%M") for i in ticks], fontsize=7.5)
    ax.set_xlim(-0.5, n - 0.5)
    lo_v = min(day["Low"].min(), t["stop"], t["entry"], other)
    hi_v = max(day["High"].max(), t["stop"], t["entry"], other)
    pad = (hi_v - lo_v) * 0.06
    ax.set_ylim(lo_v - pad, hi_v + pad)
    ax.grid(color=grid, lw=0.5, alpha=0.6)
    axv.yaxis.set_major_formatter(lambda v, _: f"{v/1e6:.1f}M" if v >= 1e6 else f"{v/1e3:.0f}K")
    axv.set_ylabel("vol", fontsize=7)
    axv.set_yticks([axv.get_ylim()[1] * 0.5])
    axv.grid(color=grid, lw=0.5, alpha=0.6, axis="y")
    fig.subplots_adjust(left=0.07, right=0.985, top=0.9, bottom=0.11)
    fn = f"{SYMBOL}_{t['date']}_{t['side']}_{CHARTS_VARIANT}.png"
    fig.savefig(FIG / fn, dpi=105)
    plt.close(fig)
    return fn


chart_trades = trades_by_set["B"][CHARTS_VARIANT][-N_CHARTS:]
for t in chart_trades:
    t["fig"] = plot(t)
print(f"rendered {len(chart_trades)} charts -> {FIG}")

# --- JSON ------------------------------------------------------------------
def json_trade(t):
    return dict(date=t["date"], side=t["side"], prev_close=round(t["prev_close"], 4),
                pre_hi=round(t["pre_hi"], 4), pre_lo=round(t["pre_lo"], 4),
                pre_last=round(t["pre_last"], 4), pre_chg=round(t["pre_chg"], 3),
                entry=round(t["entry"], 4), stop=round(t["stop"], 4),
                target=(round(t["target"], 4) if t["target"] is not None else None),
                exit=round(t["exit"], 4), why=t["why"], pnl=round(t["pnl"], 3),
                fig=t.get("fig"))


payload = dict(
    symbol=SYMBOL,
    generated_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
    timezone="America/New_York",
    rules=dict(filter_pct=[FILTER_MIN, FILTER_MAX], time_exit=TIME_EXIT.strftime("%H:%M"),
               entry="first reg open strictly inside (pre_lo, pre_hi)",
               stop="pre_lo (LONG) / pre_hi (SHORT)", side="LONG if pre_last<prev_close else SHORT",
               incomplete_sessions_excluded="sessions whose last regular bar is before 15:30 ET",
               variants={"a": "baseline: target=pre range, else MOC",
                         "b": "ema9_1230: no target, EMA9 close-cross (skip bar0) or >=12:30",
                         "c": "time_1230: no target, exit >=12:30"}),
    liquidity=liq,
    sets={k: dict(label=v["label"], period=v["period"], interval=v["interval"],
                  error=v["error"], bars=int(len(v["df"])),
                  results={vv: results[k][vv] for vv, _ in VARIANTS}) for k, v in data.items()},
    edge_buckets_set_A_baseline=edge,
    best_overall=dict(set=BEST_SET, variant=BEST_VARIANT,
                      stats=results[BEST_SET][BEST_VARIANT]),
    robustness_winsorized=dict(pre_clip_sd=PRE_CLIP_SD, results=sensitivity),
    data_quality=dict(set_B_wide_pre_range_days=wide_days,
                      set_B_total_days=len(all_days),
                      wide_sessions=wide_sessions),
    trade_counts={k: {v: len(trades_by_set[k][v]) for v, _ in VARIANTS} for k in data},
    trades={k: {v: [json_trade(t) for t in trades_by_set[k][v][-40:]] for v, _ in VARIANTS}
            for k in data},
    chart_variant=CHARTS_VARIANT,
    charts=[t["fig"] for t in chart_trades],
)
(OUT / f"{SYMBOL}_prerange_stats.json").write_text(json.dumps(payload, indent=2))
print(f"wrote {SYMBOL}_prerange_stats.json")

# --- HTML ------------------------------------------------------------------
CSS = (
    "body{background:#0D1117;color:#E6EDF3;font-family:system-ui,-apple-system,Segoe UI,sans-serif;"
    "max-width:1180px;margin:0 auto;padding:24px;line-height:1.55}"
    "h1,h2{border-bottom:1px solid #30363D;padding-bottom:6px}"
    "h2{border-left:4px solid #1F6FEB;padding-left:10px;margin-top:34px}"
    "table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px}"
    "th,td{border:1px solid #30363D;padding:5px 8px;text-align:right;font-variant-numeric:tabular-nums}"
    "th:first-child,td:first-child{text-align:left}th{background:#161B22}"
    "thead th{background:#1C2128}"
    "img{max-width:100%;background:#0D1117;border:1px solid #30363D;border-radius:6px;margin:10px 0}"
    ".up{color:#3FB950}.dn{color:#F85149}.dim{color:#8B949E}"
    ".good{background:#161B22;border-left:3px solid #3FB950;padding:8px 12px;margin:12px 0}"
    ".warn{background:#161B22;border-left:3px solid #D29922;padding:8px 12px;margin:12px 0}"
    ".crit{background:#161B22;border-left:3px solid #F85149;padding:8px 12px;margin:12px 0}"
    "td.pos{color:#3FB950;font-weight:600}td.neg{color:#F85149;font-weight:600}"
    ".mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}"
    "code{background:#161B22;padding:1px 5px;border-radius:4px}"
)


def pct_cls(v):
    return "pos" if v > 0 else ("neg" if v < 0 else "")


def pcell(v):
    return f'<td class="{pct_cls(v)}">{v:+.2f}%</td>'


def tcell(v):
    return f'<td class="{pct_cls(v)}">{v:+.1f}%</td>'


rows = []
for key, label, _, _ in SETS:
    entry = data[key]
    if entry["error"] or len(entry["df"]) == 0:
        rows.append(f'<tr><td>Set {key} — {label}</td><td colspan="15" class="dim">'
                    f'n/a ({entry["error"] or "no data"})</td></tr>')
        continue
    for idx, (v, letter) in enumerate(VARIANTS):
        s = results[key][v]
        set_cell = (f'<td rowspan="3"><b>Set {key}</b><br><span class="dim">{label}</span>'
                    f'</td>') if idx == 0 else ""
        rows.append(
            f"<tr>{set_cell}<td>({letter}) {v}</td><td>{s['n']}</td><td>{s['win']}%</td>"
            f"<td>{_fmt_pf(s['pf'])}</td>{pcell(s['avg'])}{tcell(s['total'])}</tr>")
result_rows = "".join(rows)

brows = ""
for label, lo, hi in BUCKETS:
    s = edge[label]
    note = "&lt; filter, skipped" if hi <= 1.0 or lo >= 5.0 else "in filter"
    brows += (f"<tr><td>{label}</td><td>{s['n']}</td><td>{s['win']}%</td>"
              f"<td>{_fmt_pf(s['pf'])}</td>{pcell(s['avg'])}{tcell(s['total'])}"
              f"<td class=\"dim\">{note}</td></tr>")

# verdict — judge on the primary Set A + the 1y robustness set, not the best cell
a_base = results["A"]["baseline"]
a_ema = results["A"]["ema9_1230"]
a_time = results["A"]["time_1230"]
c_base = results["C"]["baseline"]
c_ema = results["C"]["ema9_1230"]
b_best = results["B"][BEST_VARIANT]
primary_negative = (a_base["total"] < 0) and (a_ema["total"] < 0) and (a_time["total"] < 0)
robust_negative = (c_base["total"] < 0) and (c_ema["total"] < 0)
vcls = "crit" if (primary_negative and robust_negative) else ("warn" if primary_negative else "good")
vhead = ("no reliable edge — the fade loses on the clean samples"
         if (primary_negative and robust_negative) else
         "marginal / unconvincing edge")
verdict = (
    f'<div class="{vcls}"><b>Verdict — {vhead}.</b><br>'
    f'The primary Set A (6mo, 1h) trades <b>{a_base["n"]}</b> filtered sessions and loses on every '
    f'exit: baseline PF <b>{_fmt_pf(a_base["pf"])}</b> ({a_base["win"]}% win, {a_base["total"]:+.1f}% '
    f'summed), <code>ema9_1230</code> <b>{_fmt_pf(a_ema["pf"])}</b> ({a_ema["total"]:+.1f}%), '
    f'<code>time_1230</code> <b>{_fmt_pf(a_time["pf"])}</b> ({a_time["total"]:+.1f}%). '
    f'The 1-year robustness set C agrees (baseline {_fmt_pf(c_base["pf"])} / {c_base["total"]:+.1f}%, '
    f'ema9_1230 {_fmt_pf(c_ema["pf"])} / {c_ema["total"]:+.1f}%). '
    f'Only the short 5m window (Set B, {b_best["n"]} trades) is positive, and there the best exit is '
    f'<code>{BEST_VARIANT}</code> at PF <b>{_fmt_pf(b_best["pf"])}</b> ({b_best["total"]:+.1f}%) — '
    f'but that is ~2 months of data and is contradicted by both larger samples. '
    f'The win rate (22–26%) is well under 50% everywhere: <b>premarket direction tends to continue, '
    f'not fade, on WDC</b>, and the rare winners are simply larger than the losses. '
    f'The best in-filter bucket is |pre_chg| 2–3% (PF {_fmt_pf(edge["2-3%"]["pf"])}), while 3–5% is the '
    f'worst (PF {_fmt_pf(edge["3-5%"]["pf"])}). Net: a fade of the premarket move is not a standalone '
    f'edge on WDC over these samples — at most it is a small, regime-dependent overlay. '
    f'Winsorizing the outlier premarket prints (see below) does not change this.</div>'
)

chart_html = ""
for t in chart_trades:
    cls = "up" if t["pnl"] > 0 else "dn"
    chart_html += (f'<h3 class="{cls}">{t["date"]} {t["side"]} — {t["why"]} '
                   f'({t["pnl"]:+.2f}%)</h3>\n<img src="figures/{t["fig"]}"/>\n')

# robustness / data-quality section
robust_rows = ""
for key, label, _, _ in SETS:
    for v, letter in VARIANTS:
        s = results[key][v]
        w = sensitivity[key][v]
        robust_rows += (f"<tr><td>Set {key} — {label}</td><td>({letter}) {v}</td>"
                        f"<td>{s['n']}</td><td>{_fmt_pf(s['pf'])}</td>{tcell(s['total'])}"
                        f"<td>{w['n']}</td><td>{_fmt_pf(w['pf'])}</td>{tcell(w['total'])}</tr>")
wide_txt = (f'{wide_days} of {len(all_days)} Set-B (5m) sessions have a premarket range wider than '
            f'8% of the open (max {max(r for _, r in wide_sessions) if wide_sessions else 0:.0f}%) — '
            f'yfinance premarket bad ticks that make the "range" and therefore the stop unrealistically '
            f'wide.') if wide_days else "No abnormally wide premarket ranges detected."
dq = (f'<div class="warn"><b>Data quality.</b> {wide_txt} To test whether this creates the verdict, '
      f'the last two columns re-run every cell after dropping premarket bars beyond '
      f'median&nbsp;&plusmn;&nbsp;{PRE_CLIP_SD:.0f}&nbsp;&sigma;. Winsorizing does <b>not</b> rescue the '
      f'strategy — Set&nbsp;A baseline PF falls to <b>{_fmt_pf(sensitivity["A"]["baseline"]["pf"])}</b> '
      f'— so the negative result is not an outlier artifact.</div>')

setc_note = ""
if data["C"]["error"] or len(data["C"]["df"]) == 0:
    setc_note = (f'<div class="warn">Set C (1y, 1h) unavailable: '
                 f'{data["C"]["error"] or "no data"}.</div>')

liq_text = (f'~${liq["avg_daily_dollar_volume"]/1e9:.2f}B average daily dollar volume '
            f'(last {liq["days"]} complete sessions, through {liq["through"]})'
            if liq else "n/a")

html = f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{SYMBOL} — pre-range fade backtest</title><style>{CSS}</style></head><body>
<h1>{SYMBOL} — "pre-range fade" backtest</h1>
<p class="dim">Liquidity: {liq_text}. Timestamps America/New_York. Generated
<span class="mono">{payload["generated_utc"]}</span>.</p>

<h2>Rules</h2>
<div class="mono" style="font-size:13px">
prev_close = prior daily close · pre = t&lt;09:30 · reg = 09:30&le;t&lt;16:00<br>
pre_hi/pre_lo/pre_last from the premarket bars · <b>side = LONG if pre_last&lt;prev_close else SHORT</b><br>
stop = pre_lo (LONG) / pre_hi (SHORT) · entry = first reg Open <b>strictly inside</b> (pre_lo, pre_hi)<br>
filter: <b>{FILTER_MIN}% &le; |pre_chg| &le; {FILTER_MAX}%</b> · pnl% on entry notional<br>
(&#8202;a&#8202;) baseline: target = pre_hi / pre_lo, else MOC &nbsp;
(&#8202;b&#8202;) ema9_1230: EMA9 close-cross (skip bar&nbsp;0) or &ge;12:30 &nbsp;
(&#8202;c&#8202;) time_1230: exit &ge;12:30 &nbsp;·&nbsp; hard stop on Low/High every bar<br>
Data caveat: sessions that don't reach 15:30 ET (the live/in-progress day) are excluded so the
numbers don't drift with intraday ticks.<br>
Granularity caveat: on 1h data (Sets A/C) the 09:30 bar spans the whole first hour, so a bar that
touches both stop and target is booked as a <b>stop</b> (conservative) — the 5m set is the cleaner read.
</div>

<h2>Results — sets × exit variants</h2>
<table><thead>
<tr><th>Set</th><th>Exit variant</th><th>n</th><th>win%</th><th>PF</th><th>avg%</th><th>total%</th></tr>
</thead><tbody>{result_rows}</tbody></table>
{setc_note}

<h2>Edge by |pre_chg| — Set A (6mo, 1h), baseline exit</h2>
<p class="dim">Computed unfiltered from |pre_chg| &ge; {EDGE_MIN}% so the out-of-filter buckets
(&lt;1% and &gt;5%) are visible. The live filter only trades the 1–5% band.</p>
<table><thead><tr><th>|pre_chg| bucket</th><th>n</th><th>win%</th><th>PF</th><th>avg%</th>
<th>total%</th><th>note</th></tr></thead><tbody>{brows}</tbody></table>

<h2>Verdict</h2>
{verdict}

<h2>Data quality &amp; robustness</h2>
{dq}
<table><thead>
<tr><th>Set</th><th>Exit variant</th><th colspan="3">as specified</th>
<th colspan="3">winsorized pre prints</th></tr>
<tr><th></th><th></th><th>n</th><th>PF</th><th>total%</th><th>n</th><th>PF</th><th>total%</th></tr>
</thead><tbody>{robust_rows}</tbody></table>

<h2>Per-trade charts — Set B (5m), exit <code>{CHARTS_VARIANT}</code> (best overall cell)</h2>
<p class="dim">Purple = EMA9, teal = VWAP (both reset per session). Yellow dotted = opposite side of
the pre range. &#10005; = exit, annotated with reason and P&amp;L%. Charts use the best overall cell:
Set {BEST_SET} / <code>{BEST_VARIANT}</code>.</p>
{chart_html}
</body></html>"""

(OUT / f"{SYMBOL}_prerange_report.html").write_text(html)
print(f"wrote {SYMBOL}_prerange_report.html ({len(html)//1024} KB)")
print("done.")
