"""GC=F 6-7 AM ET range -> sweep -> midpoint. October 2026 trade gallery.

Strategy (as stated):
  range : high/low of 06:00-07:00 ET
  sweep : first break of the boundary, confirmed by a close back inside
  entry : close of the confirming bar
  stop  : sweep extreme
  target: midpoint of the range

Exit variants are compared in the report (target / EMA9 / EMA9+12:30 / VWAP / time).
Chart style borrowed from reports/SNDK_STRATEGY/generate_gallery.py.
"""
import datetime as dt
import os
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle
from zoneinfo import ZoneInfo

OUT = Path(__file__).resolve().parent
FIG = OUT / "figures"
FIG.mkdir(parents=True, exist_ok=True)
NY = ZoneInfo("America/New_York")
T = dt.time
SYM = "GC=F"

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
BLUE, YEL, PUR, TEAL = "#58A6FF", "#D29922", "#A371F7", "#39D2C0"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": "#30363D", "savefig.facecolor": BG})


# ------------------------------------------------------------------ data
def load(period="60d", interval="5m"):
    df = yf.download(SYM, interval=interval, period=period, progress=False, auto_adjust=False)
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    df = df[~df.index.duplicated(keep="first")].sort_index()
    df.index = df.index.tz_convert(NY)
    return df[["Open", "High", "Low", "Close", "Volume"]].astype(float).dropna()


def enrich(g):
    g = g.copy()
    g["ema9"] = g["Close"].ewm(span=9, adjust=False).mean()
    g["ema20"] = g["Close"].ewm(span=20, adjust=False).mean()
    tp = (g["High"] + g["Low"] + g["Close"]) / 3
    g["vwap"] = (tp * g["Volume"]).cumsum() / g["Volume"].replace(0, np.nan).cumsum()
    return g


# ------------------------------------------------------------------ strategy
def simulate(reg, side, entry, stop, tgt, rule, moc):
    """Hard stop intrabar; signal exits on close. Stop wins ties."""
    for i, (ts, b) in enumerate(reg.iterrows()):
        hi, lo, cl = float(b["High"]), float(b["Low"]), float(b["Close"])
        if side == "LONG":
            if lo <= stop:
                return stop, "STOP", i
            if tgt and hi >= tgt:
                return tgt, "TARGET", i
            if rule == "VWAP" and i > 0 and cl < b["vwap"]:
                return cl, "VWAP", i
            if rule == "EMA9" and i > 0 and cl < b["ema9"]:
                return cl, "EMA9", i
            if rule == "EMA20" and i > 0 and cl < b["ema20"]:
                return cl, "EMA20", i
        else:
            if hi >= stop:
                return stop, "STOP", i
            if tgt and lo <= tgt:
                return tgt, "TARGET", i
            if rule == "VWAP" and i > 0 and cl > b["vwap"]:
                return cl, "VWAP", i
            if rule == "EMA9" and i > 0 and cl > b["ema9"]:
                return cl, "EMA9", i
            if rule == "EMA20" and i > 0 and cl > b["ema20"]:
                return cl, "EMA20", i
        if moc and ts.strftime("%H:%M") >= moc:
            return cl, "TIME", i
    return float(reg["Close"].iloc[-1]), "MOC", len(reg) - 1


