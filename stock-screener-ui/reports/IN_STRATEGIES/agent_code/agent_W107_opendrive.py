"""W1-07: opening DRIVE / first-hour continuation at 15m."""
import sys, json, itertools
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np, pandas as pd
import honest_engine as E

IS5 = E.load('IS'); OOS5 = E.load('OOS')
IS15 = E.resample(IS5, '15m'); OOS15 = E.resample(OOS5, '15m')

def add_atr(df, n=14):
    h=df['high'].values; l=df['low'].values; c=df['close'].values
    tr=np.zeros(len(df)); tr[0]=h[0]-l[0]
    for i in range(1,len(df)):
        tr[i]=max(h[i]-l[i], abs(h[i]-c[i-1]), abs(l[i]-c[i-1]))
    atr=pd.Series(tr,index=df.index).ewm(alpha=1/n,min_periods=n,adjust=False).mean()
    return atr

def gen_drive(df, atr, window=1, k=0.8, disp=False, sides='both'):
    sigs=[]
    days=df.groupby(df.index.normalize())
    for day, g in days:
        idx=list(g.index)
        if len(idx)<2: continue
        # candidate drive bars: first `window` bars
        for b in range(min(window,len(idx))):
            tsb=idx[b]; loc=df.index.get_loc(tsb)
            if loc<15: continue  # need ATR warmup
            o=df['open'].iloc[loc]; hh=df['high'].iloc[loc]; ll=df['low'].iloc[loc]; cc=df['close'].iloc[loc]
            a=atr.iloc[loc-1]
            if not np.isfinite(a) or a<=0: continue
            body=abs(cc-o)
            if body < k*a: continue
            rng=hh-ll
            if rng<=0: continue
            # directional close: close in outer third toward direction
            pos=(cc-ll)/rng
            side=1 if cc>o else -1
            if side>0 and pos<0.6: continue
            if side<0 and pos>0.4: continue
            if disp:
                ph=df['high'].iloc[loc-3:loc].max(); pl=df['low'].iloc[loc-3:loc].min()
                if side>0 and not (cc>ph): continue
                if side<0 and not (cc<pl): continue
            if sides=='long' and side<0: continue
            sigs.append((tsb,side,{'atr':float(a),'drive_loc':loc,'day':str(day.date())}))
            break  # one drive trade per day max
    return sigs

def gen_continuation(df, atr, window=1, k=0.8, disp=False, sides='both'):
    """enter on first 15m bar AFTER drive making new high/low vs drive bar."""
    sigs=[]
    days=df.groupby(df.index.normalize())
    for day, g in days:
        idx=list(g.index)
        if len(idx)<3: continue
        drive=None
        for b in range(min(window,len(idx))):
            tsb=idx[b]; loc=df.index.get_loc(tsb)
            if loc<15: continue
            o=df['open'].iloc[loc]; hh=df['high'].iloc[loc]; ll=df['low'].iloc[loc]; cc=df['close'].iloc[loc]
            a=atr.iloc[loc-1]
            if not np.isfinite(a) or a<=0: continue
            body=abs(cc-o)
            if body < k*a: continue
            rng=hh-ll
            if rng<=0: continue
            pos=(cc-ll)/rng
            side=1 if cc>o else -1
            if side>0 and pos<0.6: continue
            if side<0 and pos>0.4: continue
            if disp:
                ph=df['high'].iloc[loc-3:loc].max(); pl=df['low'].iloc[loc-3:loc].min()
                if side>0 and not (cc>ph): continue
                if side<0 and not (cc<pl): continue
            if sides=='long' and side<0: continue
            drive=(loc,side,hh,ll)
            break
        if drive is None: continue
        dloc,dside,dhi,dlo=drive
        # scan subsequent bars same day for new high/low
        for loc in range(dloc+1, len(df)):
            ts=df.index[loc]
            if ts.normalize()!=day: break
            m=ts.hour*60+ts.minute
            if m>=15*60: break
            a=atr.iloc[loc-1]
            if not np.isfinite(a) or a<=0: continue
            trig=False
            if dside>0 and df['high'].iloc[loc]>dhi: trig=True
            if dside<0 and df['low'].iloc[loc]<dlo: trig=True
            if sides=='both' and drive[1]>0:
                pass
            if trig:
                sigs.append((ts,dside,{'atr':float(a),'drive_loc':dloc,'day':str(day.date())}))
                break
    return sigs

