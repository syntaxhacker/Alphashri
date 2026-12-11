"""Agent AD final analysis: attribution, matched-frequency control, placebo, prop."""
import json
import numpy as np
import agent_AD_mss as A


def stats(m):
    return {k: m[k] for k in ("n", "tpd", "win", "avgR", "PF", "Rm", "Rsum", "t")}


def both_positive(mi, mo):
    return mi["avgR"] > 0 and mo["avgR"] > 0


def run_pair(cfg, path, with_prop=False):
    m, tr, sess = A.run(path, cfg)
    m["_trades"] = tr
    m["_sess"] = sess
    if with_prop:
        m["prop"] = {str(rf): A.prop_eval(tr, sess, rf) for rf in (0.25, 0.5, 0.75)}
    return m


def attribution(cfg):
    """Toggle one component at a time around cfg; report IS/OOS avgR & deltas."""
    base = dict(cfg)
    variants = {}
    def add(name, over):
        c = dict(base); c.update(over)
        mi = run_pair(c, A.FILES["in"])
        mo = run_pair(c, A.FILES["oos"])
        variants[name] = dict(cfg={k: c[k] for k in over},
                              IN=stats(mi), OOS=stats(mo),
                              both=both_positive(mi, mo))
    add("base", {})
    add("no_displacement", dict(require_disp=0.0))
    add("no_fvg_OB_entry", dict(require_fvg=False, sl_basis="ob", entry_lvl="ob_prox"))
    add("no_gap_filter", dict(min_gap_atr=0.0))
    add("label_BOS_only", dict(label_filter="BOS"))
    add("label_CHoCH_only", dict(label_filter="CHoCH"))
    add("wick_through", dict(break_type="wick"))
    add("close_plus_wick", dict(break_type="both"))
    add("no_session_gate", dict(session="all"))
    add("stop_fvg_edge", dict(sl_basis="fvg"))
    add("stop_origin_swing", dict(sl_basis="origin"))
    add("entry_mid", dict(entry_lvl="mid"))
    add("ctx_counter", dict(ctx="ema_counter"))
    return variants


def build_placebo_events(f, risk_samples, n, seed, tpR, buf=1.0):
    rng = np.random.default_rng(seed)
    cand = np.arange(1, f.n - 1)
    cand = cand[f.is_rth[cand]]
    if len(cand) == 0:
        return []
    ds = rng.choice(cand, size=min(n, len(cand)), replace=False)
    evs = []
    for d in ds:
        atr = f.atr[d]
        if atr <= 0:
            continue
        side = "long" if rng.random() < 0.5 else "short"
        pull = 0.15 * atr
        rp = float(rng.choice(risk_samples))
        if side == "long":
            entry = f.c[d] - pull
            fhi, flo = entry, entry - rp
        else:
            entry = f.c[d] + pull
            flo, fhi = entry, entry + rp
        evs.append(dict(d=d, side=side, label="PLC", close_break=True,
                        fvg=True, fvg_lo=flo, fvg_hi=fhi,
                        fvg_gap_atr=99.0, body_atr=99.0, atr_d=atr,
                        origin_lo=(flo if side == "long" else flo),
                        origin_hi=fhi, break_close=f.c[d], swing_target=None,
                        ob=None))
    return evs


def placebo(cfg, path, n_target, risk_samples, seeds=120):
    f = A.feat(path, cfg["tf"])
    cfgp = dict(cfg)
    cfgp["use_control"] = True          # triggers control event pathway flag
    cfgp["ctrl_body"] = -1.0            # unused; we inject events directly
    cfgp["require_disp"] = 0.0
    cfgp["min_gap_atr"] = 0.0
    cfgp["label_filter"] = "all"
    cfgp["break_type"] = "close"
    cfgp["sl_basis"] = "fvg"
    cfgp["entry_lvl"] = "prox"
    cfgp["require_fvg"] = True
    n_days = len(A.sessions_of(f))
    avgRs = []
    for s in range(seeds):
        evs = build_placebo_events(f, risk_samples, n_target, s, cfg["tpR"])
        tr = A.simulate(f, evs, cfgp)
        m = A.metrics(tr, n_days)
        avgRs.append(m["avgR"])
    avgRs = np.array(avgRs)
    return dict(n_seeds=seeds, mean=round(float(avgRs.mean()), 4),
                std=round(float(avgRs.std()), 4),
                p05=round(float(np.percentile(avgRs, 5)), 4),
                p50=round(float(np.percentile(avgRs, 50)), 4),
                p95=round(float(np.percentile(avgRs, 95)), 4))


