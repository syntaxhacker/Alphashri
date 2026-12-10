"""Nifty options-buying timing EDA — master report builder.

Universe: last 20 COMPLETE sessions from sessions.csv (canonical).
Recomputes every headline stat from primary bars (agents' JSONs are cross-checks).
Output: reports/NIFTY_TIMING/ (HTML self-contained + MD + CSVs + figures/).
"""
import base64
import io
import json
import math
from datetime import timedelta
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.patches as patches
import numpy as np
import pandas as pd

BASE = Path(__file__).resolve().parent
DATA = BASE / ".." / ".." / "experiments" / "data" / "nifty_timing"
OUT = BASE
FIG = OUT / "figures"
FIG.mkdir(exist_ok=True)

BG, FG, GRID, UP, DN = "#0D1117", "#E6EDF3", "#30363D", "#3FB950", "#F85149"
# Candle colors (UP green / DN red) are reserved for per-day candle bodies/wicks only.
# Every summary/statistics chart uses STAT_* (blue/amber/gray) so stats never
# collide with candle semantics. OR band is amber-translucent (not gray) so it
# stands apart from gridlines; VWAP stays blue.
STAT_POS, STAT_NEG, STAT_NEU = "#58A6FF", "#D29922", "#8B949E"
OR_BAND, VWAP_COL = "#D29922", "#58A6FF"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": FG, "ytick.color": FG,
                     "axes.edgecolor": GRID, "grid.color": GRID, "font.size": 9})


def wilson(p, n, z=1.96):
    if n == 0:
        return (0.0, 0.0)
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return round(max(0, (c - m) / d), 3), round(min(1, (c + m) / d), 3)


def fig_b64(fig, name=None):
    if name:
        fig.savefig(FIG / f"{name}.png", dpi=110, bbox_inches="tight")
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=110, bbox_inches="tight")
    plt.close(fig)
    return base64.b64encode(buf.getvalue()).decode()


def savefig(fig, name):
    return fig_b64(fig, name)


# ---------------- load ----------------
sess = pd.read_csv(DATA / "sessions.csv", parse_dates=["date"])
sess["date"] = pd.to_datetime(sess["date"]).dt.date
uni = sess[sess["complete"] == True].tail(20)  # noqa: E712
DATES = list(uni["date"])
print("universe:", DATES[0], "->", DATES[-1], len(DATES))

bars = pd.read_csv(DATA / "nifty_5m_20s.csv", index_col=0, parse_dates=True)
bars.index = pd.to_datetime(bars.index).tz_convert("Asia/Kolkata")
bars = bars[[d in set(DATES) for d in bars.index.date]]
ctx = pd.read_csv(DATA / "daily_context.csv", parse_dates=["date"])
ctx["date"] = pd.to_datetime(ctx["date"]).dt.date
ctx = ctx.set_index("date").to_dict("index")

IMGS = {}


def day_df(d):
    return bars[[x == d for x in bars.index.date]].between_time("09:15", "15:30")


def ohlc(day):
    return (day["Open"].iloc[0], day["High"].max(), day["Low"].min(), day["Close"].iloc[-1])


# ---------------- 1. archetypes ----------------
arch = []
for d in DATES:
    day = day_df(d)
    o, h, l, c = ohlc(day)
    rng = (h - l) / o * 100
    drift = (c - o) / o * 100
    arch.append({"date": str(d), "open": round(o, 1), "high": round(h, 1),
                 "low": round(l, 1), "close": round(c, 1),
                 "range_pct": round(rng, 3), "drift_pct": round(drift, 3),
                 "trend": abs(c - o) / (h - l) > 0.6,
                 "big": rng >= 1.0,
                 "gap_pct": round(ctx.get(d, {}).get("gap_pct", float("nan")), 3),
                 "vix": ctx.get(d, {}).get("india_vix", None)})
A = pd.DataFrame(arch)
A.to_csv(OUT / "sessions_20.csv", index=False)
n_trend, n_big = int(A.trend.sum()), int(A.big.sum())
print(f"trend {n_trend}/20, big-move {n_big}/20")

fig, ax = plt.subplots(figsize=(9, 3.2))
ax.bar(range(20), A.range_pct, color=[STAT_NEG if b else STAT_NEU for b in A.big])
ax.axhline(1.0, color=FG, ls="--", lw=1)
ax.set_xticks(range(20));
ax.set_xticklabels([str(d)[5:] for d in DATES], rotation=45, fontsize=7)
ax.set_title("Day range % (amber = big-move ≥1%)  n=20")
ax.set_ylabel("% of open")
IMGS["ranges"] = savefig(fig, "ranges")