ATR_IS=add_atr(IS15); ATR_OOS=add_atr(OOS15)

results=[]
cfg_id=0
# Stage 1: main grid 48 configs
for window,k,disp,sides,tcap in itertools.product([1,2],[0.5,0.8,1.2],[False,True],['long','both'],[8,'hold']):
    w=1.5; tpm=2.0
    sigs=gen_drive(IS15,ATR_IS,window,k,disp,sides)
    if not sigs:
        results.append(dict(id=cfg_id,kind='drive',window=window,k=k,disp=disp,sides=sides,w=w,tpm=tpm,tcap=tcap,n=0,avgR=None))
        cfg_id+=1; continue
    # per-signal sl varies (ATR-based) -> simulate per-trade? engine takes fixed sl.
    # Use median ATR sl for engine fixed params, then recompute R per-trade with own sl.
    med_atr=np.median([s[2]['atr'] for s in sigs])
    sl_pts=w*med_atr; tp_pts=tpm*sl_pts
    tcap_b=None if tcap=='hold' else tcap
    tpm_e=None if tcap=='hold' else tp_pts
    sig2=[(t,s) for t,s,_ in sigs]
    tdf,st=E.simulate(IS15,sig2,sl_pts,tpm_e,time_exit_bars=tcap_b)
    if len(tdf)==0:
        results.append(dict(id=cfg_id,kind='drive',window=window,k=k,disp=disp,sides=sides,w=w,tpm=tpm,tcap=tcap,n=0,avgR=None))
    else:
        # per-trade R with own sl: R=(net)/own_sl ; own_sl=w*atr_at_signal
        amap={t:m['atr'] for t,s,m in sigs}
        Rs=[]
        for _,r in tdf.iterrows():
            a=amap.get(r['t_in'],med_atr); Rs.append(r['net_pts']/(w*a))
        Rs=np.array(Rs); n=len(Rs)
        tstat=float(Rs.mean()/(Rs.std(ddof=1)/np.sqrt(n))) if n>1 and Rs.std(ddof=1)>0 else 0.0
        net=tdf['net_pts'].values; wins=(net>0).sum(); gp=net[net>0].sum(); gl=-net[net<0].sum()
        pf=float(gp/gl) if gl>0 else 0.0
        gap=int((tdf['how']=='stop_gap').sum())
        results.append(dict(id=cfg_id,kind='drive',window=window,k=k,disp=disp,sides=sides,w=w,tpm=tpm,tcap=tcap,
            n=n,avgR=round(float(Rs.mean()),3),t=round(tstat,2),win=float(round(100*wins/n,1)),PF=round(pf,2),
            net=round(float(net.sum()),1),gap=round(100*gap/n,1),mix=tdf['how'].value_counts().to_dict(),med_sl=round(sl_pts,1)))
    cfg_id+=1

ranked=[r for r in results if r.get('avgR') is not None and r['n']>=20]
ranked.sort(key=lambda r:r['avgR'],reverse=True)
print("STAGE1 top5:")
for r in ranked[:5]: print(r)

# Stage 2: refine top-3 drive defs over w/tp/tcap
top_defs=[(r['window'],r['k'],r['disp'],r['sides']) for r in ranked[:3]] or [(1,0.8,False,'both')]
stage2=[]
for (window,k,disp,sides) in top_defs:
    for w,tpm,tcap in itertools.product([1.0,1.5,2.0],[1.5,2.0],[4,8,12,'hold']):
        sigs=gen_drive(IS15,ATR_IS,window,k,disp,sides)
        if not sigs: continue
        med_atr=np.median([s[2]['atr'] for s in sigs])
        sl_pts=w*med_atr; tp_pts=tpm*sl_pts
        tcap_b=None if tcap=='hold' else tcap
        tpm_e=None if tcap=='hold' else tp_pts
        sig2=[(t,s) for t,s,_ in sigs]
        tdf,st=E.simulate(IS15,sig2,sl_pts,tpm_e,time_exit_bars=tcap_b)
        if len(tdf)==0: continue
        amap={t:m['atr'] for t,s,m in sigs}
        Rs=np.array([r['net_pts']/(w*amap.get(r['t_in'],med_atr)) for _,r in tdf.iterrows()])
        n=len(Rs); tstat=float(Rs.mean()/(Rs.std(ddof=1)/np.sqrt(n))) if n>1 and Rs.std(ddof=1)>0 else 0.0
        net=tdf['net_pts'].values; wins=(net>0).sum(); gp=net[net>0].sum(); gl=-net[net<0].sum()
        pf=float(gp/gl) if gl>0 else 0.0
        gap=int((tdf['how']=='stop_gap').sum())
        stage2.append(dict(id=cfg_id,kind='drive',window=window,k=k,disp=disp,sides=sides,w=w,tpm=tpm,tcap=tcap,
            n=n,avgR=round(float(Rs.mean()),3),t=round(tstat,2),win=float(round(100*wins/n,1)),PF=round(pf,2),
            net=round(float(net.sum()),1),gap=round(100*gap/n,1),mix=tdf['how'].value_counts().to_dict(),med_sl=round(sl_pts,1)))
        cfg_id+=1
