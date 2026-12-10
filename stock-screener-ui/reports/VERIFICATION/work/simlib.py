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
import batch, hist_batch as hb, hist_fade as hf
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

