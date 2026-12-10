"""Agent BI: TIMEFRAME STRUCTURE study of sweep->completion->CISD (NQ, honest engine).
Def-A pool-target canonical (BE fixed detector). Per-TF table (1/3/5/15/30/60/240),
multi-TF alignment attribution (causal), time-of-day, cross-TF confluence,
regime splits, best-cell placebo. Honest: market@next open, no fill-bar profit
exit, gap-stop fills at OPEN, stop-before-target, one position per direction,
flat at RTH end / max-hold 40, 1pt cost, sbt share reported.
"""
import json, math, time
import numpy as np
import pandas as pd
import numba
T0=time.time()
PY="/home/mysyntax/Documents/Alphashri/stock-screener-ui/.venv/bin/python"
IS="/tmp/opencode/duka_nq_1m.pkl"; OOS="/tmp/opencode/duka_nq_2022_2024.pkl"; HOLD="/tmp/opencode/duka_nq_2024H2.pkl"
TFS=[1,3,5,15,30,60,240]
COST=1.0; STOP_BUF=1.0; MAX_HOLD=40; MIN_RISK,MAX_RISK=2.0,200.0
SWEEP_LOOK=3; CISD_MAX_LAG=10; SWEEP_EXTEND_MAX=10; SWEEP_TOTAL_MAX=20

def load_tf(path, minutes):
    df=pd.read_pickle(path)
    g=df.resample(f"{minutes}min").agg({"open":"first","high":"max","low":"min","close":"last","volume":"sum"})
    g=g.dropna(subset=["open","high","low","close"])
    ny=g.index.tz_convert("America/New_York")
    o=g["open"].to_numpy(float); h=g["high"].to_numpy(float); l=g["low"].to_numpy(float)
    c=g["close"].to_numpy(float); v=g["volume"].to_numpy(float)
    n=len(g); day,_=pd.factorize(ny.date)
    hhmm=(ny.hour*60+ny.minute).to_numpy()
    dfd=pd.DataFrame({"h":h,"l":l,"day":day})
    daymax=dfd.groupby("day")["h"].max().to_dict(); daymin=dfd.groupby("day")["l"].min().to_dict()
    uniq=np.unique(day); prevmap={d:uniq[i-1] for i,d in enumerate(uniq) if i>0}
    pdh=np.array([daymax.get(prevmap.get(d),np.nan) for d in day])
    pdl=np.array([daymin.get(prevmap.get(d),np.nan) for d in day])
    shi=dfd.groupby("day")["h"].cummax().to_numpy()
    ship=dfd.groupby("day")["h"].cummax().groupby(dfd["day"]).shift(1).to_numpy()
    slop=dfd.groupby("day")["l"].cummin().groupby(dfd["day"]).shift(1).to_numpy()
    tr=np.maximum(h-l,np.maximum(np.abs(h-np.roll(c,1)),np.abs(l-np.roll(c,1)))); tr[0]=h[0]-l[0]
    atr=np.full(n,np.nan)
    if n>14:
        atr[13]=tr[:14].mean()
        for i in range(14,n): atr[i]=(atr[i-1]*13+tr[i])/14
    allowR=(hhmm>=570)&(hhmm<=930)
    deR=np.zeros(n,bool)
    rthm=(hhmm>=570)&(hhmm<960)
    d2=pd.DataFrame({"day":day,"rth":rthm})
    grp=d2[d2["rth"]].groupby("day").indices
    for _dv,sub in grp.items(): deR[sub[-1]]=True
    # EMA50, session VWAP
    ema=pd.Series(c).ewm(span=50,adjust=False).mean().to_numpy()
    typ=(h+l+c)/3.0
    dfv=pd.DataFrame({"day":day,"tpv":typ*np.nan_to_num(v),"v":np.nan_to_num(v)})
    cv=dfv.groupby("day")["tpv"].cumsum().to_numpy(); vv=dfv.groupby("day")["v"].cumsum().to_numpy()
    vwap=np.where(vv>0,cv/np.maximum(vv,1e-12),np.nan)
    # daily table for bias + ER (RTH-only ER)
    dates=np.array([str(d) for d in ny.date]); days=int(day.max()+1)
    dopen=np.full(days,np.nan); dclose=np.full(days,np.nan); drng=np.zeros(days); dnet=np.zeros(days)
    dfd2=pd.DataFrame({"day":day,"o":o,"c":c,"rg":h-l,"rth":rthm})
    for dv,sub in dfd2.groupby("day").indices.items():
        dopen[dv]=o[sub[0]]; dclose[dv]=c[sub[-1]]
        m=rthm[sub]; drng[dv]=(h[sub[m]]-l[sub[m]]).sum() if m.any() else (h[sub]-l[sub]).sum()
        ropen=o[sub[m][0]] if m.any() else o[sub[0]]
        rclose=c[sub[m][-1]] if m.any() else c[sub[-1]]
        dnet[dv]=abs(rclose-ropen)
    er=np.where(drng>0,dnet/np.maximum(drng,1e-9),np.nan)
    dret=dclose-dopen
    atr_pct=np.full(n,np.nan)
    valid=~np.isnan(atr)
    if valid.any():
        r=np.argsort(np.argsort(atr[valid])); atr_pct[valid]=r/(valid.sum()-1) if valid.sum()>1 else 0.5
    return dict(o=o,h=h,l=l,c=c,v=v,atr=atr,pdh=pdh,pdl=pdl,shi=shi,ship=ship,slop=slop,
        allowR=allowR,deR=deR,n=n,days=days,ny=ny,day=day,hhmm=hhmm,ema=ema,vwap=vwap,
        dopen=dopen,dclose=dclose,dret=dret,er=er,atr_pct=atr_pct,tss=ny.values.astype("datetime64[ns]").astype(np.int64))

