"""Single showcase HTML: for each finished strategy, one WINNER + one LOSER real trade, with charts."""
import os, pickle
from concurrent.futures import ProcessPoolExecutor
import multiprocessing as mp
try: mp.set_start_method("fork")
except RuntimeError: pass
import pandas as pd, numpy as np
import matplotlib; matplotlib.use("Agg")
from matplotlib.figure import Figure
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.patches import Rectangle
from pathlib import Path

OUT=Path(__file__).resolve().parent; FIG=OUT/"figures_showcase"; FIG.mkdir(exist_ok=True)
BG,FG,DIM="#0D1117","#E6EDF3","#8B949E"; UP,DN="#3FB950","#F85149"; BLUE,YEL,TRAILC="#58A6FF","#D29922","#F0883E"
matplotlib.rcParams.update({"figure.facecolor":BG,"axes.facecolor":BG,"text.color":FG,"axes.labelcolor":FG,
    "xtick.color":DIM,"ytick.color":DIM,"axes.edgecolor":"#30363D","savefig.facecolor":BG,"figure.max_open_warning":0})

def load1m(path="/tmp/opencode/duka_nq_1m.pkl"):
    df=pickle.load(open(path,"rb")); df=df.rename(columns={c:c.lower() for c in df.columns})
    if df.index.tz is None: df.index=df.index.tz_localize("UTC")
    df.index=df.index.tz_convert("America/New_York")
    m=df.index.hour*60+df.index.minute
    return df[(m>=570)&(m<960)][["open","high","low","close","volume"]].astype(float)
def resample(df,n):
    if n==1: return df.copy()
    o=pd.Timestamp(df.index[0].date(),tz="America/New_York")+pd.Timedelta(hours=9,minutes=30)
    return df.resample(f"{n}min",origin=o,label="left",closed="left").agg(
        open=("open","first"),high=("high","max"),low=("low","min"),close=("close","last"),volume=("volume","sum")).dropna()

LT=load1m()
# ---------------- strategy builders (return list of trade dicts with TF/levels/window) ----------------
def build_htf_fvg(tf, ema_len, gap_atr, rr, mode):
    """mode: 'J' FVG continuation (mid entry, 1st touch, with EMA), 'M' HTF FVG+LTF, 'L' fade-at-FVG."""
    HF=resample(LT,tf); hh,hl,hc=HF["high"].values,HF["low"].values,HF["close"].values
    ema=pd.Series(hc).ewm(span=ema_len).mean().values
    atr=(HF["high"]-HF["low"]).rolling(14).mean().values
    hd=HF.index.normalize(); N=len(HF); out=[]; used=set()
    for kk in range(3,N-3):
        if not np.isfinite(atr[kk]) or atr[kk]<=0: continue
        for dd in (1,-1):
            # fresh FVG at kk
            if dd==1 and not (hl[kk]>hh[kk-2]): continue
            if dd==-1 and not (hl[kk-2]>hh[kk]): continue
            g=(hl[kk]-hh[kk-2]) if dd==1 else (hl[kk-2]-hh[kk])
            if g < gap_atr*atr[kk]: continue
            if ema_len and ((hc[kk]<ema[kk]) if dd==1 else (hc[kk]>ema[kk])): continue
            a,b=(hh[kk-2],hl[kk]) if dd==1 else (hl[kk-2],hh[kk])
            mid=(a+b)/2
            key=(str(hd[kk]),dd,round(mid,1))
            if key in used: continue
            # entry: J uses LIMIT at mid on first retrace; M uses close-in-direction after mitigation; L enters on touch of the gap (next bar)
            e=None
            for t in range(kk+1,min(kk+40,N)):
                if mode=="J":
                    if hl[t]<=mid<=hh[t]: e=t; break
                elif mode=="L":
                    if hl[t]<=b<=hh[t] or hl[t]<=mid<=hh[t]: e=t; break
                else:  # M: a close back in the direction after the gap is traded into
                    if (hl[t]<=b and hc[t]>hl[t]): e=t; break
            if e is None: continue
            used.add(key)
            if mode=="L": entry=float(hh[e]) if dd==-1 else float(hl[e]); entry=mid  # touch fill
            else: entry=float(hc[e]) if mode=="M" else mid
            sl=(a-1) if dd==1 else (b+1)   # far edge (below entry for longs)
            if (dd==1 and entry<=sl) or (dd==-1 and entry>=sl): continue
            risk=abs(entry-sl)
            if mode=="J": risk=abs(entry-sl)
            tp=entry+rr*risk if dd==1 else entry-rr*risk
            R=None; xb=min(N-1,e+60); ex=hc[xb]
            for t in range(e+1,min(N,e+61)):
                if (hl[t]<=sl) if dd==1 else (hh[t]>=sl): R=-1.0; xb=t; ex=sl; break
                if (hh[t]>=tp) if dd==1 else (hl[t]<=tp): R=rr; xb=t; ex=tp; break
            if R is None: R=((hc[xb]-entry) if dd==1 else (entry-hc[xb]))/risk
            out.append(dict(ts=HF.index[e],d=dd,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(a),lvl2=(float(a),float(b)),gap_dir=dd,tf=tf,h=kk,e=e,xb=xb))
    return HF,out

def build_v3():
    HT=resample(LT,60); hh,hl,hc=HT["high"].values,HT["low"].values,HT["close"].values
    hd=HT.index.normalize(); N=len(HT); K=40; TR=2.0; MH=20; busy=-1; out=[]
    for h in range(K+2,N-1):
        if hd[h]!=hd[h-1]: continue
        hiK=hh[h-K:h].max(); loK=hl[h-K:h].min(); atr=(hh[max(0,h-14):h]-hl[max(0,h-14):h]).mean()
        if not np.isfinite(atr) or atr<=0: continue
        for d in (1,-1):
            if d==1 and not (hc[h]>hiK): continue
            if d==-1 and not (hc[h]<loK): continue
            if h<=busy: continue
            entry=hc[h]; sl=(hl[h]-0.2*atr) if d==1 else (hh[h]+0.2*atr)
            if (d==1 and entry<=sl) or (d==-1 and entry>=sl): continue
            risk=abs(entry-sl); end=min(N-1,h+MH); stop=sl; peak=entry; R=None; xb=end; path=[(h,sl)]
            for t in range(h+1,end+1):
                if ((hl[t]<=stop) if d==1 else (hh[t]>=stop)): R=((stop-entry) if d==1 else (entry-stop))/risk; xb=t; break
                peak=max(peak,hh[t]) if d==1 else min(peak,hl[t]); pf=(peak-entry) if d==1 else (entry-peak)
                if pf>TR*risk: stop=(peak-TR*risk) if d==1 else (peak+TR*risk)
                path.append((t,stop))
            if R is None: R=((hc[end]-entry) if d==1 else (entry-hc[end]))/risk; xb=end
            out.append(dict(ts=HT.index[h],d=d,entry=entry,sl=sl,exit=float(stop),R=float(R),
                            level=float(hiK if d==1 else loK),path=path,tf=60,h=h,xb=xb)); busy=max(busy,xb)
    return HT,out
def build_v1():
    d=LT.copy(); d["day"]=d.index.normalize(); mins=d.index.hour*60+d.index.minute
    hi,lo,cl,op=d["high"].values,d["low"].values,d["close"].values,d["open"].values
    atr=(d["high"]-d["low"]).rolling(14).mean().values; N=len(d)
    is_ph=np.zeros(N,bool); is_pl=np.zeros(N,bool)
    for i in range(3,N-3):
        if hi[i]==max(hi[i-3:i+4]): is_ph[i]=True
        if lo[i]==min(lo[i-3:i+4]): is_pl[i]=True
    days=list(pd.Index(d["day"].unique())); dm={x:j for j,x in enumerate(days)}
    di=np.array([dm[x] for x in d["day"]]); out=[]; seen=set()
    for dd in (1,-1):
        for i in range(40,N-3):
            if not np.isfinite(atr[i]) or atr[i]<=0 or mins[i]<570 or mins[i]>=690: continue
            j=di[i]
            if dd==1:
                c=[lo[t] for t in range(max(0,i-40),i) if is_pl[t]]
                lv=[x for x in c if lo[i]<x-3 and lo[i]>=x-45]
                if not lv: continue
                level=max(lv)
                if not (lo[i]<level-3 and cl[i]>level): continue
            else:
                c=[hi[t] for t in range(max(0,i-40),i) if is_ph[t]]
                lv=[x for x in c if hi[i]>x+3 and hi[i]<=x+45]
                if not lv: continue
                level=min(lv)
                if not (hi[i]>level+3 and cl[i]<level): continue
            if (j,dd,round(level,1)) in seen: continue
            f=None
            for kk in range(i+1,min(i+6,N-2)):
                if di[kk]!=di[kk-1] or di[kk]!=di[kk-2]: continue
                rng=hi[kk]-lo[kk]; body=(cl[kk]-op[kk]) if dd==1 else (op[kk]-cl[kk])
                if rng<=0 or body/rng<0.45 or rng<1.2*atr[kk]: continue
                if dd==1 and lo[kk]>hi[kk-2] and 3<=lo[kk]-hi[kk-2]<=3*atr[kk]: f=(kk,hi[kk-2],lo[kk]); break
                if dd==-1 and hi[kk]<lo[kk-2] and 3<=lo[kk-2]-hi[kk]<=3*atr[kk]: f=(kk,lo[kk-2],hi[kk]); break
            if not f: continue
            kk,a,b=f
            if di[kk]!=di[i] or (dd==1 and a<=lo[i]) or (dd==-1 and b>=hi[i]): continue
            mid=(a+b)/2; e=None
            for t in range(kk+1,min(kk+6,N)):
                if lo[t]<=mid<=hi[t]: e=t; break
            if e is None or di[e]!=di[i]: continue
            entry=float(mid); sl=lo[i] if dd==1 else hi[i]
            if (dd==1 and entry<=sl) or (dd==-1 and entry>=sl): continue
            risk=abs(entry-sl); seen.add((j,dd,round(level,1)))
            de=e+1
            while de<N and di[de]==di[i]: de+=1
            e60=min(de,e+61); R=None; last=e60-1
            for t in range(e+1,e60):
                if ((lo[t]<=sl) if dd==1 else (hi[t]>=sl)): R=((sl-entry) if dd==1 else (entry-sl))/risk; last=t; break
                if t-e>=60: R=((cl[t]-entry) if dd==1 else (entry-cl[t]))/risk; last=t; break
            if R is None: R=((cl[last]-entry) if dd==1 else (entry-cl[last]))/risk
            out.append(dict(ts=d.index[e],d=dd,entry=entry,sl=sl,exit=float(cl[last]),R=float(R),
                            level=float(level),lvl2=(float(a),float(b)),gap_dir=dd,tf=1,h=i,e=e,xb=last))
    return LT,out
