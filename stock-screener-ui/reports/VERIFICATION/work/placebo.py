"""Adversarial placebo test for the wall-fade book.

Step 1: a faithful copy of hist_fade.run()'s EXIT block, driven by the real
        entries, must reproduce the 21 official nets exactly. (validation)
Step 2: keep the exits, randomise the entry bar inside the same session and the
        same 09:30-12:59 window, same strike rule (top put wall), same
        cooldown. Repeat 2000x -> distribution of net under "no timing skill".
Step 3: restrict the random bar to bars where the setup geometry holds
        (0 <= spot - putwall <= 10) so only the rejection/OI/max-pain filters
        differ.
"""
import sys, json, random, statistics
from collections import defaultdict
from datetime import datetime, time
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT/"scripts"/"wall_replay")); sys.path.insert(0, str(ROOT))

from options_paper import costs
LOT = 65
HIST = ROOT/"experiments"/"data"/"nifty_hist"
all_d = sorted(p.stem for p in HIST.glob("*.jsonl") if not p.stem.startswith("_") and ".gaps" not in p.stem)
batch.TAPE=HIST; batch._CACHE.clear(); batch.DATES=all_d
dates=[x for x in all_d if hb.chain_complete(x)]
FIN = {**hb.AGGR, "failed_fade": False, "wall_oi_rising": True, "hour_max": 12,
       "give": 0.10, "strike": "wall", "prox_atr": 1.25, "reject_bars": 2, "hold": 60,
       "fade_call": False, "wall_oi_min": 5_000_000, "corridor": 0, "time_stop_bars": 30}


def simulate(rs, entry_i, strike, opt, target_spot, cfg):
    """Exact copy of the exit block in hist_fade.run (lines 98-166)."""
    pos = {"dir": "LONG", "opt": opt, "strike": strike,
           "entry": hf._px(rs[entry_i], strike, opt), "best": hf._px(rs[entry_i], strike, opt),
           "stop": hf._px(rs[entry_i], strike, opt)*(1-cfg["stop"]),
           "target_spot": target_spot, "entry_time": rs[entry_i]["t"],
           "entry_i": entry_i, "why": "fade put", "wall": strike}
    if pos["entry"] <= 0:
        return None
    for i in range(entry_i+1, len(rs)):
        r = rs[i]
        p = hf._px(r, strike, opt)
        tm = datetime.fromisoformat(r["t"]).time()
        spot = float(r["spot"]); prev = float(rs[i-1]["spot"])
        if p <= 0:
            if tm >= time(15, 0):
                reason = "EOD"; break
            continue
        pos["best"] = max(pos["best"], p)
        fav = (p - pos["entry"])/pos["entry"]
        held = i - entry_i
        gate = held >= int(cfg.get("hold", 0))
        give = cfg["give"]
        if gate and fav >= cfg["arm"]:
            pos["stop"] = max(pos["stop"], pos["entry"] + (1-give)*(pos["best"]-pos["entry"]))
        w = float(pos["wall"])
        d = hf._oi5(rs, i, w, "PE")
        opp = prev >= w > spot and (w-spot) >= 5 and d is not None and abs(d) >= cfg["oi"]
        at_target = (spot >= pos["target_spot"]) and p > pos["entry"]
        target_hit = gate and at_target
        if target_hit and cfg.get("partial") and not pos.get("partial"):
            pq = LOT // 2
            cp = costs.option_round_trip_cost(pos["entry"], p, pq)
            pos.update({"partial": True, "partial_px": p, "partial_net": cp["net_pnl"],
                        "partial_costs": cp["costs"], "qty": LOT - pq})
        reason = None
        if cfg.get("time_stop_bars") and held >= cfg["time_stop_bars"] and fav <= cfg.get("time_stop_max", 0.0):
            reason = "TIME"
        elif p <= pos["stop"]:
            reason = "STOP"
        elif opp:
            reason = "OPPOSITE"
        elif tm >= time(cfg.get("eod_hour", 15), cfg.get("eod_min", 0)):
            reason = "EOD"
        if reason:
            q = int(pos.get("qty", LOT))
            cq = costs.option_round_trip_cost(pos["entry"], p, q)
            return {**pos, "exit": p,
                    "net": cq["net_pnl"] + float(pos.get("partial_net", 0)),
                    "reason": reason,
                    "exit_time": r["t"], "entry_time": rs[entry_i]["t"]}
    return None

# ---- step 1: reproduce the 21 official trades ------------------------------
official=[]
for d in dates: official += hf.run(d, FIN)
official.sort(key=lambda t:t["entry_time"])
print("official n", len(official), "net", round(sum(t['net'] for t in official)))
ok=0; bad=[]
for t in official:
    rs=batch.rows(t["entry_time"][:10])
    idx={r["t"]:i for i,r in enumerate(rs)}
    sig=rs[idx[t["entry_time"]]-1]
    tgt=((sig.get("walls") or {}).get("calls") or [{}])[0].get("strike") or 1e9
    sim=simulate(rs, idx[t["entry_time"]], t["strike"], t["opt"], tgt, FIN)
    # target_spot differs; recover it from the official trade's target
    if sim and abs(sim["net"]-t["net"])<1.5 and sim["reason"]==t["reason"]:
        ok+=1
    else:
        bad.append((t["entry_time"], t["net"], t["reason"], sim and sim["net"], sim and sim["reason"]))
