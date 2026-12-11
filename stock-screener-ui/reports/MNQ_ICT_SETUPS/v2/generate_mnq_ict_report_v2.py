"""MNQ ICT setups — v2 — sweep -> iFVG entry -> LRL target (rules T1 & T3).

Same sweep/entry/SL detection as v1. Two LRL target rules, both shown as switchable sets:
  T1 = nearest UNTAPPED swing high above entry (first buy-side liquidity overhead)   [best overall]
  T3 = most recent swing high BROKEN by the displacement (local low-level resistance) [smoothest]

Chart style follows the reference image:
  - GREEN reward zone  : entry -> LRL target, with a diagonal "low resistance liquidity" arrow
  - RED   risk zone    : entry -> SL
  - BLUE  iFVG band    : the entry gap
  - dotted sweep level + sweep extreme marker
  - entry triangle + exit X + result

Output: v2/MNQ_ICT_SETUPS_report_v2.html  (rule toggle T1/T3, then 1..9 min tabs) + v2/figures/
"""
import os, pickle, hashlib, math
from concurrent.futures import ProcessPoolExecutor
import multiprocessing as mp
try:
    mp.set_start_method("fork")
except RuntimeError:
    pass
import pandas as pd, numpy as np

import matplotlib
matplotlib.use("Agg")
from matplotlib.figure import Figure
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.patches import Rectangle, Polygon
from pathlib import Path

DATA = Path("/media/mysyntax/LENOVO_USB_/cme-futures-ohlc-main/MNQ/MNQ_1min_20260120_20260415.csv")
OUT = Path(__file__).resolve().parent
FIG = OUT / "figures"
FIG.mkdir(parents=True, exist_ok=True)
CACHE = Path("/tmp/opencode/mnq_ict_cache")
CACHE.mkdir(parents=True, exist_ok=True)
ORIGIN = pd.Timestamp("2026-01-20 09:30", tz="America/New_York")
RULES = ["LRL"]