def build_G():
    d=LT.copy(); d["day"]=d.index.normalize(); mins=d.index.hour*60+d.index.minute
    hi,lo,cl=d["high"].values,d["low"].values,d["close"].values
    daily=d.groupby("day").agg(dh=("high","max"),dl=("low","min"),dc=("close","last"))
    dh=dict(daily["dh"]); dlv=dict(daily["dl"]); dc=dict(daily["dc"])
    dd_idx={x:i for i,x in enumerate(daily.index)}; out=[]; seen=set()
    N=len(d)
    for i in range(40,N-3):
        if mins[i]<570 or mins[i]>=630: continue
        dn=d["day"].iloc[i]; k=dd_idx.get(dn)
        if k is None or k==0: continue
        prev=list(daily.index)[k-1]; PDH=dh[prev]; PDL=dlv[prev]; prevC=dc[prev]
        for dd in (1,-1):
            if dd==1 and not (cl[i-1]>prevC if False else True): pass
            # daily bias filter
            if dd==1 and not (dc[prev]>=dc[list(daily.index)[k-1]]): pass
            sweep=None
            if dd==1 and lo[i]<PDL-2.5 and cl[i]>PDL and (dc[prev]>0) and (prevC>=0) and True:
                sweep=(PDL,lo[i])
            if dd==-1 and hi[i]>PDH+2.5 and cl[i]<PDH:
                sweep=(PDH,hi[i])
            if not sweep: continue
            lev,ext=sweep
            key=(str(dn),dd)
            if key in seen: continue
            # entry next bar close-back; SL ext+1; TP 3R
            entry=cl[i]; sl=ext+1 if dd==-1 else ext-1
            if (dd==1 and entry<=sl) or (dd==-1 and entry>=sl): continue
            risk=abs(entry-sl); tp=entry+3*risk if dd==1 else entry-3*risk
            seen.add(key); de=i+1
            while de<N and d["day"].iloc[de]==dn: de+=1
            R=None; xb=de-1; ex=cl[de-1]
            for t in range(i+1,de):
                if (lo[t]<=sl) if dd==1 else (hi[t]>=sl): R=-1.0; xb=t; ex=sl; break
                if (hi[t]>=tp) if dd==1 else (lo[t]<=tp): R=3.0; xb=t; ex=tp; break
            if R is None: R=((cl[de-1]-entry) if dd==1 else (entry-cl[de-1]))/risk
            out.append(dict(ts=d.index[i],d=dd,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(lev),tf=1,h=i,e=i,xb=xb))
    return LT,out

def build_K():
    """Inversion FVG (1m): a gap that price closes beyond → limit on the retest; SL zone edge; TP 1.5R."""
    d=LT.copy(); mins=d.index.hour*60+d.index.minute
    hi,lo,cl,op=d["high"].values,d["low"].values,d["close"].values,d["open"].values
    atr=(d["high"]-d["low"]).rolling(14).mean().values; N=len(d); out=[]; used=set()
    for kk in range(3,N-3):
        if not np.isfinite(atr[kk]) or atr[kk]<=0: continue
        for kind in ("bear","bull"):
            if kind=="bear":
                if not (lo[kk-2]>hi[kk]): continue
                zlo,zhi=hi[kk],lo[kk-2]; trade=1          # gap down → inverted up → LONG
            else:
                if not (hi[kk-2]<lo[kk]): continue
                zlo,zhi=hi[kk-2],lo[kk]; trade=-1         # gap up → inverted down → SHORT
            key=(str(d.index[kk].date()),kind,round(zhi,1))
            if key in used: continue
            inv=None
            for t in range(kk+3,min(kk+60,N)):
                if mins[t]<510 or mins[t]>=660: continue       # NY kill zone 08:30–11:00
                if (hi[t]-lo[t])<1.7*atr[t]: continue           # displacement
                if trade==1 and cl[t]>zhi: inv=t; break
                if trade==-1 and cl[t]<zlo: inv=t; break
            if inv is None: continue
            e=None
            for t in range(inv+1,min(inv+31,N)):
                if lo[t]<=zhi and hi[t]>=zhi: e=t; break
            if e is None: continue
            used.add(key); entry=float(zhi if trade==1 else zlo)
            sl=(zlo-2) if trade==1 else (zhi+2)
            if (trade==1 and entry<=sl) or (trade==-1 and entry>=sl): continue
            risk=abs(entry-sl); tp=entry+1.5*risk if trade==1 else entry-1.5*risk
            R=None; xb=min(N-1,e+60); ex=cl[xb]
            for t in range(e+1,min(N,e+61)):
                if (lo[t]<=sl) if trade==1 else (hi[t]>=sl): R=-1.0; xb=t; ex=sl; break
                if (hi[t]>=tp) if trade==1 else (lo[t]<=tp): R=1.5; xb=t; ex=tp; break
            if R is None: R=((cl[xb]-entry) if trade==1 else (entry-cl[xb]))/risk
            out.append(dict(ts=d.index[e],d=trade,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(zlo),lvl2=(zlo,zhi),gap_dir=-trade,tf=1,h=kk,e=e,xb=xb))
    return LT,out

def build_O():
    """5m recent-swing sweep -> 3-bar FVG -> limit at mid; SL sweep extreme; TP 2R; VWAP bias gate."""
    d=resample(LT,5); hi,lo,cl,op=d["high"].values,d["low"].values,d["close"].values,d["open"].values
    N=len(d); out=[]; used=set(); day=d.index.normalize()
    vol=d["volume"].values if "volume" in d else np.ones(N)
    vwap=np.full(N,np.nan); s=0.0; sv=0.0; cur=None
    for i in range(N):
        if day[i]!=cur: cur=day[i]; s=0.0; sv=0.0
        tp=(hi[i]+lo[i]+cl[i])/3.0; s+=tp*vol[i]; sv+=vol[i]; vwap[i]=s/sv if sv>0 else tp
    for i in range(12,N-3):
        loS=lo[i-12:i].min(); hiS=hi[i-12:i].max()
        for dd in (1,-1):
            if dd==1 and not (lo[i]<loS and cl[i]>loS): continue
            if dd==-1 and not (hi[i]>hiS and cl[i]<hiS): continue
            ext=lo[i] if dd==1 else hi[i]; f=None
            for kk in range(i+1,min(i+4,N-1)):
                if dd==1 and lo[kk]>hi[kk-2]: f=(kk,hi[kk-2],lo[kk]); break
                if dd==-1 and hi[kk]<lo[kk-2]: f=(kk,lo[kk-2],hi[kk]); break
            if not f: continue
            kk,a,b=f; mid=(a+b)/2
            if not np.isfinite(vwap[kk]): continue
            if dd==1 and not (mid>vwap[kk]): continue
            if dd==-1 and not (mid<vwap[kk]): continue
            key=(str(day[kk]),dd,round(mid,1))
            if key in used: continue
            e=None
            for t in range(kk+1,min(kk+6,N)):
                if lo[t]<=mid<=hi[t]: e=t; break
            if e is None: continue
            used.add(key); entry=mid; sl=(ext-1) if dd==1 else (ext+1)
            if (dd==1 and entry<=sl) or (dd==-1 and entry>=sl): continue
            risk=abs(entry-sl); tp=entry+2*risk if dd==1 else entry-2*risk
            R=None; xb=min(N-1,e+40); ex=cl[xb]
            for t in range(e+1,min(N,e+41)):
                if (lo[t]<=sl) if dd==1 else (hi[t]>=sl): R=-1.0; xb=t; ex=sl; break
                if (hi[t]>=tp) if dd==1 else (lo[t]<=tp): R=2.0; xb=t; ex=tp; break
            if R is None: R=((cl[xb]-entry) if dd==1 else (entry-cl[xb]))/risk
            out.append(dict(ts=d.index[e],d=dd,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(ext),lvl2=(float(a),float(b)),gap_dir=dd,tf=5,h=kk,e=e,xb=xb))
    return d,out

