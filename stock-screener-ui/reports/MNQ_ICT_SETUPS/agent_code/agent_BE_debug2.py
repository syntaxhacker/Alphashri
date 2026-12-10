"""BE debug2: print engine sweep refs/fires around Oct13 09:28-09:34."""
import pandas as pd
import agent_BE_cisd_fixed as be

d = be.load_tf(be.IS, 1)
ny, o, h, l, c = d["ny"], d["o"], d["h"], d["l"], d["c"]
idx = {str(t): i for i, t in enumerate(ny)}
ks = [idx[f"2026-10-13 09:{m:02d}:00-04:00"] for m in range(20, 36)]
lastSwHi = float("nan")
lastSwLo = float("nan")
atr = d["atr"]
for k in ks:
    if k - 4 >= 0:
        b = k - 2
        isH = all(h[j] <= h[b] for j in range(k - 4, k + 1) if j != b)
        isL = all(l[j] >= l[b] for j in range(k - 4, k + 1) if j != b)
        if isH:
            lastSwHi = h[b]
        if isL:
            lastSwLo = l[b]
    mn = min([l[k], l[k - 1], l[k - 2]])
    mx = max([h[k], h[k - 1], h[k - 2]])
    fl = [r for r, ref in (("swLo", lastSwLo), ("pdl", d["pdl"][k]),
                           ("slop", d["slop"][k]))
          if ref == ref and mn < ref and c[k] > ref]
    fs = [r for r, ref in (("swHi", lastSwHi), ("pdh", d["pdh"][k]),
                           ("ship", d["ship"][k]))
          if ref == ref and mx > ref and c[k] < ref]
    print(f"{ny[k]} C={c[k]:.1f} atr={atr[k]:.1f} "
          f"swHi={lastSwHi:.1f} swLo={lastSwLo:.1f} "
          f"ship={d['ship'][k]:.1f} slop={d['slop'][k]:.1f} "
          f"mn={mn:.1f} mx={mx:.1f} fireL={fl} fireS={fs}")
