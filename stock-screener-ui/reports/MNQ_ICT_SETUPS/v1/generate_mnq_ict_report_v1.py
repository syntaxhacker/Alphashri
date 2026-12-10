"""MNQ ICT setups — sweep -> iFVG entry -> LRL target, per bar size (1..9 min).

Setup (long side shown in the reference image):
  1. Liquidity sweep (stop hunt): a bar wicks 2..45pts below a prior swing low /
     prior-day low and closes back above it.
  2. Displacement + FVG: within 5 bars a bullish candle (body >= 55% range,
     range >= 1.2xATR) leaves a >= 3pt bullish FVG -> that gap is the iFVG entry zone.
  3. Entry at the FVG midpoint (consequent encroachment); SL just beyond the sweep wick;
     target = nearest unswept buy-side liquidity (swing high / PDH) that is >= 2R away (LRL).

Charts are ZOOMED on each trade (a few candles before the sweep and after the exit).
Resampled data + detected trades are cached temporarily; figures render in a thread pool.

Output: MNQ_ICT_SETUPS_report.html (tabs 1..9 min) + figures/.
"""
import os, pickle, hashlib
from concurrent.futures import ProcessPoolExecutor
import multiprocessing as mp
try:
    mp.set_start_method("fork")   # inherit imported matplotlib; avoids re-running this module in workers
except RuntimeError:
    pass
import pandas as pd, numpy as np

import matplotlib
matplotlib.use("Agg")
from matplotlib.figure import Figure
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.patches import Rectangle
from pathlib import Path

# --------------------------------------------------------------------------------------------------
DATA = Path("/media/mysyntax/LENOVO_USB_/cme-futures-ohlc-main/MNQ/MNQ_1min_20260120_20260415.csv")
OUT = Path(__file__).resolve().parent
FIG = OUT / "figures"
FIG.mkdir(parents=True, exist_ok=True)
CACHE = Path("/tmp/opencode/mnq_ict_cache")
CACHE.mkdir(parents=True, exist_ok=True)
ORIGIN = pd.Timestamp("2026-01-20 09:30", tz="America/New_York")

# detector knobs (identical to the console study so numbers match)
BUF, MAXDIST = 2.0, 45.0
DISP_BODY, ATRMULT, FVG_MIN = 0.55, 1.2, 3.0
LOOK_DISP = 5
ENTRY_MIN = 90
HORIZON_MIN = 240
MIN_RR = 2.0

# chart zoom window: candles shown before the sweep and after the exit
PRE_BARS, POST_BARS = 20, 14

# theme (matches the SNDK report)
BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
BLUE, YEL, ORANGE = "#58A6FF", "#D29922", "#F0883E"
matplotlib.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                            "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                            "axes.edgecolor": "#30363D", "savefig.facecolor": BG,
                            "figure.max_open_warning": 0})


def load_1m():
    df = pd.read_csv(DATA, parse_dates=["datetime"]).set_index("datetime").sort_index()
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert("America/New_York")
    m = df.index.hour * 60 + df.index.minute
    return df[(m >= 570) & (m < 960)][["open", "high", "low", "close", "volume"]]


def resample(raw, n):
    if n == 1:
        return raw.copy()
    return raw.resample(f"{n}min", origin=ORIGIN, label="left", closed="left").agg(
        open=("open", "first"), high=("high", "max"), low=("low", "min"),
        close=("close", "last"), volume=("volume", "sum")).dropna()


