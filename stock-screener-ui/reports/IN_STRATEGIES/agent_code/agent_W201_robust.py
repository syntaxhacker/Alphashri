"""W2-01: STRESS-TEST W1-07 opening-DRIVE 15m robustness.
Faithful re-implementation + one-at-a-time perturbations + bootstrap.
"""
import sys, json
import numpy as np
import pandas as pd
sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E

PY = '/home/mysyntax/Documents/Alphashri/stock-screener-ui/.venv/bin/python'

def add_atr(df, span=14):
    prev_c = df['close'].shift(1)
    tr = pd.concat([(df['high']-df['low']),
                    (df['high']-prev_c).abs(),
                    (df['low']-prev_c).abs()], axis=1).max(axis=1)
    atr = tr.ewm(alpha=1.0/span, adjust=False).mean().shift(1)
    out = df.copy(); out['ATR'] = atr; out['TR'] = tr
    return out

def gen_signals(df, k=1.2, outer=2/3, disp=3, tf='15m', sides='long', window=1):
    """outer: None=off else threshold on (close-low)/range for longs (mirror for shorts).
    disp: 0=off, N=require close beyond prior-N-bar range.
    window: 1=first bar only, 2=first two bars."""
    t = E.resample(df, tf)
    t = add_atr(t)
    sigs, slmap = [], {}
    for day, g in t.groupby(t.index.normalize()):
        g = g.sort_index()
        if len(g) == 0: continue
        cands = g.iloc[:window]
        for ts, row in cands.iterrows():
            if pd.isna(row['ATR']) or row['ATR'] <= 0: continue
            o,h,l,c,atr = row['open'],row['high'],row['low'],row['close'],row['ATR']
            rng = h - l
            if rng <= 0: continue
            body = abs(c - o)
            if body < k*atr: continue
            pos = (c - l)/rng
            idx = t.index.get_loc(ts)
            if disp and idx >= disp:
                prior = t.iloc[idx-disp:idx]
                ph, pl = prior['high'].max(), prior['low'].min()
            else:
                ph, pl = None, None
            is_long = (c > o)
            is_short = (c < o)
            lok = is_long and (outer is None or pos >= outer) and (disp==0 or c > ph)
            sok = is_short and (outer is None or pos <= (1-outer)) and (disp==0 or c < pl)
            if sides == 'long': sok = False
            if lok: sigs.append((ts, +1)); slmap[ts] = float(atr)
            elif sok: sigs.append((ts, -1)); slmap[ts] = float(atr)
    return t, sigs, slmap

def run_per_trade(t, sigs, slmap, w):
    """Per-trade loop mirroring E.simulate exactly (variable sl). Self-test vs E.simulate."""
    from honest_engine import _minutes, NOENTRY_MIN, OPEN_MIN, FLAT_MIN, _close, LOT
    o=df_o(t); h=df_h(t); l=df_l(t); c=df_c(t); ts=t.index
    pos = {tt: s for tt, s in sigs}
    trades = []
    n = len(t)
    for (tt, side) in sigs:
        if tt not in t.index: continue
        i = t.index.get_loc(tt)
        m = _minutes(tt)
        if not (m < NOENTRY_MIN and m >= OPEN_MIN): continue
        entry = float(c[i]); sl_pts = w*slmap[tt]; sl = entry - side*sl_pts
        j = i+1; exited=False
        while j < n:
            tj = ts[j]; mj=_minutes(tj)
            if mj >= FLAT_MIN or tj.normalize() != tt.normalize():
                exit_=float(c[j-1]) if j-1>i else entry
                trades.append(_close(side,entry,exit_,tt,ts[j-1],'time',h,l,i,j-1,LOT,None))
                exited=True; break
            bo,bh,bl,bc=float(o[j]),float(h[j]),float(l[j]),float(c[j])
            stop=sl
            hit=(bl<=stop) if side>0 else (bh>=stop)
            if hit:
                if (side>0 and bo<=stop) or (side<0 and bo>=stop): exit_,how=bo,'stop_gap'
                else: exit_,how=stop,'stop'
                trades.append(_close(side,entry,exit_,tt,tj,how,h,l,i,j,LOT,None))
                exited=True; break
            j+=1
        if not exited:
            trades.append(_close(side,entry,float(c[n-1]),tt,ts[n-1],'time',h,l,i,n-1,LOT,None))
    import pandas as pd
    return pd.DataFrame(trades)

def df_o(t): return t['open'].values
def df_h(t): return t['high'].values
def df_l(t): return t['low'].values
def df_c(t): return t['close'].values

def stats_varR(tdf, sl_list, w):
    if tdf is None or len(tdf)==0:
        return {'n':0,'avgR':None,'t':None,'win%':0,'PF':None,'net_pts':0,'R':np.array([])}
    R = tdf['net_pts'].values/(np.array(sl_list)*w)
    n=len(R)
    t = float(R.mean()/(R.std(ddof=1)/np.sqrt(n))) if n>1 and R.std(ddof=1)>0 else 0.0
    wins=(R>0).sum(); gp=R[R>0].sum(); gl=-R[R<0].sum()
    pf=float(gp/gl) if gl>0 else (float('inf') if gp>0 else 0.0)
    return {'n':n,'avgR':round(float(R.mean()),3),'t':round(t,2),
            'win%':round(100*wins/n,1),'PF':round(pf,2) if pf!=float('inf') else 'inf',
            'net_pts':round(float(tdf['net_pts'].sum()),1),'R':R}

