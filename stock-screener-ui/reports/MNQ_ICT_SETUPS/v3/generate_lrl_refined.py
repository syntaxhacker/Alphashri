"""LRL strategy report — refined (best_r6) — exact concepts only.

Concepts:
  1. Liquidity sweep of a prior swing low/high (wick beyond + close back inside).
  2. Displacement leaves an FVG (the iFVG).
  3. ENTER on the RETRACE into the iFVG.
  4. SL at the sweep extreme.
  5. EXIT after N minutes (time stop) or on the SL. (morning session only)
"""
import os, pickle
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
from matplotlib.patches import Rectangle
from pathlib import Path

DUKA = "/tmp/opencode/duka_nq_1m.pkl"
OUT = Path(__file__).resolve().parent
FIG = OUT / "figures"; FIG.mkdir(parents=True, exist_ok=True)
LAST_N_DAYS = 60
P = dict(buf=3.0, maxdist=70.0, disp_body=0.45, atr_mult=1.2, fvg_min=3.0, fvg_max_atr=3.0,
         look_disp=5, entry_win=5, sl_buf=0.0, horizon=240, time_bars=60, sess_start=570, sess_end=690)

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
BLUE, YEL = "#58A6FF", "#D29922"
matplotlib.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                            "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                            "axes.edgecolor": "#30363D", "savefig.facecolor": BG, "figure.max_open_warning": 0})

def load():
    df = pickle.load(open(DUKA, "rb")); df = df.rename(columns={c: c.lower() for c in df.columns})
    if df.index.tz is None: df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert("America/New_York")
    m = df.index.hour*60 + df.index.minute
    return df[(m >= 570) & (m < 960)][["open", "high", "low", "close", "volume"]].astype(float)