@numba.njit
def pool_target(dr,en,rk,swH,swHn,pdlvl,sesslvl):
    minD=1.0*rk; best=np.nan
    if not np.isnan(pdlvl) and ((dr==1 and pdlvl>=en+minD) or (dr==-1 and pdlvl<=en-minD)): best=pdlvl
    if not np.isnan(sesslvl) and ((dr==1 and sesslvl>=en+minD) or (dr==-1 and sesslvl<=en-minD)):
        if np.isnan(best) or (dr==1 and sesslvl<best) or (dr==-1 and sesslvl>best): best=sesslvl
    m=swHn if swHn<8 else 8
    for i in range(m):
        vv=swH[i]
        if np.isnan(vv): continue
        if dr==1 and vv>=en+minD and (np.isnan(best) or vv<best): best=vv
        if dr==-1 and vv<=en-minD and (np.isnan(best) or vv>best): best=vv
    if np.isnan(best): return en+dr*3.0*rk
    return best

@numba.njit
def run_cfg(o,h,l,c,atr,pdh,pdl,shi,ship,slop,allow,dayend,out_gross,out_risk,out_eb,out_dir,out_reason,out_enter,out_sig,out_stop,out_mfe,out_mae,out_r1,out_r2):
    n=len(o); ntr=0
    posL=0; entryL=0.0; stopL=0.0; tgtL=0.0; riskL=0.0; fillL=-1; mfeL=0.0; maeL=0.0; r1L=0; r2L=0; sigL=-1
    posS=0; entryS=0.0; stopS=0.0; tgtS=0.0; riskS=0.0; fillS=-1; mfeS=0.0; maeS=0.0; r1S=0; r2S=0; sigS=-1
    lastSwHi=np.nan; lastSwLo=np.nan
    swH=np.empty(8); swH[:]=np.nan; swHn=0; swL=np.empty(8); swL[:]=np.nan; swLn=0
    dlen=0; dlastH=np.nan; dEndAgo=999; ulen=0; ulastL=np.nan; uEndAgo=999
    sL=-1; extL=np.nan; extHiL=np.nan; compL=-1
    sS=-1; extS=np.nan; extLoS=np.nan; compS=-1
    for k in range(2,n):
        if k-4>=0:
            b=k-2; isH=True; isL=True
            for j in range(k-4,k+1):
                if j==b: continue
                if h[j]>h[b]: isH=False
                if l[j]<l[b]: isL=False
            if isH: lastSwHi=h[b]; swH[swHn%8]=h[b]; swHn+=1
            if isL: lastSwLo=l[b]; swL[swLn%8]=l[b]; swLn+=1
        mn=l[k]
        for j in range(max(0,k-SWEEP_LOOK+1),k):
            if l[j]<mn: mn=l[j]
        fireL=False
        if not np.isnan(atr[k]):
            dsp=0.25*atr[k]
            if not np.isnan(lastSwLo) and mn<lastSwLo-dsp and c[k]>lastSwLo: fireL=True
            if not np.isnan(pdl[k]) and mn<pdl[k]-dsp and c[k]>pdl[k]: fireL=True
            if not np.isnan(slop[k]) and mn<slop[k]-dsp and c[k]>slop[k]: fireL=True
        if fireL:
            if sL<0: sL=k; extL=mn; extHiL=h[k]; compL=-1
            elif compL>=0 and mn<extL: sL=k; extL=mn; extHiL=h[k]; compL=-1
        mx=h[k]
        for j in range(max(0,k-SWEEP_LOOK+1),k):
            if h[j]>mx: mx=h[j]
        fireS=False
        if not np.isnan(atr[k]):
            dsp=0.25*atr[k]
            if not np.isnan(lastSwHi) and mx>lastSwHi+dsp and c[k]<lastSwHi: fireS=True
            if not np.isnan(pdh[k]) and mx>pdh[k]+dsp and c[k]<pdh[k]: fireS=True
            if not np.isnan(ship[k]) and mx>ship[k]+dsp and c[k]<ship[k]: fireS=True
        if fireS:
            if sS<0: sS=k; extS=mx; extLoS=l[k]; compS=-1
            elif compS>=0 and mx>extS: sS=k; extS=mx; extLoS=l[k]; compS=-1
        if sL>=0 and k>sL:
            if l[k]<extL: extL=l[k]; extHiL=h[k]
            elif compL<0 and (k-sL)<=SWEEP_EXTEND_MAX: compL=k
            if sL>=0 and ((compL<0 and (k-sL)>SWEEP_EXTEND_MAX) or (compL>=0 and ((k-compL)>CISD_MAX_LAG or (k-sL)>SWEEP_TOTAL_MAX))): sL=-1; compL=-1
        if sS>=0 and k>sS:
            if h[k]>extS: extS=h[k]; extLoS=l[k]
            elif compS<0 and (k-sS)<=SWEEP_EXTEND_MAX: compS=k
            if sS>=0 and ((compS<0 and (k-sS)>SWEEP_EXTEND_MAX) or (compS>=0 and ((k-compS)>CISD_MAX_LAG or (k-sS)>SWEEP_TOTAL_MAX))): sS=-1; compS=-1
        if posL!=0:
            fr=(h[k]-entryL)/riskL; ar=(entryL-l[k])/riskL
            if k>fillL:
                if fr>mfeL: mfeL=fr
                if ar>maeL: maeL=ar
                if fr>=1.0: r1L=1
                if fr>=2.0: r2L=1
            done=False; px=np.nan; rsn=3
            if dayend[k]: px=c[k]; done=True; rsn=3
            elif (k-fillL)>=MAX_HOLD: px=c[k]; done=True; rsn=3
            else:
                if o[k]<=stopL: px=o[k]; done=True; rsn=1
                elif l[k]<=stopL: px=stopL; done=True; rsn=1
                elif k>fillL and h[k]>=tgtL: px=tgtL; done=True; rsn=2
            if done:
                out_gross[ntr]=(px-entryL); out_risk[ntr]=riskL; out_eb[ntr]=(k-fillL)
                out_dir[ntr]=1; out_reason[ntr]=rsn; out_enter[ntr]=fillL; out_sig[ntr]=sigL
                out_stop[ntr]=stopL; out_mfe[ntr]=mfeL; out_mae[ntr]=maeL; out_r1[ntr]=r1L; out_r2[ntr]=r2L
                ntr+=1; posL=0
        if posS!=0:
            fr=(entryS-l[k])/riskS; ar=(h[k]-entryS)/riskS
            if k>fillS:
                if fr>mfeS: mfeS=fr
                if ar>maeS: maeS=ar
                if fr>=1.0: r1S=1
                if fr>=2.0: r2S=1
            done=False; px=np.nan; rsn=3
            if dayend[k]: px=c[k]; done=True; rsn=3
            elif (k-fillS)>=MAX_HOLD: px=c[k]; done=True; rsn=3
            else:
                if o[k]>=stopS: px=o[k]; done=True; rsn=1
                elif h[k]>=stopS: px=stopS; done=True; rsn=1
                elif k>fillS and l[k]<=tgtS: px=tgtS; done=True; rsn=2
            if done:
                out_gross[ntr]=(entryS-px); out_risk[ntr]=riskS; out_eb[ntr]=(k-fillS)
                out_dir[ntr]=-1; out_reason[ntr]=rsn; out_enter[ntr]=fillS; out_sig[ntr]=sigS
                out_stop[ntr]=stopS; out_mfe[ntr]=mfeS; out_mae[ntr]=maeS; out_r1[ntr]=r1S; out_r2[ntr]=r2S
                ntr+=1; posS=0
        if allow[k] and k+1<n and not np.isnan(atr[k]):
            if posL==0:
                if sL>=0 and compL>=0 and k>=compL and (k-compL)<=CISD_MAX_LAG and (k-sL)<=SWEEP_TOTAL_MAX:
                    if not np.isnan(dlastH) and c[k]>dlastH and not np.isnan(extL):
                        en=o[k+1]; rk=en-(extL-STOP_BUF)
                        if MIN_RISK<=rk<=MAX_RISK:
                            tg=pool_target(1,en,rk,swH,swHn,pdh[k],shi[k])
                            entryL=en; stopL=extL-STOP_BUF; riskL=rk; tgtL=tg; posL=1; fillL=k+1
                            mfeL=0.0; maeL=0.0; r1L=0; r2L=0; sigL=k; sL=-1; compL=-1
            if posS==0:
                if sS>=0 and compS>=0 and k>=compS and (k-compS)<=CISD_MAX_LAG and (k-sS)<=SWEEP_TOTAL_MAX:
                    if not np.isnan(ulastL) and c[k]<ulastL and not np.isnan(extS):
                        en=o[k+1]; rk=(extS+STOP_BUF)-en
                        if MIN_RISK<=rk<=MAX_RISK:
                            tg=pool_target(-1,en,rk,swL,swLn,pdl[k],np.nan)
                            entryS=en; stopS=extS+STOP_BUF; riskS=rk; tgtS=tg; posS=-1; fillS=k+1
                            mfeS=0.0; maeS=0.0; r1S=0; r2S=0; sigS=k; sS=-1; compS=-1
        if c[k]<o[k]: dlen+=1; dlastH=h[k]; dEndAgo=0
        else: dEndAgo=0 if dlen>0 else dEndAgo+1; dlen=0
        if c[k]>o[k]: ulen+=1; ulastL=l[k]; uEndAgo=0
        else: uEndAgo=0 if ulen>0 else uEndAgo+1; ulen=0
    return ntr