def matched_control(f, cfg, target_n, path):
    """Search ctrl_body so bare-candle+FVG event count ~= target_n."""
    best = None
    for k in np.arange(0.1, 3.01, 0.05):
        c = dict(cfg)
        c["use_control"] = True
        c["ctrl_body"] = float(k)
        evs = A.get_events(f, c)
        if 0.85 * target_n <= len(evs) <= 1.15 * target_n:
            best = (float(k), len(evs))
            break
    if best is None:
        return None
    k, ne = best
    c = dict(cfg)
    c["use_control"] = True
    c["ctrl_body"] = k
    mi = run_pair(c, A.FILES["in"])
    mo = run_pair(c, A.FILES["oos"])
    return dict(ctrl_body=k, n_events_both=ne, IN=stats(mi), OOS=stats(mo),
                both=both_positive(mi, mo))


def robustness(cfg):
    out = {}
    for tag, path in A.FILES.items():
        m, tr, sess = A.run(path, cfg)
        n = len(sess)
        h = n // 2
        s1 = sess[:h]; s2 = sess[h:]
        t1 = [t for t in tr if t["date"] in set(s1)]
        t2 = [t for t in tr if t["date"] in set(s2)]
        years = {}
        yset = {}
        for t in tr:
            yset.setdefault(t["date"][:4], []).append(t)
        for y, ts in sorted(yset.items()):
            years[y] = stats(A.metrics(ts, len({t["date"] for t in ts})))
        costs = {}
        for c in (0.5, 1.0, 2.0):
            cc = dict(cfg, cost_points=c)
            mm, _, _ = A.run(path, cc)
            costs[str(c)] = mm["avgR"]
        out[tag] = dict(half1=stats(A.metrics(t1, len(s1))),
                        half2=stats(A.metrics(t2, len(s2))),
                        years=years, cost_avgR=costs)
    return out


def metrics_from_events(f, events, cfg):
    tr = A.simulate(f, events, cfg)
    sess = A.sessions_of(f)
    m = A.metrics(tr, len(sess))
    m["t"] = round(F_tstat([t["R"] for t in tr]), 2)
    return m


def F_tstat(R):
    return A.tstat(R)


def structure_vs_bare(cfg, path, body=0.5):
    """At the SAME displacement threshold, split candle+FVG events by whether
    they coincide with a swing-break (structure) or not."""
    f = A.feat(path, cfg["tf"])
    cc = dict(cfg)
    cc["use_control"] = True
    cc["ctrl_body"] = body
    cc["require_disp"] = 0.0
    cc["min_gap_atr"] = 0.0
    cc["label_filter"] = "all"
    cc["break_type"] = "close"
    ctrl = A.get_events(f, cc)               # every body>=body candle that leaves an FVG
    sev = A.get_events(f, dict(cfg, use_control=False, require_disp=body,
                               label_filter="all", break_type="close"))
    sds = set(e["d"] for e in sev)
    with_s = [e for e in ctrl if e["d"] in sds]
    bare = [e for e in ctrl if e["d"] not in sds]
    # structure-only events that FAIL the FVG test (drop fvg requirement, keep swing break)
    sev_nofvg = [e for e in f.events(cfg["L"]) if e["d"] in sds]
    m_with = metrics_from_events(f, with_s, cfg)
    m_bare = metrics_from_events(f, bare, cfg)
    m_str = metrics_from_events(f, sev, cfg)
    return dict(with_structure=m_with, bare_no_structure=m_bare,
                structure_any=dict(n_events=len(sev), **m_str),
                n_ctrl_total=len(ctrl), n_with=len(with_s), n_bare=len(bare),
                bare_body=body)