def scan(df, direction):
    b, md, db, am, slb = P["buf"], P["maxdist"], P["disp_body"], P["atr_mult"], P["sl_buf"]
    fmin, fmax, ld, ew, hor, tb = P["fvg_min"], P["fvg_max_atr"], P["look_disp"], P["entry_win"], P["horizon"], P["time_bars"]
    ss, se = P["sess_start"], P["sess_end"]
    d = df.copy(); d["day"] = d.index.normalize()
    mins = d.index.hour*60 + d.index.minute
    hi, lo, cl, op = d["high"].values, d["low"].values, d["close"].values, d["open"].values
    atr = (d["high"]-d["low"]).rolling(14).mean().values; N = len(d); w = 3
    is_ph = np.zeros(N, bool); is_pl = np.zeros(N, bool)
    for i in range(w, N-w):
        if hi[i] == max(hi[i-w:i+w+1]): is_ph[i] = True
        if lo[i] == min(lo[i-w:i+w+1]): is_pl[i] = True
    days = list(pd.Index(d["day"].unique())); dmap = {x: j for j, x in enumerate(days)}
    di = np.array([dmap[x] for x in d["day"]])
    daily = d.groupby("day").agg(dh=("high","max"), dl=("low","min"))
    pdh = np.full(len(days), np.nan); pdl = np.full(len(days), np.nan)
    for j in range(1, len(days)): pdh[j] = daily["dh"].iloc[j-1]; pdl[j] = daily["dl"].iloc[j-1]
    out = []; seen = set()
    for i in range(40, N-3):
        if not np.isfinite(atr[i]) or atr[i] <= 0: continue
        if mins[i] < ss or mins[i] >= se: continue          # morning session only
        j = di[i]
        if direction == 1:
            c = [lo[t] for t in range(max(0,i-40),i) if is_pl[t]]
            if not np.isnan(pdl[j]): c.append(pdl[j])
            lv = [x for x in c if lo[i] < x-b and lo[i] >= x-md]
            if not lv: continue
            level = max(lv)
            if not (lo[i] < level-b and cl[i] > level): continue
        else:
            c = [hi[t] for t in range(max(0,i-40),i) if is_ph[t]]
            if not np.isnan(pdh[j]): c.append(pdh[j])
            lv = [x for x in c if hi[i] > x+b and hi[i] <= x+md]
            if not lv: continue
            level = min(lv)
            if not (hi[i] > level+b and cl[i] < level): continue
        key = (j, direction, round(level,1))
        if key in seen: continue
        found = None
        for kk in range(i+1, min(i+1+ld, N-2)):
            if di[kk] != di[kk-1] or di[kk] != di[kk-2]: continue
            rng = hi[kk]-lo[kk]; body = (cl[kk]-op[kk]) if direction == 1 else (op[kk]-cl[kk])
            if rng <= 0 or body/rng < db or rng < am*atr[kk]: continue
            if direction == 1 and lo[kk] > hi[kk-2]:
                g = lo[kk]-hi[kk-2]
                if fmin <= g <= fmax*atr[kk]: found = (kk, hi[kk-2], lo[kk]); break
            if direction == -1 and hi[kk] < lo[kk-2]:
                g = lo[kk-2]-hi[kk]
                if fmin <= g <= fmax*atr[kk]: found = (kk, lo[kk-2], hi[kk]); break
        if not found: continue
        kk, a, b_ = found
        if di[kk] != di[i] or (direction == 1 and a <= lo[i]) or (direction == -1 and b_ >= hi[i]): continue
        mid = (a + b_) / 2.0
        e = None
        for t in range(kk+1, min(kk+1+ew, N)):
            if lo[t] <= mid <= hi[t]: e = t; break   # LIMIT fill at the iFVG midpoint (CE)
        if e is None or di[e] != di[i]: continue
        entry = float(mid); sl = lo[i]-slb if direction == 1 else hi[i]+slb
        if (direction == 1 and entry <= sl) or (direction == -1 and entry >= sl): continue
        risk = abs(entry-sl)
        seen.add(key)
        day_end = e+1
        while day_end < N and di[day_end] == di[i]: day_end += 1
        end = min(N, e+1+max(1,int(round(hor/1))), day_end)   # TF=1
        R = None; xb = end-1; why = "time"
        for t in range(e+1, end):
            if ((lo[t] <= sl) if direction == 1 else (hi[t] >= sl)):
                R = ((sl-entry) if direction == 1 else (entry-sl))/risk; xb = t; why = "stop"; break
            if t-e >= tb:
                px = cl[t]; R = ((px-entry) if direction == 1 else (entry-px))/risk; xb = t; why = "time"; break
        if R is None:
            px = cl[end-1]; R = ((px-entry) if direction == 1 else (entry-px))/risk; why = "time"
        out.append(dict(side="L" if direction == 1 else "S", ts=df.index[i], day=df.index[i].normalize(),
                        li=i, kk=kk, le=e, lx=xb, level=float(level),
                        sweep_ext=float(lo[i] if direction == 1 else hi[i]),
                        fvg_lo=float(a), fvg_hi=float(b_), entry=entry, sl=float(sl),
                        exit=float(sl if why == "stop" else cl[xb]), R=float(R), risk=float(risk),
                        hold=int(xb-e), why=why))
    return out

def stats(rows):
    if not rows: return "n=0"
    r = np.array([x["R"] for x in rows])
    return f"n={len(rows)}  net {r.sum():+.1f}R  avg {r.mean():+.2f}R  win {(r>0).mean()*100:.0f}%  hold~{int(np.median([x['hold'] for x in rows]))}m"

