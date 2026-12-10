"""BE debug: trace sweep refs + run state around 2026-10-13 09:30."""
import pandas as pd
import agent_BE_cisd_fixed as be

d = be.load_tf(be.IS, 1)
ny, o, h, l, c = d["ny"], d["o"], d["h"], d["l"], d["c"]
idx = {str(t): i for i, t in enumerate(ny)}
ks = [idx[f"2026-10-13 09:{m:02d}:00-04:00"] for m in range(15, 36)]
# replicate fractal lastSwLo + refs bar by bar (causal, same as engine)
lastSwLo = float("nan")
print("PDL that day:", d["pdl"][ks[0]])
for k in ks:
    if k - 4 >= 0:
        b = k - 2
        isL = all(l[j] >= l[b] for j in range(k - 4, k + 1) if j != b)
        if isL:
            lastSwLo = l[b]
            print(f"  fractal low confirmed @bar {ny[k]}: b={ny[b]} val={l[b]:.1f}")
    mn = min(l[k], l[k - 1], l[k - 2])
    print(f"{ny[k]} L={l[k]:.1f} C={c[k]:.1f} mn(k-2..k)={mn:.1f} "
          f"lastSwLo={lastSwLo:.1f} slop={d['slop'][k]:.1f} pdl={d['pdl'][k]:.1f}")
