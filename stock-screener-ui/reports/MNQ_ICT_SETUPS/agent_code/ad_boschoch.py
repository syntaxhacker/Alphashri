import itertools
import numpy as np, agent_AD_mss as A
def sweep(lab):
    BASE=dict(A.DEFAULT, tf='5m', L=12, require_disp=0.8, entry_lvl='mid', sl_basis='fvg',
              tpR=1.5, label_filter=lab, ctx='ema_with', min_gap_atr=0.35, session='rth',
              break_type='close', max_per_day=99)
    grid=dict(tf=['5m','15m'], L=[12], require_disp=[0.0,0.5,0.8,1.2],
              entry_lvl=['mid'], sl_basis=['fvg','origin'], tpR=[1.5,2.0],
              min_gap_atr=[0.0,0.35], ctx=['none','ema_with'])
    keys=list(grid); res=[]; dense=[]
    for vals in itertools.product(*[grid[k] for k in keys]):
        c=dict(BASE); c.update(dict(zip(keys,vals)))
        mi,_,_=A.run(A.FILES['in'],c); mo,_,_=A.run(A.FILES['oos'],c)
        if mi['n']>=25 and mo['n']>=25:
            res.append((mi['avgR'],mo['avgR'])); dense.append(dict(cfg={k:c[k] for k in keys},IS=mi['n'],OOS=mo['n'],aIS=mi['avgR'],aOOS=mo['avgR']))
    bp=[r for r in res if r[0]>0 and r[1]>0]
    print(f'{lab:>6}: ncfg={len(res):4d}  both+={len(bp):4d} ({100*len(bp)/max(len(res),1):.0f}%)  meanR IS {np.mean([r[0] for r in res]):+.4f} OOS {np.mean([r[1] for r in res]):+.4f}', flush=True)
    return dense,bp
out={}
for lab in ('BOS','CHoCH','all'):
    d,bp=sweep(lab); out[lab]=dict(n=len(d),both=len(bp),rows=d)
import json; json.dump(out,open('ad_boschoch.json','w'),default=float)