# ---------------- 2. per-day candles ----------------
day_cards = []
for d in DATES:
    day = day_df(d).copy()
    o, h, l, c = ohlc(day)
    pre = day.between_time("09:15", "09:45")
    orh, orl = pre["High"].max(), pre["Low"].min()
    vwap = (day["High"] + day["Low"] + day["Close"]).div(3).cumsum() / np.arange(1, len(day) + 1)
    fig, ax = plt.subplots(figsize=(9, 3.4))
    xs = np.arange(len(day))
    for i, (_, r) in enumerate(day.iterrows()):
        col = UP if r.Close >= r.Open else DN
        ax.add_patch(patches.Rectangle((i - 0.35, min(r.Open, r.Close)), 0.7,
                                       max(abs(r.Close - r.Open), (h - l) * 0.002), color=col))
        ax.plot([i, i], [r.Low, r.High], color=col, lw=0.8)
    ax.axhspan(orl, orh, color=OR_BAND, alpha=0.10)
    ax.axhline(orh, color=OR_BAND, ls="--", lw=0.8)
    ax.axhline(orl, color=OR_BAND, ls="--", lw=0.8)
    ax.plot(xs, vwap.values, color=VWAP_COL, lw=1)
    # ORB first-touch markers — blue ▲ (long) / amber ▼ (short) with white edge
    # so they never blend into green/red candles. Exit marker ◆ at the 15:20
    # close (same hold-to-15:20 convention as orb_trades.csv), same side color.
    post = day.between_time("09:50", "15:20")
    for _, r in post.iterrows():
        idx = day.index.get_loc(r.name)
        if r.Close > orh * 1.001:
            side_col = STAT_POS
            ax.scatter([idx], [r.Low], s=60, marker="^", color=side_col,
                       edgecolors="white", linewidths=0.6, zorder=5)
            if len(post):
                x_idx = day.index.get_loc(post.index[-1])
                x_px = float(post["Close"].iloc[-1])
                ax.scatter([x_idx], [x_px], s=70, marker="D", color=side_col,
                           edgecolors="white", linewidths=0.6, zorder=5)
            break
        if r.Close < orl * 0.999:
            side_col = STAT_NEG
            ax.scatter([idx], [r.Low], s=60, marker="v", color=side_col,
                       edgecolors="white", linewidths=0.6, zorder=5)
            if len(post):
                x_idx = day.index.get_loc(post.index[-1])
                x_px = float(post["Close"].iloc[-1])
                ax.scatter([x_idx], [x_px], s=70, marker="D", color=side_col,
                           edgecolors="white", linewidths=0.6, zorder=5)
            break
    ax.set_xlim(-1, len(day))
    ax.set_xticks(xs[::15]);
    ax.set_xticklabels([str(t)[11:16] for t in day.index[::15]], fontsize=7)
    ax.set_title(f"{d}  O {o:.0f} H {h:.0f} L {l:.0f} C {c:.0f}  range {(h-l)/o*100:.2f}%  OR {orl:.0f}-{orh:.0f}", fontsize=10)
    IMGS[f"day_{d}"] = savefig(fig, f"day_{d}")
    day_cards.append((str(d), o, h, l, c, orh, orl))

# ---------------- 3. 30m window grid ----------------
WIN = [("09:15", "09:45"), ("09:45", "10:15"), ("10:15", "10:45"), ("10:45", "11:15"),
       ("11:15", "11:45"), ("11:45", "12:15"), ("12:15", "12:45"), ("12:45", "13:15"),
       ("13:15", "13:45"), ("13:45", "14:15"), ("14:15", "14:45"), ("14:45", "15:15"),
       ("15:15", "15:30")]
wrows = []
for w0, w1 in WIN:
    gross, pos = [], 0
    for d in DATES:
        day = day_df(d)
        w = day.between_time(w0, w1)
        if len(w) < 2:
            continue
        e = w["Close"].iloc[0]
        fwd = day.loc[w.index[0]:]["Close"]
        if len(fwd) < 2:
            continue
        fav = max((fwd.max() - e) / e * 100, 0)
        adv = max((e - fwd.min()) / e * 100, 0)
        g = 0.5 * (fav - adv)
        gross.append(g)
        pos += g > 0
    n = len(gross)
    p = pos / n if n else 0
    lo, hi = wilson(p, n)
    wrows.append({"window": f"{w0}-{w1}", "n": n, "mean_gross_pct": round(sum(gross) / n, 4) if n else 0,
                  "pos": pos, "p_pos": round(p, 3), "wilson_lo": lo, "wilson_hi": hi})