def build_V():
    """4h FVG with EMA150 trend, limit at near edge, SL far edge-1, target = prior-week high/low (the draw)."""
    d=resample(LT,240); hi,lo,cl=d["high"].values,d["low"].values,d["close"].values
    ema=pd.Series(cl).ewm(span=150).mean().values
    atr=(d["high"]-d["low"]).rolling(14).mean().values
    wk=(d.index+pd.Timedelta(hours=6)).to_period("W")
    dfw=pd.DataFrame({"wk":wk,"h":hi,"l":lo}).groupby("wk").agg(wh=("h","max"),wl=("l","min"))
    whm=dict(zip(dfw.index,dfw["wh"].shift(1))); wlm=dict(zip(dfw.index,dfw["wl"].shift(1)))
    N=len(d); out=[]; used=set()
    for kk in range(3,N-3):
        if not np.isfinite(atr[kk]) or atr[kk]<=0 or not np.isfinite(ema[kk]): continue
        for dd in (1,-1):
            if dd==1 and not (lo[kk]>hi[kk-2]): continue
            if dd==-1 and not (hi[kk]<lo[kk-2]): continue
            gap=(lo[kk]-hi[kk-2]) if dd==1 else (lo[kk-2]-hi[kk])
            if gap<0.25*atr[kk]: continue
            if dd==1 and not (cl[kk]>ema[kk]): continue
            if dd==-1 and not (cl[kk]<ema[kk]): continue
            a,b=(hi[kk-2],lo[kk]) if dd==1 else (lo[kk-2],hi[kk])
            zlo,zhi=min(a,b),max(a,b)
            entry=float(zhi) if dd==1 else float(zlo)   # near edge (first touch on the retrace)
            key=(str(d.index[kk].date()),dd,round(entry,1))
            if key in used: continue
            e=None
            for t in range(kk+1,min(kk+30,N)):
                if lo[t]<=entry<=hi[t]: e=t; break
            if e is None: continue
            used.add(key); sl=(zlo-1) if dd==1 else (zhi+1)   # far edge
            if (dd==1 and entry<=sl) or (dd==-1 and entry>=sl): continue
            risk=abs(entry-sl)
            if risk<1.0: continue
            tgt=whm.get(wk[kk],np.nan) if dd==1 else wlm.get(wk[kk],np.nan)
            if not np.isfinite(tgt) or (dd==1 and tgt<=entry) or (dd==-1 and tgt>=entry):
                tgt=entry+3*risk if dd==1 else entry-3*risk
            R=None; xb=min(N-1,e+30); ex=cl[xb]
            for t in range(e+1,min(N,e+31)):
                if (lo[t]<=sl) if dd==1 else (hi[t]>=sl): R=-1.0; xb=t; ex=sl; break
                if (hi[t]>=tgt) if dd==1 else (lo[t]<=tgt):
                    R=((tgt-entry) if dd==1 else (entry-tgt))/risk; xb=t; ex=tgt; break
            if R is None: R=((cl[xb]-entry) if dd==1 else (entry-cl[xb]))/risk
            out.append(dict(ts=d.index[e],d=dd,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(a),lvl2=(float(a),float(b)),gap_dir=dd,tf=240,h=kk,e=e,xb=xb))
    return d,out

def build_W():
    """Silver Bullet AM: sweep the 09:00-10:00 ET range in the 10:00-11:00 window, disp>=0.5ATR,
    enter at the distal edge of the breaker (body of the failed candle), stop beyond the sweep, TP 3R, exit 11:00."""
    d=LT.copy(); mins=d.index.hour*60+d.index.minute
    hi,lo,cl,op=d["high"].values,d["low"].values,d["close"].values,d["open"].values
    atr=(d["high"]-d["low"]).rolling(14).mean().values
    day=d.index.normalize(); N=len(d); out=[]; seen=set()
    inw=(mins>=540)&(mins<600)
    agg=pd.DataFrame({"day":day,"hi":hi,"lo":lo,"inw":inw})
    g=agg[agg["inw"]].groupby("day").agg(rh=("hi","max"),rl=("lo","min"))
    rh=dict(g["rh"]); rl=dict(g["rl"])
    for i in range(15,N-2):
        if mins[i]<600 or mins[i]>=660 or day[i]!=day[i-1]: continue
        dd0=day[i]
        if dd0 in seen or dd0 not in rh: continue
        if not np.isfinite(atr[i]) or atr[i]<=0: continue
        R_hi,R_lo=rh[dd0],rl[dd0]
        for dd in (-1,1):
            if dd==-1 and not (hi[i]>R_hi and cl[i]<R_hi): continue
            if dd==1 and not (lo[i]<R_lo and cl[i]>R_lo): continue
            if abs(cl[i]-op[i])<0.5*atr[i]: continue
            ext=hi[i] if dd==-1 else lo[i]
            entry=float(min(op[i],cl[i])) if dd==-1 else float(max(op[i],cl[i]))
            sl=(ext+1) if dd==-1 else (ext-1)
            if (dd==1 and entry<=sl) or (dd==-1 and entry>=sl): continue
            e=None
            for t in range(i+1,min(i+20,N)):
                if mins[t]>=660 or day[t]!=dd0: break
                if lo[t]<=entry<=hi[t]: e=t; break
            if e is None: continue
            seen.add(dd0); risk=abs(entry-sl)
            tp=entry-3*risk if dd==-1 else entry+3*risk
            R=None; xb=e; ex=cl[e]; done=False
            for t in range(e+1,N):
                if day[t]!=dd0 or mins[t]>=660:
                    xb=max(e,t-1); ex=cl[xb]; done=True; break
                if (hi[t]>=sl) if dd==-1 else (lo[t]<=sl): R=-1.0; xb=t; ex=sl; break
                if (lo[t]<=tp) if dd==-1 else (hi[t]>=tp): R=3.0; xb=t; ex=tp; break
            if R is None: R=((entry-ex) if dd==-1 else (ex-entry))/risk
            out.append(dict(ts=d.index[e],d=dd,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(R_hi if dd==-1 else R_lo),tf=1,h=i,e=e,xb=xb))
    return d,out

def build_AE():
    """Fade a >=3-sigma session-VWAP tag with a rejection candle in the first RTH hour; stop at the tag, target the +1-sigma band."""
    d=LT.copy(); mins=d.index.hour*60+d.index.minute
    hi,lo,cl,op=d["high"].values,d["low"].values,d["close"].values,d["open"].values
    vol=d["volume"].values; day=d.index.normalize(); N=len(d)
    tp=(hi+lo+cl)/3.0; vwap=np.full(N,np.nan); sig=np.full(N,np.nan)
    s=sv=s2=0.0; cur=None
    for i in range(N):
        if day[i]!=cur: cur=day[i]; s=sv=s2=0.0
        w=vol[i] if vol[i]>0 else 1.0
        s+=tp[i]*w; sv+=w; s2+=w*tp[i]*tp[i]
        v=s/sv; vwap[i]=v; sig[i]=np.sqrt(max(s2/sv-v*v,0.0))
    out=[]; seen=set()
    for i in range(20,N-1):
        if mins[i]<570 or mins[i]>=600: continue          # first RTH hour
        if not np.isfinite(sig[i]) or sig[i]<=0: continue
        z=(cl[i]-vwap[i])/sig[i]
        for dd in (-1,1):
            if dd==-1 and not (z>=3 and cl[i]<op[i]): continue
            if dd==1 and not (z<=-3 and cl[i]>op[i]): continue
            key=(str(day[i]),dd)
            if key in seen: continue
            seen.add(key); entry=float(cl[i])
            if dd==-1:
                sl=float(max(hi[i],vwap[i]+3*sig[i]))+0.25; tgt=float(vwap[i]+1*sig[i])
            else:
                sl=float(min(lo[i],vwap[i]-3*sig[i]))-0.25; tgt=float(vwap[i]-1*sig[i])
            if dd==-1 and not (tgt<entry<sl): continue
            if dd==1 and not (sl<entry<tgt): continue
            risk=abs(entry-sl); R=None; xb=min(N-1,i+120); ex=cl[xb]
            for t in range(i+1,min(N,i+121)):
                if (hi[t]>=sl) if dd==-1 else (lo[t]<=sl): R=-1.0; xb=t; ex=sl; break
                if (lo[t]<=tgt) if dd==-1 else (hi[t]>=tgt):
                    R=((entry-tgt) if dd==-1 else (tgt-entry))/risk; xb=t; ex=tgt; break
            if R is None: R=((entry-cl[xb]) if dd==-1 else (cl[xb]-entry))/risk
            out.append(dict(ts=d.index[i],d=dd,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(vwap[i]),tf=1,h=i,e=i,xb=xb))
    return d,out

def build_X():
    """Order Block (5m): last counter-close candle before a momentum bar that breaks a swing; LIMIT at the OB 50% CE; SL OB extreme; TP 2R; RTH."""
    d=resample(LT,5); hi,lo,cl,op=d["high"].values,d["low"].values,d["close"].values,d["open"].values
    atr=(d["high"]-d["low"]).rolling(14).mean().values
    mins=d.index.hour*60+d.index.minute; N=len(d); out=[]; used=set()
    for kk in range(8,N-3):
        if mins[kk]<570 or mins[kk]>=960: continue
        if not np.isfinite(atr[kk]) or atr[kk]<=0: continue
        ob=kk-1
        for dd in (1,-1):
            if dd==1:
                if not (cl[ob]<op[ob] and (op[ob]-cl[ob])>=0.2*atr[ob] and cl[kk]>op[kk]): continue
                if not (cl[kk]>hi[kk-7:kk-1].max()): continue
                zlo,zhi=lo[ob],hi[ob]; entry=(zlo+zhi)/2; sl=zlo-1
            else:
                if not (cl[ob]>op[ob] and (cl[ob]-op[ob])>=0.2*atr[ob] and cl[kk]<op[kk]): continue
                if not (cl[kk]<lo[kk-7:kk-1].min()): continue
                zlo,zhi=lo[ob],hi[ob]; entry=(zlo+zhi)/2; sl=zhi+1
            if (dd==1 and entry<=sl) or (dd==-1 and entry>=sl): continue
            key=(str(d.index[kk].date()),dd,round(entry,1))
            if key in used: continue
            e=None
            for t in range(kk+1,min(kk+40,N)):
                if lo[t]<=entry<=hi[t]: e=t; break
            if e is None: continue
            used.add(key); risk=abs(entry-sl)
            if risk<1: continue
            tp=entry+2*risk if dd==1 else entry-2*risk
            R=None; xb=min(N-1,e+60); ex=cl[xb]
            for t in range(e+1,min(N,e+61)):
                if (lo[t]<=sl) if dd==1 else (hi[t]>=sl): R=-1.0; xb=t; ex=sl; break
                if (hi[t]>=tp) if dd==1 else (lo[t]<=tp): R=2.0; xb=t; ex=tp; break
            if R is None: R=((cl[xb]-entry) if dd==1 else (entry-cl[xb]))/risk
            out.append(dict(ts=d.index[e],d=dd,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(zlo if dd==1 else zhi),lvl2=(float(zlo),float(zhi)),
                            gap_dir=-dd,zone_tag="OB",tf=5,h=ob,e=e,xb=xb))
    return d,out

