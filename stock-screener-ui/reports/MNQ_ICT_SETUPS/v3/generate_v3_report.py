"""v3 report — HTF breakout model — OCTOBER 2026. 1h candles, breakout level, entry, trail, exit, $ on $50k."""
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

DUKA="/tmp/opencode/duka_nq_1m.pkl"; OUT=Path(__file__).resolve().parent; FIG=OUT/"figures"; FIG.mkdir(exist_ok=True)
MONTH=os.environ.get("MONTH","2026-10"); HTF=60; K=40; TRAIL=2.0; MH=20; SLB=0.2
RISK=50000.0*0.0025; COST=4.0
BG,FG,DIM="#0D1117","#E6EDF3","#8B949E"; UP,DN="#3FB950","#F85149"; BLUE,YEL,TRAILC="#58A6FF","#D29922","#F0883E"
matplotlib.rcParams.update({"figure.facecolor":BG,"axes.facecolor":BG,"text.color":FG,"axes.labelcolor":FG,
                            "xtick.color":DIM,"ytick.color":DIM,"axes.edgecolor":"#30363D","savefig.facecolor":BG,"figure.max_open_warning":0})
def load():
    df=pickle.load(open(DUKA,"rb")); df=df.rename(columns={c:c.lower() for c in df.columns})
    if df.index.tz is None: df.index=df.index.tz_localize("UTC")
    df.index=df.index.tz_convert("America/New_York")
    m=df.index.hour*60+df.index.minute
    return df[(m>=570)&(m<960)][["open","high","low","close","volume"]].astype(float)
def resample(df,n):
    o=pd.Timestamp(df.index[0].date(),tz="America/New_York")+pd.Timedelta(hours=9,minutes=30)
    return df.resample(f"{n}min",origin=o,label="left",closed="left").agg(
        open=("open","first"),high=("high","max"),low=("low","min"),close=("close","last"),volume=("volume","sum")).dropna()
LT=load(); HT=resample(LT,HTF)
hh,hl,hc=HT["high"].values,HT["low"].values,HT["close"].values
hday=HT.index.normalize(); days=list(pd.Index(hday.unique())); dmap={x:j for j,x in enumerate(days)}
hdi=np.array([dmap[x] for x in hday]); N=len(HT)
def build():
    res=[]; seen=set()
    for h in range(K+2,N-1):
        if hdi[h]!=hdi[h-1]: continue
        hiK=hh[h-K:h].max(); loK=hl[h-K:h].min()
        atr=(hh[max(0,h-14):h]-hl[max(0,h-14):h]).mean()
        if not np.isfinite(atr) or atr<=0: continue
        for direction in (1,-1):
            if direction==1 and not (hc[h]>hiK): continue
            if direction==-1 and not (hc[h]<loK): continue
            entry=hc[h]; sl=(hl[h]-SLB*atr) if direction==1 else (hh[h]+SLB*atr)
            if (direction==1 and entry<=sl) or (direction==-1 and entry>=sl): continue
            risk=abs(entry-sl)
            if (h,direction) in seen: continue
            seen.add((h,direction))
            end=min(N-1,h+MH); stop=sl; peak=entry; R=None; xb=end; path=[(h,sl)]
            for t in range(h+1,end+1):
                if ((hl[t]<=stop) if direction==1 else (hh[t]>=stop)): R=((stop-entry) if direction==1 else (entry-stop))/risk; xb=t; break
                peak=max(peak,hh[t]) if direction==1 else min(peak,hl[t])
                pf=(peak-entry) if direction==1 else (entry-peak)
                if pf>TRAIL*risk: stop=(peak-TRAIL*risk) if direction==1 else (peak+TRAIL*risk)
                path.append((t,stop))
            if R is None: R=((hc[end]-entry) if direction==1 else (entry-hc[end]))/risk; xb=end
            res.append(dict(h=h,xb=xb,direction=direction,entry=entry,sl=sl,risk=risk,
                            level=(hiK if direction==1 else loK),exit=float(stop),R=float(R),path=path,
                            ts=HT.index[h],net=float(R)*RISK-COST))
    return res