@numba.njit
def run_placebo(o,h,l,c,atr,allow,dayend,pick,out_gross,out_risk):
    n=len(o); ntr=0; pos=0; entry=0.0; stop=0.0; tgt=0.0; risk=1.0; fillbar=-1
    for k in range(n):
        if pos!=0:
            done=False; px=np.nan
            if dayend[k]: px=c[k]; done=True
            elif (k-fillbar)>=MAX_HOLD: px=c[k]; done=True
            else:
                if pos==1:
                    if o[k]<=stop: px=o[k]; done=True
                    elif l[k]<=stop: px=stop; done=True
                    elif k>fillbar and h[k]>=tgt: px=tgt; done=True
                else:
                    if o[k]>=stop: px=o[k]; done=True
                    elif h[k]>=stop: px=stop; done=True
                    elif k>fillbar and l[k]<=tgt: px=tgt; done=True
            if done: out_gross[ntr]=(px-entry)*pos; out_risk[ntr]=risk; ntr+=1; pos=0
        elif pick[k] and allow[k] and k+1<n and not np.isnan(atr[k]) and atr[k]>0:
            dr=1 if (k%2==0) else -1; en=o[k+1]; rk=atr[k]
            if MIN_RISK<=rk<=MAX_RISK: entry=en; risk=rk; stop=en-dr*rk; tgt=en+dr*2.0*rk; pos=dr; fillbar=k+1
    return ntr