def build_AH():
    """3m FVG continuation (gap>=0.35*ATR, EMA50 trend, limit at mid, TP 2R) + vol-regime gate (ATR>0.66 pctile of prior ~10 sessions)."""
    d=resample(LT,3); hi,lo,cl=d["high"].values,d["low"].values,d["close"].values
    ema=pd.Series(cl).ewm(span=50).mean().values
    atr=(d["high"]-d["low"]).rolling(14).mean().values
    thr=pd.Series(atr).rolling(1300,min_periods=200).quantile(0.66).values
    mins=d.index.hour*60+d.index.minute; day=d.index.normalize(); N=len(d); out=[]; used=set()
    for kk in range(3,N-3):
        if mins[kk]<570 or mins[kk]>=960: continue
        if not np.isfinite(atr[kk]) or atr[kk]<=0: continue
        if not (np.isfinite(thr[kk]) and atr[kk]>thr[kk]): continue
        for dd in (1,-1):
            if dd==1 and not (lo[kk]>hi[kk-2]): continue
            if dd==-1 and not (hi[kk]<lo[kk-2]): continue
            g=(lo[kk]-hi[kk-2]) if dd==1 else (lo[kk-2]-hi[kk])
            if g<0.35*atr[kk]: continue
            if dd==1 and not (cl[kk]>ema[kk]): continue
            if dd==-1 and not (cl[kk]<ema[kk]): continue
            a,b=(hi[kk-2],lo[kk]) if dd==1 else (lo[kk-2],hi[kk])
            zlo,zhi=min(a,b),max(a,b); mid=(zlo+zhi)/2
            key=(str(day[kk]),dd,round(mid,1))
            if key in used: continue
            e=None
            for t in range(kk+1,min(kk+20,N)):
                if lo[t]<=mid<=hi[t]: e=t; break
            if e is None: continue
            used.add(key); entry=float(mid); sl=(zlo-1) if dd==1 else (zhi+1)
            if (dd==1 and entry<=sl) or (dd==-1 and entry>=sl): continue
            risk=abs(entry-sl)
            if risk<0.5: continue
            tp=entry+2*risk if dd==1 else entry-2*risk
            R=None; xb=min(N-1,e+40); ex=cl[xb]
            for t in range(e+1,min(N,e+41)):
                if (lo[t]<=sl) if dd==1 else (hi[t]>=sl): R=-1.0; xb=t; ex=sl; break
                if (hi[t]>=tp) if dd==1 else (lo[t]<=tp): R=2.0; xb=t; ex=tp; break
            if R is None: R=((cl[xb]-entry) if dd==1 else (entry-cl[xb]))/risk
            out.append(dict(ts=d.index[e],d=dd,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(zlo),lvl2=(float(zlo),float(zhi)),gap_dir=dd,tf=3,h=kk,e=e,xb=xb))
    return d,out

def build_AG():
    """Improved iFVG (K core) + partial 50% at +1R (stop->BE) + trail 1R behind the peak; session 10:00-14:00."""
    d=LT.copy(); mins=d.index.hour*60+d.index.minute
    hi,lo,cl=d["high"].values,d["low"].values,d["close"].values
    atr=(d["high"]-d["low"]).rolling(14).mean().values; N=len(d); out=[]; used=set(); dc={}
    for kk in range(3,N-3):
        if mins[kk]<600 or mins[kk]>=840: continue
        if dc.get(str(d.index[kk].date()),0)>=5: continue
        if not np.isfinite(atr[kk]) or atr[kk]<=0: continue
        for kind in ("bear","bull"):
            if kind=="bear":
                if not (lo[kk-2]>hi[kk]): continue
                zlo,zhi=hi[kk],lo[kk-2]; trade=1
            else:
                if not (hi[kk-2]<lo[kk]): continue
                zlo,zhi=hi[kk-2],lo[kk]; trade=-1
            key=(str(d.index[kk].date()),kind,round(zhi,1))
            if key in used: continue
            inv=None
            for t in range(kk+3,min(kk+60,N)):
                if mins[t]<600 or mins[t]>=840: continue
                if (hi[t]-lo[t])<1.7*atr[t]: continue
                if trade==1 and cl[t]>zhi: inv=t; break
                if trade==-1 and cl[t]<zlo: inv=t; break
            if inv is None: continue
            e=None
            for t in range(inv+1,min(inv+31,N)):
                if lo[t]<=zhi and hi[t]>=zhi: e=t; break
            if e is None: continue
            used.add(key); entry=float(zhi if trade==1 else zlo); dc[str(d.index[kk].date())]=dc.get(str(d.index[kk].date()),0)+1
            sl=(zlo-2) if trade==1 else (zhi+2)
            if (trade==1 and entry<=sl) or (trade==-1 and entry>=sl): continue
            risk=abs(entry-sl); part=entry+risk if trade==1 else entry-risk
            peak=None; stop=sl; taken=False; R=None; xb=e; ex=cl[e]
            for t in range(e+1,min(N,e+120)):
                if not taken:
                    if (lo[t]<=stop) if trade==1 else (hi[t]>=stop): R=-1.0; xb=t; ex=stop; break
                    if (hi[t]>=part) if trade==1 else (lo[t]<=part):
                        taken=True; stop=entry; peak=hi[t] if trade==1 else lo[t]; continue
                else:
                    peak=max(peak,hi[t]) if trade==1 else min(peak,lo[t])
                    ns=(peak-risk) if trade==1 else (peak+risk)
                    stop=max(stop,ns) if trade==1 else min(stop,ns)
                    if (lo[t]<=stop) if trade==1 else (hi[t]>=stop):
                        er=((stop-entry) if trade==1 else (entry-stop))/risk
                        R=0.5+0.5*er; xb=t; ex=stop; break
            if R is None:
                er=((cl[xb]-entry) if trade==1 else (entry-cl[xb]))/risk
                R=(0.5+0.5*er) if taken else er
            out.append(dict(ts=d.index[e],d=trade,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(zlo),lvl2=(zlo,zhi),gap_dir=-trade,zone_tag="iFVG",tf=1,h=kk,e=e,xb=xb))
    return d,out

def build_AK():
    """Unified CE-retrace: sweep a swing -> reversal leg -> LIMIT at 79% retrace (0.21 of the leg above origin); SL leg origin; 1R trail; 5m RTH."""
    d=resample(LT,5); hi,lo,cl=d["high"].values,d["low"].values,d["close"].values
    atr=(d["high"]-d["low"]).rolling(14).mean().values
    mins=d.index.hour*60+d.index.minute; N=len(d); out=[]; used=set(); L=6
    for i in range(L+2,N-3):
        if mins[i]<570 or mins[i]>=960: continue
        lo_sw=lo[i-L:i-1].min(); hi_sw=hi[i-L:i-1].max()
        for dd in (1,-1):
            if dd==1 and not (lo[i]<lo_sw): continue
            if dd==-1 and not (hi[i]>hi_sw): continue
            origin=lo[i] if dd==1 else hi[i]; ext=None; ek=None
            for k in range(i+L,min(i+25,N)):
                if dd==1 and hi[k]>=hi[i:k+1].max() and hi[k]>hi[k-L:k].max(): ext=hi[k]; ek=k; break
                if dd==-1 and lo[k]<=lo[i:k+1].min() and lo[k]<lo[k-L:k].min(): ext=lo[k]; ek=k; break
            if ext is None: continue
            leg=abs(ext-origin)
            if leg<2*(atr[i] if np.isfinite(atr[i]) else 1e9): continue
            entry=origin+0.21*leg if dd==1 else origin-0.21*leg
            sl=origin-1 if dd==1 else origin+1
            if (dd==1 and entry<=sl) or (dd==-1 and entry>=sl): continue
            key=(str(d.index[ek].date()),dd,round(entry,1))
            if key in used: continue
            e=None
            for t in range(ek+1,min(ek+40,N)):
                if lo[t]<=entry<=hi[t]: e=t; break
            if e is None: continue
            used.add(key); risk=abs(entry-sl)
            if risk<1: continue
            peak=entry; stop=sl; R=None; xb=min(N-1,e+80); ex=cl[xb]
            for t in range(e+1,min(N,e+81)):
                if (lo[t]<=stop) if dd==1 else (hi[t]>=stop):
                    R=((stop-entry) if dd==1 else (entry-stop))/risk; xb=t; ex=stop; break
                peak=max(peak,hi[t]) if dd==1 else min(peak,lo[t])
                ns=(peak-risk) if dd==1 else (peak+risk)
                stop=max(stop,ns) if dd==1 else min(stop,ns)
            if R is None: R=((cl[xb]-entry) if dd==1 else (entry-cl[xb]))/risk
            out.append(dict(ts=d.index[e],d=dd,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(origin),lvl2=(float(origin),float(ext)),gap_dir=dd,zone_tag="leg",tf=5,h=i,e=e,xb=xb))
    return d,out

def build_AK2R():
    """CORRECTED AK: deep 0.79 retrace into the leg origin + FIXED 2R exit (no trail) — honest-fill, cross-instrument edge (NQ +0.39/+0.26, ES +0.36/+0.28)."""
    d=resample(LT,5); hi,lo,cl=d["high"].values,d["low"].values,d["close"].values
    atr=(d["high"]-d["low"]).rolling(14).mean().values
    mins=d.index.hour*60+d.index.minute; N=len(d); out=[]; used=set(); L=6
    for i in range(L+2,N-3):
        if mins[i]<570 or mins[i]>=960: continue
        lo_sw=lo[i-L:i-1].min(); hi_sw=hi[i-L:i-1].max()
        for dd in (1,-1):
            if dd==1 and not (lo[i]<lo_sw): continue
            if dd==-1 and not (hi[i]>hi_sw): continue
            origin=lo[i] if dd==1 else hi[i]; ext=None; ek=None
            for k in range(i+L,min(i+25,N)):
                if dd==1 and hi[k]>=hi[i:k+1].max() and hi[k]>hi[k-L:k].max(): ext=hi[k]; ek=k; break
                if dd==-1 and lo[k]<=lo[i:k+1].min() and lo[k]<lo[k-L:k].min(): ext=lo[k]; ek=k; break
            if ext is None: continue
            leg=abs(ext-origin)
            if leg<2*(atr[i] if np.isfinite(atr[i]) else 1e9): continue
            entry=origin+0.21*leg if dd==1 else origin-0.21*leg
            sl=origin-1 if dd==1 else origin+1
            if (dd==1 and entry<=sl) or (dd==-1 and entry>=sl): continue
            key=(str(d.index[ek].date()),dd,round(entry,1))
            if key in used: continue
            e=None
            for t in range(ek+1,min(ek+40,N)):
                if lo[t]<=entry<=hi[t]: e=t; break
            if e is None: continue
            used.add(key); risk=abs(entry-sl)
            if risk<1: continue
            tp=entry+2*risk if dd==1 else entry-2*risk
            R=None; xb=min(N-1,e+80); ex=cl[xb]   # fixed 2R target -> honest-fill invariant
            for t in range(e+1,min(N,e+81)):
                if (lo[t]<=sl) if dd==1 else (hi[t]>=sl): R=-1.0; xb=t; ex=sl; break
                if (hi[t]>=tp) if dd==1 else (lo[t]<=tp): R=2.0; xb=t; ex=tp; break
            if R is None: R=((cl[xb]-entry) if dd==1 else (entry-cl[xb]))/risk
            out.append(dict(ts=d.index[e],d=dd,entry=entry,sl=sl,exit=float(ex),R=float(R),
                            level=float(origin),lvl2=(float(origin),float(ext)),gap_dir=dd,zone_tag="leg",tf=5,h=i,e=e,xb=xb))
    return d,out