print(f"exit-block reproduction: {ok}/{len(official)} exact (net within Rs1.5 and same reason)")
for b in bad[:10]: print("  MISMATCH", b)

# ---- step 2/3: placebo entry timing ---------------------------------------
real_by_session = defaultdict(list)
for t in official: real_by_session[t["entry_time"][:10]].append(t)

def eligible(d, geo_only):
    rs = batch.rows(d)
    closes=[float(r["spot"]) for r in rs]
    out=[]
    for i in range(15, len(rs)-2):
        tm=datetime.fromisoformat(rs[i]["t"]).time()
        if not (time(9,30) <= tm <= time(12,59)): continue
        puts=(rs[i].get("walls") or {}).get("puts") or []
        calls=(rs[i].get("walls") or {}).get("calls") or []
        if not puts or not calls: continue
        spot=float(rs[i]["spot"]); w=puts[0]["strike"]
        a=batch.atr(closes[:i+1])
        prox=max(5, 1.25*a)
        if geo_only and not (0 <= spot-w <= prox): continue
        if not geo_only and not (0 <= spot-w <= 200): continue
        if hf._px(rs[i+1], w, "CE") <= 0: continue
        out.append(i)
    return out

def draw(d, geo_only):
    rs=batch.rows(d); cand=eligible(d, geo_only)
    rnd=random.Random()      # reseeded per call in main loop
    return rs, cand

def one_round(seed, geo_only):
    rnd=random.Random(seed)
    total=0.0; n=0
    for d, ts in real_by_session.items():
        rs=batch.rows(d); cand=eligible(d, geo_only)
        if not cand: continue
        for _ in ts:
            i=rnd.choice(cand)
            puts=(rs[i].get("walls") or {}).get("puts") or [{}]
            calls=(rs[i].get("walls") or {}).get("calls") or [{}]
            w=puts[0]["strike"]; tgt=calls[0].get("strike") or 1e9
            sim=simulate(rs, i, w, "CE", tgt, FIN)
            if sim:
                total+=sim["net"]; n+=1
    return total, n

for label, geo in (("P1 random bar, same strike rule", False), ("P2 random bar within the geometric setup", True)):
    nets=[]; ns=[]
    for s in range(600):
        v,n=one_round(100000+s, geo); nets.append(v); ns.append(n)
    nets.sort()
    p=(sum(1 for v in nets if v>=30237)+1)/(len(nets)+1)
    print(f"\n{label}: 600 draws  mean={statistics.mean(nets):+.0f}  median={statistics.median(nets):+.0f}  "
          f"p05={nets[int(.05*len(nets))]:+.0f}  p95={nets[int(.95*len(nets))]:+.0f}  max={nets[-1]:+.0f}  "
          f"P(>=30,237)={p:.4f}  mean n={statistics.mean(ns):.1f}")

# ---- step 4: period baseline -- same structure, every session ---------------
def atm(spot): return round(spot/50.0)*50.0

def one_round_all(seed):
    rnd=random.Random(seed); tot=0.0; n=0; wins=0
    for d in dates:
        rs=batch.rows(d)
        cand=[]
        for i in range(15, len(rs)-2):
            tm=datetime.fromisoformat(rs[i]["t"]).time()
            if not (time(9,30) <= tm <= time(12,59)): continue
            calls=(rs[i].get("walls") or {}).get("calls") or []
            if not calls: continue
            k=atm(float(rs[i]["spot"]))
            if hf._px(rs[i+1], k, "CE") <= 0: continue
            cand.append((i,k,float(calls[0]["strike"])))
        if not cand: continue
        i,k,tgt=rnd.choice(cand)
        sim=simulate(rs, i, k, "CE", tgt, FIN)
        if sim: tot+=sim["net"]; n+=1; wins += sim["net"]>0
    return tot,n,wins

n_all=len(dates)
res=[]
for s in range(150):
    v,n,w=one_round_all(700000+s); res.append((v,n,w))
nets=[r[0] for r in res]; ns=[r[1] for r in res]
avg_per_trade=[v/max(1,n) for v,n,w in res]
avg_per_trade.sort()
print(f"\nP3 every-session baseline (ATM CE, random 09:30-12:59 minute, same exits):")
print(f"   150 draws, n~{statistics.mean(ns):.0f} sessions/draw, mean net={statistics.mean(nets):+.0f}, "
      f"mean per trade={statistics.mean([v/max(1,n) for v,n,w in res]):+.0f}")
print(f"   per-trade distribution: p05={avg_per_trade[int(.05*len(avg_per_trade))]:+.0f} "
      f"median={statistics.median(avg_per_trade):+.0f} p95={avg_per_trade[int(.95*len(avg_per_trade))]:+.0f}")
p=(sum(1 for a in avg_per_trade if a>=1440)+1)/(len(avg_per_trade)+1)
print(f"   P(per-trade mean >= the book's +1,440) = {p:.4f}")