def find_trades(df, direction, n):
    d = df.copy()
    d["day"] = d.index.normalize()
    hi, lo = d["high"].values, d["low"].values
    cl, op = d["close"].values, d["open"].values
    atr = (d["high"] - d["low"]).rolling(14).mean().values
    N = len(d)
    w = 3
    is_ph = np.zeros(N, bool); is_pl = np.zeros(N, bool)
    for i in range(w, N - w):
        if hi[i] == max(hi[i - w:i + w + 1]): is_ph[i] = True
        if lo[i] == min(lo[i - w:i + w + 1]): is_pl[i] = True

    days = list(pd.Index(d["day"].unique()))
    dmap = {dd: k for k, dd in enumerate(days)}
    di = np.array([dmap[dd] for dd in d["day"]])
    daily = d.groupby("day").agg(dh=("high", "max"), dl=("low", "min"))
    pdh = np.full(len(days), np.nan); pdl = np.full(len(days), np.nan)
    for k in range(1, len(days)):
        pdh[k] = daily["dh"].iloc[k - 1]; pdl[k] = daily["dl"].iloc[k - 1]
    startpos = np.searchsorted(di, np.arange(len(days)))

    win = max(6, int(round(ENTRY_MIN / n)))
    hb = max(1, int(round(HORIZON_MIN / n)))
    trades, seen = [], set()
    for i in range(40, N - 3):
        if not np.isfinite(atr[i]) or atr[i] <= 0:
            continue
        k = di[i]
        if direction == 1:
            c = [lo[j] for j in range(max(0, i - 40), i) if is_pl[j]]
            if not np.isnan(pdl[k]): c.append(pdl[k])
            lv = [x for x in c if lo[i] < x - BUF and lo[i] >= x - MAXDIST]
            if not lv: continue
            level = max(lv)
            if not (lo[i] < level - BUF and cl[i] > level): continue
        else:
            c = [hi[j] for j in range(max(0, i - 40), i) if is_ph[j]]
            if not np.isnan(pdh[k]): c.append(pdh[k])
            lv = [x for x in c if hi[i] > x + BUF and hi[i] <= x + MAXDIST]
            if not lv: continue
            level = min(lv)
            if not (hi[i] > level + BUF and cl[i] < level): continue
        key = (k, direction, round(level, 1))
        if key in seen: continue

        found = None
        for kk in range(i + 1, min(i + 1 + LOOK_DISP, N - 2)):
            rng = hi[kk] - lo[kk]
            body = (cl[kk] - op[kk]) if direction == 1 else (op[kk] - cl[kk])
            if rng <= 0 or body / rng < DISP_BODY or rng < ATRMULT * atr[kk]: continue
            if direction == 1 and lo[kk] > hi[kk - 2] and lo[kk] - hi[kk - 2] >= FVG_MIN:
                found = (kk, hi[kk - 2], lo[kk]); break
            if direction == -1 and hi[kk] < lo[kk - 2] and lo[kk - 2] - hi[kk] >= FVG_MIN:
                found = (kk, lo[kk - 2], hi[kk]); break
        if not found: continue
        kk, a, b = found
        entry = (a + b) / 2
        sl = (lo[i] - 2.0) if direction == 1 else (hi[i] + 2.0)
        if (direction == 1 and entry <= sl) or (direction == -1 and entry >= sl): continue
        risk = abs(entry - sl)
        if direction == 1:
            pool = sorted([hi[j] for j in range(max(0, i - 80), i) if is_ph[j] and hi[j] > entry + 5] +
                          ([pdh[k]] if not np.isnan(pdh[k]) and pdh[k] > entry + 5 else []))
            tp = next((x for x in pool if x - entry >= MIN_RR * risk), None)
        else:
            pool = sorted([lo[j] for j in range(max(0, i - 80), i) if is_pl[j] and lo[j] < entry - 5] +
                          ([pdl[k]] if not np.isnan(pdl[k]) and pdl[k] < entry - 5 else []), reverse=True)
            tp = next((x for x in pool if entry - x >= MIN_RR * risk), None)
        if tp is None: continue

        e = None
        for j in range(kk + 1, min(kk + 1 + win, N)):
            if direction == 1 and lo[j] <= b and hi[j] >= a: e = j; break
            if direction == -1 and hi[j] >= b and lo[j] <= a: e = j; break
        if e is None: continue
        seen.add(key)

        end = min(N, e + 1 + hb)
        hit, R, xp, xj = None, None, None, end - 1
        for j in range(e, end):
            if direction == 1:
                if lo[j] <= sl: hit, R, xp, xj = "SL", -1.0, sl, j; break
                if hi[j] >= tp: hit, R, xp, xj = "TP", abs(tp - entry) / risk, tp, j; break
            else:
                if hi[j] >= sl: hit, R, xp, xj = "SL", -1.0, sl, j; break
                if lo[j] <= tp: hit, R, xp, xj = "TP", abs(tp - entry) / risk, tp, j; break
        if hit is None:
            px = cl[xj]
            R = ((px - entry) if direction == 1 else (entry - px)) / risk
            hit, xp = "open", px

        d0 = int(startpos[k])
        trades.append(dict(side="L" if direction == 1 else "S",
                           day=pd.Timestamp(d.index[i]).normalize(),
                           li=i - d0, lk=kk - d0, le=e - d0, lx=xj - d0,
                           level=round(level, 2), sweep_ext=round(lo[i] if direction == 1 else hi[i], 2),
                           fvg_lo=round(a, 2), fvg_hi=round(b, 2), entry=round(entry, 2),
                           sl=round(sl, 2), tp=round(tp, 2), rr=round(abs(tp - entry) / risk, 2),
                           hit=hit, R=round(R, 2), exit=round(xp, 2)))
    return trades