LOOK = 80
BUF, MAXDIST = 2.0, 45.0
DISP_BODY, ATRMULT, FVG_MIN = 0.55, 1.2, 3.0
LOOK_DISP, ENTRY_MIN, HORIZON_MIN = 5, 15, 240
FVG_MAX_ATR = 3.0   # reject FVGs larger than 3xATR (session-gap artefacts)
PRE_BARS, POST_BARS = 20, 14

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
BLUE, YEL, ORANGE, GREEN = "#58A6FF", "#D29922", "#F0883E", "#7EE787"
LRL_COL = "#A371F7"   # violet — LRL range (distinct from green up-candles / red / blue / yellow)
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
    """Return flat trade dicts for each rule (T1,T3)."""
    d = df.copy(); d["day"] = d.index.normalize()
    hi, lo, cl, op = d["high"].values, d["low"].values, d["close"].values, d["open"].values
    atr = (d["high"] - d["low"]).rolling(14).mean().values
    N = len(d); w = 3
    is_ph = np.zeros(N, bool); is_pl = np.zeros(N, bool)
    for i in range(w, N - w):
        if hi[i] == max(hi[i - w:i + w + 1]): is_ph[i] = True
        if lo[i] == min(lo[i - w:i + w + 1]): is_pl[i] = True
    days = list(pd.Index(d["day"].unique())); dmap = {x: k for k, x in enumerate(days)}
    di = np.array([dmap[x] for x in d["day"]])
    daily = d.groupby("day").agg(dh=("high", "max"), dl=("low", "min"))
    pdh = np.full(len(days), np.nan); pdl = np.full(len(days), np.nan)
    for k in range(1, len(days)):
        pdh[k] = daily["dh"].iloc[k - 1]; pdl[k] = daily["dl"].iloc[k - 1]
    startpos = np.searchsorted(di, np.arange(len(days)))
    win = max(6, int(round(ENTRY_MIN / n))); hb = max(1, int(round(HORIZON_MIN / n)))
    seen = set(); out = []
    for i in range(40, N - 3):
        if not np.isfinite(atr[i]) or atr[i] <= 0: continue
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
            if di[kk] != di[kk - 1] or di[kk] != di[kk - 2]: continue   # FVG must be within one session
            rng = hi[kk] - lo[kk]; body = (cl[kk] - op[kk]) if direction == 1 else (op[kk] - cl[kk])
            if rng <= 0 or body / rng < DISP_BODY or rng < ATRMULT * atr[kk]: continue
            if direction == 1 and lo[kk] > hi[kk - 2]:
                gap = lo[kk] - hi[kk - 2]
                if FVG_MIN <= gap <= FVG_MAX_ATR * atr[kk]: found = (kk, hi[kk - 2], lo[kk]); break
            if direction == -1 and hi[kk] < lo[kk - 2]:
                gap = lo[kk - 2] - hi[kk]
                if FVG_MIN <= gap <= FVG_MAX_ATR * atr[kk]: found = (kk, lo[kk - 2], hi[kk]); break
        if not found: continue
        kk, a, b = found; entry = float(cl[kk])   # <<< ENTER at the iFVG formation bar (close)
        if di[kk] != di[i]: continue          # FVG must be in the same session as the sweep
        # reject cases where the FVG dips to/below the sweep extreme (invalid reversal FVG)
        if direction == 1 and a <= lo[i]: continue
        if direction == -1 and b >= hi[i]: continue
        sl = (lo[i] - 2.0) if direction == 1 else (hi[i] + 2.0)
        if (direction == 1 and entry <= sl) or (direction == -1 and entry >= sl): continue
        risk = abs(entry - sl)

        e = kk                                    # entry bar = the iFVG formation bar
        seen.add(key)
        d0 = int(startpos[k])
        # ---- TARGET = first swing-high pivot after the entry giving >= 1R ----
        piv_next = [j for j in range(kk + 1, min(kk + 1 + 40, N))
                    if (is_ph[j] if direction == 1 else is_pl[j])]
        cands = [j for j in piv_next
                 if ((hi[j] >= entry + 1.0 * risk) if direction == 1 else (lo[j] <= entry - 1.0 * risk))]
        if not cands: continue
        tb = cands[0]
        if di[tb] != di[i]: continue
        tp = float(hi[tb] if direction == 1 else lo[tb])
        if direction == 1 and tp <= entry + 1: continue
        if direction == -1 and tp >= entry - 1: continue
        day_end = e + 1
        while day_end < N and di[day_end] == di[i]:
            day_end += 1
        end = min(N, e + 1 + hb, day_end); hit = None; R = None; xj = end - 1; xp = None
        for j in range(e, end):
            if direction == 1:
                if lo[j] <= sl: hit, R, xj, xp = "SL", -1.0, j, sl; break
                if hi[j] >= tp: hit, R, xj, xp = "TP", abs(tp - entry) / risk, j, tp; break
            else:
                if hi[j] >= sl: hit, R, xj, xp = "SL", -1.0, j, sl; break
                if lo[j] <= tp: hit, R, xj, xp = "TP", abs(tp - entry) / risk, j, tp; break
        if hit is None:
            xp = cl[xj]; R = ((xp - entry) if direction == 1 else (entry - xp)) / risk; hit = "open"
        out.append(dict(rule="LRL", side="L" if direction == 1 else "S",
                        day=pd.Timestamp(d.index[i]).normalize(),
                        li=i - d0, lk=kk - d0, le=e - d0, lx=xj - d0, tbb=tb - d0,
                        level=round(level, 2), sweep_ext=round(lo[i] if direction == 1 else hi[i], 2),
                        fvg_lo=round(a, 2), fvg_hi=round(b, 2), entry=round(entry, 2),
                        sl=round(sl, 2), tp=round(tp, 2), rr=round(abs(tp - entry) / risk, 2),
                        hit=hit, R=round(R, 2), exit=round(xp, 2), stop=round(risk, 2)))
    return out


def stats(rows):
    if not rows:
        return dict(n=0, win=0.0, avg=0.0, sum=0.0, pf=0.0)
    r = np.array([t["R"] for t in rows], float)
    gp = r[r > 0].sum(); gl = -r[r < 0].sum()
    return dict(n=len(r), win=round((r > 0).mean() * 100, 1), avg=round(r.mean(), 2),
                sum=round(r.sum(), 1), pf=round(gp / gl, 2) if gl else float("inf"))