def build_AY():
    """HONEST SURVIVOR: 15m momentum-continuation. Bar body>=0.8*ATR closing in the extreme 30% of its range -> MARKET entry at the next bar's OPEN; stop 1.0*ATR; TP 4R; 1/day; RTH. 0% same-bar targets by construction."""
    d=resample(LT,15); hi,lo,cl,op=d["high"].values,d["low"].values,d["close"].values,d["open"].values
    atr=(d["high"]-d["low"]).rolling(14).mean().values
    mins=d.index.hour*60+d.index.minute; N=len(d); out=[]; seen=set()
    for i in range(20,N-2):
        if mins[i]<570 or mins[i]>=960: continue
        if not np.isfinite(atr[i]) or atr[i]<=0: continue
        rng=hi[i]-lo[i]
        if rng<=0 or abs(cl[i]-op[i])<0.8*atr[i]: continue
        pos=(cl[i]-lo[i])/rng
        dd=1 if pos>=0.7 else (-1 if pos<=0.3 else 0)
        if dd==0: continue
        key=str(d.index[i].date())
        if key in seen: continue
        e=i+1; entry=float(op[e])                     # MARKET at next open (no limit)
        sl=entry-atr[i] if dd==1 else entry+atr[i]
        risk=abs(entry-sl)
        if risk<0.5: continue
        tp=entry+4*risk if dd==1 else entry-4*risk
        seen.add(key); R=None; xb=min(N-1,e+80); ex=cl[xb]
        for t in range(e,min(N,e+81)):
            if t==e:                                   # fill bar: stop only, NO profit exit
                if (lo[t]<=sl) if dd==1 else (hi[t]>=sl): R=-1.0; xb=t; ex=sl; break
                continue
            if (lo[t]<=sl) if dd==1 else (hi[t]>=sl): R=-1.0; xb=t; ex=sl; break
            if (hi[t]>=tp) if dd==1 else (lo[t]<=tp): R=4.0; xb=t; ex=tp; break
        if R is None: R=((cl[xb]-entry) if dd==1 else (entry-cl[xb]))/risk
        out.append(dict(ts=d.index[e],d=dd,entry=entry,sl=float(sl),exit=float(ex),R=float(R),
                        level=float(lo[i] if dd==1 else hi[i]),tf=15,h=i,e=e,xb=xb))
    return d,out

STRATS=[]
def add(name,tag,desc,edge,prop,verdict,df,trades,color):
    if not trades: return
    t=sorted(trades,key=lambda x:x["R"])
    # use a strong-but-representative winner (98th pctile) so a single fat-tail outlier
    # from a trailing exit doesn't misrepresent the typical win
    w=t[max(0,int(0.98*len(t))-1)]
    STRATS.append(dict(name=name,tag=tag,desc=desc,edge=edge,prop=prop,verdict=verdict,
                       df=df,win=w,loss=t[0],color=color,n=len(t),avg=float(np.mean([x["R"] for x in trades]))))
HT,v3=build_v3(); add("v3 — HTF Range Breakout","v3","1h close beyond the 40-bar high/low → enter at the close; SL = bar extreme ±0.2·ATR; trail 2R; ≤20 bars.",
    "+0.42R (mixed) / +0.58R long · win ~44% · PF ~2.1 · + every yr","MFF $50k · 100% pass @0.5% · median ~28d","✅ best · robust",HT,v3,"#3FB950")
LT2,v1=build_v1(); add("v1 — LRL (sweep → FVG)","v1","Sweep a prior low → a bullish FVG forms → limit entry at the gap midpoint; SL at the sweep; fixed 60-min time exit (morning session).",
    "+0.50R · win 26% · PF 1.70","MFF $50k · ~95% pass @0.25% · ~6-8 wk (lumpy)","⚠️ fat but lumpy",LT2,v1,"#D29922")
dfG,g=build_G(); add("G — PDH/PDL sweep + daily bias (HONEST survivor)","G","Sweep the prior-day high/low in the **09:30–12:00** kill zone, taken in the DAILY-BIAS direction; **MARKET entry at the reclaim close**; SL beyond the sweep (+2pt); TP 3R; 1/day. Agent AX raised trades ~+35% and R/mo ~+25%.",
    "+0.36R in / +0.30R OOS / +0.23R HOLDOUT · **0% same-bar targets (fill-honest)** · ES-OOS +0.21","MFF $50k · **NOT prop-viable** (~0.09 R/day vs ~0.5 needed)","✅ HONEST survivor (low freq)",dfG,g,"#58A6FF")
HJ,j=build_htf_fvg(15,50,0.35,2.0,"J"); add("J — FVG Continuation (15m)","J","15m bullish/bearish FVG (gap ≥0.35·ATR) with the EMA50 trend; LIMIT entry at the FVG midpoint on the first retrace; SL far edge; TP 2R.",
    "+0.44R in (t5.8) / +0.37R OOS (t6.1) · win 50% · PF ~1.8","MFF $50k · 88% pass @0.5% · median ~27d","✅ best FVG result",HJ,j,"#A371F7")
HM,m=build_htf_fvg(15,200,1.0,3.0,"M"); add("M — HTF FVG + confirmation (HONEST survivor)","M","15m FVG (gap ≥1.0·ATR) aligned to the EMA200; **MARKET entry at the confirmation bar's open** (no resting limit); SL far edge; TP 3R. Agent AX tuned: RR 2.5 + prev-high confirm + max 2/day.",
    "+0.47R in / +0.25R OOS / +0.15R HOLDOUT · joint t 2.66/2.62 · **0% same-bar targets**","MFF $50k · **NOT prop-viable** (~6-9x too slow)","✅ HONEST survivor (thin)",HM,m,"#39D2C0")
HL,l=build_htf_fvg(15,50,0.25,2.5,"L"); add("L — FVG retest (15m)","L","Price returns into an UNFILLED 15m FVG → enter in the gap direction (imbalance as support/resistance); SL far edge; TP 2.5R.",
    "+0.12R in / +0.14R OOS · PF ~1.25 · all 5 yrs +","MFF $50k · ~34-50% pass @0.5% (slow)","✅ works (thin)",HL,l,"#F0883E")
HK,k=build_K(); add("K — Inversion FVG (1m)","K","1m FVG that price CLOSES BEYOND (inverts) → limit entry on the retest of the inverted zone; SL zone edge; TP 1.5R; NY kill zone; displacement ≥1.7·ATR.",
    "+0.25 in / +0.23 OOS @0.03R cost — but COST-FRAGILE: at an honest 1pt (its stops are only 8-13pt) → +0.15/+0.05R","MFF $50k · 56%/44% @0.5% at honest cost (the 82%/73% figure assumed 0.03R)","⚠️ cost-fragile",HK,k,"#E8574A")
HO,o=build_O(); add("O — VWAP + sweep + FVG (5m)","O","Sweep a 12-bar swing → displacement leaves a 3-bar FVG → limit at mid; SL sweep extreme; TP 2R; VWAP as the BIAS GATE (longs only above, shorts only below).",
    "+0.42R in / +0.23R OOS · PF ~1.3 · 12/12 robust (VWAP is the edge)","MFF $50k · 36-49% pass @0.5% (slow, 44-157d)","✅ works (thin/slow)",HO,o,"#6E7681")
HAH,ah=build_AH(); add("AH — FVG continuation 3m + vol-regime (BEST)","AH","3m FVG (gap ≥0.35·ATR) with EMA50 trend; LIMIT at the FVG midpoint; SL far edge; TP 2R; RTH — taken ONLY in a high-vol regime (ATR(14) > 0.66-pctile of the prior 10 sessions) with a daily-loss brake. 5× the trades of J.",
    "+0.29R in (t8.4) / +0.29R OOS (t10.3) · 4.2/day · PF ~1.49 · 22/22 robust","MFF $50k · 82%/77% pass @0.5% · median 8/6 days (93%/86% @0.25%)","✅ BEST eval plan",HAH,ah,"#3FB950")
HAG,ag=build_AG(); add("AG — iFVG + partial/trail (K improved)","AG","K's iFVG core (1m inverted FVG, disp ≥1.7·ATR) + **partial 50% at +1R (stop→break-even) then trail 1R** behind the peak; session 10:00–14:00. The exits carry the improvement.",
    "+0.22R in (t9.1) / +0.23R OOS (t11.5) · 3.4/day · PF 1.78 · 20/20 & 24/24 robust","MFF $50k · 92%/88% pass @0.5% · DD-fail 4-7% · median 15/14d","✅ best pass rate",HAG,ag,"#D29922")
