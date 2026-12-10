import sys, json, csv, re, glob, os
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
tr=[]
for d in dates: tr += hf.run(d, FINAL)
tr.sort(key=lambda t:t["entry_time"])

A=Path("/media/mysyntax/LENOVO_USB_1/Archives/nifty-20260627T130953Z-3-001/nifty")
B=Path("/media/mysyntax/LENOVO_USB_1/Archives/nifty-20260627T130953Z-3-002/nifty")

MON={m:i+1 for i,m in enumerate(["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"])}
def src_strike_file(expiry, strike, opt):
    d=expiry.replace("-","")
    for base in (A,B):
        p=base/expiry
        if not p.exists(): continue
        hits=glob.glob(str(p/f"NIFTY_{strike}_{opt}_*.csv"))
        if hits: return hits[0]
    return None

# build date->expiry from tape rows
def expiry_of(date):
    rs=batch.rows(date)
    return rs[0]["expiry"] if rs else None

print(f"{'entry':17s} {'K':6s} {'tape px':8s} {'src close':9s} {'delta':7s} {'src vol':9s} {'src oi':10s} {'expiry':11s}")
bad=0
for t in tr:
    d=t["entry_time"][:10]; hh=t["entry_time"][11:16]
    exp=expiry_of(d)
    f=src_strike_file(exp, int(t["strike"]), "CE")
    if not f:
        print(f"{t['entry_time'][:16]:17s} {int(t['strike']):<6d} NO SOURCE FILE"); bad+=1; continue
    want=f"{d}T{hh}:00"
    got=None
    with open(f) as fh:
        for line in fh:
            if line.startswith(want): got=line.strip().split(","); break
    if not got:
        print(f"{t['entry_time'][:16]:17s} {int(t['strike']):<6d} NO BAR in source"); bad+=1; continue
    src_close=float(got[4]); src_vol=float(got[5]); src_oi=float(got[6])
    delta=t["entry"]-src_close
    flag="" if abs(delta)<0.01 else "  <-- MISMATCH"
    if abs(delta)>=0.01: bad+=1
    print(f"{t['entry_time'][:16]:17s} {int(t['strike']):<6d} {t['entry']:<8.2f} {src_close:<9.2f} {delta:<7.2f} {src_vol:<9.0f} {src_oi:<10.0f} {exp}{flag}")
print("mismatches/no-source:", bad, "of", len(tr))

# check OI at the wall (5M gate) - print the wall and its OI
print("\nwall / OI gate check at signal bar (i = entry_i - 1):")
for t in tr:
    rs=batch.rows(t["entry_time"][:10])
    i=t["entry_i"]-1
    r=rs[i]
    puts=(r.get("walls") or {}).get("puts") or []
    w=puts[0]["strike"] if puts else None
    oi=hf._oi(r,w,"PE") if w else 0
    d5=hf._oi5(rs,i,w,"PE") if w else None
    spot=float(r["spot"]); prev=float(rs[i-1]["spot"])
    print(f"{t['entry_time'][:16]} spot {spot:8.1f} putwall {w} oi {oi:12,.0f} rising {d5} dist {spot-w:+7.1f} strike_traded {int(t['strike'])}")