stage2.sort(key=lambda r:r['avgR'],reverse=True)
print("STAGE2 top5:")
for r in stage2[:5]: print(r)

# Stage 3: continuation add-on (12 configs on best def, w/tcap variants)
bw,bk,bd,bs=top_defs[0]
cont=[]
for w,tcap in itertools.product([1.0,1.5,2.0],[8,'hold']):
    tpm=2.0
    sigs=gen_continuation(IS15,ATR_IS,bw,bk,bd,bs)
    if not sigs: continue
    med_atr=np.median([s[2]['atr'] for s in sigs])
    sl_pts=w*med_atr; tp_pts=tpm*sl_pts
    tcap_b=None if tcap=='hold' else tcap
    tpm_e=None if tcap=='hold' else tp_pts
    sig2=[(t,s) for t,s,_ in sigs]
    tdf,st=E.simulate(IS15,sig2,sl_pts,tpm_e,time_exit_bars=tcap_b)
    if len(tdf)==0: continue
    amap={t:m['atr'] for t,s,m in sigs}
    Rs=np.array([r['net_pts']/(w*amap.get(r['t_in'],med_atr)) for _,r in tdf.iterrows()])
    n=len(Rs); tstat=float(Rs.mean()/(Rs.std(ddof=1)/np.sqrt(n))) if n>1 and Rs.std(ddof=1)>0 else 0.0
    net=tdf['net_pts'].values; wins=(net>0).sum(); gp=net[net>0].sum(); gl=-net[net<0].sum()
    pf=float(gp/gl) if gl>0 else 0.0
    gap=int((tdf['how']=='stop_gap').sum())
    cont.append(dict(id=cfg_id,kind='cont',window=bw,k=bk,disp=bd,sides=bs,w=w,tpm=tpm,tcap=tcap,
        n=n,avgR=round(float(Rs.mean()),3),t=round(tstat,2),win=float(round(100*wins/n,1)),PF=round(pf,2),
        net=round(float(net.sum()),1),gap=round(100*gap/n,1),mix=tdf['how'].value_counts().to_dict(),med_sl=round(sl_pts,1)))
    cfg_id+=1
cont.sort(key=lambda r:r['avgR'],reverse=True)
print("CONT top:")
for r in cont[:5]: print(r)

allc=results+stage2+cont
valid=[r for r in allc if r.get('avgR') is not None and r['n']>=20]
valid.sort(key=lambda r:r['avgR'],reverse=True)
best=valid[0] if valid else None
print("BEST:",best)
variants_tried=cfg_id

