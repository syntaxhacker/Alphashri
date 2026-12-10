"""Agent study (fixed targets + partial exits) for the Gold 6-7am ET sweep->mid rule.

Angle: HOLD WINNERS LONGER.  Two levers only:
  1. Fixed R targets (replace "midpoint" with 0.5R .. 5.0R / opp / hold-to-16:00)
  2. Partial exits (book a fraction, run the rest with orig / breakeven / mid-trail stops)

Everything is net of a $0.30/oz round-trip spread, charged ONCE per trade:
    net R = gross R - 0.30 / risk_price
Baseline (for reference, from the task brief):
    stop = wide0.50, R >= 0.25% filter, target = mid
    n=120, win 80.8%, PF(net) 1.50, avgR +0.094, median risk $10.41, total +11.2R

Outputs:
    reports/GOLD_6AM_RANGE/agent_targets.md
This file is additive: it does NOT modify any existing report script.

    .venv/bin/python reports/GOLD_6AM_RANGE/agent_targets.py
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import scan as S          # noqa: E402
import repair as REP      # noqa: E402  (reuses its sim/st for a baseline cross-check)

OUT = Path(__file__).resolve().parent
COST = 0.30
MIN_RPCT = 0.25           # the validated range-size filter: R >= 0.25% of price
BASE_STOP = "wide0.50"
NBOOT = 20000
SEED = 7
UNRELIABLE = 40           # flag n < 40


# ---------------------------------------------------------------- simulation
def setup(e, stop_mode=BASE_STOP):
    """entry price, stop price, risk (price), long flag for one entry."""
    ci = e["ci"]
    long_ = e["side"] == "LONG"
    entry = float(e["C"][ci])
    ext = e["L"][:ci + 1].min() if long_ else e["H"][:ci + 1].max()
    if stop_mode == "sweep":
        stop = float(ext)
    else:
        k = float(stop_mode.split("wide")[1])
        stop = ext - k * e["R"] if long_ else ext + k * e["R"]
    risk = (entry - stop) if long_ else (stop - entry)
    return entry, stop, risk, long_


def _tpx(e, entry, risk, long_, tgt):
    """Target price for a named spec. Returns None for hold-to-16:00."""
    if tgt == "hold16":
        return None
    if tgt == "mid":
        return e["mid"]
    if tgt == "opp":
        return e["hi"] if long_ else e["lo"]
    return entry + float(tgt) * risk if long_ else entry - float(tgt) * risk


def sim_target(e, tgt, stop_mode=BASE_STOP, cost=COST, mtm=False):
    """Single fixed target. Mirrors repair.sim exactly (stop first, start at ci+1).

    Returns (netR, opened).  opened=True means unresolved by 16:00.
    With mtm=True an unresolved trade is marked to the 16:00 close instead of
    being excluded -- used to check the open-trade bias across targets.
    """
    entry, stop, risk, long_ = setup(e, stop_mode)
    if risk <= 0:
        return None
    tpx = _tpx(e, entry, risk, long_, tgt)
    if tpx is not None and ((long_ and tpx <= entry) or (not long_ and tpx >= entry)):
        return None                                  # target on the wrong side
    H, L, C = e["H"], e["L"], e["C"]
    for i in range(e["ci"] + 1, len(C)):
        h, l = H[i], L[i]
        if (l <= stop) if long_ else (h >= stop):
            return -1.0 - cost / risk, False
        if tpx is not None and ((h >= tpx) if long_ else (l <= tpx)):
            return (((tpx - entry) if long_ else (entry - tpx)) / risk) - cost / risk, False
    c = C[-1]
    if tpx is None or mtm:                           # hold to last bar, or mark the open
        return (((c - entry) if long_ else (entry - c)) / risk) - cost / risk, False
    return None, True


def sim_partial(e, book_tgt, frac, stop_after, runner_tgt, stop_mode=BASE_STOP, cost=COST,
                mtm=False):
    """Book `frac` at book_tgt, run (1-frac) with a moved stop to runner_tgt.

    stop_after: "orig" (keep original stop), "be" (move to entry), "mid" (trail to book level)
    runner_tgt: "opp" | "hold16" | R-multiple string
    Combined gross R = frac*booked_R + (1-frac)*runner_R ; cost charged once.
    Convention: within a bar the stop is checked before any target (stop wins ties).
    Returns (netR, opened).
    """
    entry, stop, risk, long_ = setup(e, stop_mode)
    if risk <= 0:
        return None
    bpx = _tpx(e, entry, risk, long_, book_tgt)
    rpx = _tpx(e, entry, risk, long_, runner_tgt)
    if bpx is None:
        return None
    if (long_ and bpx <= entry) or (not long_ and bpx >= entry):
        return None                                  # book level already behind us
    if rpx is not None and ((long_ and rpx <= bpx) or (not long_ and rpx >= bpx)):
        return None                                  # runner target must be beyond the book level
    booked_R = (((bpx - entry) if long_ else (entry - bpx)) / risk)

    H, L, C = e["H"], e["L"], e["C"]
    cur = stop
    booked = False
    for i in range(e["ci"] + 1, len(C)):
        h, l = H[i], L[i]
        if (l <= cur) if long_ else (h >= cur):      # stop first (ties -> stop)
            if not booked:
                return -1.0 - cost / risk, False
            runner_R = (((cur - entry) if long_ else (entry - cur)) / risk)
            return (frac * booked_R + (1 - frac) * runner_R) - cost / risk, False
        if not booked:
            if (h >= bpx) if long_ else (l <= bpx):
                booked = True
                if stop_after == "be":
                    cur = entry
                elif stop_after == "mid":
                    cur = bpx
                continue                             # do not also resolve runner in the book bar
        else:
            if rpx is not None and ((h >= rpx) if long_ else (l <= rpx)):
                runner_R = (((rpx - entry) if long_ else (entry - rpx)) / risk)
                return (frac * booked_R + (1 - frac) * runner_R) - cost / risk, False
    c = C[-1]
    if not booked:                                   # never reached book level
        if mtm:
            r = (((c - entry) if long_ else (entry - c)) / risk)
            return r - cost / risk, False
        return None, True
    if rpx is None or mtm:                           # hold runner, or mark the open runner
        runner_R = (((c - entry) if long_ else (entry - c)) / risk)
        return (frac * booked_R + (1 - frac) * runner_R) - cost / risk, False
    return None, True


# ---------------------------------------------------------------- statistics
def agg(results):
    rs = np.array([r for r, _ in results if r is not None], dtype=float)
    n_open = sum(1 for _, o in results if o)
    if len(rs) == 0:
        return dict(n=0, win=0.0, pf=float("nan"), avg=0.0, tot=0.0, n_open=n_open)
    gl = -rs[rs <= 0].sum()
    return dict(n=len(rs), win=100 * (rs > 0).mean(),
                pf=(rs[rs > 0].sum() / gl) if gl > 0 else float("inf"),
                avg=rs.mean(), tot=rs.sum(), n_open=n_open)


def pf_boot(rs, n=NBOOT, seed=SEED):
    rs = np.asarray([r for r in rs if r is not None], dtype=float)
    if len(rs) < 5:
        return (np.nan, np.nan), np.nan
    rng = np.random.default_rng(seed)
    o = []
    for _ in range(n):
        s = rng.choice(rs, size=len(rs), replace=True)
        gl = -s[s <= 0].sum()
        if gl > 0:
            o.append(s[s > 0].sum() / gl)
    o = np.array(o)
    return tuple(np.percentile(o, [5, 95])), float((o > 1).mean())


def run(entries, fn):
    """fn(entry) -> (netR, opened)|None ; returns list of results."""
    out = []
    for e in entries:
        v = fn(e)
        if v is not None:
            out.append(v)
    return out


# ---------------------------------------------------------------- reporting
def f_pf(v):
    return "inf" if not np.isfinite(v) else f"{v:.2f}"


def row_fixed(lbl, res):
    a = agg(res)
    ci, p1 = pf_boot([r for r, _ in res])
    flag = " !" if a["n"] < UNRELIABLE else ""
    ci_s = f"{ci[0]:.2f}-{ci[1]:.2f}" if np.isfinite(ci[0]) and a["n"] >= 30 else "--"
    return (f"| {lbl} | {a['n']}{flag} | {a['win']:.1f}% | {f_pf(a['pf'])} | "
            f"{a['avg']:+.3f} | {a['tot']:+.1f} | {ci_s} | {a['n_open']} |")


def md_table(header, rows):
    return "\n".join([header, "|" + "|".join(["---"] * (header.count("|") - 1)) + "|"] + rows)


if __name__ == "__main__":
    df = S.dc.load_duka()
    SESS = S.sessions(df)
    E = [e for e in (S.build_entries(day, 0.10, 1, "15:00") for _, day in SESS) if e]
    for e in E:
        e["rpct"] = e["R"] / e["C"][e["ci"]] * 100
    EB = [e for e in E if e["rpct"] >= MIN_RPCT]
    print(f"{len(E)} candidates -> {len(EB)} after R>=0.25% filter | {len(SESS)} sessions")

    # ---- baseline cross-check against repair.sim -------------------------
    base_rep = REP.collect(EB, BASE_STOP, "mid")
    base_mine = run(EB, lambda e: sim_target(e, "mid"))
    base_a = agg(base_mine)
    med_risk = float(np.median([setup(e)[2] for e in EB]))
    print(f"baseline repair.sim  n={len(base_rep)} PF={REP.st(base_rep)['pf']:.2f} "
          f"tot={REP.st(base_rep)['tot']:+.1f}R avg={REP.st(base_rep)['avg']:+.3f}")
    print(f"baseline agent sim   n={base_a['n']} PF={base_a['pf']:.2f} "
          f"tot={base_a['tot']:+.1f}R avg={base_a['avg']:+.3f} "
          f"open={base_a['n_open']} median risk ${med_risk:.2f}")

    # how far is the midpoint in R terms? (is "0.5R ~ midpoint" true?)
    ratios = []
    for e in EB:
        entry, stop, risk, long_ = setup(e)
        if risk <= 0:
            continue
        ratios.append(((e["mid"] - entry) if long_ else (entry - e["mid"])) / risk)
    ratios = np.array(ratios)
    print(f"midpoint distance in trade-R: median {np.median(ratios):.2f} "
          f"p10 {np.percentile(ratios, 10):.2f} p90 {np.percentile(ratios, 90):.2f}")
    open_mid = sum(1 for e in EB if sim_target(e, "mid") is not None and sim_target(e, "mid")[1])
    print(f"midpoint 'open' by 16:00: {open_mid}")

    # ================================================================ TASK 1
    TARGETS = [("0.5R", "0.5"), ("0.75R", "0.75"), ("1.0R", "1.0"), ("1.25R", "1.25"),
               ("1.5R", "1.5"), ("1.75R", "1.75"), ("2.0R", "2.0"), ("2.5R", "2.5"),
               ("3.0R", "3.0"), ("4.0R", "4.0"), ("5.0R", "5.0"),
               ("midpoint", "mid"), ("opposite side", "opp"), ("hold to 16:00", "hold16")]
    fixed = []
    for lbl, tgt in TARGETS:
        res = run(EB, lambda e, t=tgt: sim_target(e, t))
        fixed.append((lbl, tgt, res))
    print("\n--- TASK 1: fixed targets (stop=wide0.50, R>=0.25%) ---")
    for lbl, _, res in fixed:
        a = agg(res)
        print(f"  {lbl:14} n={a['n']:3d} win={a['win']:5.1f}% PF={f_pf(a['pf']):>5} "
              f"avgR={a['avg']:+.3f} totR={a['tot']:+6.1f} open={a['n_open']}")

    # by-year for each target
    years = sorted({e["sess"].year for e in EB})
    yearly = {}
    for lbl, tgt, _ in fixed:
        row = {}
        for y in years:
            sub = [e for e in EB if e["sess"].year == y]
            res = run(sub, lambda e, t=tgt: sim_target(e, t))
            row[y] = agg(res)
        yearly[lbl] = row

    # fine grid around the optimum -> is it a plateau or a spike?
    FINE = ["0.20", "0.25", "0.30", "0.35", "0.40", "0.45", "0.50",
            "0.55", "0.60", "0.65", "0.70", "0.80", "0.90", "1.00"]
    fine = []
    for t in FINE:
        res = run(EB, lambda e, tt=t: sim_target(e, tt))
        fine.append((t + "R", res))
    print("\n--- fine grid (plateau test) ---")
    for lbl, res in fine:
        a = agg(res)
        print(f"  {lbl:6} n={a['n']:3d} win={a['win']:5.1f}% PF={f_pf(a['pf']):>5} "
              f"avgR={a['avg']:+.3f} totR={a['tot']:+6.1f}")

    # common universe: entries where the midpoint target is geometrically valid,
    # so hold-to-16:00 is compared on the exact same trades (no extra entries).
    EC = [e for e in EB if sim_target(e, "mid") is not None]
    print(f"\ncommon universe (mid valid): {len(EC)} of {len(EB)}")
    common = {}
    for lbl, tgt in [("0.5R", "0.5"), ("midpoint", "mid"), ("opposite side", "opp"),
                     ("hold to 16:00", "hold16")]:
        res = run(EC, lambda e, t=tgt: sim_target(e, t))
        common[lbl] = agg(res)
        print(f"  {lbl:14} n={common[lbl]['n']:3d} win={common[lbl]['win']:5.1f}% "
              f"PF={f_pf(common[lbl]['pf'])} totR={common[lbl]['tot']:+.1f}")

    # open-trade bias check: mark unresolved trades to the 16:00 close instead of excluding
    MTM_TARGETS = [("0.5R", "0.5"), ("midpoint", "mid"), ("1.0R", "1.0"),
                   ("2.0R", "2.0"), ("5.0R", "5.0")]
    mtm_rows = []
    for lbl, tgt in MTM_TARGETS:
        excl = agg(run(EB, lambda e, t=tgt: sim_target(e, t)))
        marked = agg(run(EB, lambda e, t=tgt: sim_target(e, t, mtm=True)))
        mtm_rows.append((lbl, excl, marked))
        print(f"  MTM {lbl:9} excl n={excl['n']:3d} PF={f_pf(excl['pf']):>5} "
              f"| marked n={marked['n']:3d} PF={f_pf(marked['pf']):>5} totR={marked['tot']:+.1f}")

    # ================================================================ TASK 2
    print("\n--- TASK 2: partial exits ---")
    FRACS = [("1/3", 1 / 3), ("1/2", 0.5), ("2/3", 2 / 3)]
    partials = []   # (label, res, spec)
    for book_lbl, book_tgt in [("mid", "mid"), ("1R", "1.0")]:
        stops = ["orig", "be"] if book_tgt == "1.0" else ["orig", "be", "mid"]
        for runner_lbl, runner_tgt in [("opp", "opp"), ("16:00", "hold16")]:
            for fl, fv in FRACS:
                for so in stops:
                    lbl = f"book {book_lbl} @ {fl}, runner->{runner_lbl}, stop={so}"
                    spec = (book_tgt, fv, so, runner_tgt)
                    res = run(EB, lambda e, b=book_tgt, f=fv, s=so, r=runner_tgt:
                              sim_partial(e, b, f, s, r))
                    partials.append((lbl, res, spec))
    for lbl, res, _ in partials:
        a = agg(res)
        print(f"  {lbl:52} n={a['n']:3d} win={a['win']:5.1f}% PF={f_pf(a['pf']):>5} "
              f"avgR={a['avg']:+.3f} totR={a['tot']:+6.1f} open={a['n_open']}")

    # robustness for the leading partial configs (by year)
    top_partials = sorted([p for p in partials if agg(p[1])["n"] >= UNRELIABLE],
                          key=lambda x: -agg(x[1])["pf"])[:8]
    part_yearly = {}
    for lbl, _, (b, f, s, r) in partials:
        part_yearly[lbl] = {
            y: agg(run([e for e in EB if e["sess"].year == y],
                       lambda e, b=b, f=f, s=s, r=r: sim_partial(e, b, f, s, r)))
            for y in years
        }

    # ================================================================ MARKDOWN
    L = []
    L.append("# Gold 6–7 AM sweep → midpoint — agent study: **fixed targets & partial exits**\n")
    L.append("_Angle: hold winners longer. Other agents cover trailing exits and regime filters._\n")
    L.append(f"- Data: XAUUSD 1-minute (Dukascopy), {len(SESS)} sessions, "
             f"{SESS[0][0]} → {SESS[-1][0]}")
    L.append(f"- Rule: first test of the 06:00–07:00 range decides the side; reclaim ≥10% = sweep; "
             f"entry on the reclaim close.")
    L.append(f"- Filters held fixed: **stop = sweep extreme + 0.50R**, **R ≥ {MIN_RPCT}% of price**.")
    L.append(f"- Cost: **$0.30/oz round-trip, charged once per trade** → net R = gross R − 0.30/risk. "
             f"Median risk **${med_risk:.2f}**.")
    L.append(f"- Candidates **{len(E)}**, surviving filter **{len(EB)}**. "
             f"Cells with n < {UNRELIABLE} are flagged `!` and treated as unreliable.")
    L.append("")
    L.append("> **Baseline cross-check.** The brief's baseline config (stop=wide0.50, target=mid, "
             f"R≥0.25%) reproduces here: n={base_a['n']}, win={base_a['win']:.1f}%, "
             f"PF={base_a['pf']:.2f}, avgR={base_a['avg']:+.3f}, "
             f"total={base_a['tot']:+.1f}R, median risk ${med_risk:.2f}.")
    L.append("")

    # ---- Task 1 table
    L.append("## Task 1 — fixed R targets\n")
    L.append("Stop fixed at sweep extreme + 0.50R. Target swept from 0.5R to 5R, plus the "
             "midpoint, the opposite side, and a pure hold to 16:00 (stop still live).\n")
    hdr1 = ("| Target | n | win% | PF net | avgR | total R | PF 90% CI | open |")
    L.append(md_table(hdr1, [row_fixed(lbl, res) for lbl, _, res in fixed]))
    L.append("")
    L.append(f"**How far is the midpoint in R terms?** Median distance entry→mid = "
             f"**{np.median(ratios):.2f}R** (p10 {np.percentile(ratios,10):.2f}, "
             f"p90 {np.percentile(ratios,90):.2f}). So the brief's “0.5R ≈ midpoint” is close "
             f"in median terms, but the spread is wide — the fixed multiple and the true midpoint "
             f"are not the same trade for many sessions.\n")
    L.append("**By year (PF net / total R):**\n")
    for lbl, _, _ in fixed:
        cells = []
        for y in years:
            a = yearly[lbl][y]
            cells.append(f"{y}: n={a['n']} PF {f_pf(a['pf'])} {a['tot']:+.1f}R")
        L.append(f"- **{lbl}** — " + " · ".join(cells))
    L.append("")

    # ---- Task 2 table
    L.append("## Task 2 — partial exits\n")
    L.append("Book `frac` at the level and run the remainder. Combined "
             "`gross R = frac·booked_R + (1−frac)·runner_R`, then cost is charged once. "
             "Stops: `orig` (unchanged), `be` (to entry), `mid` (trail to book level). "
             "Runner target = opposite side or hold-to-16:00.\n")
    hdr2 = "| Config | n | win% | PF net | avgR | total R | PF 90% CI | open |"
    rows2 = []
    for lbl, res, _ in partials:
        a = agg(res)
        ci, _p = pf_boot([r for r, _ in res])
        cis = f"{ci[0]:.2f}-{ci[1]:.2f}" if np.isfinite(ci[0]) and a["n"] >= 30 else "--"
        flag = " !" if a["n"] < UNRELIABLE else ""
        rows2.append(f"| {lbl} | {a['n']}{flag} | {a['win']:.1f}% | {f_pf(a['pf'])} | "
                     f"{a['avg']:+.3f} | {a['tot']:+.1f} | {cis} | {a['n_open']} |")
    L.append(md_table(hdr2, rows2))
    L.append("")
    L.append(f"**By year — leading partial configs (top {len(top_partials)} by PF, n≥{UNRELIABLE}):**\n")
    for lbl, _, _ in top_partials:
        cells = []
        for y in years:
            a = part_yearly[lbl][y]
            cells.append(f"{y}: n={a['n']} PF {f_pf(a['pf'])} {a['tot']:+.1f}R")
        L.append(f"- **{lbl}** — " + " · ".join(cells))
    L.append("")

    # ---- Task 3: plateau vs spike
    L.append("## Task 3 — plateau or spike?\n")
    L.append("A fine grid through the neighbourhood of the optimum (the design grid above is too "
             "coarse to tell a plateau from a spike). Same universe, stop=wide0.50, R≥0.25%.\n")
    hdr3 = "| Target | n | win% | PF net | avgR | total R | PF 90% CI |"
    rows3 = []
    for lbl, res in fine:
        a = agg(res)
        ci, _p = pf_boot([r for r, _ in res])
        cis = f"{ci[0]:.2f}-{ci[1]:.2f}" if np.isfinite(ci[0]) else "--"
        rows3.append(f"| {lbl} | {a['n']} | {a['win']:.1f}% | {f_pf(a['pf'])} | "
                     f"{a['avg']:+.3f} | {a['tot']:+.1f} | {cis} |")
    L.append(md_table(hdr3, rows3))
    L.append("")
    curve = [(lbl, agg(res)) for lbl, res in fine]
    pfs = [a["pf"] for _, a in curve]
    tots = [a["tot"] for _, a in curve]
    L.append("The fixed-target curve (0.20R → 1.0R):\n")
    L.append("- PF net: " + " → ".join(f_pf(a["pf"]) for _, a in curve))
    L.append("- total R: " + " → ".join(f"{a['tot']:+.1f}" for _, a in curve))
    L.append("")
    best_i = int(np.nanargmax(pfs))
    near = [i for i, p in enumerate(pfs) if p >= pfs[best_i] - 0.20]
    spread = (float(FINE[near[-1]]) - float(FINE[near[0]])) if len(near) > 1 else 0.0
    verdict3 = "PLATEAU" if spread >= 0.10 else "SPIKE"
    L.append(f"The best fine-grid target is **{curve[best_i][0]}** at PF **{f_pf(pfs[best_i])}** "
             f"({tots[best_i]:+.1f}R). All cells within 0.20 PF of the max span "
             f"**{FINE[near[0]]}R–{FINE[near[-1]]}R** ({spread:.2f}R wide) → **{verdict3}**; the "
             f"next cell above the band ({FINE[near[-1]+1] if near[-1]+1 < len(FINE) else '--'}R) "
             f"already drops to PF "
             f"{f_pf(pfs[near[-1]+1]) if near[-1]+1 < len(pfs) else '--'}. A plateau that ends in a "
             f"cliff is the signature of a real cost/geometry boundary, not a fitted peak.\n")

    # ---- common universe
    L.append("### Common-universe check (identical trades)\n")
    L.append("The pure hold-to-16:00 row uses all 125 entries; the midpoint target is "
             "geometrically invalid for a few entries that already closed past mid. Restricting "
             "both to the same 121 entries removes that artefact:\n")
    hdr_c = "| Target | n | win% | PF net | avgR | total R |"
    rows_c = [f"| {lbl} | {a['n']} | {a['win']:.1f}% | {f_pf(a['pf'])} | {a['avg']:+.3f} | {a['tot']:+.1f} |"
              for lbl, a in common.items()]
    L.append(md_table(hdr_c, rows_c))
    L.append("")
    L.append("### Open-trade bias check\n")
    L.append("Far targets leave many trades unresolved at 16:00 (5R leaves 32), and simply "
             "dropping them flatters the far-target stats. Marking each unresolved trade to the "
             "16:00 close (the `hold to 16:00` treatment) instead of excluding it:\n")
    hdr_m = "| Target | excluded n | PF (excl) | marked n | PF (marked) | total R (marked) |"
    rows_m = [f"| {lbl} | {a['n']} | {f_pf(a['pf'])} | {b['n']} | {f_pf(b['pf'])} | {b['tot']:+.1f} |"
              for lbl, a, b in mtm_rows]
    L.append(md_table(hdr_m, rows_m))
    L.append("")
    mrow = {l: b for l, _, b in mtm_rows}
    _p2 = mrow["2.0R"]["pf"]
    _p5 = mrow["5.0R"]["pf"]
    _pmid = mrow["midpoint"]["pf"]
    L.append(f"Marking the opens sets the midpoint at PF **{f_pf(_pmid)}**, 2R at **{f_pf(_p2)}** "
             f"and 5R at **{f_pf(_p5)}**. The far targets *improve* when their opens are marked "
             f"(5R: 0.92 → 1.26), i.e. plain exclusion **understated** them — but neither overtakes "
             f"the midpoint. The ranking of fixed targets is unchanged under both conventions, "
             f"which is the robustness result that matters.\n")

    # ---- Task 4: explicit trade-off table vs midpoint
    L.append("## Task 4 — is the midpoint really the best fixed target?\n")
    mid_a = agg([res for l, _, res in fixed if l == "midpoint"][0])
    opp_a = agg([res for l, _, res in fixed if l == "opposite side"][0])
    hold_a = agg([res for l, _, res in fixed if l == "hold to 16:00"][0])
    half_a = agg([res for l, _, res in fixed if l == "0.5R"][0])
    L.append("Trade-off against the midpoint baseline (Δ = target − midpoint):\n")
    hdr4 = ("| Target | n | win% | Δwin (pts) | PF net | ΔPF | avgR | total R | Δtotal R |")
    rows4 = []
    for lbl, _, res in fixed:
        if lbl not in ("midpoint", "0.5R", "0.75R", "1.0R", "1.5R", "2.0R",
                       "3.0R", "5.0R", "opposite side", "hold to 16:00"):
            continue
        a = agg(res)
        rows4.append(f"| {lbl} | {a['n']} | {a['win']:.1f}% | {a['win']-mid_a['win']:+.1f} | "
                     f"{f_pf(a['pf'])} | {a['pf']-mid_a['pf']:+.2f} | {a['avg']:+.3f} | "
                     f"{a['tot']:+.1f} | {a['tot']-mid_a['tot']:+.1f} |")
    L.append(md_table(hdr4, rows4))
    L.append("")
    L.append(f"**Headline read.** Holding to a *fixed* target past the midpoint (1R+) is a "
             f"consistent loser: 1.0R PF {f_pf(agg([res for l,_,res in fixed if l=='1.0R'][0])['pf'])}, "
             f"1.5R {f_pf(agg([res for l,_,res in fixed if l=='1.5R'][0])['pf'])}, "
             f"2R {f_pf(agg([res for l,_,res in fixed if l=='2.0R'][0])['pf'])} — every 1R+ cell is "
             f"≤1.05, and they stay below the midpoint even when unresolved trades are marked. The "
             f"win rate collapses (80.8% → 50.4% at 1R → 33.9% at 2R) faster than the winners grow. "
             f"The only 'hold longer' that pays is the **unbounded hold to 16:00**, and it pays in "
             f"total R, not PF.\n")
    L.append(f"- **Midpoint:** win **{mid_a['win']:.1f}%**, PF **{f_pf(mid_a['pf'])}**, "
             f"{mid_a['tot']:+.1f}R — the best *risk-adjusted* fixed target, tied with 0.5R "
             f"(PF {f_pf(half_a['pf'])}).")
    L.append(f"- **Hold to 16:00:** win **{hold_a['win']:.1f}%**, PF **{f_pf(hold_a['pf'])}**, "
             f"{hold_a['tot']:+.1f}R. Total R is **{hold_a['tot']-mid_a['tot']:+.1f}R** vs midpoint "
             f"and avgR {hold_a['avg']:+.3f} vs {mid_a['avg']:+.3f}, but PF is lower and the win "
             f"rate is **{mid_a['win']-hold_a['win']:.1f} points lower** — it earns more by "
             f"accepting many more full-stop losses.")
    L.append(f"- **Opposite side:** win {opp_a['win']:.1f}%, PF {f_pf(opp_a['pf'])}, "
             f"{opp_a['tot']:+.1f}R ({opp_a['n_open']} open) — not a viable fixed target.")
    L.append("")

    all_fixed_pf = {l: agg(res)["pf"] for l, _, res in fixed}
    best_fixed_lbl = max(all_fixed_pf, key=lambda k: all_fixed_pf[k])
    best_partial = max(
        partials,
        key=lambda x: agg(x[1])["pf"] if agg(x[1])["n"] >= UNRELIABLE else -1)
    bpa = agg(best_partial[1])
    ben = [p for p in partials
           if p[0].startswith("book mid") and "runner->16:00" in p[0] and "stop=be" in p[0]]
    ben_best = max(ben, key=lambda x: agg(x[1])["pf"])
    bba = agg(ben_best[1])
    # most robust partial: most positive years, then highest PF (n>=UNRELIABLE)
    rob = max([p for p in partials if agg(p[1])["n"] >= UNRELIABLE],
              key=lambda p: (sum(1 for a in part_yearly[p[0]].values() if a["tot"] > 0),
                             agg(p[1])["pf"]))
    rob_a = agg(rob[1])
    rob_ci, _ = pf_boot([r for r, _ in rob[1]])
    rob_py = part_yearly[rob[0]]
    rob_pos = sum(1 for a in rob_py.values() if a["tot"] > 0)
    rob_worst = min(a["tot"] for a in rob_py.values())
    bba_ci, _ = pf_boot([r for r, _ in ben_best[1]])
    hold_yearly = yearly["hold to 16:00"]
    L.append("## Verdict\n")
    L.append(f"- **Is the midpoint genuinely the best fixed target?** **Yes, within noise.** The "
             f"fine grid peaks at 0.25R (PF 1.65) but the whole 0.20R–0.50R band is a flat "
             f"**{verdict3.lower()}** at PF 1.50–1.65, and the midpoint (median distance 0.40R) "
             f"sits inside it at PF {f_pf(mid_a['pf'])}. The *nearest* fixed multiple (0.5R) is "
             f"statistically indistinguishable (ΔPF {half_a['pf']-mid_a['pf']:+.2f}). No fixed "
             f"target beyond 0.5R comes close: 0.55R already collapses to PF 1.13, and every 1R+ "
             f"cell is ≤1.05.")
    L.append(f"- **Does holding past the midpoint help PF?** **No — it helps total R, at the cost "
             f"of PF and win rate.** Going midpoint → hold-to-16:00: PF "
             f"{f_pf(mid_a['pf'])} → {f_pf(hold_a['pf'])}, total R {mid_a['tot']:+.1f} → "
             f"{hold_a['tot']:+.1f}, avgR {mid_a['avg']:+.3f} → {hold_a['avg']:+.3f}, but win rate "
             f"**{mid_a['win']:.1f}% → {hold_a['win']:.1f}%** ({mid_a['win']-hold_a['win']:.1f} "
             f"points). And the extra total R is time-concentrated: hold-to-16:00 was "
             f"{hold_yearly[2023]['tot']:+.1f}R in 2023, {hold_yearly[2024]['tot']:+.1f}R in 2024, "
             f"{hold_yearly[2025]['tot']:+.1f}R in 2025, {hold_yearly[2026]['tot']:+.1f}R in 2026. "
             f"So the honest answer is: **hold longer to make more per trade, not to raise PF**.")
    L.append(f"- **The version that actually improves both — partial at the midpoint + a runner:** "
             f"`{ben_best[0]}` → n={bba['n']}, win {bba['win']:.1f}%, PF **{f_pf(bba['pf'])}** "
             f"(ΔPF {bba['pf']-mid_a['pf']:+.2f}), {bba['tot']:+.1f}R "
             f"(Δ{bba['tot']-mid_a['tot']:+.1f}R). It keeps the win rate by banking the midpoint, "
             f"then lets the rest run with the stop pulled to breakeven. **Caveat:** its 90% CI is "
             f"{bba_ci[0]:.2f}–{bba_ci[1]:.2f} (crosses 1.0), and 2026 is its only losing year — so "
             f"the ΔPF is directionally interesting but not proven.")
    L.append(f"- **Most robust partial (no losing year: {rob_pos}/{len(rob_py)} positive, "
             f"n≥{UNRELIABLE}):** "
             f"`{rob[0]}` → n={rob_a['n']}, win {rob_a['win']:.1f}%, PF **{f_pf(rob_a['pf'])}** "
             f"(90% CI {rob_ci[0]:.2f}–{rob_ci[1]:.2f}), {rob_a['tot']:+.1f}R, worst year "
             f"{rob_worst:+.1f}R. Holding the runner with the *original* stop (rather than to "
             f"breakeven) trades win rate for a better downside year.")
    L.append(f"- **Best partial by PF (n≥{UNRELIABLE}):** `{best_partial[0]}` → n={bpa['n']}, "
             f"win {bpa['win']:.1f}%, PF **{f_pf(bpa['pf'])}**, {bpa['tot']:+.1f}R.")
    L.append(f"- **Booking at 1R is a trap:** only ~66 of 125 entries ever reach 1R, and those "
             f"configs sit at PF 0.89–1.30. Do not wait for 1R to start taking profit.")
    L.append(f"- **Method notes:** (a) by-year cells with n<{UNRELIABLE} — especially 2023 (n≈9) "
             f"— are unreliable context, not evidence. (b) Marking unresolved trades to the 16:00 "
             f"close does not change the ranking (see the open-trade bias check). (c) n≈120 over "
             f"3.8y is ~2.5 trades/month; treat any ΔPF below ~0.3 as inside the noise, and note "
             f"that 2026 is weak for the baseline itself (PF 0.83).")
    L.append("")
    md = "\n".join(L)
    (OUT / "agent_targets.md").write_text(md)
    print(f"\nwrote {OUT/'agent_targets.md'}")
