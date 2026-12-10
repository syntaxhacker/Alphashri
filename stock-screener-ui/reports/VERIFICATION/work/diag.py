import sys, json, statistics
from collections import defaultdict
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT/"scripts"/"wall_replay")); sys.path.insert(0, str(ROOT))
import batch, hist_batch as hb, hist_fade as hf
HIST = ROOT/"experiments"/"data"/"nifty_hist"
all_d = sorted(p.stem for p in HIST.glob("*.jsonl") if not p.stem.startswith("_") and ".gaps" not in p.stem)
batch.TAPE = HIST; batch._CACHE.clear(); batch.DATES = all_d
dates=[x for x in all_d if hb.chain_complete(x)]
FINAL = {**hb.AGGR, "failed_fade": False, "wall_oi_rising": True, "hour_max": 12,
         "give": 0.10, "strike": "wall", "prox_atr": 1.25, "reject_bars": 2, "hold": 60,
         "fade_call": False, "wall_oi_min": 5_000_000, "corridor": 0, "time_stop_bars": 30}
LOT=65

def cumvol(r, strike, opt):
    leg=(r.get("chain") or {}).get(str(int(strike)))
    if not leg or len(leg)<6: return None
    return float(leg[4] if opt=="CE" else leg[5])

def series(t):
    rs=batch.rows(t["entry_time"][:10])
    idx={r["t"]:i for i,r in enumerate(rs)}
    ei=idx[t["entry_time"]]; xi=idx[t["exit_time"]]
    return rs, ei, xi

tr=[]
for d in dates: tr += hf.run(d, FINAL)
tr.sort(key=lambda t:t["entry_time"])
print("n trades", len(tr))

print("\n== per-trade: fill freshness ==")
print(f"{'entry':17s} {'opt':3s} {'K':6s} {'entryPx':8s} {'vol@entry':10s} {'vol@entry-1':11s} {'vol@exit':9s} {'bars':5s} {'reason':9s} {'net':>8s}")
stale_in=stale_out=0
for t in tr:
    rs,ei,xi = series(t)
    ve = cumvol(rs[ei], t["strike"], "CE"); ve1 = cumvol(rs[ei-1], t["strike"], "CE")
    vx = cumvol(rs[xi], t["strike"], "CE"); vx1 = cumvol(rs[xi-1], t["strike"], "CE")
    de = (ve-ve1) if (ve is not None and ve1 is not None) else None
    dx = (vx-vx1) if (vx is not None and vx1 is not None) else None
    if de is None or de<=0: stale_in+=1
    if dx is None or dx<=0: stale_out+=1
    print(f"{t['entry_time'][:16]:17s} {t['opt']:3s} {int(t['strike']):<6d} {t['entry']:<8.1f} {str(ve):10s} {str(ve1):11s} {str(vx):9s} {xi-ei:<5d} {t['reason']:9s} {t['net']:>8.0f}")
print(f"entry fills on a zero-volume minute: {stale_in}/{len(tr)}   exit fills on zero-volume minute: {stale_out}/{len(tr)}")

print("\n== intra-trade MFE/MAE (premium points, and rupees at 65) ==")
maes=[]
for t in tr:
    rs,ei,xi=series(t)
    px=[hf._px(r,t["strike"],t["opt"]) for r in rs[ei:xi+1]]
    px=[p for p in px if p>0]
    mfe=max(px); mae=min(px)
    maes.append((t, mfe, mae))
    print(f"{t['entry_time'][:16]} entry {t['entry']:6.1f} exit {t['exit']:6.1f} max {mfe:6.1f} min {mae:6.1f} "
          f"MAE {(mae-t['entry'])*LOT:+8.0f} reason {t['reason']}")
worst_mae=min((mae-t['entry'])*LOT for t,mfe,mae in maes)
print("worst intra-trade MAE (closed-trade DD ignores this):", round(worst_mae))

print("\n== exit reason mix / by month / by side ==")
g=defaultdict(list)
for t in tr: g[t["reason"]].append(t["net"])
for k,v in g.items(): print(f"  {k:10s} n={len(v):2d} net={sum(v):+8.0f}")
gm=defaultdict(list)
for t in tr: gm[t["entry_time"][:7]].append(t["net"])
for k in sorted(gm): print(f"  {k} n={len(gm[k]):2d} net={sum(gm[k]):+8.0f}")
gs=defaultdict(list)
for t in tr: gs[t["why"]].append(t["net"])
print(" ", {k:(len(v),round(sum(v))) for k,v in gs.items()})