def stats(rows):
    if len(rows) == 0:
        return dict(n=0, win=0.0, avg=0.0, sum=0.0, pf=0.0)
    r = np.array([t["R"] for t in rows], float)
    gp = r[r > 0].sum(); gl = -r[r < 0].sum()
    return dict(n=len(r), win=round((r > 0).mean() * 100, 1), avg=round(r.mean(), 2),
                sum=round(r.sum(), 1), pf=round(gp / gl, 2) if gl else float("inf"))


# ---------------------------------------------------------------- cache
def cache_key():
    st = DATA.stat()
    h = hashlib.md5(f"{st.st_mtime_ns}-{st.st_size}-{PRE_BARS}-{POST_BARS}-v3".encode()).hexdigest()[:12]
    return CACHE / f"mnq_ict_{h}.pkl"


def build():
    df1 = load_1m()
    res, results = {}, {}
    for n in range(1, 10):
        d = resample(df1, n)
        res[n] = d
        tr = []
        for direction in (1, -1):
            tr += find_trades(d, direction, n)
        tr.sort(key=lambda x: (pd.Timestamp(x["day"]), x["side"]))
        results[n] = tr
    return res, results


ck = cache_key()
if ck.exists():
    print(f"cache hit -> {ck}")
    with open(ck, "rb") as f:
        RESAMPLED, RESULTS = pickle.load(f)
else:
    print("no cache — loading data + detecting...")
    RESAMPLED, RESULTS = build()
    with open(ck, "wb") as f:
        pickle.dump((RESAMPLED, RESULTS), f)
    print(f"cached -> {ck}")
for n in range(1, 10):
    s = stats(RESULTS[n])
    print(f"{n}m: {s['n']:3} trades  win {s['win']:4.1f}%  avg {s['avg']:+.2f}R  sum {s['sum']:+.1f}R  PF {s['pf']}")


# ---------------------------------------------------------------- charts
# matplotlib's Agg renderer is GIL-bound, so ThreadPool gives ~0 speedup. We use a
# PROCESS pool instead, and hand each worker only the small per-trade candle window.
def build_job(n, idx, t):
    dd = pd.Timestamp(t["day"])
    g = RESAMPLED[n]
    day = g[g.index.normalize() == dd]
    nb = len(day)
    if nb == 0:
        return None
    x0 = max(0, t["li"] - PRE_BARS)
    x1 = min(nb, t["lx"] + POST_BARS)
    if x1 <= x0:
        return None
    w = day.iloc[x0:x1]
    return dict(n=n, idx=idx, side=t["side"], hit=t["hit"], R=t["R"], level=t["level"],
                sweep_ext=t["sweep_ext"], fvg_lo=t["fvg_lo"], fvg_hi=t["fvg_hi"],
                entry=t["entry"], sl=t["sl"], tp=t["tp"], exit=t["exit"], rr=t["rr"], date=str(dd.date()),
                li=t["li"] - x0, lk=t["lk"] - x0, le=t["le"] - x0, lx=t["lx"] - x0,
                o=w["open"].tolist(), h=w["high"].tolist(), l=w["low"].tolist(),
                c=w["close"].tolist(), v=w["volume"].tolist(),
                times=[pd.Timestamp(x).strftime("%H:%M") for x in w.index])


def render(job):
    try:
        return _render(job)
    except Exception as e:
        print("plot fail", job.get("n"), job.get("idx"), e)
        return ""