W = pd.DataFrame(wrows)
W.to_csv(OUT / "window_stats.csv", index=False)
print(W[["window", "mean_gross_pct", "pos", "p_pos"]].to_string(index=False))

fig, ax = plt.subplots(figsize=(9, 3.4))
cols = [STAT_POS if g > 0 else STAT_NEG for g in W.mean_gross_pct]
ax.barh(W.window, W.mean_gross_pct, color=cols)
ax.axvline(0, color=FG, lw=1)
ax.set_xlabel("mean gross % of spot (delta-0.5, hold to close)")
ax.set_title("30-min entry expectancy (gross, before theta)")
fig.text(0.01, -0.01, "blue = positive mean · amber = negative mean (green/red reserved for candles)",
         fontsize=7, color=STAT_NEU)
IMGS["windows"] = savefig(fig, "windows")

# ---------------- 4. ORB first-touch ----------------
# RSI(14, Wilder) on 5m closes with full-history warmup (raw feed from Aug),
# so rsi_at_entry is not NaN on the first universe days. VWAP at entry is the
# same equal-weighted cumulative typical-price mean drawn on the per-day charts
# (feed volume is 0 throughout, so no volume weighting exists).
def _rsi_wilder_5m(s, n=14):
    d = s.diff()
    g = d.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    l = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    return 100 - 100 / (1 + g / l.replace(0, np.nan))

try:
    _raw = pd.read_csv(DATA / "nifty_5m_raw.csv", index_col=0, parse_dates=True)
    _raw.index = pd.to_datetime(_raw.index).tz_convert("Asia/Kolkata")
    RSI5 = _rsi_wilder_5m(_raw["Close"])
except Exception:
    RSI5 = _rsi_wilder_5m(bars["Close"])

trades = []
for d in DATES:
    day = day_df(d)
    pre = day.between_time("09:15", "09:45")
    orh, orl = pre["High"].max(), pre["Low"].min()
    vwap_cum = ((day["High"] + day["Low"] + day["Close"]) / 3).cumsum() / np.arange(1, len(day) + 1)
    vwap_cum.index = day.index
    post = day.between_time("09:50", "15:20")
    for _, r in post.iterrows():
        if r.Close > orh * 1.001:
            side = "LONG"
        elif r.Close < orl * 0.999:
            side = "SHORT"
        else:
            continue
        e = r.Close
        fwd = post.loc[r.name:]["Close"]
        x = post["Close"].iloc[-1]
        mfe = ((fwd.max() - e) / e * 100) if side == "LONG" else ((e - fwd.min()) / e * 100)
        mae = ((e - fwd.min()) / e * 100) if side == "LONG" else ((fwd.max() - e) / e * 100)
        win = (x > e) if side == "LONG" else (x < e)
        try:
            vwap_entry = float(vwap_cum.loc[r.name])
        except KeyError:
            vwap_entry = float("nan")
        try:
            rsi_entry = float(RSI5.loc[r.name])
        except KeyError:
            rsi_entry = float("nan")
        vs_vwap = (e - vwap_entry) / vwap_entry * 100 if vwap_entry == vwap_entry and vwap_entry else float("nan")
        # Plain-English entry reason, built only from values computed above +
        # daily context (gap/VIX). No lookahead: everything is known at entry.
        or_level = orh if side == "LONG" else orl
        brk = (e - or_level) / or_level * 100
        if rsi_entry == rsi_entry:
            rsi_zone = "strong" if rsi_entry > 55 else ("weak" if rsi_entry < 45 else "neutral")
            rsi_txt = f"RSI(14,5m) {rsi_entry:.1f} {rsi_zone}"
        else:
            rsi_txt = "RSI n/a"
        vwap_txt = (f"{vs_vwap:+.2f}% vs session VWAP "
                    f"({'buying above average' if side == 'LONG' else 'selling below average'})")
        gap = ctx.get(d, {}).get("gap_pct", float("nan"))
        vix = ctx.get(d, {}).get("india_vix", None)
        gap_txt = f"gap {gap:+.2f}%" if gap == gap else "gap n/a"
        vix_txt = f"VIX {vix}" if vix is not None else "VIX n/a"
        direction = "above OR-high" if side == "LONG" else "below OR-low"
        entry_reason = (f"First 5m close {str(r.name)[11:16]} {direction} {or_level:.0f} "
                        f"by {brk:+.2f}% (0.1% buffer met); entry {vwap_txt}; "
                        f"{rsi_txt}; {gap_txt}, {vix_txt}.")
        trades.append({"date": str(d), "entry_time": str(r.name)[11:16], "side": side,
                       "entry": round(e, 1),
                       "vwap_at_entry": round(vwap_entry, 1) if vwap_entry == vwap_entry else None,
                       "vs_vwap_pct": round(vs_vwap, 3) if vs_vwap == vs_vwap else None,
                       "rsi14_5m_at_entry": round(rsi_entry, 1) if rsi_entry == rsi_entry else None,
                       "entry_reason": entry_reason,
                       "exit": round(x, 1), "mfe_pct": round(mfe, 3),
                       "mae_pct": round(mae, 3), "win": bool(win)})
        break