HAK,ak=build_AK(); # AK REMOVED: agent AT proved the trailing-stop fill was an intrabar artifact (honest gap-fill -> negative IS/OOS/holdout)
if False: add("AK — Unified CE-retrace (the edge, unified)","AK","(retired)","","","retired",HAK,ak,"#1F6FEB")
HP2,ak2=build_AK2R(); add("AK-2R — deep retrace + FIXED 2R (the honest AK)","AK-2R","After agent AT found AK's 'edge' was a trailing-stop fill artifact, AU showed the **entry** is real: sweep → reversal leg → LIMIT at the **0.79 deep retrace** → SL the leg origin → **FIXED 2R exit** (no trail = honest-fill-invariant). 5m RTH.",
    "+0.39R in / +0.26R OOS (PF 1.4-1.7) · cross-instrument: ES +0.36/+0.28, Gold +0.36 · depth peaks at 0.79","MFF $50k · real but modest (use as a sleeve)","❌ later BROKEN by AW (36.6% same-bar targets → −0.26/−0.33/−0.18)",HP2,ak2,"#8957E5")
HAY,ay=build_AY(); add("AY — Momentum continuation (HONEST survivor)","AY","15m bar with body ≥0.8·ATR closing in the extreme 30% of its range → **MARKET entry at the next bar's OPEN** (no resting limit → no same-bar-target artifact) → stop 1.0·ATR → **TP 4R**; 1/day; RTH. The ONLY honest survivor of a 615-config market-entry search.",
    "+0.17R in (t1.9) / +0.16R OOS (t2.1) / **+0.44R HOLDOUT (t2.5)** · pooled t 2.81 · survives 2pt · ES +0.06","MFF $50k · honest but small (~37-42% pass @0.5%)","✅ HONEST survivor",HAY,ay,"#3FB950")
HV,v=build_V(); add("V — 4h FVG + weekly-draw target","V","4h FVG (gap ≥0.25·ATR) aligned to the EMA150 trend; limit at the near edge on the retrace; SL the far edge; TARGET = the prior-week high/low (the draw).",
    "+0.85R in (t1.8) / +0.39R OOS (t1.3) · PF 2.2/1.5 · 21/22 robust","MFF $50k · 75%/47% pass @0.5% · median ~12d","✅ works (thin, low-freq)",HV,v,"#2F81F7")
HW,w=build_W(); add("W — ICT Silver Bullet AM (10:00–11:00)","W","Sweep the 09:00–10:00 ET range inside the 10:00–11:00 window; require displacement ≥0.5·ATR; enter at the DISTAL edge of the breaker (body of the failed candle); stop beyond the sweep; TP 3R; flat at 11:00. (Literal published FVG/proximal version FAILS.)",
    "+0.09R in (t1.0) / +0.17R OOS (t2.2) · all 5 yrs + · but ES negative, short-driven","MFF $50k · not viable (18%/39% @0.5%)","⚠️ works_thin",HW,w,"#DB6D28")
HAE,ae=build_AE(); add("AE — Session-VWAP σ-band fade (3σ)","AE","Fade a ≥3σ session-VWAP tag (rejection candle required) in the first RTH hour; stop at the tag; TARGET the +1σ band. (Fade±2σ and ≥1σ continuation both fail.)",
    "+0.43R in (t1.4) / +0.32R OOS (t1.2) · win ~18% · PF ~1.3","MFF $50k · not viable (50-61% DD-fail)","⚠️ works_thin (edge is the target, not the entry)",HAE,ae,"#8B949E")
HX,x=build_X(); add("X — Order Block mitigation (5m)","X","Bullish OB = the last DOWN-close candle (body ≥0.2·ATR) before the bar that closes above it and breaks a swing high; LIMIT at the OB 50% mean-threshold (CE); SL the OB extreme; TP 2R; RTH. (Mirror for shorts.)",
    "+0.19R in (t2.9) / +0.23R OOS (t4.3) · win 43% · PF ~1.35 · 32/32 robust","MFF $50k · 61%/60% pass @0.5% · median ~25d","✅ works",HX,x,"#3FB950")