def render(j):
    try:
        h,xb=j["h"],j["xb"]; x0=max(0,h-35); x1=min(N,xb+12)
        w=HT.iloc[x0:x1]; m=len(w); xs=list(range(m))
        oh,ol,oc,oo=w["high"].values,w["low"].values,w["close"].values,w["open"].values
        long=j["direction"]==1
        fig=Figure(figsize=(13.4,4.6),dpi=95,facecolor=BG); FigureCanvasAgg(fig); ax=fig.add_subplot(111); ax.set_facecolor(BG)
        for x in xs:
            col=UP if oc[x]>=oo[x] else DN
            ax.vlines(x,ol[x],oh[x],color=col,lw=0.9)
            ax.add_patch(Rectangle((x-0.32,min(oo[x],oc[x])),0.64,max(abs(oc[x]-oo[x]),0.01),facecolor=col,edgecolor=col,lw=0))
        h_=h-x0; xb_=xb-x0
        ax.hlines(j["level"],-1,m,color=YEL,ls=(0,(1,3)),lw=1.2,alpha=0.9)
        ax.text(m-0.4,j["level"],f" 40-bar {'high' if long else 'low'} {j['level']:.0f} ",color=YEL,fontsize=7.5,ha="right",va="center",zorder=7,bbox=dict(boxstyle="round,pad=0.18",fc="#161B22",ec="none",alpha=0.85))
        ax.scatter([h_],[j["entry"]],marker="^" if long else "v",color=FG,s=95,edgecolor=BG,zorder=8)
        ax.hlines(j["sl"],h_,xb_+1,color=DN,ls=(0,(6,4)),lw=1.4,zorder=3)
        px_=[p[0]-x0 for p in j["path"]]; py_=[p[1] for p in j["path"]]
        ax.step(px_,py_,where="post",color=TRAILC,lw=1.6,alpha=0.95,zorder=4)
        ax.scatter([xb_],[j["exit"]],marker="X",color=YEL,s=140,edgecolor=BG,zorder=9)
        res_col=UP if j["R"]>0 else DN; near=xb_>m*0.66
        ax.annotate(f"{j['R']:+.2f}R  (${j['net']:+,.0f})",(xb_,j["exit"]),color=FG,fontsize=9.5,
                    xytext=(-12,18) if near else (12,18),ha="right" if near else "left",textcoords="offset points",
                    bbox=dict(boxstyle="round,pad=0.35",fc="#161B22",ec=res_col,lw=1.0))
        ax.set_title(f"{pd.Timestamp(j['ts']).strftime('%Y-%m-%d %H:%M')}  {'LONG' if long else 'SHORT'}  "
                     f"break {j['level']:.0f} → entry {j['entry']:.0f} (SL {j['sl']:.0f}, exit {j['exit']:.0f}, {j['R']:+.2f}R)",
                     fontsize=10,color=res_col)
        step=max(1,m//12); tk=xs[::step]
        ax.set_xticks(tk); ax.set_xticklabels([pd.Timestamp(w.index[i]).strftime("%d %H:%M") for i in tk],fontsize=7)
        ax.set_xlim(-1,m); ylo=min(ol.min(),j["sl"]); yhi=max(oh.max(),j["level"]); pad=(yhi-ylo)*0.06
        ax.set_ylim(ylo-pad,yhi+pad); ax.grid(color="#21262D",lw=0.5,alpha=0.6)
        fig.subplots_adjust(left=0.06,right=0.99,top=0.9,bottom=0.12)
        fn=f"{pd.Timestamp(j['ts']).strftime('%Y%m%d_%H%M')}_{'L' if long else 'S'}.png"; fig.savefig(FIG/fn,facecolor=BG); return fn
    except Exception as e:
        print("plot fail",j.get("ts"),e); return ""
if __name__=="__main__":
    allj=build()
    if os.environ.get("DAYS"):
        nd=int(os.environ["DAYS"]); lastday=max(pd.Timestamp(x["ts"]) for x in allj).normalize()
        start=lastday-pd.Timedelta(days=nd)
        jobs=[j for j in allj if pd.Timestamp(j["ts"])>=start]
        title=f"last {nd} days"
    else:
        jobs=[j for j in allj if pd.Timestamp(j["ts"]).strftime("%Y-%m")==MONTH]
        title=MONTH
    jobs=sorted(jobs,key=lambda x:x["ts"])
    R=np.array([j["R"] for j in jobs]) if jobs else np.array([0.0])
    print(f"{title}: v3 breakout trades {len(jobs)}  net {R.sum():+.1f}R  avg {R.mean():+.2f}R  win {(R>0).mean()*100:.0f}%  +${sum(j['net'] for j in jobs):,.0f}")
    with ProcessPoolExecutor(max_workers=min(8,os.cpu_count() or 4)) as ex:
        fns=list(ex.map(render,jobs,chunksize=1))
    rows="".join(f'<figure><img loading="lazy" src="figures/{fn}"/>'
        f'<figcaption class="{"up" if j["R"]>0 else "dn"}">{pd.Timestamp(j["ts"]).strftime("%Y-%m-%d %H:%M")} '
        f'{"LONG" if j["direction"]==1 else "SHORT"} · break {j["level"]:.0f} · entry {j["entry"]:.0f} · SL {j["sl"]:.0f} · exit {j["exit"]:.0f} · {j["R"]:+.2f}R (${j["net"]:+,.0f})</figcaption></figure>'
        for j,fn in zip(jobs,fns) if fn)
    CSS=("body{background:#0D1117;color:#E6EDF3;font-family:system-ui;max-width:1320px;margin:0 auto;padding:20px}"
         "h1{border-bottom:1px solid #30363D;padding-bottom:6px}.dim{color:#8B949E}"
         "figure{margin:0}img{width:100%;background:#0D1117;border:1px solid #30363D;border-radius:6px}"
         "figcaption{font-size:12px;color:#8B949E;padding:3px 2px}.up{color:#3FB950}.dn{color:#F85149}"
         ".statbar{background:#161B22;border-left:3px solid #1F6FEB;padding:8px 12px;border-radius:6px;font-size:14px}")
    html=f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>v3 breakout — {MONTH}</title><style>{CSS}</style></head><body>
<h1>v3 HTF-breakout model — {title} (NQ 1h)</h1>
<div class="statbar">n <b>{len(jobs)}</b> · net <b>{R.sum():+.1f}R</b> · avg <b>{R.mean():+.2f}R</b> · win <b>{(R>0).mean()*100:.0f}%</b>
 · <b>$50k (0.25% risk): {sum(j['net'] for j in jobs):+,.0f}$</b>
 · <span class="dim">1h 40-bar breakout → enter at close → trail 2R (orange) → exit ✕</span></div>
<p class="dim">Yellow dotted = the 40-bar breakout level · ▲/▼ = entry (breakout close) · red dashed = initial stop · orange step = trailing stop · ✕ = exit.</p>
{rows}</body></html>"""
    (OUT/"V3_BREAKOUT_report.html").write_text(html)
    print(f"saved {sum(1 for f in fns if f)} figures -> {OUT/'V3_BREAKOUT_report.html'}")