def htf_cisd_events(d):
    o,h,l,c=d["o"],d["h"],d["l"],d["c"]; n=d["n"]
    evL=np.zeros(n,bool); evS=np.zeros(n,bool)
    dlen=0; dlastH=np.nan; ulen=0; ulastL=np.nan
    for k in range(n):
        if dlen>0 and not np.isnan(dlastH) and c[k]>dlastH: evL[k]=True
        if ulen>0 and not np.isnan(ulastL) and c[k]<ulastL: evS[k]=True
        if c[k]<o[k]: dlen+=1; dlastH=h[k]
        else: dlen=0
        if c[k]>o[k]: ulen+=1; ulastL=l[k]
        else: ulen=0
    return evL,evS

def htf_swings(h,l):
    n=len(h); swH=np.full(n,False); swL=np.full(n,False)
    for b in range(2,n-2):
        if all(h[b]>=h[j] for j in range(b-2,b+3) if j!=b) and (any(h[b]>h[j] for j in range(b-2,b+3) if j!=b)): swH[b]=True
        if all(l[b]<=l[j] for j in range(b-2,b+3) if j!=b) and (any(l[b]<l[j] for j in range(b-2,b+3) if j!=b)): swL[b]=True
    return swH,swL

def run_all_ext(d):
    n=d["n"]; allow=d["allowR"]; de=d["deR"]
    og=np.full(n,np.nan); rk=np.full(n,np.nan); eb=np.full(n,-1); dr=np.full(n,0); rs=np.full(n,0)
    en=np.full(n,-1); sg=np.full(n,-1); st=np.full(n,np.nan); mfe=np.full(n,np.nan)
    mae=np.full(n,np.nan); r1=np.full(n,0); r2=np.full(n,0)
    ntr=run_cfg(d["o"],d["h"],d["l"],d["c"],d["atr"],d["pdh"],d["pdl"],d["shi"],d["ship"],d["slop"],
        allow,de,og,rk,eb,dr,rs,en,sg,st,mfe,mae,r1,r2)
    return dict(ntr=ntr,gross=og[:ntr],risk=rk[:ntr],eb=eb[:ntr].astype(int),dr=dr[:ntr].astype(int),
        rs=rs[:ntr].astype(int),enter=en[:ntr].astype(int),sig=sg[:ntr].astype(int),stop=st[:ntr],
        mfe=mfe[:ntr],mae=mae[:ntr],r1=r1[:ntr].astype(int),r2=r2[:ntr].astype(int))

