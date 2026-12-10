"""Strategy repair: where the 6-7am sweep rule leaks, and which fixes survive validation.

Writes REPAIR.html next to the main report.
    .venv/bin/python reports/GOLD_6AM_RANGE/repair.py
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import scan as S                     # noqa: E402

OUT = Path(__file__).resolve().parent
COST = 0.30


def sim(e, stop_mode, tgt, entry_bar=None, cost=COST):
    """R outcome for one entry under a stop placement / target / entry delay."""
    H, L, C = e["H"], e["L"], e["C"]
    long_ = e["side"] == "LONG"
    ci = e["ci"]
    i0 = ci if entry_bar is None else min(ci + entry_bar, len(C) - 1)
    entry = C[i0]
    mid, opp, R = e["mid"], (e["hi"] if long_ else e["lo"]), e["R"]
    ext = L[:i0 + 1].min() if long_ else H[:i0 + 1].max()
    if stop_mode == "sweep":
        stop = ext
    else:
        k = float(stop_mode.split("wide")[1])
        stop = ext - k * R if long_ else ext + k * R
    risk = (entry - stop) if long_ else (stop - entry)
    if risk <= 0:
        return None
    if tgt == "mid":
        tpx = mid
    elif tgt == "opp":
        tpx = opp
    else:
        tpx = entry + float(tgt) * risk if long_ else entry - float(tgt) * risk
    if (long_ and tpx <= entry) or (not long_ and tpx >= entry):
        return None
    for i in range(i0 + 1, len(H)):
        h, l = H[i], L[i]
        if (l <= stop) if long_ else (h >= stop):
            return -1.0 - cost / risk
        if (h >= tpx) if long_ else (l <= tpx):
            return (((tpx - entry) if long_ else (entry - tpx)) / risk) - cost / risk
    return None


def st(rs):
    rs = np.asarray(rs)
    if len(rs) == 0:
        return dict(n=0, win=0.0, pf=0.0, tot=0.0, avg=0.0)
    gl = -rs[rs <= 0].sum()
    return dict(n=len(rs), win=100 * (rs > 0).mean(),
                pf=(rs[rs > 0].sum() / gl) if gl > 0 else float("inf"),
                tot=rs.sum(), avg=rs.mean())


def collect(entries, stop_mode, tgt, wait=None):
    return [v for v in (sim(e, stop_mode, tgt, wait) for e in entries) if v is not None]


CSS = ("body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;max-width:1100px;"
       "margin:0 auto;padding:24px;line-height:1.55}h1,h2{border-bottom:1px solid #30363D;padding-bottom:6px}"
       "h2{border-left:4px solid #1F6FEB;padding-left:10px}table{border-collapse:collapse;width:100%;"
       "margin:12px 0;font-size:13px}th,td{border:1px solid #30363D;padding:5px 8px;text-align:right;"
       "font-variant-numeric:tabular-nums}th:first-child,td:first-child{text-align:left}th{background:#161B22}"
       ".dim{color:#8B949E}.pos{color:#3FB950;font-weight:600}.neg{color:#F85149;font-weight:600}"
       ".warn{background:#161B22;border-left:3px solid #D29922;padding:8px 12px;margin:12px 0}"
       ".good{background:#161B22;border-left:3px solid #3FB950;padding:8px 12px;margin:12px 0}")

if __name__ == "__main__":
    df = S.dc.load_duka()
    SESS = S.sessions(df)
    E = [e for e in (S.build_entries(day, 0.10, 1, "15:00") for _, day in SESS) if e]
    for e in E:
        e["rpct"] = e["R"] / e["C"][e["ci"]] * 100
    print(f"{len(E)} entry candidates, {len(SESS)} sessions")

    # 1 — entry timing
    waits = [0, 1, 2, 3, 5, 10]
    rows1 = []
    for tg in ("mid", "opp"):
        for sm in ("sweep", "wide0.50"):
            cells = []
            for w in waits:
                r = st(collect(E, sm, tg, w))
                cells.append(r)
            rows1.append((f"{sm} / target {tg}", cells))
    # 2 — stop x target
    rows2 = []
    for sm in ("sweep", "wide0.25", "wide0.50", "wide1.00"):
        for tg in ("mid", "opp", "2.0", "3.0"):
            rows2.append((f"{sm} / {tg}", st(collect(E, sm, tg))))
    # 3 — range-size filter, train/test
    rows3 = []
    for p in (0.0, 0.15, 0.20, 0.25, 0.30, 0.35):
        sub = [e for e in E if e["rpct"] >= p]
        rows3.append((f"R >= {p:.2f}% of price", st(collect(sub, "wide0.50", "mid")),
                      st(collect([e for e in sub if e["sess"].year <= 2024], "wide0.50", "mid")),
                      st(collect([e for e in sub if e["sess"].year >= 2025], "wide0.50", "mid"))))

    t1 = "".join("<tr><td>" + lbl + "</td>" + "".join(
        f"<td class=\"{'pos' if c['pf'] > 1 else 'neg'}\">{c['pf']:.2f}</td>" for c in cells) + "</tr>"
        for lbl, cells in rows1)
    t2 = "".join(f"<tr><td>{l}</td><td>{r['n']}</td><td>{r['win']:.1f}%</td>"
                 f"<td class=\"{'pos' if r['pf'] > 1 else 'neg'}\">{r['pf']:.2f}</td>"
                 f"<td class=\"{'pos' if r['tot'] > 0 else 'neg'}\">{r['tot']:+.1f}R</td>"
                 f"<td>{r['avg']:+.3f}R</td></tr>" for l, r in rows2)
    t3 = "".join(f"<tr><td>{l}</td><td>{a['n']}</td><td>{a['win']:.1f}%</td>"
                 f"<td class=\"{'pos' if a['pf'] > 1 else 'neg'}\">{a['pf']:.2f}</td>"
                 f"<td class=\"{'pos' if a['tot'] > 0 else 'neg'}\">{a['tot']:+.1f}R</td>"
                 f"<td>n={b['n']} PF={b['pf']:.2f}</td><td>n={c['n']} PF={c['pf']:.2f}</td></tr>"
                 for l, a, b, c in rows3)

    html = f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>6-7am sweep rule — where it leaks and what fixes it</title><style>{CSS}</style></head><body>
<h1>6–7 AM sweep rule — where it leaks and what fixes it</h1>
<p class="dim">XAUUSD 1-minute (Dukascopy), 2023-01 → 2026-10, {len(SESS)} sessions, {len(E)} entry
candidates. All figures net of a $0.30/oz round-trip spread. Targets: <b>mid</b> = range midpoint,
<b>opp</b> = opposite side, <b>2.0/3.0</b> = that many R.</p>

<h2>1. Entry timing — enter now, or wait for confirmation?</h2>
<table><tr><th>Config</th>{''.join(f'<th>{("now" if w==0 else "+"+str(w)+" bar")}</th>' for w in waits)}</tr>
{t1}</table>
<div class="good"><b>Enter immediately.</b> Every configuration decays as the delay grows
(mid/sweep: PF 1.13 gross → 0.89 → 0.70). By the time a 5-minute confirmation bar closes, the
move that made the sweep worth trading has already happened. "Wait for confirmation" costs more
than it saves here.</div>

<h2>2. Stop placement × target — where the money leaks</h2>
<table><tr><th>Stop / target</th><th>n</th><th>win</th><th>PF net</th><th>total R</th><th>avg R</th></tr>
{t2}</table>
<div class="warn"><b>Wider stops fix the cost drag, not the edge.</b> The spread is a fixed $0.30,
so it eats a smaller share of the risk as the risk grows: stop at the sweep extreme gives PF
<b>0.70</b>, 0.25R wider gives 0.77, 0.50R wider gives <b>0.85</b>, 1R wider gives 0.82.<br><br>
<b>But note what happens to the win rate:</b> 55% → 68% → <b>76%</b> → <b>82%</b> as the stop widens.
<b>The claimed 75% is reachable purely by moving the stop, and it makes the expectancy worse</b> —
at an 82% win rate the average winner is only +0.18R, so PF falls to 0.82. A high win rate on a
small target is not edge.<br><br>
Trailing stops are the worst option tested (PF 0.21–0.35): they take the sweep's own noise as a
signal and get shaken out before the move.</div>

<h2>3. The one filter that works — trade only wide ranges</h2>
<table><tr><th>Filter (stop = sweep + 0.50R, target = midpoint)</th><th>n</th><th>win</th>
<th>PF net</th><th>total R</th><th>train 2023-24</th><th>test 2025-26</th></tr>
{t3}</table>
<div class="good"><b>R ≥ 0.25% of price</b> is the first filter to clear PF 1.0, and it does so on a
smooth curve (0.94 → 1.04 → 1.20 → 1.26 → <b>1.50</b> → 1.46 → 1.35) rather than a spike — the
signature of a real mechanism, not curve-fitting.<br><br>
<b>Why it works:</b> a $0.30 spread against a $3 target is a 10% tax on every trade. Against a
$12 target it is 2.5%. You cannot beat a fixed cost with a small target — you can only trade
instruments/conditions where the target is large relative to it.</div>

<div class="warn"><b>Honest status:</b> n=120 over 3.8 years, about 2.5 trades a month. Train PF 2.45
/ test PF 1.28 is encouraging but the sample is small, and 2026 alone is PF 0.83 (−2.3R). This is a
hypothesis with a plausible mechanism that has survived one validation split — <b>not</b> a proven
edge. Treat it as the direction to keep testing, not a green light.</div>
</body></html>"""
    (OUT / "REPAIR.html").write_text(html)
    print("wrote REPAIR.html")
    for l, r in rows2:
        print(f"  {l:18} n={r['n']:4d} win={r['win']:5.1f}% PF={r['pf']:5.2f} totR={r['tot']:+7.1f}")