T = pd.DataFrame(trades)
T.to_csv(OUT / "orb_trades.csv", index=False)
for s in ["LONG", "SHORT"]:
    sub = T[T.side == s]
    n = len(sub)
    print(f"ORB-{s}: {sub.win.sum()}/{n} wilson={wilson(sub.win.mean() if n else 0, n)}")

fig, ax = plt.subplots(figsize=(6, 4))
for s, m, c in [("LONG", "^", STAT_POS), ("SHORT", "v", STAT_NEG)]:
    sub = T[T.side == s]
    ax.scatter(sub.mae_pct, sub.mfe_pct, marker=m, s=70, color=c,
               edgecolors="white", linewidths=0.6, label=f"{s} {sub.win.sum()}/{len(sub)}")
ax.plot([0, 3], [0, 3], color=FG, ls="--", lw=1)
ax.set_xlabel("adverse excursion % (MAE)");
ax.set_ylabel("favorable excursion % (MFE)")
ax.set_title("ORB first-touch: MFE vs MAE (above diagonal = breathing room)")
ax.text(0.01, 0.99, "blue ▲ long · amber ▼ short (white edge so markers stand out from candles)",
        transform=ax.transAxes, fontsize=7, color=STAT_NEU, va="top")
ax.legend()
IMGS["orb"] = savefig(fig, "orb")

# ---------------- 5. indicator triggers ----------------
def rsi(s, n=14):
    d = s.diff()
    g = d.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    l = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    return 100 - 100 / (1 + g / l.replace(0, np.nan))


def adx(h, l, c, n=14):
    up, dn = h.diff(), -l.diff()
    pdm = np.where((up > dn) & (up > 0), up, 0.0)
    ndm = np.where((dn > up) & (dn > 0), dn, 0.0)
    tr = pd.concat([h - l, (h - c.shift()).abs(), (l - c.shift()).abs()], axis=1).max(axis=1)
    atr = tr.ewm(alpha=1 / n, adjust=False).mean()
    pdm = pd.Series(pdm, index=h.index).ewm(alpha=1 / n, adjust=False).mean()
    ndm = pd.Series(ndm, index=h.index).ewm(alpha=1 / n, adjust=False).mean()
    pdi, ndi = 100 * pdm / atr, 100 * ndm / atr
    dx = 100 * (pdi - ndi).abs() / (pdi + ndi).replace(0, np.nan)
    return dx.ewm(alpha=1 / n, adjust=False).mean(), pdi, ndi


bars15 = bars.resample("15min", origin="start_day").agg(
    {"Open": "first", "High": "max", "Low": "min", "Close": "last"})
bars15 = bars15.dropna()
ADX, PDI, NDI = adx(bars15.High, bars15.Low, bars15.Close)
RSI = rsi(bars15.Close)
ATR = (pd.concat([bars15.High - bars15.Low, (bars15.High - bars15.Close.shift()).abs(),
                  (bars15.Low - bars15.Close.shift()).abs()], axis=1).max(axis=1)
       .ewm(alpha=1 / 14, adjust=False).mean() / bars15.Close * 100)

trig = []


def rec(rule, hit_dates, outcome_dates):
    n = len(hit_dates)
    k = len(set(hit_dates) & set(outcome_dates))
    p = k / n if n else 0
    lo, hi = wilson(p, n)
    trig.append({"rule": rule, "n": n, "hits": k, "rate": round(p, 3), "lo": lo, "hi": hi})


