import pandas as pd, numpy as np
def load(p):
    df = pd.read_pickle(p)
    if df.index.tz is None: df.index = df.index.tz_localize('UTC')
    df.index = df.index.tz_convert('America/New_York')
    df = df[~df.index.duplicated(keep='first')].sort_index()
    m = df.index.hour*60+df.index.minute
    df = df[(m>=570)&(m<960)].astype(float)
    return df
for p in ['/tmp/opencode/duka_nq_1m.pkl','/tmp/opencode/duka_nq_2022_2024.pkl']:
    d = load(p)
    day = d.index.normalize()
    tp = (d.high+d.low+d.close)/3.0
    g = d.groupby(day)
    cv = d.volume.groupby(day).cumsum()
    cpv = (tp*d.volume).groupby(day).cumsum()
    vwap = cpv/cv
    var = (d.volume*(tp-vwap)**2).groupby(day).cumsum()/cv
    sd = np.sqrt(var)
    z = (d.close - vwap)/sd.replace(0,np.nan)
    print('===',p.split('/')[-1],'rows',len(d),'days',day.nunique())
    print('sd median', np.nanmedian(sd.values), 'sd p90', np.nanpercentile(sd.values,90))
    for lv in (1,2,3):
        frac = (z.abs()>=lv).mean()
        # per day counts
        cnt = (z.abs()>=lv).groupby(day).sum()
        print(f'  |z|>={lv}: {100*frac:.2f}% of bars, days with >=1: {(cnt>0).mean()*100:.1f}%, median cnt/day {cnt[cnt>0].median():.0f}')
    print('  z quantiles', np.round(np.nanpercentile(z.values,[1,5,50,95,99]),2))