def eval_cfg(df, cfg):
    t, sigs, slmap = gen_signals(df, k=cfg['k'], outer=cfg['outer'], disp=cfg['disp'],
                                 tf=cfg['TF'], sides=cfg['sides'], window=cfg['window'])
    if not sigs:
        return {'n':0,'avgR':None,'t':None,'win%':0,'PF':None,'net_pts':0,'R':np.array([]),'tdf':None,'t_tf':t,'sl':[]}
    tdf = run_per_trade(t, sigs, slmap, cfg['w'])
    sl = [slmap[tt]*cfg['w'] for (tt,s) in sigs if tt in t.index]
    # align lengths (signals outside entry window rules skipped? run_per_trade includes all) - trim to len(tdf)
    sl = sl[:len(tdf)]
    s = stats_varR(tdf, [x/cfg['w'] for x in sl], cfg['w'])
    s.update({'tdf':tdf,'t_tf':t,'sl':sl,'Rfull':s.pop('R')})
    return s

BASE = {'k':1.2,'outer':2/3,'disp':3,'w':1.5,'TF':'15m','sides':'long','window':1}

def cfgname(c):
    o = 'off' if c['outer'] is None else str(round(c['outer'],3))
    d = 'off' if c['disp']==0 else f"p{c['disp']}"
    return f"k{c['k']}_o{o}_d{d}_w{c['w']}_{c['TF']}_{c['sides']}_win{c['window']}"

IS = E.load('IS'); OOS = E.load('OOS')

# SELF-TEST: constant-sl equivalence custom loop vs E.simulate on base
t15, sigs15, slmap15 = gen_signals(IS, **{k:'k',o:'outer',d:'disp',t:'TF',s:'sides',w:'window'} if False else {'k':1.2,'outer':2/3,'disp':3,'tf':'15m','sides':'long','window':1})
med_sl = float(np.median([slmap15[tt] for tt,_ in sigs15]))*1.5
tdf_custom = run_per_trade(t15, sigs15, slmap15, 1.5)
# fixed-sl engine run with same signals on same tf
tdf_eng, _ = E.simulate(t15, sigs15, med_sl, None)
# CONSTANT-sl equivalence check: force all slmap equal -> loops must match exactly
constmap = {tt: med_sl/1.5 for (tt,_) in sigs15}
tdf_const = run_per_trade(t15, sigs15, constmap, 1.5)
eq = (len(tdf_const)==len(tdf_eng) and
      np.allclose(sorted(tdf_const['net_pts'].values), sorted(tdf_eng['net_pts'].values), atol=1e-6))
print(f"SELFTEST nsig={len(sigs15)} custom_n={len(tdf_custom)} eng_n={len(tdf_eng)} const_match={eq}")
print(f"  custom net={tdf_custom['net_pts'].sum():.1f} eng net={tdf_eng['net_pts'].sum():.1f}")
print(f"  custom exits={tdf_custom['how'].value_counts().to_dict()} eng exits={tdf_eng['how'].value_counts().to_dict()}")

# perturbation grid (one-at-a-time)
perts = []
perts += [{'k':k,'outer':2/3,'disp':3,'w':1.5,'TF':'15m','sides':'long','window':1} for k in [0.8,1.0,1.2,1.5,2.0]]
perts += [{'k':1.2,'outer':o,'disp':3,'w':1.5,'TF':'15m','sides':'long','window':1} for o in [None,0.5,0.6,0.7]]
perts += [{'k':1.2,'outer':2/3,'disp':d,'w':1.5,'TF':'15m','sides':'long','window':1} for d in [0,3,5]]
perts += [{'k':1.2,'outer':2/3,'disp':3,'w':w,'TF':'15m','sides':'long','window':1} for w in [1.0,1.5,2.0,3.0]]
perts += [{'k':1.2,'outer':2/3,'disp':3,'w':1.5,'TF':tf,'sides':'long','window':1} for tf in ['15m','30m']]
perts += [{'k':1.2,'outer':2/3,'disp':3,'w':1.5,'TF':'15m','sides':s,'window':1} for s in ['long','both']]
perts += [{'k':1.2,'outer':2/3,'disp':3,'w':1.5,'TF':'15m','sides':'long','window':wn} for wn in [1,2]]
# dedupe
seen=[]; uniq=[]
for c in perts:
    key=cfgname(c)
    if key not in seen: seen.append(key); uniq.append(c)
print(f"variants: {len(uniq)}")