def summ(R):
    n=len(R)
    if n==0: return dict(n=0,win=0,avgR=0,pf=0,t=0,totR=0)
    R=np.asarray(R,float); w=float((R>0).mean()); avg=float(R.mean())
    gp=R[R>0].sum(); gl=-R[R<0].sum(); pf=float(gp/gl) if gl>0 else 99.0
    sd=R.std(ddof=1) if n>1 else 0.0; t=float(avg/(sd/math.sqrt(n))) if sd>0 else 0.0
    return dict(n=n,win=round(w,3),avgR=round(avg,3),pf=round(pf,2),t=round(t,2),totR=round(float(R.sum()),1))

def tod_bucket(m):
    if m<240: return "ON(18-04)"
    if m<570: return "PRE(04-09:30)"
    if m<630: return "OPEN(09:30-10:30)"
    if m<720: return "MID(10:30-12)"
    if m<840: return "LUNCH(12-14)"
    if m<900: return "PM(14-15)"
    if m<960: return "CLOSE(15-16)"
    return "POST(16-18)"

def main():
    res={"meta":{"engine":"BE def-A pool, honest (no fill-bar profit, gap-stop@OPEN, stop-first, 1pt, RTH, maxhold40)","cost":COST},"TF":{},"align":{},"tod":{},"regime":{},"confluence":{},"best":{}, "placebo":{}}
    DATA={}
    for tag,p in (("IS",IS),("OOS",OOS),("HOLD",HOLD)):
        DATA[tag]={}
        for tf in TFS:
            DATA[tag][tf]=load_tf(p,tf)
            print(f"load {tag} {tf}m n={DATA[tag][tf]['n']} {time.time()-T0:.0f}s",flush=True)
    run_all_ext(DATA["IS"][60])
    print(f"compiled {time.time()-T0:.0f}s",flush=True)
    LOGS={}  # LOGS[tag][tf] = dataframe
    for tag in ("IS","OOS","HOLD"):
        LOGS[tag]={}
        for tf in TFS:
            d=DATA[tag][tf]; L=run_all_ext(d)
            R=(L["gross"]-COST)/L["risk"]
            sig=L["sig"]; sbt=float((((L["eb"]==0)&(L["rs"]==2))).mean()) if L["ntr"]>0 else 0.0
            hist,edges=np.histogram(R,bins=[-99,-1.5,-1.0,-0.5,0,0.5,1.0,1.5,2.5,99]) if L["ntr"]>0 else (np.zeros(9,int),None)
            s=summ(R)
            s.update(dict(tr_per_day=round(L["ntr"]/max(1,d["days"]),3),
                med_hold=float(np.median(L["eb"])) if L["ntr"]>0 else 0,
                reach1R=round(float(L["r1"].mean()),3) if L["ntr"]>0 else 0,
                reach2R=round(float(L["r2"].mean()),3) if L["ntr"]>0 else 0,
                sbt=round(sbt,4),
                hist=hist.tolist(),
                nL=int((L["dr"]==1).sum()),nS=int((L["dr"]==-1).sum()),
                longR=round(float(R[L["dr"]==1].mean()),3) if (L["dr"]==1).any() else 0,
                shortR=round(float(R[L["dr"]==-1].mean()),3) if (L["dr"]==-1).any() else 0))
            res["TF"].setdefault(tag,{})[str(tf)]=s
            # build trade frame
            if L["ntr"]>0:
                sigts=d["tss"][np.clip(sig,0,d["n"]-1)]
                hh=d["hhmm"][np.clip(sig,0,d["n"]-1)]
                df=pd.DataFrame({"sig":sig,"enter":L["enter"],"dir":L["dr"],"R":R,"hold":L["eb"],
                    "stop":L["stop"],"mfe":L["mfe"],"r1":L["r1"],"r2":L["r2"],
                    "sigt":sigts,"hhmm":hh,"day":d["day"][np.clip(sig,0,d["n"]-1)],
                    "atr":d["atr"][np.clip(sig,0,d["n"]-1)],"atrpct":d["atr_pct"][np.clip(sig,0,d["n"]-1)]})
                df["tod"]=df["hhmm"].map(tod_bucket)
                df["er"]=df["day"].map(lambda dv: d["er"][dv] if 0<=dv<len(d["er"]) else np.nan)
                df["prevret"]=df["day"].map(lambda dv: d["dret"][dv-1] if dv-1>=0 else np.nan)
                df["daybias"]=np.sign(df["prevret"])
            else:
                df=pd.DataFrame()
            LOGS[tag][tf]=df
            print(f"{tag} {tf}m n={L['ntr']} avgR={s['avgR']} {time.time()-T0:.0f}s",flush=True)
    # ---- ALIGNMENT layers (causal at signal time) ----
    # HTF choices: for entry tf e, HTF = next higher in [15,60,240] (1->15, 3->15, 5->60, 15->60, 30->240, 60->240, 240->240 self skip)
    HTFMAP={1:15,3:15,5:60,15:60,30:240,60:240,240:None}
    N_HTF=5
    align_rows={}
    for tag in ("IS","OOS","HOLD"):
        for tf in TFS:
            df=LOGS[tag][tf]
            if len(df)==0: continue
            d=DATA[tag][tf]; htf=HTFMAP[tf]
            base=float(df["R"].mean())
            row={"n":len(df),"base":round(base,3)}
            if htf is None:
                row.update({k:None for k in ("htf_cisd","htf_level","daybias","htf_ema","htf_vwap")})
                align_rows.setdefault(str(tf),{}).__setitem__(tag,row); continue
            hd=DATA[tag][htf]
            evL,evS=htf_cisd_events(hd)
            evLt=np.where(evL)[0]; evSt=np.where(evS)[0]
            hswH,hswL=htf_swings(hd["h"],hd["l"])
            swHlv=np.where(hswH)[0]; swLlv=np.where(hswL)[0]
            htss=hd["tss"]
            # CAUSAL: HTF bar labelled T covers [T,T+htf) and is only complete
            # at T+htf. Using the bar with the same label as the signal bar
            # would peek up to htf minutes into the future. Require completion.
            htf_ns=np.int64(htf*60*1_000_000_000)
            jidx=np.searchsorted(htss,df["sigt"].to_numpy()-htf_ns,side="right")-1
            jidx=np.clip(jidx,0,hd["n"]-1)
            # (a) HTF CISD same dir within last N HTF bars
            a=np.zeros(len(df),bool)
            for i,(j,dr) in enumerate(zip(jidx,df["dir"].to_numpy())):
                evs=evLt if dr==1 else evSt
                lo=j-N_HTF
                k=np.searchsorted(evs,lo,side="left")
                a[i]=bool(k<len(evs) and evs[k]<=j)
            # (b) swept level also HTF level: extreme = stop+/-1; near HTF swing (<=10 bars old? use any within last 20 HTF bars) or HTF pdh/pdl/session
            ext=np.where(df["dir"].to_numpy()==1,(df["stop"]+STOP_BUF).to_numpy(),(df["stop"]-STOP_BUF).to_numpy())
            atrv=np.nan_to_num(df["atr"].to_numpy(),nan=50.0); tol=np.maximum(0.25*atrv,2.0)
            b=np.zeros(len(df),bool)
            for i,(j,e,dr) in enumerate(zip(jidx,ext,df["dir"].to_numpy())):
                cands=[]
                # CAUSAL: fractal swing at bar b needs bars b+1,b+2 to confirm,
                # so only swings with b+2<=j (b<=j-2) are known at time j.
                m=swHlv[(swHlv<=j-2)&(swHlv>=j-20)]; cands+=hd["h"][m].tolist()
                m2=swLlv[(swLlv<=j-2)&(swLlv>=j-20)]; cands+=hd["l"][m2].tolist()
                for v in (hd["pdh"][j],hd["pdl"][j],hd["shi"][j]):
                    if not np.isnan(v): cands.append(v)
                b[i]=bool(any(abs(e-vv)<=tol[i] for vv in cands)) if cands else False
            # (c) daily bias align: long & prevret>0 / short & prevret<0
            pr=df["prevret"].to_numpy(); dr=df["dir"].to_numpy()
            c_al=((dr==1)&(pr>0))|((dr==-1)&(pr<0))
            # (d) HTF EMA / VWAP
            hj=np.clip(jidx,0,hd["n"]-1)
            epos=hd["c"][hj]-hd["ema"][hj]; vpos=hd["c"][hj]-hd["vwap"][hj]
            d_ema=((dr==1)&(epos>0))|((dr==-1)&(epos<0))
            d_vw=((dr==1)&(vpos>0))|((dr==-1)&(vpos<0))
            df["a_htf"]=a; df["a_lvl"]=b; df["a_bias"]=c_al; df["a_ema"]=d_ema; df["a_vw"]=d_vw
            def sub(m):
                rr=df.loc[m,"R"]
                return dict(n=int(m.sum()),avgR=round(float(rr.mean()),3) if m.sum()>0 else None,
                    t=round(float(rr.mean()/(rr.std(ddof=1)/math.sqrt(m.sum()))),2) if m.sum()>1 and rr.std(ddof=1)>0 else 0,
                    dR=round(float(rr.mean()-base),3) if m.sum()>0 else None)
            row["htf_cisd"]=sub(a); row["htf_level"]=sub(b); row["daybias"]=sub(c_al)
            row["htf_ema"]=sub(d_ema); row["htf_vwap"]=sub(d_vw)
            align_rows.setdefault(str(tf),{})[tag]=row
    res["align"]=align_rows
    # ---- TOD distribution + best-TOD per TF ----
    for tf in TFS:
        r={}
        for tag in ("IS","OOS","HOLD"):
            df=LOGS[tag][tf]
            if len(df)==0: r[tag]={}; continue
            g=df.groupby("tod")["R"].agg(["mean","count"])
            r[tag]={k:dict(avgR=round(float(v["mean"]),3),n=int(v["count"])) for k,v in g.iterrows()}
        res["tod"][str(tf)]=r
    # ---- Regime splits ----
    for tf in TFS:
        r={}
        for tag in ("IS","OOS","HOLD"):
            df=LOGS[tag][tf]
            if len(df)==0: r[tag]={}; continue
            hiv=df["atrpct"]>0.66; lov=df["atrpct"]<0.33
            tre=df["er"]>0.30; rng=(df["er"]<0.15)&df["er"].notna()
            def s2(m):
                rr=df.loc[m,"R"]; n=int(m.sum())
                if n==0: return dict(n=0,avgR=None,t=0)
                sd=rr.std(ddof=1); t=float(rr.mean()/(sd/math.sqrt(n))) if n>1 and sd>0 else 0.0
                return dict(n=n,avgR=round(float(rr.mean()),3),t=round(t,2))
            r[tag]=dict(hivol=s2(hiv),lovol=s2(lov),trend=s2(tre),range=s2(rng))
        res["regime"][str(tf)]=r
    # ---- Cross-TF confluence: 1m confirmed by 5m ----
    for tag in ("IS","OOS","HOLD"):
        d1=LOGS[tag][1]; d5=LOGS[tag][5]
        if len(d1)==0 or len(d5)==0: res["confluence"][tag]=dict(note="empty"); continue
        for dr in (1,-1):
            s5=np.sort(d5.loc[d5["dir"]==dr,"sigt"].to_numpy())
            m1=(d1["dir"]==dr).to_numpy(); st1=d1["sigt"].to_numpy()
            conf=np.zeros(len(d1),bool)
            if len(s5)>0:
                # CAUSAL: a 5m signal bar labelled T completes at T+5m, so it
                # can only confirm a 1m signal at t if T+5m <= t.
                five_ns=np.int64(5*60*1_000_000_000)
                for i in range(len(d1)):
                    if not m1[i]: continue
                    t=st1[i]; lo=t-np.int64(30*60*1e9)
                    k=np.searchsorted(s5,lo,side="left")
                    conf[i]=bool(k<len(s5) and s5[k]+five_ns<=t)
            rr=d1.loc[conf,"R"]; base=float(d1["R"].mean())
            n=int(conf.sum())
            sd=rr.std(ddof=1) if n>1 else 0.0; t=float(rr.mean()/(sd/math.sqrt(n))) if n>1 and sd>0 else 0.0
            res["confluence"].setdefault(tag,{})[str(dr)]=dict(n=n,avgR=round(float(rr.mean()),3) if n>0 else None,
                t=round(t,2),dR=round(float(rr.mean()-base),3) if n>0 else None)
        rr=d1["R"]; res["confluence"][tag]["standalone_base"]=round(float(rr.mean()),3)
        res["confluence"][tag]["n1m"]=len(d1); res["confluence"][tag]["n5m"]=len(d5)
    # ---- Best (TF,align) cell: pooled IS+OOS+HOLD avgR, n>=30 each? pick max pooled where all 3 positive-ish; else max pooled ----
    cands=[]
    for tf in TFS:
        for layer in ("base","htf_cisd","htf_level","daybias","htf_ema","htf_vwap"):
            Rs=[]
            ns=0; ok=True
            per=[]
            for tag in ("IS","OOS","HOLD"):
                df=LOGS[tag][tf]
                if len(df)==0: ok=False; break
                col={"base":None,"htf_cisd":"a_htf","htf_level":"a_lvl","daybias":"a_bias","htf_ema":"a_ema","htf_vwap":"a_vw"}[layer]
                if col is not None and col not in df.columns: ok=False; break
                rr=df["R"] if col is None else df.loc[df[col],"R"]
                if len(rr)<30: ok=False
                Rs.append(rr.to_numpy()); per.append(float(rr.mean()))
            if not ok: continue
            allr=np.concatenate(Rs); s=summ(allr)
            cands.append(dict(tf=tf,layer=layer,n=s["n"],avgR=s["avgR"],t=s["t"],pf=s["pf"],per=[round(p,3) for p in per],
                allpos=all(p>0 for p in per)))
    cands.sort(key=lambda z: z["avgR"],reverse=True)
    res["best"]["candidates"]=cands[:12]
    best=allpos=[c for c in cands if c["allpos"]]
    pick=(sorted(allpos,key=lambda z:z["avgR"],reverse=True)[0] if allpos else (cands[0] if cands else None))
    res["best"]["pick"]=pick
    verdict="FAILED"
    if pick and pick["avgR"]>0 and pick["t"]>=2.0 and pick["allpos"]: verdict="PASS"
    res["best"]["verdict"]=verdict
    # ---- placebo for best cell (same-frequency random, ATR stop, 2R) ----
    if pick:
        tf=pick["tf"]
        for tag in ("IS","OOS","HOLD"):
            d=DATA[tag][tf]; n=d["n"]; allow=d["allowR"]
            base_n=len(LOGS[tag][tf]); freq=base_n/max(1,int(allow.sum()))
            rng=np.random.default_rng(7)
            pk=(rng.random(n)<min(0.5,freq))&allow
            og=np.full(n,np.nan); rk=np.full(n,np.nan)
            n2=run_placebo(d["o"],d["h"],d["l"],d["c"],d["atr"],allow,d["deR"],pk,og,rk)
            R=(og[:n2]-COST)/rk[:n2]
            res["placebo"][tag]=summ(R)
    res["meta"]["seconds"]=round(time.time()-T0,1)
    with open("/tmp/opencode/agent_BI_result.json","w") as f: json.dump(res,f,indent=1)
    print(json.dumps({t:{k:res["TF"][t][k] for k in res["TF"][t]} for t in res["TF"]},indent=1))
    print("PICK:",pick,"VERDICT:",verdict,flush=True)
    print(f"total {time.time()-T0:.0f}s",flush=True)

if __name__=="__main__": main()