big_days = set(A[A.big]["date"])
leg_days = set()
for d in DATES:
    day = day_df(d)
    mx = 0
    for i in range(len(day)):
        fwd = day["Close"].iloc[i:i + 12]
        if len(fwd) > 1:
            mx = max(mx, abs(fwd.max() - fwd.iloc[0]) / fwd.iloc[0] * 100,
                     abs(fwd.min() - fwd.iloc[0]) / fwd.iloc[0] * 100)
    if mx >= 0.5:
        leg_days.add(str(d))
top25, bot25 = set(), set()
for d in DATES:
    day = day_df(d)
    o, h, l, c = ohlc(day)
    if (c - l) / (h - l) >= 0.75:
        top25.add(str(d))
    if (c - l) / (h - l) <= 0.25:
        bot25.add(str(d))


def at(d, hm):
    ts = [t for t in bars15.index if str(t.date()) == d and f"{t.hour:02d}:{t.minute:02d}" == hm]
    return ts[0] if ts else None


def val(s, ts):
    try:
        v = s.loc[ts]
        return float(v) if pd.notna(v) else None
    except KeyError:
        return None


gap_up = [r["date"] for r in arch if r["gap_pct"] > 0.3]
gap_dn = [r["date"] for r in arch if r["gap_pct"] < -0.3]
rec("gap>+0.3% -> big day", gap_up, big_days)
rec("gap<-0.3% -> big day", gap_dn, big_days)
adx_ok = [str(d) for d in DATES if (lambda t: (v := val(ADX, t)) is not None and v > 25 and
         abs(val(PDI, t) - val(NDI, t)) > 10 if t else False)(at(str(d), "10:00"))]
rec("10:00 ADX>25+spread>10 -> 0.5% leg/60m", adx_ok, leg_days)
def px(d):
    t = at(d, "10:30")
    return float(bars15.loc[t]["Close"]) if t else None


def vw(d):
    m = day_df(pd.to_datetime(d).date()).between_time("09:15", "10:30")
    return float(((m.High + m.Low + m.Close) / 3).mean()) if len(m) else None


def rs(d):
    t = at(d, "10:30")
    return val(RSI, t) if t else None


up = [str(d) for d in DATES if px(str(d)) and vw(str(d)) and px(str(d)) > vw(str(d)) and (rs(str(d)) or 0) > 55]
dn = [str(d) for d in DATES if px(str(d)) and vw(str(d)) and px(str(d)) < vw(str(d)) and (rs(str(d)) or 100) < 45]
rec("10:30>VWAP & RSI>55 -> top25", up, top25)
rec("10:30<VWAP & RSI<45 -> bot25", dn, bot25)
IT = pd.DataFrame(trig)
IT.to_csv(OUT / "indicator_triggers.csv", index=False)
print(IT[["rule", "n", "hits", "rate"]].to_string(index=False))

fig, ax = plt.subplots(figsize=(9, 3.6))
y = np.arange(len(IT))
ax.barh(y, IT.rate, color=[STAT_POS if r > 0.6 else STAT_NEG if r < 0.4 else STAT_NEU for r in IT.rate])
for i, r in IT.iterrows():
    ax.plot([r.lo, r.hi], [i, i], color=FG, lw=2)
ax.set_yticks(y);
ax.set_yticklabels(IT.rule, fontsize=7)
ax.set_xlabel("hit rate + Wilson 95% interval")
ax.set_title("Trigger hit-rates (n=20 universe — intervals wide by construction)")
fig.text(0.01, -0.01, "blue = strong (rate>0.6) · amber = weak (rate<0.4) · gray = coin-flip",
         fontsize=7, color=STAT_NEU)
IMGS["triggers"] = savefig(fig, "triggers")

def jsanitize(o):
    import numpy as _np
    if isinstance(o, dict):
        return {k: jsanitize(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [jsanitize(v) for v in o]
    if isinstance(o, (_np.integer,)):
        return int(o)
    if isinstance(o, (_np.floating,)):
        return float(o)
    if isinstance(o, (_np.bool_,)):
        return bool(o)
    return o


json.dump(jsanitize({"universe": [str(d) for d in DATES], "n_trend": n_trend, "n_big": n_big,
           "windows": wrows, "triggers": trig}), open(OUT / "master_stats.json", "w"), indent=1)
print("figures:", len(IMGS))