def render(job):
    try:
        d = job["_df"]; li, kk, le, lx = job["li"], job["kk"], job["le"], job["lx"]
        x0 = max(0, li-25); x1 = min(len(d), lx+15); w = d.iloc[x0:x1]; m = len(w); xs = list(range(m))
        hi, lo, cl, op = w["high"].values, w["low"].values, w["close"].values, w["open"].values
        long = job["side"] == "L"
        fig = Figure(figsize=(13.4, 4.6), dpi=95, facecolor=BG); FigureCanvasAgg(fig)
        ax = fig.add_subplot(111); ax.set_facecolor(BG)
        for x in xs:
            col = UP if cl[x] >= op[x] else DN
            ax.vlines(x, lo[x], hi[x], color=col, lw=0.9)
            ax.add_patch(Rectangle((x-0.32, min(op[x],cl[x])), 0.64, max(abs(cl[x]-op[x]),0.01),
                                   facecolor=col, edgecolor=col, lw=0))
        li_, kk_, le_, lx_ = li-x0, kk-x0, le-x0, lx-x0
        zlo, zhi = min(job["fvg_lo"], job["fvg_hi"]), max(job["fvg_lo"], job["fvg_hi"])
        ax.axvline(li_, color=YEL, ls=":", lw=1.0, alpha=0.8)
        ax.hlines(job["level"], -1, m, color=YEL, ls=(0,(1,3)), lw=1.2, alpha=0.9)
        ax.scatter([li_], [job["sweep_ext"]], marker="s", color=YEL, s=30, zorder=5)
        bx0 = kk_-0.5; bx1 = min(lx_+1.0, kk_+4)
        ax.add_patch(Rectangle((bx0, zlo), max(2.2, bx1-bx0), zhi-zlo, facecolor=BLUE, alpha=0.30,
                               edgecolor=BLUE, lw=0.8, zorder=2))
        ax.scatter([le_], [job["entry"]], marker="^" if long else "v", color=FG, s=95, edgecolor=BG, zorder=8)
        ax.hlines(job["sl"], le_, lx_+1, color=DN, ls=(0,(6,4)), lw=1.5, zorder=3)
        ax.scatter([lx_], [job["exit"]], marker="X", color=YEL, s=130, edgecolor=BG, zorder=9)
        res_col = UP if job["R"] > 0 else DN; near = lx_ > m*0.66
        ax.annotate(f"{job['R']:+.2f}R  ({job['why']}, {job['hold']}m)", (lx_, job["exit"]), color=FG, fontsize=9,
                    xytext=(-12,18) if near else (12,18), ha="right" if near else "left",
                    textcoords="offset points", bbox=dict(boxstyle="round,pad=0.35", fc="#161B22", ec=res_col, lw=1.0))
        ax.set_title(f"{pd.Timestamp(job['ts']).strftime('%Y-%m-%d %H:%M')}  {job['side']}  "
                     f"sweep {job['level']:.0f} → iFVG {zlo:.0f}-{zhi:.0f} → entry {job['entry']:.0f}"
                     f"  (SL {job['sl']:.0f}, exit {job['exit']:.0f}, {job['R']:+.2f}R, {job['hold']}m)",
                     fontsize=10, color=res_col)
        step = max(1, m//12); ticks = xs[::step]
        ax.set_xticks(ticks); ax.set_xticklabels([pd.Timestamp(w.index[i]).strftime("%d %H:%M") for i in ticks], fontsize=7)
        ax.set_xlim(-1, m)
        ylo = min(lo.min(), job["sl"]); yhi = max(hi.max(), zhi); pad = (yhi-ylo)*0.06
        ax.set_ylim(ylo-pad, yhi+pad); ax.grid(color="#21262D", lw=0.5, alpha=0.6)
        fig.subplots_adjust(left=0.06, right=0.99, top=0.90, bottom=0.12)
        fn = f"{pd.Timestamp(job['ts']).strftime('%Y%m%d_%H%M')}_{job['side']}.png"
        fig.savefig(FIG/fn, facecolor=BG); return fn
    except Exception as e:
        print("plot fail", job.get("ts"), e); return ""

if __name__ == "__main__":
    raw = load()
    days = sorted(set(raw.index.normalize()))[-LAST_N_DAYS:]
    sub = raw[raw.index.normalize().isin(days)].reset_index(drop=False).set_index("datetime") if False else raw[raw.index.normalize().isin(days)]
    jobs = []
    for s in (1, -1): jobs += scan(sub, s)
    for jb in jobs: jb["_df"] = sub
    jobs = sorted(jobs, key=lambda x: (x["ts"], x["side"]))
    MONTH = os.environ.get("MONTH")
    if MONTH:
        jobs = [j for j in jobs if pd.Timestamp(j["ts"]).strftime("%Y-%m") == MONTH]
    RISK = 50000.0*0.0025          # $50k account, 0.25% risk/trade = $125
    COST = 4.0
    for j in jobs:
        j["net"] = j["R"]*RISK - COST
    if os.environ.get("DEMO3") == "1" and len(jobs) >= 3:
        w = sorted([j for j in jobs if j["R"] > 0], key=lambda x: -x["R"])
        l = sorted([j for j in jobs if j["R"] <= 0], key=lambda x: x["R"])
        pick = []
        if w: pick.append(w[0])                      # best winner
        if len(w) > 1: pick.append(w[len(w)//2])     # a middle winner
        if l: pick.append(l[len(l)//2])              # a middle loser
        jobs = pick[:3]
    print(f"days {pd.Timestamp(days[0]).date()} → {pd.Timestamp(days[-1]).date()} | trades {len(jobs)}")
    print("LONG ", stats([j for j in jobs if j['side']=='L']))
    print("SHORT", stats([j for j in jobs if j['side']=='S']))
    print("ALL  ", stats(jobs))
    with ProcessPoolExecutor(max_workers=min(8, os.cpu_count() or 4)) as ex:
        fns = list(ex.map(render, jobs, chunksize=1))
    rows = "".join(
        f'<figure><img loading="lazy" src="figures/{fn}"/>'
        f'<figcaption class="{"up" if j["R"]>0 else "dn"}">{pd.Timestamp(j["ts"]).strftime("%Y-%m-%d %H:%M")} {j["side"]}'
        f' · sweep {j["level"]:.0f} · iFVG {min(j["fvg_lo"],j["fvg_hi"]):.0f}-{max(j["fvg_lo"],j["fvg_hi"]):.0f}'
        f' · entry {j["entry"]:.0f} · SL {j["sl"]:.0f} · exit {j["exit"]:.0f} · {j["R"]:+.2f}R (${j["net"]:+,.0f}) ({j["why"]} {j["hold"]}m)</figcaption></figure>'
        for j, fn in zip(jobs, fns) if fn)
    tot = np.array([j["R"] for j in jobs]) if jobs else np.array([0.0])
    netusd = sum(j["net"] for j in jobs)
    CSS = ("body{background:#0D1117;color:#E6EDF3;font-family:system-ui;max-width:1320px;margin:0 auto;padding:20px}"
           "h1,h2{border-bottom:1px solid #30363D;padding-bottom:6px}.dim{color:#8B949E}"
           "figure{margin:0}img{width:100%;background:#0D1117;border:1px solid #30363D;border-radius:6px}"
           "figcaption{font-size:12px;color:#8B949E;padding:3px 2px}.up{color:#3FB950}.dn{color:#F85149}"
           ".statbar{background:#161B22;border-left:3px solid #1F6FEB;padding:8px 12px;border-radius:6px;font-size:14px}")
    html = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>LRL strategy (refined) — last {LAST_N_DAYS} days</title>
<style>{CSS}</style></head><body>
<h1>LRL strategy (refined) — last {LAST_N_DAYS} days ({pd.Timestamp(days[0]).date()} → {pd.Timestamp(days[-1]).date()})</h1>
<div class="statbar">n <b>{len(jobs)}</b> · net <b>{tot.sum():+.1f}R</b> · avg <b>{tot.mean():+.2f}R</b>
 · win <b>{(tot>0).mean()*100:.0f}%</b> · <b>$50k acct (0.25% risk): {netusd:+,.0f}$</b> · <span class="dim">concepts: sweep → iFVG → retrace entry → SL at sweep → time exit {P['time_bars']}m · morning session</span></div>
<p class="dim">Yellow dotted = sweep level · blue box = iFVG · ▲/▼ = entry (retrace) · red dashed = SL (sweep extreme) · ✕ = exit (time/stop).</p>
{rows}</body></html>"""
    (OUT/"LRL_REFINED_report.html").write_text(html)
    print(f"saved {sum(1 for f in fns if f)} figures -> {OUT/'LRL_REFINED_report.html'}")