def cache_key():
    st = DATA.stat()
    h = hashlib.md5(f"{st.st_mtime_ns}-{st.st_size}-v7-{PRE_BARS}-{POST_BARS}".encode()).hexdigest()[:12]
    return CACHE / f"mnq_ict_v2_{h}.pkl"


ck = cache_key()
if ck.exists():
    print("cache hit", ck)
    with open(ck, "rb") as f:
        RESAMPLED, RESULTS = pickle.load(f)
else:
    print("building v2 trades...")
    raw = load_1m()
    RESAMPLED = {n: resample(raw, n) for n in range(1, 10)}
    RESULTS = {}
    for n in range(1, 10):
        for rule in RULES:
            for side in ("L", "S"):
                RESULTS[(n, rule, side)] = []
        for direction, side in ((1, "L"), (-1, "S")):
            for t in find_trades(RESAMPLED[n], direction, n):
                RESULTS[(n, t["rule"], side)].append(t)
    for kk2 in RESULTS:
        RESULTS[kk2].sort(key=lambda x: (pd.Timestamp(x["day"]), x["side"]))
    with open(ck, "wb") as f:
        pickle.dump((RESAMPLED, RESULTS), f)
    print("cached", ck)

for n in range(1, 10):
    for rule in RULES:
        for side in ("L", "S"):
            s = stats(RESULTS[(n, rule, side)])
            print(f"{n}m {rule} {side}: n={s['n']:3} win {s['win']:4.1f}% avg {s['avg']:+.2f} sum {s['sum']:+.1f}")

if os.environ.get("MNQ_CACHE_ONLY") == "1":
    print("cache built; exiting (MNQ_CACHE_ONLY)")
    raise SystemExit(0)


# ---------------------------------------------------------------- render
def build_job(n, rule, idx, t, day0):
    dd = pd.Timestamp(t["day"]); g = RESAMPLED[n]; nb = len(g)
    li = day0 + t["li"]; lk = day0 + t["lk"]; le = day0 + t["le"]; lx = day0 + t["lx"]
    x0 = max(0, li - PRE_BARS); x1 = min(nb, lx + POST_BARS)
    if x1 <= x0:
        return None
    w = g.iloc[x0:x1]
    return dict(n=n, rule=rule, idx=idx, side=t["side"], hit=t["hit"], R=t["R"], level=t["level"],
                sweep_ext=t["sweep_ext"], fvg_lo=t["fvg_lo"], fvg_hi=t["fvg_hi"], entry=t["entry"],
                sl=t["sl"], tp=t["tp"], exit=t["exit"], rr=t["rr"], date=str(dd.date()),
                li=li - x0, lk=lk - x0, le=le - x0, lx=lx - x0,
                lbb=max(0, day0 + t.get("lbb", t["le"]) - x0), band=t.get("band", t["fvg_lo"]),
                tbb=max(0, day0 + t.get("tbb", t["lk"]) - x0),
                bpts_j=tuple((max(0, day0 + bb - x0), pp) for bb, pp in t["bpts"]) if t.get("bpts") else None,
                o=w["open"].tolist(), h=w["high"].tolist(), l=w["low"].tolist(),
                c=w["close"].tolist(), v=w["volume"].tolist(),
                times=[pd.Timestamp(x).strftime("%H:%M") for x in w.index])


def render(job):
    try:
        return _render(job)
    except Exception as e:
        print("plot fail", job.get("n"), job.get("rule"), job.get("idx"), e)
        return ""