def _render(job):
    o, h, l, c, v = (np.asarray(job[k]) for k in ("o", "h", "l", "c", "v"))
    m = len(o)
    xs = list(range(m))
    long = job["side"] == "L"
    li, lk, le, lx = job["li"], job["lk"], job["le"], job["lx"]
    zlo, zhi = job["fvg_lo"], job["fvg_hi"]

    fig = Figure(figsize=(13.4, 5.2), dpi=95, facecolor=BG)
    FigureCanvasAgg(fig)
    gs = fig.add_gridspec(2, 1, height_ratios=[5, 1], hspace=0.05)
    ax = fig.add_subplot(gs[0]); axv = fig.add_subplot(gs[1], sharex=ax)
    ax.set_facecolor(BG); axv.set_facecolor(BG)

    for x in xs:
        col = UP if c[x] >= o[x] else DN
        ax.vlines(x, l[x], h[x], color=col, lw=0.9)
        ax.add_patch(Rectangle((x - 0.32, min(o[x], c[x])), 0.64, max(abs(c[x] - o[x]), 0.01),
                               facecolor=col, edgecolor=col, lw=0))
        axv.bar(x, v[x], width=0.7, color=col, alpha=0.7)

    zone_col = BLUE if long else ORANGE
    entry, sl, tp, level = job["entry"], job["sl"], job["tp"], job["level"]

    # risk / reward shading between entry and exit
    ax.add_patch(Rectangle((le, min(entry, tp)), max(lx - le, 0.6), abs(tp - entry),
                           facecolor=UP, alpha=0.08, edgecolor="none", zorder=0))
    ax.add_patch(Rectangle((le, min(entry, sl)), max(lx - le, 0.6), abs(sl - entry),
                           facecolor=DN, alpha=0.08, edgecolor="none", zorder=0))

    # iFVG entry zone
    ax.add_patch(Rectangle((lk - 0.5, zlo), (lx + 1) - (lk - 0.5), zhi - zlo,
                           facecolor=zone_col, alpha=0.22, edgecolor="none", zorder=1))
    ilab_x, ilab_ha = (m - 0.4, "right") if lk > m * 0.55 else (lk - 0.4, "left")
    ax.text(ilab_x, (zlo + zhi) / 2, f"iFVG {zlo:.0f}-{zhi:.0f}", color=zone_col, fontsize=8,
            ha=ilab_ha, va="center", zorder=6,
            bbox=dict(boxstyle="round,pad=0.2", fc="#161B22", ec="none", alpha=0.75))

    # levels, drawn edge-to-edge so they read as price levels
    ax.axvline(li, color=YEL, ls=":", lw=0.9, alpha=0.7)
    ax.hlines(level, -1, m, color=YEL, ls=(0, (1, 3)), lw=1.2, alpha=0.9, zorder=2)
    ax.hlines(sl, -1, m, color=DN, ls=(0, (7, 4)), lw=1.7, alpha=0.95, zorder=2)
    ax.hlines(tp, -1, m, color=UP, ls=(0, (7, 4)), lw=1.7, alpha=0.95, zorder=2)
    ax.scatter([li], [job["sweep_ext"]], marker="s", color=YEL, s=28, zorder=5)
    # right-edge level labels
    ax.text(m - 0.4, tp, f"LRL {tp:.0f} · {job['rr']:.1f}R ", color=UP, fontsize=8.5, ha="right",
            va="bottom", zorder=6, bbox=dict(boxstyle="round,pad=0.22", fc="#161B22", ec=UP, lw=0.8, alpha=0.92))
    ax.text(m - 0.4, sl, f"SL {sl:.0f} ", color=DN, fontsize=8.5, ha="right", va="top", zorder=6,
            bbox=dict(boxstyle="round,pad=0.22", fc="#161B22", ec=DN, lw=0.8, alpha=0.92))
    ax.text(m - 0.4, level, f"sweep {level:.0f} ", color=YEL, fontsize=7.5, ha="right", va="center",
            zorder=6, bbox=dict(boxstyle="round,pad=0.18", fc="#161B22", ec="none", alpha=0.85))

    # entry / exit markers
    ax.scatter([le], [entry], marker="^" if long else "v", color=FG, s=95, edgecolor=BG, zorder=6)
    ax.scatter([lx], [job["exit"]], marker="X", color=YEL, s=130, edgecolor=BG, zorder=7)
    res_col = UP if job["R"] > 0 else DN
    near = lx > m * 0.66
    ax.annotate(f"{job['hit']}  {job['R']:+.2f}R", (lx, job["exit"]), color=FG, fontsize=9.5,
                xytext=(-12, 18) if near else (12, 18), ha="right" if near else "left",
                textcoords="offset points", bbox=dict(boxstyle="round,pad=0.35", fc="#161B22", ec=res_col, lw=1.0))
    ax.set_title(f"{job['date']}  {job['side']}  sweep {level:.0f} → iFVG {zlo:.0f}-{zhi:.0f}"
                 f"  ({job['hit']} {job['R']:+.2f}R)   [{job['n']}m]", fontsize=10.5, color=res_col)

    step = max(1, m // 14)
    ticks = xs[::step]
    ax.set_xticks(ticks)
    ax.set_xticklabels([job["times"][i] for i in ticks], fontsize=7.5)
    ax.set_xlim(-1, m)
    lows = min(min(l), sl, zlo, level)
    highs = max(max(h), tp, zhi, level)
    pad = (highs - lows) * 0.10
    ax.set_ylim(lows - pad, highs + pad)
    ax.grid(color="#21262D", lw=0.5, alpha=0.6)
    axv.set_ylabel("vol", fontsize=6.5)
    axv.grid(color="#21262D", lw=0.5, alpha=0.6, axis="y")
    axv.set_yticks([])
    fig.subplots_adjust(left=0.055, right=0.99, top=0.9, bottom=0.1)
    fn = f"{job['n']}m_{job['idx']:03d}_{job['date']}_{job['side']}.png"
    fig.savefig(FIG / fn, facecolor=BG)
    return fn


def fig_block(fn, t):
    return (f'<figure><img loading="lazy" src="figures/{fn}"/>'
            f'<figcaption class="{"up" if t["R"]>0 else "dn"}">'
            f'{pd.Timestamp(t["day"]).date()} {t["side"]} · {t["hit"]} {t["R"]:+.2f}R · '
            f'entry {t["entry"]:.0f} → exit {t["exit"]:.0f}</figcaption></figure>')


# parallel render (process pool)
jobs = []
for n in range(1, 10):
    for i, t in enumerate(RESULTS[n]):
        j = build_job(n, i, t)
        if j:
            jobs.append(j)
NWORK = min(8, (os.cpu_count() or 4))
print(f"rendering {len(jobs)} figures with {NWORK} processes...")
blocks = {}
with ProcessPoolExecutor(max_workers=NWORK) as ex:
    for j, fn in zip(jobs, ex.map(render, jobs, chunksize=4)):
        if fn:
            t = RESULTS[j["n"]][j["idx"]]
            blocks[(j["n"], j["idx"])] = fig_block(fn, t)


# ---------------------------------------------------------------- HTML
def table(rows):
    if not rows:
        return '<p class="dim">No setups on this bar size.</p>'
    out = ['<table><tr><th>Date</th><th>Side</th><th>Sweep lvl</th><th>iFVG zone</th>'
           '<th>Entry</th><th>SL</th><th>LRL (TP)</th><th>RR</th><th>Exit</th>'
           '<th>Result</th><th>R</th></tr>']
    for t in rows:
        cls = "pos" if t["R"] > 0 else "neg"
        out.append(
            f'<tr><td>{pd.Timestamp(t["day"]).date()}</td><td>{t["side"]}</td>'
            f'<td>{t["level"]:.0f}</td><td>{t["fvg_lo"]:.0f}-{t["fvg_hi"]:.0f}</td>'
            f'<td>{t["entry"]:.0f}</td><td>{t["sl"]:.0f}</td><td>{t["tp"]:.0f}</td>'
            f'<td>{t["rr"]:.1f}</td><td>{t["exit"]:.0f}</td>'
            f'<td>{t["hit"]}</td><td class="{cls}">{t["R"]:+.2f}</td></tr>')
    out.append("</table>")
    return "".join(out)


def statbar(rows):
    s = stats(rows)
    lng = stats([t for t in rows if t["side"] == "L"])
    sht = stats([t for t in rows if t["side"] == "S"])
    return (f'<div class="statbar">'
            f'<span>trades <b>{s["n"]}</b></span>'
            f'<span>win <b>{s["win"]}%</b></span>'
            f'<span>avg <b class="{"up" if s["avg"]>0 else "dn"}">{s["avg"]:+.2f}R</b></span>'
            f'<span>sum <b class="{"up" if s["sum"]>0 else "dn"}">{s["sum"]:+.1f}R</b></span>'
            f'<span>PF <b>{s["pf"]}</b></span>'
            f'<span class="dim">L: n={lng["n"]} win {lng["win"]}% sum {lng["sum"]:+.1f}R</span>'
            f'<span class="dim">S: n={sht["n"]} win {sht["win"]}% sum {sht["sum"]:+.1f}R</span>'
            f'</div>')


overview_rows = ""
tabs_btns, tabs_divs = [], []
for n in range(1, 10):
    rows = RESULTS[n]
    s = stats(rows)
    act = " active" if n == 1 else ""
    tabs_btns.append(f'<button class="tabbtn{act}" onclick="showTab({n},this)">{n} min</button>')
    figs = "".join(blocks.get((n, i), "") for i in range(len(rows)))
    tabs_divs.append(
        f'<div id="tab-{n}" class="tabpane{act}">'
        f'<h2>{n}-minute — sweep → iFVG → LRL</h2>{statbar(rows)}'
        f'<h3>Trade list ({len(rows)})</h3>{table(rows)}'
        f'<h3>Charts ({len(rows)}) — zoomed on each trade</h3><div class="grid">{figs}</div></div>')
    cls = "pos" if s["sum"] > 0 else "neg"
    overview_rows += (f'<tr><td>{n} min</td><td>{s["n"]}</td><td>{s["win"]}%</td>'
                      f'<td>{s["avg"]:+.2f}</td><td class="{cls}">{s["sum"]:+.1f}</td>'
                      f'<td>{s["pf"]}</td></tr>')

CSS = ("body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;max-width:1320px;"
       "margin:0 auto;padding:20px;line-height:1.5}h1,h2{border-bottom:1px solid #30363D;padding-bottom:6px}"
       "h2{border-left:4px solid #1F6FEB;padding-left:10px}h3{color:#8B949E;font-size:14px;margin:16px 0 6px}"
       "table{border-collapse:collapse;width:100%;margin:10px 0;font-size:12.5px}"
       "th,td{border:1px solid #30363D;padding:4px 8px;text-align:right;font-variant-numeric:tabular-nums}"
       "th:first-child,td:first-child{text-align:left}th{background:#161B22}"
       ".tabbar{display:flex;gap:4px;flex-wrap:wrap;margin:14px 0;position:sticky;top:0;background:#0D1117;padding:8px 0;z-index:10}"
       ".tabbtn{background:#161B22;color:#E6EDF3;border:1px solid #30363D;border-radius:6px;padding:6px 14px;cursor:pointer;font-size:13px}"
       ".tabbtn.active{background:#1F6FEB;border-color:#1F6FEB;font-weight:600}"
       ".tabpane{display:none}.tabpane.active{display:block}"
       ".statbar{display:flex;gap:18px;flex-wrap:wrap;background:#161B22;border-left:3px solid #1F6FEB;padding:8px 12px;border-radius:6px;font-size:13px}"
       ".statbar b{font-variant-numeric:tabular-nums}"
       ".grid{display:grid;grid-template-columns:1fr;gap:14px}"
       "figure{margin:0}img{width:100%;background:#0D1117;border:1px solid #30363D;border-radius:6px}"
       "figcaption{font-size:12px;color:#8B949E;padding:3px 2px}"
       ".up{color:#3FB950}.dn{color:#F85149}.dim{color:#8B949E}"
       "td.pos{color:#3FB950;font-weight:600}td.neg{color:#F85149;font-weight:600}"
       "tr:hover td{background:#161B22}")

JS = ("function showTab(n,btn){document.querySelectorAll('.tabpane').forEach(e=>e.classList.remove('active'));"
      "document.querySelectorAll('.tabbtn').forEach(e=>e.classList.remove('active'));"
      "document.getElementById('tab-'+n).classList.add('active');btn.classList.add('active');}")

html = f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>MNQ ICT setups v1 — sweep → iFVG → LRL (1–9 min)</title><style>{CSS}</style></head><body>
<h1>MNQ — Liquidity Sweep → iFVG → LRL — v1 (1–9 min tabs)</h1>
<p class="dim">Setup: stop-hunt sweep of a swing low / PD low (2–45 pts, closes back inside) →
displacement leaves a ≥3pt FVG (the <b>iFVG</b> entry zone) → entry at FVG midpoint, SL beyond the
sweep wick, target = nearest unswept buy/sell-side liquidity ≥2R away (<b>LRL</b>). CME MNQ RTH,
1-min data (2026-01-20 → 04-15); 2–9m resampled. Charts zoomed to each trade ({PRE_BARS} bars before
the sweep, {POST_BARS} after the exit). Both long & short mirror setups shown.</p>
<table><tr><th>Bar size</th><th>Trades</th><th>Win</th><th>Avg R</th><th>Sum R</th><th>PF</th></tr>
{overview_rows}</table>
<div class="tabbar">{''.join(tabs_btns)}</div>
{''.join(tabs_divs)}
<script>{JS}</script>
</body></html>"""

(OUT / "MNQ_ICT_SETUPS_report_v1.html").write_text(html)
nfig = len(list(FIG.glob("*.png")))
print(f"saved report ({len(html)//1024} KB) + {nfig} figures -> {OUT/'MNQ_ICT_SETUPS_report_v1.html'}")