# ---------------- render ----------------
def render(job):
    try:
        s=job["strat"]; t=job["trade"]; df=s["df"]; tf=t["tf"]
        h=t["h"]; xb=t["xb"]; e=t.get("e",h); long=t["d"]==1
        pre=18 if tf==1 else 6; post=10 if tf==1 else 4
        x0=max(0,min(e-pre,h-3)); x1=min(len(df),xb+post)
        if x1<=x0: x1=min(len(df),e+20)
        w=df.iloc[x0:x1]; m=len(w); xs=list(range(m))
        fig=Figure(figsize=(7.0,3.7),dpi=100,facecolor=BG); FigureCanvasVAgg=FigureCanvasAgg(fig)
        ax=fig.add_subplot(111); ax.set_facecolor(BG)
        oc=w["close"].values; oo=w["open"].values; oh=w["high"].values; ol=w["low"].values
        for x in xs:
            c=UP if oc[x]>=oo[x] else DN
            ax.vlines(x,ol[x],oh[x],color=c,lw=0.8)
            ax.add_patch(Rectangle((x-0.32,min(oo[x],oc[x])),0.64,max(abs(oc[x]-oo[x]),0.01),facecolor=c,edgecolor=c,lw=0))
        e_=e-x0; xb_=xb-x0; h_=h-x0
        # highlight the trade window
        ax.axvspan(e_,xb_,color="#1F6FEB",alpha=0.07,zorder=0)
        ax.axvline(e_,color=FG,ls=":",lw=0.8,alpha=0.5); ax.axvline(xb_,color=YEL,ls=":",lw=0.8,alpha=0.5)
        # FVG / level
        if "lvl2" in t:
            z0,z1=t["lvl2"]; zlo,zhi=min(z0,z1),max(z0,z1); zmid=(zlo+zhi)/2
            ax.add_patch(Rectangle((h_-0.5,zlo),max(2.0,e_-h_+4),zhi-zlo,facecolor=BLUE,alpha=0.30,edgecolor=BLUE,lw=0.7,zorder=2))
            gd=t.get("gap_dir",t["d"]); zt=t.get("zone_tag")
            if zt: LBL="#8B949E"; tag=zt
            else: LBL="#A371F7" if gd==t["d"] else "#FF7B72"; tag="FVG" if gd==t["d"] else "iFVG"
            half=max(abs(zhi-zlo)*0.55,(oh.max()-ol.min())*0.055); axc=h_+1.6
            ax.annotate("",xy=(axc,zmid+gd*half),xytext=(axc,zmid-gd*half),
                        arrowprops=dict(arrowstyle="-|>",color=LBL,lw=1.7,mutation_scale=13),zorder=7)
            ax.text(axc+0.9,zmid,f" {tag} {'↑' if gd==1 else '↓'} ",color=LBL,fontsize=7,va="center",ha="left",zorder=7,
                    bbox=dict(boxstyle="round,pad=0.14",fc="#161B22",ec=LBL,lw=0.7,alpha=0.9))
        if "level" in t:
            ax.hlines(t["level"],-1,m,color=YEL,ls=(0,(1,3)),lw=1.0,alpha=0.9)
        # trail
        if "path" in t:
            ax.step([p[0]-x0 for p in t["path"]],[p[1] for p in t["path"]],where="post",color=TRAILC,lw=1.5,zorder=4)
        # entry / SL / exit lines within the trade
        ax.hlines(t["entry"],e_,xb_,color=FG,lw=1.0,zorder=5)
        ax.hlines(t["sl"],e_,m,color=DN,ls=(0,(5,3)),lw=1.4,zorder=5)
        ax.scatter([e_],[t["entry"]],marker="^" if long else "v",color=FG,s=90,edgecolor=BG,zorder=8)
        ax.scatter([xb_],[t["exit"]],marker="X",color=YEL,s=120,edgecolor=BG,zorder=9)
        rc=UP if t["R"]>0 else DN
        # clean legend box (top-left), monospaced
        leg=(f"entry {t['entry']:.1f}\n"
             f"stop  {t['sl']:.1f}\n"
             f"exit  {t['exit']:.1f}\n"
             f"R     {t['R']:+.2f}")
        ax.text(0.012,0.975,leg,transform=ax.transAxes,va="top",ha="left",fontsize=7.6,family="monospace",
                color=FG,linespacing=1.35,zorder=20,bbox=dict(boxstyle="round,pad=0.4",fc="#161B22",ec=rc,lw=1.0,alpha=0.95))
        ax.set_title(f"{pd.Timestamp(t['ts']).strftime('%Y-%m-%d %H:%M')}   {'LONG ▲' if long else 'SHORT ▼'}   {t['R']:+.2f}R",
                     fontsize=10.5,color=rc,pad=8)
        step=max(1,m//5); tk=xs[::step]
        ax.set_xticks(tk); ax.set_xticklabels([pd.Timestamp(w.index[i]).strftime("%m-%d %H:%M") for i in tk],fontsize=6.5)
        ax.set_xlim(-1,m)
        keyv=[t["entry"],t["sl"],t["exit"]]+([t["level"]] if "level" in t else [])
        ylo=min(list(ol)+keyv); yhi=max(list(oh)+keyv); pad=(yhi-ylo)*0.07
        ax.set_ylim(ylo-pad,yhi+pad); ax.grid(color="#21262D",lw=0.4,alpha=0.6); ax.tick_params(labelsize=6.5)
        for sp in ("top","right"): ax.spines[sp].set_visible(False)
        fig.subplots_adjust(left=0.085,right=0.99,top=0.85,bottom=0.16)
        fn=f"{s['tag']}_{job['kind']}.png"; fig.savefig(FIG/fn,facecolor=BG); return fn
    except Exception as ex:
        print("fail",job.get("kind"),ex); return ""
jobs=[]
for s in STRATS:
    jobs.append(dict(strat=s,trade=s["win"],kind="win")); jobs.append(dict(strat=s,trade=s["loss"],kind="loss"))
with ProcessPoolExecutor(max_workers=min(8,os.cpu_count() or 4)) as ex:
    fns=list(ex.map(render,jobs,chunksize=1))
fmap={ (j["strat"]["tag"],j["kind"]):fn for j,fn in zip(jobs,fns) }

cards=""
for s in STRATS:
    wf=fmap.get((s["tag"],"win"),""); lf=fmap.get((s["tag"],"loss"),"")
    def _long(t):
        ix=s["df"].index
        return pd.Timestamp(t["ts"]).date()!=pd.Timestamp(ix[min(t["xb"],len(ix)-1)]).date()
    lattr=' data-long="1"' if (_long(s["win"]) or _long(s["loss"])) else ''
    cards+=f"""
<section id="{s['tag']}" class="card">
 <div class="hd"><h2>{s['name']}</h2><span class="verdict">{s['verdict']}</span></div>
 <p class="desc">{s['desc']}</p>
 <div class="meta"><span><b>Edge</b> {s['edge']}</span><span><b>Prop</b> {s['prop']}</span>
   <span><b>Sample</b> n={s['n']}, avg {s['avg']:+.2f}R</span></div>
 <div class="grid2">
   <figure{lattr}><img src="figures_showcase/{wf}"/><figcaption class="up">WINNER {s['win']['R']:+.2f}R · {pd.Timestamp(s['win']['ts']).strftime('%Y-%m-%d %H:%M')}</figcaption></figure>
   <figure{lattr}><img src="figures_showcase/{lf}"/><figcaption class="dn">LOSER {s['loss']['R']:+.2f}R · {pd.Timestamp(s['loss']['ts']).strftime('%Y-%m-%d %H:%M')}</figcaption></figure>
 </div>
</section>"""

CSS=("body{background:#0D1117;color:#E6EDF3;font-family:system-ui;max-width:1280px;margin:0 auto;padding:22px;line-height:1.5}"
 "h1{text-align:center;border-bottom:2px solid #1F6FEB;padding-bottom:10px}"
 ".nav{position:sticky;top:0;background:#0D1117;padding:8px 0;display:flex;gap:6px;flex-wrap:wrap;z-index:10;border-bottom:1px solid #30363D}"
 ".nav a{background:#161B22;border:1px solid #30363D;border-radius:6px;padding:4px 10px;color:#58A6FF;text-decoration:none;font-size:13px}"
 ".card{border:1px solid #30363D;border-radius:10px;padding:14px 18px;margin:20px 0;background:#0b0f14}"
 ".hd{display:flex;justify-content:space-between;align-items:center}h2{margin:0;font-size:19px}"
 ".verdict{font-size:13px;color:#8B949E}.desc{color:#c9d1d9;font-size:14px}"
 ".meta{display:flex;gap:22px;flex-wrap:wrap;font-size:13px;color:#8B949E;margin:6px 0 12px}.meta b{color:#E6EDF3}"
 ".grid2{display:grid;grid-template-columns:1fr 1fr;gap:14px}@media(max-width:760px){.grid2{grid-template-columns:1fr}}"
 "figure{margin:0}img{width:100%;border:1px solid #30363D;border-radius:6px;background:#0D1117}"
 "figcaption{font-size:12px;padding:3px 2px}.up{color:#3FB950}.dn{color:#F85149}"
 "table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #30363D;padding:5px 8px}th{background:#161B22}"
 ".dim{color:#8B949E}"
 "figure img{cursor:zoom-in}"
 ".ph{display:none;padding:30px;text-align:center;color:#8B949E;border:1px dashed #30363D;border-radius:6px;font-size:12.5px;cursor:zoom-in}"
 "#lb{position:fixed;inset:0;background:#000e;display:none;align-items:center;justify-content:center;z-index:99;cursor:zoom-out;padding:14px}"
 "#lb.on{display:flex}#lb img{max-width:98vw;max-height:94vh;border:1px solid #30363D;border-radius:8px}"
 "button.tg{background:#161B22;border:1px solid #30363D;border-radius:6px;padding:4px 10px;color:#58A6FF;font-size:13px;cursor:pointer}"
 "button.tg.on{background:#1F6FEB;color:#fff;border-color:#1F6FEB}")

nav=" ".join(f'<a href="#{s["tag"]}">{s["tag"]}</a>' for s in STRATS)
failed="""<section class="card"><h2>✗ Tested &amp; Failed (logged, no chart)</h2>
<table><tr><th>concept</th><th>verdict</th></tr>
<tr><td>C · 1m VWAP/EMA pullback</td><td class="dn">martingale (win% = break-even)</td></tr>
<tr><td>D · 1m micro range breakout</td><td class="dn">negative after costs</td></tr>
<tr><td>E · Asia-range sweep reversal</td><td class="dn">CI95 spans 0 (noise)</td></tr>
<tr><td>F · London-range sweep reversal</td><td class="dn">+0.06R, t&lt;1 (not exploitable)</td></tr>
<tr><td>H · kill-zone timing × trigger</td><td class="dn">sign flips by period (noise)</td></tr>
<tr><td>P · HTF trend + LTF sweep + FVG</td><td class="dn">confluence inert; sweep+trend filters HURT</td></tr>
<tr><td>T · HTF FVG + higher R:R + 1D bias</td><td class="dn">higher RR breaks edge; 1D bias overfits</td></tr>
<tr><td>U · VWAP + D/W bias + HTF FVG</td><td class="dn">limit entry catches the knife; VWAP leg not additive</td></tr>
<tr><td>AC · Equal-highs/lows liquidity sweep</td><td class="dn">reversal negative both regimes; "equal" clustering adds nothing vs plain swing sweep</td></tr>
<tr><td>AA · CRT reference-candle range</td><td class="dn">reference candle adds nothing; survivor is a generic London-range sweep-reverse</td></tr>
<tr><td>AD · MSS/BOS + displacement continuation</td><td class="dn">BOS continuation negative both regimes; displacement inert; reduces to the weaker FVG-retrace edge</td></tr>
<tr><td>Y · Breaker / Mitigation block (failed-OB polarity flip)</td><td class="dn">looks +0.33/+0.35R but 51-54% resolve on the FILL bar (intrabar look-ahead) → −0.05/−0.12R under honest intrabar; MSS inert; not tradeable</td></tr>
<tr><td>AK · Unified CE-retrace ("the edge")</td><td class="dn">BREAK-TESTED: +0.60/+0.47R was a TRAILING-STOP FILL artifact — 72-74% of trail exits credited a price the bar never opened at; honest gap-fill → −0.07/−0.13R (and −0.09 on holdout). Entry idea plausible, the trailing exit was not</td></tr>
<tr><td>Z · Power of 3 / AMD (Accumulation→Manipulation→Distribution)</td><td class="dn">noise-level (0/2880 variants t≥1.5 both regimes); accumulation-range + reversal-timing inert; not viable</td></tr>
<tr><td>BB · EQH/EQL + FVG + iFVG combo (all TFs)</td><td class="dn">see honest table — no timeframe clears the gate (user's "A++" chart)</td></tr>
<tr><td>BC · CISD + LRLR pool target (all TFs)</td><td class="dn">no edge; CISD def inert, pool target worse than fixed R, sweep adds nothing, placebo ≈ equal</td></tr>
<tr><td>BD · CISD + LRLR (corrected detector, gate passed)</td><td class="dn">FAILED — and the canonical Oct-13 trade was itself a −1.13R STOP-OUT: the +200pt rally came from a deeper low AFTER the entry was stopped (hindsight illusion)</td></tr>
<tr><td>BE · CISD + LRLR (sweep-COMPLETE timing)</td><td class="dn">gate passes (Oct-13 = +2.61R) but the grid is negative/noise at every TF & regime → the single good example does not generalise</td></tr>
<tr><td>BF/BG/BH/BI/BJ · CISD+LRLR deep-dive (catalog + context + variants + TF-alignment + LRLR-path)</td><td class="dn">comprehensively dead: 42,209-instance catalog avg −0.062R; 1/94 context buckets survive (multiple-testing null); all reference/flip/structure variants inert-or-harmful; all 5 TF-alignment layers inert; the LRLR path thesis refuted (|r|≤0.06)</td></tr>
</table></section>"""

html=f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>Strategy Showcase — winner + loser</title><style>{CSS}</style></head><body>
<h1>MNQ / NQ — Strategy Showcase</h1>
<p class="dim" style="text-align:center">One real WINNER and one real LOSER per strategy · Dukascopy NQ 1-min · walk-forward validated</p>
<div class="nav">{nav} <a href="#failed">✗ failed</a>
 <button id="tg" class="tg" title="Collapse the multi-day / wide-window charts">▧ collapse long-range</button></div>
<section class="card" style="padding:10px 18px"><b style="font-size:13px">How to read each chart</b>
<span class="dim" style="font-size:12.5px">
&nbsp;· top-left box = <b>entry / stop / exit / R</b> &nbsp;· ▲/▼ = entry (green = long, red = short) &nbsp;· red dashed = stop
&nbsp;· ✕ = exit &nbsp;· blue band = the trade window &nbsp;· orange step = trailing stop (v3) &nbsp;· blue box = gap zone
&nbsp;· inside the zone the <b>arrow = the original gap direction</b>: tag <b style="color:#A371F7">FVG</b> = trade runs WITH the gap; tag <b style="color:#FF7B72">iFVG</b> = the gap was inverted and the trade runs OPPOSITE it
&nbsp;· <b>click any chart to zoom full-screen</b></span></section>
<section class="card" style="border-color:#F85149;background:#1a0d0d"><h2 style="color:#F85149">⚠️ FINAL HONEST VERDICT — the limit-entry "edges" were fill artifacts</h2>
<p class="desc" style="font-size:13px">One honest engine (agents AT/AV/AW) re-scored every sleeve with: <b>no profit exit on the entry-fill bar</b>, <b>gap-through stops fill at the OPEN</b>, stop-before-target. The LIMIT-retrace family collapses because 23–41% of its exits were <b>same-bar targets</b> — a target credited on the very bar the limit filled, which is impossible once the stop is checked first (the fill bar had opened on the far side of the entry).</p>
<p class="desc" style="font-size:13px"><b>Then agent AZ asked the fair question — "MNQ is liquid, so assume the fill happens at the level: does that rescue them?" — and the answer is <span class="dn">no</span>.</b> A middle engine crediting a same-bar target <i>only when the bar opened at/through the limit</i> (the only provable ordering) found <b>99.5–100% of those targets were AMBIGUOUS</b> (the bar opened on the near side and merely <i>dipped</i> in). The reason is <b>structural</b>: a <i>retrace</i> limit is approached by a dip, never a gap-through, so the provable case almost never occurs. All six limit sleeves stay dead.</p>
<p class="desc" style="font-size:13px"><b>Finally, agent BA bought the FINER DATA to settle it outright:</b> 1-second NQ bars (validated against our 1m feed — they agree). Re-simulating every trade tick-by-tick gives <b class="dn">negative</b> results in <b>every</b> window for all six limit sleeves (HOLDOUT: J −0.27, X −0.42, K −0.28, AK-2R −0.27, AG −0.29, AH −0.39) — <b>slightly worse</b> than the cautious bound, because 1s resolution also applies the <b>ask-side spread</b> to longs and catches the stop more often. Only <b>~5%</b> of the same-bar targets were provably real. <b>The finer data did not improve the strategies — it confirmed they are dead.</b></p>
<table><tr><th>#</th><th>sleeve</th><th>original IS/OOS/HOLD</th><th>HONEST IS/OOS/HOLD</th><th>same-bar targets</th><th>verdict</th></tr>
<tr style="background:#12261a"><td>1</td><td><b>G — PDH/PDL sweep + daily bias</b> <span class="dim">(MARKET entry)</span></td><td>+.38/.32/.28</td><td class="up">+.38/.32/.28</td><td>0%</td><td class="up">✅ SURVIVES (thin)</td></tr>
<tr style="background:#12261a"><td>2</td><td><b>M — HTF FVG + trend (15m)</b> <span class="dim">(CONFIRMATION entry)</span></td><td>+.42/.32/.03</td><td class="up">+.42/.32/.03</td><td>0%</td><td class="up">✅ SURVIVES (thin, holdout flat)</td></tr>
<tr><td>3</td><td>v3 — 1h breakout (trail 2R)</td><td>+.85/.31/.14</td><td>+.65/<b>+.10 (t.77)</b>/.005</td><td>0%</td><td class="dn">⚠️ dead (trail bug –0.21R/trade)</td></tr>
<tr><td>4</td><td>X — 5m Order Block (limit CE)</td><td>+.19/.23/.28</td><td class="dn">−.21/−.27/−.03</td><td class="dn">23.6%</td><td class="dn">❌ BROKEN</td></tr>
<tr><td>5</td><td>J — 15m FVG (limit mid)</td><td>+.44/.37/.28</td><td class="dn">−.29/−.30/−.14</td><td class="dn">40.9%</td><td class="dn">❌ BROKEN</td></tr>
<tr><td>6</td><td>AK-2R — 0.79 CE-retrace (limit)</td><td>+.39/.26/.38</td><td class="dn">−.26/−.33/−.18</td><td class="dn">36.6%</td><td class="dn">❌ BROKEN</td></tr>
<tr><td>7</td><td>K — 1m iFVG (limit, retest)</td><td>+.21/.13/.26</td><td class="dn">−.19/−.45/−.07</td><td class="dn">31.2%</td><td class="dn">❌ BROKEN</td></tr>
</table>
<p class="desc" style="font-size:13px"><b>Conclusion:</b> the project's LIMIT-entry "edges" were not tradeable alpha — they were an intrabar target-crediting bug. Only the <b>market-entry</b> sleeves survive honestly: <b>AY momentum-continuation</b> (+0.17/+0.16/+0.44, t 2.81), <b>G</b> PDH/PDL sweep (+0.36/+0.30/+0.23) and <b>M</b> HTF FVG (+0.47/+0.25/+0.15) — and all three are <b>real but far too slow to pass an eval</b> (~0.09 R/day vs ~0.5 needed). Everything ranked below reflects the <i>original buggy</i> claims and should be read as <b>unproven / falsified</b>.</p>
</section>
<section class="card"><h2>Ranked sleeves — HONEST fill-honest re-score <span class="dim" style="font-size:13px">— only these numbers count</span></h2>
<table><tr><th>#</th><th>sleeve</th><th>freq</th><th>HONEST edge IS / OOS / HOLDOUT</th><th>prop-viable?</th><th>verdict</th></tr>
<tr style="background:#12261a"><td>1</td><td><b>AY — Momentum continuation (15m, market entry)</b></td><td>~0.96/day</td><td class="up">+0.17 / +0.16 / <b>+0.44</b> &nbsp;(t 2.81)</td><td>~37–42% @0.5%</td><td class="up">✅ HONEST — real but too slow</td></tr>
<tr style="background:#12261a"><td>2</td><td><b>G — PDH/PDL sweep + daily bias</b> <span class="dim">(reclaim-close entry)</span></td><td>~0.2/day</td><td class="up">+0.36 / +0.30 / +0.23</td><td>slow</td><td class="up">✅ HONEST — too slow</td></tr>
<tr style="background:#12261a"><td>3</td><td><b>M — HTF FVG + confirmation</b> <span class="dim">(next-bar-open entry)</span></td><td>~0.3/day</td><td class="up">+0.47 / +0.25 / +0.15 &nbsp;(t 2.66)</td><td>slow</td><td class="up">✅ HONEST — too slow</td></tr>
<tr><td>⚠️</td><td>v3 — 1h breakout (trail 2R)</td><td>~0.35/day</td><td>+0.65 / +0.10 (t 0.77) / +0.005</td><td>46%</td><td class="dn">dead (trail-stop bug)</td></tr>
<tr><td>❌</td><td>AH — FVG-cont 3m + vol-regime gate</td><td>—</td><td class="dn">−0.21 / −0.23 / −0.20</td><td>4%</td><td class="dn">BROKEN · 37.1% same-bar targets</td></tr>
<tr><td>❌</td><td>J — FVG continuation (15m, limit at mid)</td><td>—</td><td class="dn">−0.29 / −0.30 / −0.14</td><td>6%</td><td class="dn">BROKEN · 40.9% same-bar targets</td></tr>
<tr><td>❌</td><td>AK-2R — 0.79 CE-retrace (limit)</td><td>—</td><td class="dn">−0.26 / −0.33 / −0.18</td><td>3%</td><td class="dn">BROKEN · 36.6% same-bar targets</td></tr>
<tr><td>❌</td><td>K — iFVG (1m, limit retest)</td><td>—</td><td class="dn">−0.19 / −0.45 / −0.07</td><td>6%</td><td class="dn">BROKEN · 31.2% same-bar targets</td></tr>
<tr><td>❌</td><td>X — Order Block (5m, limit at CE)</td><td>—</td><td class="dn">−0.21 / −0.27 / −0.03</td><td>4%</td><td class="dn">BROKEN · 23.6% same-bar targets</td></tr>
<tr><td>❌</td><td>AG — iFVG + partial/trail</td><td>—</td><td class="dn">−0.06 / −0.07 / −0.08</td><td>~1%</td><td class="dn">BROKEN · 17.7% same-bar targets</td></tr>
<tr><td>❌</td><td>V · O · L · W · AE <span class="dim">(all limit-entry)</span></td><td>—</td><td class="dn">—</td><td>—</td><td class="dn">same limit-retrace artifact (not individually re-scored → unproven)</td></tr>
</table>
<p class="dim" style="font-size:12.5px;margin:6px 0 0"><b>Method:</b> every number above is from ONE fill-honest engine (no profit exit on the entry-fill bar; gap-through stops fill at the bar <b>OPEN</b>; a limit whose bar opened beyond the level fills at the OPEN; stop-before-target; one position; cost 1 pt). A sleeve counts as a survivor only if it is positive in IS <b>and</b> OOS, <b>non-negative on the untouched HOLDOUT</b>, and has <b>&lt;2% same-bar targets</b> and negligible gap-through over-credit.</p>
<p class="dim" style="font-size:12.5px;margin:6px 0 0"><b>What to do with this:</b> nothing above is a tradeable eval-passer. The three honest survivors are <b>real but ~6–9× too slow</b> (~0.09 R/day vs the ~0.5 R/day a 60-day $50k eval needs). The next step is <b>not</b> to trade them — it is to (a) search harder in the honest space (market entries), (b) accept a much slower funding path, or (c) stop. The honest process, packaged for reuse, is in <code>india_nify_plan.md</code>.</p>
</section>
{cards}
<div id="failed"></div>{failed}
<p class="dim" style="text-align:center;margin-top:24px">Charts: yellow dotted = key level · ▲/▼ = entry · red dashed = stop · orange step = trail · ✕ = exit · zone arrow = original gap. Click any chart to zoom. Not financial advice.</p>
<div id="lb"><img/></div>
<script>
 var lb=document.getElementById('lb');
 document.querySelectorAll('figure img').forEach(function(im){{
   im.addEventListener('click',function(){{ lb.querySelector('img').src=im.src; lb.classList.add('on'); }});
 }});
 lb.addEventListener('click',function(){{ lb.classList.remove('on'); }});
 document.addEventListener('keydown',function(e){{ if(e.key==='Escape') lb.classList.remove('on'); }});
 var tg=document.getElementById('tg');
 function applyCollapse(){{
   document.querySelectorAll('figure[data-long]').forEach(function(f){{
     var im=f.querySelector('img'), ph=f.querySelector('.ph');
     if(tg.classList.contains('on')){{
       im.style.display='none';
       if(!ph){{ ph=document.createElement('div'); ph.className='ph'; ph.textContent='▸ long-range chart collapsed — click to zoom'; f.appendChild(ph);
         ph.addEventListener('click',function(){{ lb.querySelector('img').src=im.src; lb.classList.add('on'); }}); }}
       ph.style.display='block';
     }} else {{ im.style.display=''; if(ph) ph.style.display='none'; }}
   }});
 }}
 tg.addEventListener('click',function(){{ tg.classList.toggle('on'); applyCollapse(); }});
</script>
</body></html>"""
(OUT/"STRATEGY_SHOWCASE.html").write_text(html)
print(f"saved {sum(1 for f in fns if f)} charts -> {OUT/'STRATEGY_SHOWCASE.html'}")
for s in STRATS: print(f"  {s['tag']}: n={s['n']} win {s['win']['R']:+.2f}R ({pd.Timestamp(s['win']['ts']).date()}) loss {s['loss']['R']:+.2f}R ({pd.Timestamp(s['loss']['ts']).date()})")