def _render(job):
    o, h, l, c, v = (np.asarray(job[k]) for k in ("o", "h", "l", "c", "v"))
    m = len(o); xs = list(range(m)); long = job["side"] == "L"
    li, lk, le, lx = job["li"], job["lk"], job["le"], job["lx"]
    zlo, zhi = job["fvg_lo"], job["fvg_hi"]
    zf_lo, zf_hi = min(zlo, zhi), max(zlo, zhi)   # normalise (short FVGs are inverted)
    entry, sl, tp, level = job["entry"], job["sl"], job["tp"], job["level"]

    fig = Figure(figsize=(13.4, 4.5), dpi=95, facecolor=BG); FigureCanvasAgg(fig)
    ax = fig.add_subplot(111)
    ax.set_facecolor(BG)
    for x in xs:
        col = UP if c[x] >= o[x] else DN
        ax.vlines(x, l[x], h[x], color=col, lw=0.9)
        ax.add_patch(Rectangle((x - 0.32, min(o[x], c[x])), 0.64, max(abs(c[x] - o[x]), 0.01),
                               facecolor=col, edgecolor=col, lw=0))

    # ---- LRL = the leg from the sweep up to the swing-high (forms BEFORE the entry) ----
    tb = int(job.get("tbb", lk))
    a0 = max(0, min(li, tb)); a1 = min(m - 1, max(li + 1, tb))
    b_top = max(float(np.max(h[a0:a1 + 1])), tp)
    b_bot = min(float(np.min(l[a0:a1 + 1])), tp)
    ylo_b, yhi_b = b_bot, b_top
    ax.add_patch(Rectangle((a0 - 0.5, b_bot), (a1 + 1.5) - (a0 - 0.5), b_top - b_bot,
                           facecolor=LRL_COL, alpha=0.30, edgecolor=LRL_COL, lw=1.6, zorder=1))
    ax.text(a0 - 0.6, b_top, f"LRL {tp:.0f} ({job['rr']:.1f}R)", color=LRL_COL, fontsize=7.4,
            ha="right", va="bottom", zorder=8,
            bbox=dict(boxstyle="round,pad=0.18", fc="#161B22", ec=LRL_COL, lw=0.6, alpha=0.9))
    # risk zone (entry -> SL)
    ax.add_patch(Rectangle((le, min(entry, sl)), (lx + 1.5) - le, abs(sl - entry), facecolor=DN,
                           alpha=0.22, edgecolor=DN, lw=1.0, zorder=1))
    # ---- iFVG: compact box (gap + a couple of bars to the entry), like the reference image ----
    zone_col = BLUE if long else ORANGE
    bx0 = lk - 0.5; bx1 = min(lx + 1.0, le + 2.5)
    ax.add_patch(Rectangle((bx0, zf_lo), max(2.4, bx1 - bx0), zf_hi - zf_lo, facecolor=zone_col,
                           alpha=0.30, edgecolor=zone_col, lw=0.8, zorder=2))
    ilab_x, ilab_ha = (bx1 + 0.4, "left") if bx1 < m * 0.6 else (bx0 - 0.4, "right")
    ax.text(ilab_x, (zf_lo + zf_hi) / 2, f" iFVG {zf_lo:.0f}-{zf_hi:.0f} ", color=zone_col, fontsize=7.5,
            ha=ilab_ha, va="center", zorder=7, bbox=dict(boxstyle="round,pad=0.18", fc="#161B22", ec="none", alpha=0.75))
    # ---- levels ----
    ax.axvline(li, color=YEL, ls=":", lw=0.9, alpha=0.7)
    ax.hlines(level, -1, m, color=YEL, ls=(0, (1, 3)), lw=1.2, alpha=0.9, zorder=3)
    ax.scatter([li], [job["sweep_ext"]], marker="s", color=YEL, s=28, zorder=6)
    ax.hlines(sl, -1, m, color=DN, ls=(0, (7, 4)), lw=1.5, alpha=0.95, zorder=3)
    ax.text(m - 0.4, sl, f"SL {sl:.0f} ", color=DN, fontsize=8.5, ha="right", va="top", zorder=7,
            bbox=dict(boxstyle="round,pad=0.22", fc="#161B22", ec=DN, lw=0.8, alpha=0.92))
    ax.text(m - 0.4, level, f"sweep {level:.0f} ", color=YEL, fontsize=7.5, ha="right", va="center",
            zorder=7, bbox=dict(boxstyle="round,pad=0.18", fc="#161B22", ec="none", alpha=0.85))
    # ---- markers ----
    ax.scatter([le], [entry], marker="^" if long else "v", color=FG, s=95, edgecolor=BG, zorder=8)
    ax.scatter([lx], [job["exit"]], marker="X", color=YEL, s=130, edgecolor=BG, zorder=9)
    res_col = UP if job["R"] > 0 else DN
    near = lx > m * 0.66
    ax.annotate(f"{job['hit']}  {job['R']:+.2f}R", (lx, job["exit"]), color=FG, fontsize=9.5,
                xytext=(-12, 18) if near else (12, 18), ha="right" if near else "left",
                textcoords="offset points", bbox=dict(boxstyle="round,pad=0.35", fc="#161B22", ec=res_col, lw=1.0))
    # ---- extents first, so the diagonal label can use data->display transform ----
    step = max(1, m // 10); ticks = xs[::step]
    ax.set_xticks(ticks); ax.set_xticklabels([job["times"][i] for i in ticks], fontsize=7.5)
    ax.set_xlim(-1, m)
    # include BOTH sl and tp (either side) so LRL & SL are always on-chart
    lows = float(min(np.min(l), sl, tp, zf_lo, zf_hi, level, ylo_b))
    highs = float(max(np.max(h), sl, tp, zf_lo, zf_hi, level, yhi_b))
    pad = (highs - lows) * 0.09
    y0, y1 = lows - pad, highs + pad
    ax.set_ylim(y0, y1)
    ax.set_title(f"{job['date']}  {job['side']}  [{job['rule']}]  sweep {level:.0f} → iFVG {zlo:.0f}-{zhi:.0f}"
                 f" → target {tp:.0f}  ({job['hit']} {job['R']:+.2f}R)   [{job['n']}m]", fontsize=10.2, color=res_col)
    ax.grid(color="#21262D", lw=0.5, alpha=0.6)
    fig.subplots_adjust(left=0.055, right=0.99, top=0.91, bottom=0.12)
    fn = f"{job['rule']}_{job['n']}m_{job['idx']:03d}_{job['date']}_{job['side']}.png"
    fig.savefig(FIG / fn, facecolor=BG)
    return fn


# ---- day-first-index map (for global-position windows) ----
DAY0 = {}
for n in range(1, 10):
    g = RESAMPLED[n]; d0 = {}
    for pos, ts in enumerate(g.index):
        d0.setdefault(ts.normalize(), pos)
    DAY0[n] = d0

# ---- DEMO mode: render ONE trade per timeframe only (fast iteration) ----
if os.environ.get("MNQ_DEMO") == "1":
    demo = []
    for n in range(1, 10):
        rows = RESULTS[(n, RULES[0], "L")] or RESULTS[(n, RULES[0], "S")]
        if not rows:
            continue
        t = rows[len(rows) // 2]
        j = build_job(n, RULES[0], 0, t, DAY0[n].get(pd.Timestamp(t["day"]), 0))
        if j:
            demo.append(j)
    with ProcessPoolExecutor(max_workers=min(8, os.cpu_count() or 4)) as ex:
        fns = list(ex.map(render, demo, chunksize=1))
    cards = "".join(
        f'<h3>{j["rule"]} · {j["n"]}m · {j["date"]} {j["side"]} · {j["hit"]} {j["R"]:+.2f}R</h3>'
        f'<img loading="lazy" src="figures/{fn}"/>'
        for j, fn in zip(demo, fns) if fn)
    style = ("body{background:#0D1117;color:#E6EDF3;font-family:system-ui;max-width:1320px;margin:0 auto;padding:20px}"
             "img{width:100%;border:1px solid #30363D;border-radius:6px;margin:6px 0}h3{color:#8B949E}")
    (OUT / "MNQ_ICT_SETUPS_demo.html").write_text(
        "<!DOCTYPE html><html><head><meta charset='utf-8'><style>" + style +
        "</style></head><body><h1>MNQ v2 — DEMO (1 trade per timeframe)</h1>" + cards + "</body></html>")
    print(f"DEMO saved: {sum(1 for f in fns if f)} figures -> MNQ_ICT_SETUPS_demo.html")
    raise SystemExit(0)

jobs = []
for n in range(1, 10):
    for rule in RULES:
        for side in ("L", "S"):
            for i, t in enumerate(RESULTS[(n, rule, side)]):
                j = build_job(n, rule, i, t, DAY0[n].get(pd.Timestamp(t["day"]), 0))
                if j: jobs.append(j)
NWORK = min(8, (os.cpu_count() or 4))
print(f"rendering {len(jobs)} figures with {NWORK} processes...")
blocks = {}
with ProcessPoolExecutor(max_workers=NWORK) as ex:
    for j, fn in zip(jobs, ex.map(render, jobs, chunksize=4)):
        if fn:
            blocks[(j["n"], j["rule"], j["side"], j["idx"])] = fn


# ---------------------------------------------------------------- HTML
def table(rows):
    if not rows:
        return '<p class="dim">No setups.</p>'
    o = ['<table><tr><th>Date</th><th>Side</th><th>Sweep lvl</th><th>iFVG zone</th><th>Entry</th>'
         '<th>SL</th><th>Target (TP)</th><th>RR</th><th>Exit</th><th>Result</th><th>R</th></tr>']
    for t in rows:
        cls = "pos" if t["R"] > 0 else "neg"
        o.append(f'<tr><td>{pd.Timestamp(t["day"]).date()}</td><td>{t["side"]}</td><td>{t["level"]:.0f}</td>'
                 f'<td>{t["fvg_lo"]:.0f}-{t["fvg_hi"]:.0f}</td><td>{t["entry"]:.0f}</td><td>{t["sl"]:.0f}</td>'
                 f'<td>{t["tp"]:.0f}</td><td>{t["rr"]:.1f}</td><td>{t["exit"]:.0f}</td><td>{t["hit"]}</td>'
                 f'<td class="{cls}">{t["R"]:+.2f}</td></tr>')
    o.append("</table>")
    return "".join(o)


def statbar(rows):
    s = stats(rows); lng = stats([t for t in rows if t["side"] == "L"]); sht = stats([t for t in rows if t["side"] == "S"])
    return ('<div class="statbar">'
            f'<span>trades <b>{s["n"]}</b></span><span>win <b>{s["win"]}%</b></span>'
            f'<span>avg <b class="{"up" if s["avg"]>0 else "dn"}">{s["avg"]:+.2f}R</b></span>'
            f'<span>sum <b class="{"up" if s["sum"]>0 else "dn"}">{s["sum"]:+.1f}R</b></span>'
            f'<span>PF <b>{s["pf"]}</b></span>'
            f'<span class="dim">L n={lng["n"]} {lng["win"]}% {lng["sum"]:+.1f}R</span>'
            f'<span class="dim">S n={sht["n"]} {sht["win"]}% {sht["sum"]:+.1f}R</span></div>')


def figs(n, rule):
    out = []
    for side in ("L", "S"):
        rows = RESULTS[(n, rule, side)]
        for i, t in enumerate(rows):
            fn = blocks.get((n, rule, side, i))
            if not fn: continue
            out.append(f'<figure><img loading="lazy" src="figures/{fn}"/>'
                       f'<figcaption class="{"up" if t["R"]>0 else "dn"}">{pd.Timestamp(t["day"]).date()} {t["side"]}'
                       f' · {t["hit"]} {t["R"]:+.2f}R · entry {t["entry"]:.0f} → exit {t["exit"]:.0f}</figcaption></figure>')
    return "".join(out)


# overview table (per rule, per tf, both sides)
ov = ""
for rule in RULES:
    for n in range(1, 10):
        rows = RESULTS[(n, rule, "L")] + RESULTS[(n, rule, "S")]
        s = stats(rows); l = stats(RESULTS[(n, rule, "L")])
        cls = "pos" if s["sum"] > 0 else "neg"
        ov += (f'<tr><td>{rule}</td><td>{n} min</td><td>{s["n"]}</td><td>{s["win"]}%</td>'
               f'<td>{s["avg"]:+.2f}</td><td class="{cls}">{s["sum"]:+.1f}</td><td>{s["pf"]}</td>'
               f'<td class="{"pos" if l["sum"]>0 else "neg"}">{l["sum"]:+.1f}R</td></tr>')

panes, rulebtns, tfbtns = "", "", ""
for ri, rule in enumerate(RULES):
    rulebtns += f'<button class="rbtn{" active" if ri==0 else ""}" onclick="setRule(\'{rule}\',this)">{rule} — {"nearest untapped high" if rule=="T1" else "broken resistance"}</button>'
for n in range(1, 10):
    tfbtns += f'<button class="tbtn{" active" if n==1 else ""}" onclick="setTF({n},this)">{n} min</button>'
for rule in RULES:
    for n in range(1, 10):
        rows = RESULTS[(n, rule, "L")] + RESULTS[(n, rule, "S")]
        panes += (f'<div id="{rule}-{n}" class="pane{" active" if rule==RULES[0] and n==1 else ""}">'
                  f'<h2>{rule} · {n}-minute</h2>{statbar(rows)}'
                  f'<h3>Trade list ({len(rows)})</h3>{table(rows)}'
                  f'<h3>Charts ({len(rows)})</h3><div class="grid">{figs(n, rule)}</div></div>')

CSS = ("body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;max-width:1320px;margin:0 auto;padding:20px;line-height:1.5}"
       "h1,h2{border-bottom:1px solid #30363D;padding-bottom:6px}h2{border-left:4px solid #1F6FEB;padding-left:10px}"
       "h3{color:#8B949E;font-size:14px;margin:16px 0 6px}"
       "table{border-collapse:collapse;width:100%;margin:10px 0;font-size:12.5px}"
       "th,td{border:1px solid #30363D;padding:4px 8px;text-align:right;font-variant-numeric:tabular-nums}"
       "th:first-child,td:first-child{text-align:left}th{background:#161B22}"
       ".bar{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0;position:sticky;top:0;background:#0D1117;padding:8px 0;z-index:10}"
       "button{background:#161B22;color:#E6EDF3;border:1px solid #30363D;border-radius:6px;padding:6px 12px;cursor:pointer;font-size:13px}"
       ".rbtn.active{background:#238636;border-color:#238636;font-weight:600}.tbtn.active{background:#1F6FEB;border-color:#1F6FEB;font-weight:600}"
       ".pane{display:none}.pane.active{display:block}"
       ".statbar{display:flex;gap:18px;flex-wrap:wrap;background:#161B22;border-left:3px solid #1F6FEB;padding:8px 12px;border-radius:6px;font-size:13px}"
       ".grid{display:grid;grid-template-columns:1fr;gap:14px}"
       "figure{margin:0}img{width:100%;background:#0D1117;border:1px solid #30363D;border-radius:6px}"
       "figcaption{font-size:12px;color:#8B949E;padding:3px 2px}"
       ".up{color:#3FB950}.dn{color:#F85149}.dim{color:#8B949E}td.pos{color:#3FB950;font-weight:600}td.neg{color:#F85149;font-weight:600}"
       "tr:hover td{background:#161B22}")

JS = ("let RULE='T1',TF=1;"
      "function render(){document.querySelectorAll('.pane').forEach(e=>e.classList.remove('active'));"
      "document.getElementById(RULE+'-'+TF).classList.add('active');}"
      "function setRule(r,b){RULE=r;document.querySelectorAll('.rbtn').forEach(e=>e.classList.remove('active'));b.classList.add('active');render();}"
      "function setTF(t,b){TF=t;document.querySelectorAll('.tbtn').forEach(e=>e.classList.remove('active'));b.classList.add('active');render();}")

html = f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>MNQ ICT setups v2 — sweep → iFVG → LRL (T1 & T3)</title><style>{CSS}</style></head><body>
<h1>MNQ — Sweep → iFVG → LRL — v2 (rules T1 & T3)</h1>
<p class="dim">Sweep of a swing/PD low (2–45 pts, closes back inside) → displacement leaves a ≥3pt FVG
(the <b>iFVG</b> entry) → <b>enter on the iFVG</b> → <b>hold to the target liquidity pool</b> (green reward
zone). The <b>“low resistance liquidity”</b> is the diagonal <b>run/trend</b> into that pool — <i>not</i> a
horizontal level. Target pool rule: <b>T1</b> = nearest untapped swing high · <b>T3</b> = most recent swing
high broken by the displacement. CME MNQ RTH 1-min (2026-01-20 → 04-15); 2–9m resampled.</p>
<table><tr><th>Rule</th><th>TF</th><th>Trades</th><th>Win</th><th>Avg R</th><th>Sum R</th><th>PF</th><th>Long Sum R</th></tr>
{ov}</table>
<div class="bar">{rulebtns}</div>
<div class="bar">{tfbtns}</div>
{panes}
<script>{JS}</script>
</body></html>"""
(OUT / "MNQ_ICT_SETUPS_report_v2.html").write_text(html)
print(f"saved v2 report ({len(html)//1024} KB) + {len(list(FIG.glob('*.png')))} figures -> {OUT/'MNQ_ICT_SETUPS_report_v2.html'}")