def _eval_session(day, D, P):
    """One exchange session -> 0 or 1 trade. Pure function (picklable) so it can run
    in a worker process. Uses numpy arrays instead of iterrows for the scan."""
    rng = day[(day.index.time >= T(6, 0)) & (day.index.time < T(7, 0))]
    if len(rng) == 0:
        return [], [D, "no_range"]
    hi = float(rng["High"].max())
    lo = float(rng["Low"].min())
    R = hi - lo
    if R <= 0:
        return [], [D, "flat_range"]
    mid = (hi + lo) / 2

    after = day[(day.index.time >= T(7, 0)) & (day.index.time < T(16, 0))]
    if len(after) < 5:
        return [], [D, "thin_session"]

    H = after["High"].to_numpy(float)
    L = after["Low"].to_numpy(float)
    C = after["Close"].to_numpy(float)
    ts = after.index
    n = len(after)

    side = bi = ci = None
    ext = None
    tried = False
    dead = set()
    for i in range(n):
        up = H[i] > hi
        dn = L[i] < lo
        if not (up or dn):
            continue
        tried = True
        s = "SHORT" if up and (not dn or (H[i] - hi) >= (lo - L[i])) else ("LONG" if dn else "SHORT")
        if s in dead:
            continue
        if ts[i].strftime("%H:%M") > P["last_entry"]:
            break
        e = hi if s == "SHORT" else lo
        last = (n - 1) if P["max_outside"] is None else min(i + P["max_outside"], n - 1)
        j2 = None
        if s == "SHORT":
            for j in range(i, last + 1):
                if H[j] > e:
                    e = H[j]
                if C[j] < hi:
                    j2 = j
                    break
        else:
            for j in range(i, last + 1):
                if L[j] < e:
                    e = L[j]
                if C[j] > lo:
                    j2 = j
                    break
        if j2 is None:
            dead.add(s)
            continue
        depth_in = (hi - C[j2]) / R if s == "SHORT" else (C[j2] - lo) / R
        if depth_in < P["min_reclaim_R"]:
            dead.add(s)
            continue
        side, bi, ci, ext = s, i, j2, e
        break

    if side is None:
        return [], [D, "no_sweep" if not tried else "first_test_accepted"]

    reg = enrich(after)
    entry = float(C[ci])
    entry_ts = ts[ci]
    if P["entry_mode"] == "limit":
        entry = lo if side == "LONG" else hi
        entry_ts = ts[bi]
    stop = float(ext)
    if (side == "LONG" and entry >= mid) or (side == "SHORT" and entry <= mid):
        return [], [D, "past_mid"]
    risk = entry - stop if side == "LONG" else stop - entry
    reward = mid - entry if side == "LONG" else entry - mid
    if risk <= 0 or reward <= 0:
        return [], [D, "bad_geom"]
    if risk < max(P["min_risk_R"] * R, P["min_risk_abs"]):
        return [], [D, "stop_too_tight"]

    tgt = mid if P["tgt_mode"] == "mid" else (hi if side == "LONG" else lo)
    fwd = reg[reg.index > entry_ts]
    if fwd.empty:
        return [], [D, "no_forward_bars"]
    ex, why, i = simulate(fwd, side, entry, stop, tgt, P["rule"], P["moc"])
    pnl = ((ex - entry) / entry if side == "LONG" else (entry - ex) / entry) * 100
    rmult = ((ex - entry) if side == "LONG" else (entry - ex)) / risk
    trade = dict(date=str(D), side=side, R=R, hi=hi, lo=lo, mid=mid,
                 depth_R=(ext - hi if side == "SHORT" else lo - ext) / R,
                 entry=entry, stop=stop, target=tgt, exit=ex, why=why,
                 pnl=pnl, r=rmult, risk=risk, reward=reward, rr=reward / risk,
                 entry_ts=entry_ts, exit_ts=fwd.index[i] if i < len(fwd) else entry_ts,
                 entry_pos=int(reg.index.get_loc(entry_ts)),
                 exit_pos=int(reg.index.get_loc(fwd.index[i])) if i < len(fwd) else len(reg) - 1,
                 day=day, reg=reg, rng=rng)
    return [trade], []


def _eval_chunk(payload):
    chunk, P = payload
    tr, dg = [], []
    for D, day in chunk:
        t, d = _eval_session(day, D, P)
        tr.extend(t)
        if d:
            dg.append(tuple(d))
    return tr, dg


def _sessions(df):
    skey = pd.Series((df.index + pd.Timedelta(hours=6)).date, index=df.index)
    out = []
    for D, grp in df.groupby(skey):
        day = grp[grp.index.time < T(17, 0)].sort_index()
        if len(day):
            out.append((D, day))
    return out