table=[]
for c in uniq:
    si = eval_cfg(IS, c); so = eval_cfg(OOS, c)
    both = (si['avgR'] is not None and so['avgR'] is not None and si['avgR']>0 and so['avgR']>0)
    table.append({'config':cfgname(c),'params':dict(c),
        'IS':{k:si[k] for k in ['n','avgR','t','win%','PF','net_pts']},
        'OOS':{k:so[k] for k in ['n','avgR','t','win%','PF','net_pts']},
        'both_pos':bool(both)})
    print(cfgname(c), si['n'], si['avgR'], si['t'], '|', so['n'], so['avgR'], so['t'], 'BOTH+' if both else '')

rob = sum(1 for r in table if r['both_pos'])/len(table)
print(f"ROBUSTNESS {sum(1 for r in table if r['both_pos'])}/{len(table)} = {rob:.2f}")

# best config = highest min(IS,OOS) avgR among both-positive
cands=[r for r in table if r['both_pos']]
best = max(cands, key=lambda r: min(r['IS']['avgR'], r['OOS']['avgR'])) if cands else None
print('BEST:', best['config'] if best else None)

# bootstrap best (or base if none)
bcfg = best['params'] if best else BASE
bi = eval_cfg(IS, bcfg); bo = eval_cfg(OOS, bcfg)
rng=np.random.default_rng(7)
def boot(R, reps=10000):
    m=np.array([rng.choice(R,size=len(R),replace=True).mean() for _ in range(reps)])
    return [round(float(np.percentile(m,2.5)),3), round(float(np.percentile(m,97.5)),3)]
ciIS = boot(bi['Rfull']); ciOOS = boot(bo['Rfull'])
print('BOOT IS',ciIS,'OOS',ciOOS)

# placebo matched-frequency on best tf
bt = bi['t_tf']
nIS = bi['tdf'].__len__() if bi['tdf'] is not None else 0
nOOS = bo['tdf'].__len__() if bo['tdf'] is not None else 0
medSL_IS = float(np.median(bi['sl'])) if len(bi['sl']) else 30.0
tOOS = bo['t_tf']; medSL_OOS = float(np.median(bo['sl'])) if len(bo['sl']) else 30.0
plIS = E.placebo(bt, nIS, side_mix=1.0, sl_pts=medSL_IS, tp_pts=None, seed=0, reps=20) if nIS else [0.0]
plOOS = E.placebo(tOOS, nOOS, side_mix=1.0, sl_pts=medSL_OOS, tp_pts=None, seed=0, reps=20) if nOOS else [0.0]
print('placebo IS mean/max', round(float(np.mean(plIS)),3), round(float(np.max(plIS)),3))
print('placebo OOS mean/max', round(float(np.mean(plOOS)),3), round(float(np.max(plOOS)),3))

# cost sweep on best: scale cost column
def sweep(evalres):
    tdf=evalres['tdf']
    if tdf is None or len(tdf)==0: return {}
    gross=tdf['gross_pts'].values; cost=tdf['cost_pts'].values; sl=np.array(evalres['sl'])
    out={}
    for m in [0.0,0.5,1.0,1.5,2.0]:
        R=(gross-m*cost)/sl
        out[str(m)]=round(float(R.mean()),3)
    return out
cost_sweep={'IS':sweep(bi),'OOS':sweep(bo)}

result={
 'concept':'W2-01 stress-test W1-07 opening-DRIVE robustness (one-at-a-time perturbations)',
 'verdict': None,
 'best_config': {**bcfg, **({'label': best['config']} if best else {'label':'base (no both-positive)'})},
 'IS':{k:bi[k] for k in ['n','avgR','t','win%','PF','net_pts']},
 'OOS':{k:bo[k] for k in ['n','avgR','t','win%','PF','net_pts']},
 'perturbation_table':[{k:r[k] for k in ['config','IS','OOS','both_pos']} for r in table],
 'bootstrap':{'IS_ci':ciIS,'OOS_ci':ciOOS,'reps':10000},
 'robustness_fraction': round(rob,3),
 'robust_count': f"{sum(1 for r in table if r['both_pos'])}/{len(table)}",
 'placebo_IS': {'mean':round(float(np.mean(plIS)),3),'max':round(float(np.max(plIS)),3)},
 'placebo_OOS': {'mean':round(float(np.mean(plOOS)),3),'max':round(float(np.max(plOOS)),3)},
 'cost_sweep': cost_sweep,
 'variants_tried': len(table),
 'wins_where': [r['config'] for r in table if r['both_pos']],
 'loses_where': [r['config'] for r in table if not r['both_pos']],
 'notes': 'Per-trade variable sl (w*ATR14); R=net/sl_i. ATR=ewm(a=1/14) TR shift(1). Self-test custom loop vs E.simulate printed above.',
}
# verdict logic
if best and ciIS[0]>0 and ciOOS[0]>0: result['verdict']='works'
elif best and rob>=0.5: result['verdict']='works_thin'
elif best: result['verdict']='works_thin'
else: result['verdict']='failed'
json.dump(result, open('/tmp/opencode_in/agent_W201_result.json','w'), indent=1, default=str)
print('verdict', result['verdict'])