def eval_oos(cfg):
    gen=gen_continuation if cfg['kind']=='cont' else gen_drive
    sigs=gen(OOS15,ATR_OOS,cfg['window'],cfg['k'],cfg['disp'],cfg['sides'])
    if not sigs: return None,None,None
    med_atr=np.median([s[2]['atr'] for s in sigs])
    w=cfg['w']; tpm=cfg['tpm']; tcap=cfg['tcap']
    sl_pts=w*med_atr; tp_pts=tpm*sl_pts
    tcap_b=None if tcap=='hold' else tcap
    tpm_e=None if tcap=='hold' else tp_pts
    sig2=[(t,s) for t,s,_ in sigs]
    tdf,st=E.simulate(OOS15,sig2,sl_pts,tpm_e,time_exit_bars=tcap_b)
    if len(tdf)==0: return None,None,None
    amap={t:m['atr'] for t,s,m in sigs}
    Rs=np.array([r['net_pts']/(w*amap.get(r['t_in'],med_atr)) for _,r in tdf.iterrows()])
    n=len(Rs); tstat=float(Rs.mean()/(Rs.std(ddof=1)/np.sqrt(n))) if n>1 and Rs.std(ddof=1)>0 else 0.0
    net=tdf['net_pts'].values; wins=(net>0).sum(); gp=net[net>0].sum(); gl=-net[net<0].sum()
    pf=float(gp/gl) if gl>0 else 0.0
    gap=int((tdf['how']=='stop_gap').sum())
    return dict(n=n,avgR=round(float(Rs.mean()),3),t=round(tstat,2),win=float(round(100*wins/n,1)),PF=round(pf,2),
        net=round(float(net.sum()),1),gap=round(100*gap/n,1),mix=tdf['how'].value_counts().to_dict(),med_sl=round(sl_pts,1)),tdf,sigs

oos_res,oos_tdf,oos_sigs=eval_oos(best) if best else (None,None,None)
print("OOS:",oos_res)

# placebo matched-frequency on both
def run_placebo(df,n,sl):
    pl=E.placebo(df,n,side_mix=0.5,sl_pts=sl,tp_pts=2*sl,seed=7,reps=20)
    return dict(mean=round(float(np.mean(pl)),3),sd=round(float(np.std(pl)),3),vals=[round(float(x),3) for x in pl])
plac_IS=run_placebo(IS15,best['n'],best['med_sl']) if best else None
plac_OOS=run_placebo(OOS15,oos_res['n'],oos_res['med_sl']) if oos_res else None
print("PLAC_IS:",plac_IS); print("PLAC_OOS:",plac_OOS)

# cost sweep on best: scale override
def sweep(df,sigs,w,med_sl,mults):
    out={}
    for m in mults:
        # estimate base cost ~ mean actual; use override = m*8.9
        ov=m*8.9
        gen_s=[(t,s) for t,s,_ in sigs]
        sl=w*med_sl/w  # =med_sl; keep simple
        tdf,_=E.simulate(df,gen_s,med_sl,None if best['tcap']=='hold' else 2*med_sl,
            time_exit_bars=None if best['tcap']=='hold' else best['tcap'],cost_override_pts=ov)
        amap={t:md['atr'] for t,s,md in sigs}
        Rs=np.array([r['net_pts']/(w*amap.get(r['t_in'],med_atr)) for _,r in tdf.iterrows()]) if len(tdf) else np.array([0])
        out[str(m)]=round(float(Rs.mean()),3)
    return out

# rebuild IS sigs for best
genb=gen_continuation if best['kind']=='cont' else gen_drive
is_sigs=genb(IS15,ATR_IS,best['window'],best['k'],best['disp'],best['sides'])
med_atr_is=np.median([s[2]['atr'] for s in is_sigs])
csweep=sweep(IS15,is_sigs,best['w'],best['med_sl'],[0,0.5,1.0,1.5])
print("COSTSWEEP:",csweep)

is_detail={k:best[k] for k in ['n','avgR','t','win','PF','net','gap','mix','med_sl']}
oos_detail=oos_res if oos_res else {}
if best['avgR']>0 and oos_res and oos_res['avgR']>0: verdict='works'
elif best['avgR']>0 and oos_res and oos_res['avgR']>-0.05 and oos_res['avgR']<=0: verdict='works_thin'
else: verdict='failed'

res=dict(concept="W1-07 opening-drive 15m first-bar continuation",verdict=verdict,
 best_config={k:best[k] for k in ['kind','window','k','disp','sides','w','tpm','tcap']},
 IS=is_detail,OOS=oos_detail,attribution=dict(kind=best['kind']),
 placebo_IS=plac_IS,placebo_OOS=plac_OOS,cost_sweep=csweep,variants_tried=variants_tried,
 wins_where="tbd by exit mix",loses_where="tbd",
 notes=f"stage1={len(results)} stage2={len(stage2)} cont={len(cont)}; cost~8.9pt vs med_sl {best['med_sl']}pt")
json.dump(res,open('/tmp/opencode_in/agent_W107_result.json','w'),indent=1)
print("VERDICT:",verdict)