def backtest(df, rule="NONE", moc=None, tgt_mode="mid", last_entry="15:00",
             min_risk_R=0.05, min_risk_abs=1.0, max_outside=None, min_reclaim_R=0.10,
             entry_mode="reclaim", diag=None, workers=None):
    sessions = _sessions(df)
    P = dict(rule=rule, moc=moc, tgt_mode=tgt_mode, last_entry=last_entry,
             min_risk_R=min_risk_R, min_risk_abs=min_risk_abs, max_outside=max_outside,
             min_reclaim_R=min_reclaim_R, entry_mode=entry_mode)
    if workers is None:
        workers = int(os.environ.get("GOLD_WORKERS", os.cpu_count() or 1))
    trades, dg = [], []
    if workers > 1 and len(sessions) >= 4 * workers:
        # contiguous chunks: each worker gets whole sessions, IPC stays small
        k = max(1, len(sessions) // workers)
        chunks = [sessions[i:i + k] for i in range(0, len(sessions), k)]
        with ProcessPoolExecutor(max_workers=workers) as ex:
            for tr, d in ex.map(_eval_chunk, [(c, P) for c in chunks]):
                trades.extend(tr)
                dg.extend(d)
    else:
        for D, day in sessions:
            t, d = _eval_session(day, D, P)
            trades.extend(t)
            if d:
                dg.append(tuple(d))
    trades.sort(key=lambda t: t["date"])
    if diag is not None:
        diag.extend(dg)
    return trades


def stats(ts):
    if not ts:
        return dict(n=0, win=0.0, pf=0.0, avg=0.0, tot=0.0, avgr=0.0, totr=0.0)
    p = np.array([t["pnl"] for t in ts])
    r = np.array([t["r"] for t in ts])
    gp = p[p > 0].sum()
    gl = -p[p <= 0].sum()
    gpr = r[r > 0].sum()
    glr = -r[r <= 0].sum()
    return dict(n=len(ts), win=round((p > 0).mean() * 100, 1),
                pf=round(gp / gl, 2) if gl else float("inf"),
                pfr=round(gpr / glr, 2) if glr else float("inf"),
                avg=round(p.mean(), 2), tot=round(p.sum(), 1),
                avgr=round(r.mean(), 2), totr=round(r.sum(), 1))


# ------------------------------------------------------------------ chart
def plot(t, rule_label):
    day, reg, rng = t["day"], t["reg"], t["rng"]
    day = day[(day.index.time >= T(5, 0)) & (day.index.time < T(16, 0))]
    xs = list(range(len(day)))
    npre = len(day[day.index.time < T(7, 0)])
    fig, (ax, axv) = plt.subplots(2, 1, figsize=(11, 5.4), sharex=True,
                                  gridspec_kw=dict(height_ratios=[5, 1], hspace=0.06))
    for x, (_, b) in zip(xs, day.iterrows()):
        o, h, l, c = float(b["Open"]), float(b["High"]), float(b["Low"]), float(b["Close"])
        col = UP if c >= o else DN
        ax.vlines(x, l, h, color=col, lw=0.8)
        ax.add_patch(Rectangle((x - 0.32, min(o, c)), 0.64, max(abs(c - o), 0.01),
                               facecolor=col, edgecolor=col, lw=0))
        axv.bar(x, float(b["Volume"]), width=0.7, color=col, alpha=0.7)

    # range box 06:00-07:00
    r0 = day.index.get_loc(rng.index[0])
    r1 = day.index.get_loc(rng.index[-1])
    ax.add_patch(Rectangle((r0 - 0.5, t["lo"]), (r1 - r0) + 1, t["hi"] - t["lo"],
                           facecolor=BLUE, alpha=0.10, edgecolor=BLUE, lw=0.9, zorder=1))
    ax.axvspan(-0.5, npre - 0.5, color="#161B22", zorder=0)
    axv.axvspan(-0.5, npre - 0.5, color="#161B22", zorder=0)
    ax.annotate(f"RANGE 06–07\n{t['hi']:.2f} / {t['lo']:.2f}", xy=((r0 + r1) / 2, t["lo"]),
                xytext=(0, -16), textcoords="offset points", ha="center", va="top",
                fontsize=7, color=BLUE,
                bbox=dict(boxstyle="round,pad=0.25", fc="#161B22", ec=BLUE, lw=0.7, alpha=0.92))

    ax.plot(xs, reg["ema9"].reindex(day.index).values, color=PUR, lw=1.0, alpha=0.9, label="EMA9")
    ax.plot(xs, reg["vwap"].reindex(day.index).values, color=TEAL, lw=1.0, alpha=0.8, label="VWAP")

    for y, col, ls, lab in [(t["hi"], BLUE, "-", f"range hi {t['hi']:.2f}"),
                            (t["lo"], BLUE, "-", f"range lo {t['lo']:.2f}"),
                            (t["mid"], YEL, ":", f"mid {t['mid']:.2f}"),
                            (t["stop"], DN, "--", f"stop {t['stop']:.2f}"),
                            (t["entry"], FG, "-", f"entry {t['entry']:.2f}")]:
        ax.axhline(y, color=col, ls=ls, lw=1.1, alpha=0.85, label=lab)

    ex_x = day.index.get_loc(t["exit_ts"])
    en_x = day.index.get_loc(t["entry_ts"])
    ax.scatter([en_x], [t["entry"]], marker="^" if t["side"] == "LONG" else "v",
               color=FG, s=70, zorder=5, edgecolor=BG)
    ax.scatter([ex_x], [t["exit"]], marker="X", color=YEL, s=95, zorder=6, edgecolor=BG)
    near_right = ex_x > len(day) * 0.72
    ax.annotate(f"{t['why']}  {t['pnl']:+.2f}%  ({t['r']:+.2f}R)", (ex_x, t["exit"]),
                color=FG, fontsize=8, xytext=(-8, 14) if near_right else (8, 14),
                ha="right" if near_right else "left", textcoords="offset points",
                bbox=dict(boxstyle="round,pad=0.35", fc="#161B22", ec=YEL, lw=0.8))
    ax.legend(loc="upper left", fontsize=7, framealpha=0.9, labelcolor=FG, ncol=2)
    ax.set_title(f"{t['date']}  {t['side']}  sweep {t['depth_R']:.2f}R  ·  "
                 f"{t['entry']:.2f} → {t['exit']:.2f}  ({t['pnl']:+.2f}%, {t['r']:+.2f}R)"
                 f"  [5m · {rule_label}]", fontsize=11, color=UP if t["pnl"] > 0 else DN)
    ticks = [x for i, x in enumerate(xs) if i % 12 == 0]
    ax.set_xticks(ticks)
    ax.set_xticklabels([day.index[i].strftime("%H:%M") for i in ticks], fontsize=7.5)
    ax.set_xlim(-0.5, len(day) - 0.5)
    lo_v = min(float(day["Low"].min()), t["stop"], t["entry"], t["mid"])
    hi_v = max(float(day["High"].max()), t["stop"], t["entry"], t["mid"])
    pad = (hi_v - lo_v) * 0.06
    ax.set_ylim(lo_v - pad, hi_v + pad)
    ax.grid(color="#21262D", lw=0.5, alpha=0.6)
    axv.yaxis.set_major_formatter(lambda v, _: f"{v/1e3:.0f}K")
    axv.set_ylabel("vol", fontsize=7)
    axv.grid(color="#21262D", lw=0.5, alpha=0.6, axis="y")
    fig.subplots_adjust(left=0.07, right=0.985, top=0.9, bottom=0.11)
    fn = f"GC_{t['date']}_{t['side']}.png"
    fig.savefig(FIG / fn, dpi=105)
    plt.close(fig)
    return fn


# ------------------------------------------------------------------ run
if __name__ == "__main__":
    df = load()
    month = df[(df.index >= "2026-10-01") & (df.index < "2026-11-01")]
    print(f"5m rows {len(df)} | {df.index[0]} -> {df.index[-1]} | October sessions {len(set(month.index.date))}")

    EXITS = [("Target = midpoint", "NONE", None, "mid"),
             ("EMA9 cross (no target)", "EMA9", None, "none"),
             ("EMA9 or 12:30", "EMA9", "12:30", "none"),
             ("EMA20 cross", "EMA20", None, "none"),
             ("VWAP cross", "VWAP", None, "none"),
             ("Time exit 12:30", "NONE", "12:30", "none")]

    oct_study, all_study = [], []
    for lbl, rule, moc, tm in EXITS:
        oct_study.append((lbl, stats(backtest(month, rule, moc, tm))))
        all_study.append((lbl, stats(backtest(df, rule, moc, tm))))
        print(f"{lbl:24} OCT n={len(backtest(month, rule, moc, tm)):3} "
              f"PF={stats(backtest(month, rule, moc, tm))['pf']:5} "
              f"tot={stats(backtest(month, rule, moc, tm))['tot']:+7.2f}% | "
              f"60D PF={stats(backtest(df, rule, moc, tm))['pf']:5}")

    base_oct = backtest(month, "NONE", None, "mid")
    base_all = backtest(df, "NONE", None, "mid")
    diag = []
    backtest(month, "NONE", None, "mid", diag=diag)
    print("\nOctober session outcomes:")
    for d, why in diag:
        print(f"  {d}  {why}")

    print("\nMonthly breakdown (target = midpoint):")
    monthly = []
    for (yy, mm), g in df.groupby([df.index.year, df.index.month]):
        st = stats(backtest(g, "NONE", None, "mid"))
        if st["n"]:
            monthly.append((f"{yy}-{mm:02d}", st))
            print(f"  {yy}-{mm:02d}  n={st['n']:3}  win={st['win']:5}%  PF={st['pf']:5}  "
                  f"tot={st['tot']:+6.2f}%  totR={st['totr']:+6.2f}R  avgR={st['avgr']:+.2f}")

    for t in base_oct:
        t["fig"] = plot(t, "target = midpoint")

    # ---- sweep-definition sensitivity (the 2026-10-01 lesson) ----
    VARIANTS = [("First test decides the side, any reclaim", dict(min_reclaim_R=0.0)),
                ("First test decides, reclaim >=10% (your rule)", dict()),
                ("First test decides, reclaim >=15%", dict(min_reclaim_R=0.15)),
                ("First test decides, reclaim >=20%", dict(min_reclaim_R=0.20))]
    var_rows = []
    for lbl, kw in VARIANTS:
        var_rows.append((lbl, stats(backtest(month, "NONE", None, "mid", **kw)),
                         stats(backtest(df, "NONE", None, "mid", **kw))))
    print("\nSweep-definition sensitivity:")
    for lbl, a, b in var_rows:
        print(f"  {lbl:36} OCT {a['n']:3d} {a['win']:5.1f}% PF {a['pfr']:5.2f} {a['totr']:+6.2f}R | "
              f"60D {b['n']:3d} {b['win']:5.1f}% PF {b['pfr']:5.2f} {b['totr']:+6.2f}R")
    var_html = "".join(
        f"<tr><td>{lbl}</td><td>{a['n']}</td><td>{a['win']}%</td>"
        f"<td class=\"{'pos' if a['pfr'] > 1 else 'neg'}\">{a['pfr']}</td>"
        f"<td class=\"{'pos' if a['totr'] > 0 else 'neg'}\">{a['totr']:+.1f}R</td>"
        f"<td>{b['n']}</td><td>{b['win']}%</td>"
        f"<td class=\"{'pos' if b['pfr'] > 1 else 'neg'}\">{b['pfr']}</td>"
        f"<td class=\"{'pos' if b['totr'] > 0 else 'neg'}\">{b['totr']:+.1f}R</td></tr>"
        for lbl, a, b in var_rows)

    # ---------------- HTML ----------------
    CSS = ("body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;"
           "max-width:1180px;margin:0 auto;padding:24px;line-height:1.55}"
           "h1,h2{border-bottom:1px solid #30363D;padding-bottom:6px}"
           "h2{border-left:4px solid #1F6FEB;padding-left:10px}"
           "table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px}"
           "th,td{border:1px solid #30363D;padding:5px 8px;text-align:right;font-variant-numeric:tabular-nums}"
           "th:first-child,td:first-child{text-align:left}th{background:#161B22}"
           "img{max-width:100%;background:#0D1117;border:1px solid #30363D;border-radius:6px;margin:10px 0}"
           ".up{color:#3FB950}.dn{color:#F85149}.dim{color:#8B949E}"
           ".warn{background:#161B22;border-left:3px solid #D29922;padding:8px 12px;margin:12px 0}"
           ".good{background:#161B22;border-left:3px solid #3FB950;padding:8px 12px;margin:12px 0}"
           "td.pos{color:#3FB950;font-weight:600}td.neg{color:#F85149;font-weight:600}")

    def srows(study, base):
        out = []
        for lbl, s in study:
            out.append(f"<tr><td>{lbl}</td><td>{s['n']}</td><td>{s['win']}%</td>"
                       f"<td class=\"{'pos' if s['pfr'] > 1 else 'neg'}\">{s['pfr']}</td>"
                       f"<td>{s['avgr']:+.2f}R</td>"
                       f"<td class=\"{'pos' if s['totr'] > 0 else 'neg'}\">{s['totr']:+.1f}R</td></tr>")
        return "".join(out)

    rows = []
    for t in base_oct:
        cls = "pos" if t["pnl"] > 0 else "neg"
        rows.append(f"<tr><td>{t['date']}</td><td>{t['side']}</td>"
                    f"<td>{t['depth_R']:.2f}R</td><td>{t['entry']:.2f}</td>"
                    f"<td>{t['stop']:.2f}</td><td>{t['target']:.2f}</td>"
                    f"<td>{t['exit']:.2f}</td><td>{t['why']}</td>"
                    f"<td class=\"{cls}\">{t['pnl']:+.2f}%</td>"
                    f"<td class=\"{cls}\">{t['r']:+.2f}R</td></tr>")
    imgs = "\n".join(f'<h3 class="{"up" if t["pnl"] > 0 else "dn"}">{t["date"]} {t["side"]} '
                     f'({t["pnl"]:+.2f}%, {t["r"]:+.2f}R)</h3>\n<img src="figures/{t["fig"]}"/>'
                     for t in base_oct)

    print("\nTimeframe sensitivity (same calendar window):")
    def _pf_boot(rs, n=20000, seed=7):
        rng = np.random.default_rng(seed)
        rs = np.asarray(rs)
        o = []
        for _ in range(n):
            s = rng.choice(rs, size=len(rs), replace=True)
            gl = -s[s <= 0].sum()
            if gl > 0:
                o.append(s[s > 0].sum() / gl)
        o = np.array(o)
        return np.percentile(o, [5, 95]), float((o > 1).mean())

    tf_rows = []
    for tf, per in [("1h", "730d"), ("30m", "60d"), ("15m", "60d"), ("5m", "60d")]:
        d2 = load(per, tf)
        d2 = d2[(d2.index >= "2026-08-09") & (d2.index < "2026-10-17")]
        t1 = backtest(d2, "NONE", None, "mid")
        s1 = stats(t1)
        s2 = stats(backtest(d2[(d2.index >= "2026-10-01") & (d2.index < "2026-11-01")], "NONE", None, "mid"))
        ci, p1 = _pf_boot([x["r"] for x in t1])
        tf_rows.append((tf, s1, s2, ci, p1))
        print(f"  {tf:>4} n={s1['n']:3d} win={s1['win']:5.1f}% PF(R)={s1['pfr']:5.2f} "
              f"CI {ci[0]:.2f}-{ci[1]:.2f} P(PF>1)={p1*100:4.1f}% totR={s1['totr']:+6.2f}")

    long_rows = []
    for lbl, kw in [("your rule (reclaim >=10%)", dict()),
                    ("any reclaim (>=0%)", dict(min_reclaim_R=0.0))]:
        d3 = load("730d", "1h")
        t3 = backtest(d3, "NONE", None, "mid", **kw)
        s3 = stats(t3)
        ci, p1 = _pf_boot([x["r"] for x in t3])
        long_rows.append((lbl, s3, ci, p1))
        print(f"  2y/1h {lbl:26} n={s3['n']:3d} win={s3['win']:5.1f}% PF(R)={s3['pfr']:5.2f} "
              f"CI {ci[0]:.2f}-{ci[1]:.2f} P(PF>1)={p1*100:4.1f}% totR={s3['totr']:+7.1f}")

    tf_html = "".join(
        f"<tr><td>{tf}</td><td>{a['n']}</td><td>{a['win']}%</td>"
        f"<td class=\"{'pos' if a['pfr'] > 1 else 'neg'}\">{a['pfr']}</td>"
        f"<td>{ci[0]:.2f} – {ci[1]:.2f}</td>"
        f"<td class=\"{'pos' if p1 > 0.5 else 'neg'}\">{p1*100:.1f}%</td>"
        f"<td class=\"{'pos' if a['totr'] > 0 else 'neg'}\">{a['totr']:+.1f}R</td>"
        f"<td>{b['n']}</td><td>{b['win']}%</td>"
        f"<td class=\"{'pos' if b['totr'] > 0 else 'neg'}\">{b['totr']:+.1f}R</td></tr>"
        for tf, a, b, ci, p1 in tf_rows)
    long_html = "".join(
        f"<tr><td>{lbl}</td><td>{s['n']}</td><td>{s['win']}%</td>"
        f"<td class=\"{'pos' if s['pfr'] > 1 else 'neg'}\">{s['pfr']}</td>"
        f"<td>{ci[0]:.2f} – {ci[1]:.2f}</td>"
        f"<td class=\"{'pos' if p1 > 0.5 else 'neg'}\">{p1*100:.1f}%</td>"
        f"<td class=\"{'pos' if s['totr'] > 0 else 'neg'}\">{s['totr']:+.1f}R</td></tr>"
        for lbl, s, ci, p1 in long_rows)

    # ---- Dukascopy XAUUSD 1m, 3.8 years: gross vs net of spread ----
    duka_html = "<p class='dim'>Dukascopy cache not found — run fetch_dukascopy.py first.</p>"
    try:
        import dukascopy_check as dc
        d1 = dc.load_duka()
        d_rows = []
        for lbl, kw in [("any reclaim (>=0%)", dict(min_reclaim_R=0.0)),
                        ("reclaim >=10% (your rule)", dict(min_reclaim_R=0.10)),
                        ("reclaim >=15%", dict(min_reclaim_R=0.15)),
                        ("reclaim >=20%", dict(min_reclaim_R=0.20))]:
            t1 = backtest(d1, "NONE", None, "mid", **kw)
            rr = np.array([x["r"] for x in t1])
            rk = np.array([x["risk"] for x in t1])
            net = rr - 0.30 / rk
            gl = -net[net <= 0].sum()
            s = stats(t1)
            d_rows.append((lbl, s, (net[net > 0].sum() / gl) if gl > 0 else float("inf"), net.sum(),
                           np.median(rk)))
        e_rows = []
        for lbl, rule, moc, tm in [("target = midpoint", "NONE", None, "mid"),
                                   ("EMA9 trail", "EMA9", None, "none"),
                                   ("EMA9 or 12:30", "EMA9", "12:30", "none"),
                                   ("VWAP cross", "VWAP", None, "none"),
                                   ("time exit 12:30", "NONE", "12:30", "none")]:
            t1 = backtest(d1, rule, moc, tm, min_reclaim_R=0.10)
            rr = np.array([x["r"] for x in t1]); rk = np.array([x["risk"] for x in t1])
            net = rr - 0.30 / rk
            gl = -net[net <= 0].sum()
            e_rows.append((lbl, stats(t1), (net[net > 0].sum() / gl) if gl > 0 else float("inf"), net.sum()))
        duka_html = (
            "<table><tr><th>Sweep definition</th><th>n</th><th>win</th><th>PF (R) gross</th>"
            "<th>PF (R) net</th><th>total R net</th><th>median risk $</th></tr>"
            + "".join(f"<tr><td>{l}</td><td>{s['n']}</td><td>{s['win']}%</td>"
                      f"<td class=\"{'pos' if s['pfr'] > 1 else 'neg'}\">{s['pfr']}</td>"
                      f"<td class=\"{'pos' if nf > 1 else 'neg'}\">{nf:.2f}</td>"
                      f"<td class=\"{'pos' if tn > 0 else 'neg'}\">{tn:+.1f}R</td>"
                      f"<td>{mr:.2f}</td></tr>" for l, s, nf, tn, mr in d_rows)
            + "</table><table><tr><th>Exit rule (reclaim >=10%)</th><th>n</th><th>win</th>"
              "<th>PF (R) gross</th><th>PF (R) net</th><th>total R net</th></tr>"
            + "".join(f"<tr><td>{l}</td><td>{s['n']}</td><td>{s['win']}%</td>"
                      f"<td class=\"{'pos' if s['pfr'] > 1 else 'neg'}\">{s['pfr']}</td>"
                      f"<td class=\"{'pos' if nf > 1 else 'neg'}\">{nf:.2f}</td>"
                      f"<td class=\"{'pos' if tn > 0 else 'neg'}\">{tn:+.1f}R</td></tr>"
                      for l, s, nf, tn in e_rows)
            + "</table>")
        print("\nDukascopy 3.8y / 1m:")
        for l, s, nf, tn, mr in d_rows:
            print(f"  {l:26} n={s['n']:4d} win={s['win']:5.1f}% gross PF {s['pfr']:5.2f} "
                  f"net PF {nf:5.2f} totR(net) {tn:+7.1f} median risk ${mr:.2f}")
    except Exception as e:
        print("dukascopy section skipped:", e)

    # ---- money: October vs the full sample, and what size does ----
    money_html = ""
    try:
        d1m = dc.load_duka()
        OZ = 100.0
        SPOT = 0.30 * OZ                     # $ per lot round trip (XAUUSD spot)
        t_all = backtest(d1m, "NONE", None, "mid")
        gr = np.array([(x["exit"] - x["entry"]) * (1 if x["side"] == "LONG" else -1) * OZ
                       for x in t_all])
        nt = gr - SPOT
        eq = np.cumsum(nt)
        dd = float(-(np.maximum.accumulate(eq) - eq).max())
        FUT = 0.10 * OZ + 4.0
        t_oct = backtest(df[(df.index >= "2026-10-01") & (df.index < "2026-11-01")],
                         "NONE", None, "mid")
        gr_o = np.array([(x["exit"] - x["entry"]) * (1 if x["side"] == "LONG" else -1) * OZ
                         for x in t_oct])
        nt_o = gr_o - FUT
        import collections
        mo = collections.defaultdict(float)
        for x, v in zip(t_all, nt):
            mo[x["date"][:7]] += v
        worst_month = min(mo.values())
        n_pos_months = sum(1 for v in mo.values() if v > 0)
        scale = "".join(
            f"<tr><td>{k}</td><td class=\"{'pos' if nt.sum()*k > 0 else 'neg'}\">{nt.sum()*k:+,.0f}</td>"
            f"<td class=\"neg\">{-dd*k:,.0f}</td><td>{nt[nt>0].sum()/-nt[nt<=0].sum():.2f}</td>"
            f"<td>{dd*k*3:,.0f}</td></tr>" for k in (1, 2, 5, 10, 25))
        money_html = f"""
<table><tr><th>Window</th><th>Trades</th><th>Gross $</th><th>Fees $</th><th>Net $</th>
<th>PF net</th><th>Worst month $</th></tr>
<tr><td><b>October 2026</b> (GC=F 5m, 1 contract)</td><td>{len(t_oct)}</td>
<td class="pos">{gr_o.sum():+,.0f}</td><td class="neg">{-FUT*len(t_oct):+,.0f}</td>
<td class="pos">{nt_o.sum():+,.0f}</td>
<td>{nt_o[nt_o>0].sum()/-nt_o[nt_o<=0].sum():.2f}</td><td>—</td></tr>
<tr><td><b>Full sample</b> 2023-01 → 2026-10 (XAUUSD 1m, 1 lot)</td><td>{len(t_all)}</td>
<td class="pos">{gr.sum():+,.0f}</td><td class="neg">{-SPOT*len(t_all):+,.0f}</td>
<td class="neg">{nt.sum():+,.0f}</td>
<td>{nt[nt>0].sum()/-nt[nt<=0].sum():.2f}</td>
<td class="neg">{worst_month:+,.0f}</td></tr></table>
<p class="dim">Positive months: {n_pos_months} of {len(mo)}.</p>

<p class="dim">The same trades at larger size — PF does not move, because it is a ratio:</p>
<table><tr><th>Lots (x100 oz)</th><th>Net $</th><th>Max drawdown $</th><th>PF net</th>
<th>Account needed (3x DD)</th></tr>{scale}</table>"""
        print(f"\nmoney: Oct net ${nt_o.sum():+,.0f} / 1 contract | full sample ${nt.sum():+,.0f}, DD ${dd:,.0f}")
    except Exception as e:
        print("money section skipped:", e)

    so = stats(base_oct)
    sa = stats(base_all)
    skip_rows = "".join(f"<tr><td>{d}</td><td>{why}</td></tr>" for d, why in diag)
    skip_rows_flat = ", ".join(f"{d} ({why})" for d, why in diag) or "none"
    mon_rows = "".join(
        f"<tr><td>{lbl}</td><td>{s['n']}</td><td>{s['win']}%</td>"
        f"<td class=\"{'pos' if s['pfr'] > 1 else 'neg'}\">{s['pfr']}</td>"
        f"<td class=\"{'pos' if s['totr'] > 0 else 'neg'}\">{s['totr']:+.1f}R</td>"
        f"<td class=\"{'pos' if s['avgr'] > 0 else 'neg'}\">{s['avgr']:+.2f}R</td></tr>"
        for lbl, s in monthly)
    html = f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>Gold 6-7am ET range — summary</title><style>{CSS}</style></head><body>
<h1>Gold 6–7 AM ET range — sweep → midpoint</h1>
<p class="dim">Charts: GC=F 5-minute. Headline stats: XAUUSD 1-minute (Dukascopy, 3.8 years).
Rule — first test of each 06:00–07:00 level decides that side; reclaim ≥10% of the range = sweep;
entry on the reclaim close; stop = sweep extreme; target = midpoint; one trade per day.
<b>Net</b> figures deduct a $0.30 round-trip spread.</p>

<h2>Verdict</h2>
<table>
<tr><td>Full sample, 314 trades — gross</td><td>PF 1.05</td></tr>
<tr><td>Full sample — net of spread</td><td class="neg">PF 0.77 · −$890</td></tr>
<tr><td>Cause</td><td>median risk $2.86 vs $0.30 spread = <b>10% tax on every trade</b></td></tr>
<tr><td>Claimed 75% win rate</td><td>reachable by widening the stop 0.5R — PF falls to 0.85</td></tr>
<tr><td>Only fix that worked</td><td class="pos">range ≥ 0.25% of price + stop 0.5R wider → PF 1.50
(n=120, train 2.45 / test 1.28 — unproven)</td></tr></table>
<p class="dim">Parameter scan and repair detail: <a href="REPAIR.html">REPAIR.html</a></p>

<h2>1. Decisive test — 3.8 years of 1-minute data</h2>
{duka_html}
<p class="dim">979 sessions, 2023-01 → 2026-10. Gross PF 1.00–1.11; every 90% bootstrap CI crosses 1.0.
Net of spread, every variant loses.</p>

<h2>2. Money — and why size is not a lever</h2>
{money_html}
<p class="dim">Scaling multiplies profit and loss equally, so PF never moves. Gross +$8,530 against
$9,420 of spread — the cost of trading exceeds the entire gross output.</p>

<h2>3. October 2026 trades (5-minute)</h2>
<table><tr><th>Metric</th><th>Value</th></tr>
<tr><td>Trades</td><td>{so['n']}</td></tr>
<tr><td>Win rate</td><td>{so['win']}%</td></tr>
<tr><td>Profit factor</td><td>{so['pf']}</td></tr>
<tr><td>Total</td><td class="{'pos' if so['tot']>0 else 'neg'}">{so['tot']:+.2f}% ({so['totr']:+.2f}R)</td></tr></table>
<table><tr><th>Date</th><th>Side</th><th>Depth</th><th>Entry</th><th>Stop</th><th>Target</th>
<th>Exit</th><th>Why</th><th>PnL</th><th>R</th></tr>
{''.join(rows)}</table>
<p class="dim">Skipped: {skip_rows_flat}</p>
{imgs}

<h2>Appendix — diagnostics</h2>
<p class="dim">Each varies one input. Different October win rates (33–100%) is the finding, not a menu.</p>

<h3>Timeframe — which grid has a good PF?</h3>
<table><tr><th rowspan="2">Bar size</th><th colspan="6">2026-08-09 → 10-16</th><th colspan="3">October</th></tr>
<tr><th>n</th><th>win</th><th>PF (R)</th><th>PF 90% CI</th><th>P(PF&gt;1)</th><th>total R</th><th>n</th><th>win</th><th>total R</th></tr>
{tf_html}</table>
<table><tr><th>2 years, 1h bars</th><th>n</th><th>win</th><th>PF (R)</th><th>PF 90% CI</th><th>P(PF&gt;1)</th><th>total R</th></tr>
{long_html}</table>
<p class="dim">Best is 15m at PF 1.02 (CI 0.47–2.19, P(PF&gt;1) 52%). The one large sample — 2y/1h,
205 trades — is PF 0.36, P(PF&gt;1) 0%, negative every year. The levels are identical on every grid
(4206.50 / 4194.90); only the trade statistics move.</p>

<h3>Monthly</h3>
<table><tr><th>Month</th><th>Trades</th><th>Win rate</th><th>PF (R)</th>
<th>Total R</th><th>Avg R</th></tr>
{mon_rows}</table>

<h3>Sweep definition</h3>
<table><tr><th rowspan="2">Reclaim threshold</th><th colspan="4">October</th><th colspan="4">60 days</th></tr>
<tr><th>n</th><th>win</th><th>PF (R)</th><th>total R</th><th>n</th><th>win</th><th>PF (R)</th><th>total R</th></tr>
{var_html}</table>
<p class="dim">Stricter reclaims raise October's win rate and lower August/September's — the month
matching the claim is the outlier.</p>

<h3>Exit rules</h3>
<table><tr><th>Exit</th><th>n</th><th>win</th><th>PF (R)</th><th>avg R</th><th>total R</th></tr>
{srows(oct_study, so)}{srows(all_study, sa)}</table>
<p class="dim">First block = October, second = 60 days. The midpoint target caps winners; EMA9 trails
better over 60 days but not in October. Over 3.8 years, trailing stops were the worst option tested.</p>
</body></html>"""
    (OUT / "GOLD_6AM_RANGE_report.html").write_text(html)
    print(f"\nOctober trades: {so}")
    print(f"60d baseline  : {sa}")
    print(f"saved {len(base_oct)} charts + {OUT/'GOLD_6AM_RANGE_report.html'}")
