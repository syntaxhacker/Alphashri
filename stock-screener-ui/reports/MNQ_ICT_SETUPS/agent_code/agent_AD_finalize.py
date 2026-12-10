import json
import numpy as np
import agent_AD_mss as A
import agent_AD_final as F

BEST = dict(A.DEFAULT, tf="5m", L=12, require_disp=0.8, entry_lvl="mid", sl_basis="fvg",
            tpR=1.5, label_filter="all", ctx="ema_with", min_gap_atr=0.35,
            session="rth", break_type="close", max_per_day=99)
ALT_B = dict(A.DEFAULT, tf="15m", L=5, require_disp=0.3, entry_lvl="prox",
             sl_basis="origin", tpR=1.5, label_filter="all", ctx="none",
             min_gap_atr=0.2, session="rth", break_type="both", max_per_day=1)


def clean(cfg):
    return {k: cfg[k] for k in ("tf", "L", "require_disp", "require_fvg", "entry_lvl",
                                "sl_basis", "sl_buf", "tpR", "tp_mode", "max_wait",
                                "min_gap_atr", "min_risk_atr", "session", "ctx",
                                "ema_span", "label_filter", "break_type",
                                "max_per_day", "cost_points")}


def build():
    mi = F.run_pair(BEST, A.FILES["in"], with_prop=True)
    mo = F.run_pair(BEST, A.FILES["oos"], with_prop=True)
    one = F.stats(mi); two = F.stats(mo)
    one["n_days"] = len(mi["_sess"]); two["n_days"] = len(mo["_sess"])
    pooled_t = A.tstat([t["R"] for t in mi["_trades"] + mo["_trades"]])
    midi = F.run_pair(ALT_B, A.FILES["in"], with_prop=True)
    modo = F.run_pair(ALT_B, A.FILES["oos"], with_prop=True)

    att = F.attribution(BEST)
    svb_i = F.structure_vs_bare(BEST, A.FILES["in"], body=BEST["require_disp"])
    svb_o = F.structure_vs_bare(BEST, A.FILES["oos"], body=BEST["require_disp"])
    risks = np.array([t["risk"] for t in mi["_trades"]])
    pl_i = F.placebo(BEST, A.FILES["in"], mi["n"], risks, seeds=200)
    risks_o = np.array([t["risk"] for t in mo["_trades"]])
    pl_o = F.placebo(BEST, A.FILES["oos"], mo["n"], risks_o, seeds=200)
    rb = F.robustness(BEST)
    para = json.load(open("agent_AD_parasweep.json"))
    bch = json.load(open("ad_boschoch.json"))

    def slim(m):
        return dict(IN=F.stats(mi) if m is None else None)
    result = dict(
        concept="Market Structure Shift / Break of Structure (BOS/CHoCH) + displacement FVG — continuation",
        verdict="failed (pure continuation refuted / not an MSS-specific edge) — best-available config passes the both-regime gate only thinly and is a selection-inflated, non-prop-viable restriction of the known FVG-continuation family; the reversal (CHoCH) leg carries what small edge exists",
        variant_count=(
            "~36 (probe) + 576 (explore grid) + 1200 (random search) + 27x2 (+/-param sweep) "
            "+ 3x128 (BOS/CHoCH/all population sweep) + 13 attribution toggles + 200x2 placebo seeds "
            "=> ~2,100 simulated configs"),
        best_config=dict(name="A_5m_struct_dispFVG_midCE_tp1.5_rth", params=clean(BEST)),
        alt_config=dict(name="B_15m_struct_dispFVG_originStop_both_max1", params=clean(ALT_B)),
        IS=dict(one, prop=mi["prop"]),
        OOS=dict(two, prop=mo["prop"], years=rb["oos"]["years"]),
        prop=dict(settings="MFF 50k Builder: target +$3000, $2000 EOD-trailing DD, $1000 daily; R=$125/$250/$375",
                  IS=mi["prop"], OOS=mo["prop"], alt_IS=midi["prop"], alt_OOS=modo["prop"]),
        pooled_t=round(pooled_t, 2),
        alt_IS=F.stats(midi), alt_OOS=F.stats(modo),
        attribution=att,
        attribution_structure_vs_bare=dict(
            same_threshold=dict(body=BEST["require_disp"]),
            IN=dict(with_structure=svb_i["with_structure"], bare_no_structure=svb_i["bare_no_structure"]),
            OOS=dict(with_structure=svb_o["with_structure"], bare_no_structure=svb_o["bare_no_structure"]),
        ),
        placebo=dict(IN=pl_i, OOS=pl_o),
        robustness=dict(
            halves_years_cost=rb,
            para_pos_both=dict(A=[para["A"]["pos"], para["A"]["n"]],
                               B=[para["B"]["pos"], para["B"]["n"]]),
            population_sweep=dict(
                BOS=dict(n_cfg=bch["BOS"]["n"], both_positive=bch["BOS"]["both"],
                         mean_avgR_IS=round(float(np.mean([r["aIS"] for r in bch["BOS"]["rows"]])), 4),
                         mean_avgR_OOS=round(float(np.mean([r["aOOS"] for r in bch["BOS"]["rows"]])), 4)),
                CHoCH=dict(n_cfg=bch["CHoCH"]["n"], both_positive=bch["CHoCH"]["both"],
                           mean_avgR_IS=round(float(np.mean([r["aIS"] for r in bch["CHoCH"]["rows"]])), 4),
                           mean_avgR_OOS=round(float(np.mean([r["aOOS"] for r in bch["CHoCH"]["rows"]])), 4)),
                ALL=dict(n_cfg=bch["all"]["n"], both_positive=bch["all"]["both"],
                         mean_avgR_IS=round(float(np.mean([r["aIS"] for r in bch["all"]["rows"]])), 4),
                         mean_avgR_OOS=round(float(np.mean([r["aOOS"] for r in bch["all"]["rows"]])), 4)),
            ),
        ),
        wins_where=[
            "5m, close beyond a CONFIRMED fractal swing (lookback L=12) in either direction, breaking candle body >=0.8x ATR(14) and leaving a 3-bar FVG (low[d+1]>high[d-1] / mirror), FVG gap >=0.35x ATR, RTH 09:30-16:00 ET.",
            "Entry = LIMIT at the FVG 50% CE on the retrace (conservative fill, gap-through filled at OPEN, stop-first if both hit); SL = far FVG edge -1pt; TP = 1.5R; one position; flat at 16:00.",
            "IS n=218 0.47/d win48.2% avgR+0.120 PF1.21 t1.42 ; OOS n=346 0.54/d win49.7% avgR+0.136 PF1.25 t2.02 ; pooled t2.46 ; OOS years 2022/23/24 all + (+0.148/+0.098/+0.179).",
            "Structure label is REAL: at the SAME displacement threshold & mechanics, swing-break bars beat non-structure large-candle+FVG bars (IN +0.120 vs -0.046 t-1.2 ; OOS +0.136 vs -0.086 t-2.8).",
            "Robust: 23/27 one-at-a-time +/-param perturbations positive in BOTH regimes; cost-robust to 2pt (IS+0.03/OOS+0.02); survives dropping all filters except structure+FVG.",
            "The reversal variant is the strongest thing here: CHoCH-only (best A neighbourhood) +0.139 IS/+0.168 OOS; a wide-stop 15m variant (B, stop=origin swing, prox entry, close-or-wick, 1/day) gives +0.091/+0.107 (t1.5/1.9) with near-identical halves (+0.093/+0.089 IS, +0.108/+0.105 OOS).",
        ],
        loses_where=[
            "PURE BOS CONTINUATION FAILS: over a 128-config population BOS-only mean avgR is NEGATIVE in BOTH regimes (IS -0.074, OOS -0.026); only 27% of BOS configs are positive-in-both ~= the 25% you get from noise. The 'continuation' premise is refuted.",
            "CHoCH (reversal after MSS) mean IS +0.099 but OOS -0.042 over the same space -> not robust either; only a narrow parameter pocket survives.",
            "Displacement magnitude is nearly inert: removing the body>=k*ATR requirement barely changes results (IS +0.098/OOS +0.127 vs +0.120/+0.136); the FVG gap>=0.35ATR filter, not displacement, is what matters (drop gap -> OOS collapses to +0.020).",
            "Wick-through only (high pierces swing, close does not) is negative IS for A; close-through is required. Distal FVG entry is degenerate. Stop at origin swing (wide) or min() kills the 5m version (IS -0.017..-0.010); the tight far-FVG stop kills the 15m version (IS/OOS -0.18/-0.08). Stop definition is TF-specific and fragile.",
            "Not prop-viable: MFF 50k 0.5% pass 36% (DD-fail 41%) IS / 61% (DD-fail 26%) OOS, median 66/92 days; 0.25% never fails DD but is far too slow. ~0.12R/day is an order of magnitude below what a 2k trailing DD needs.",
            "No new mechanism vs the known family: the surviving config is a displacement-restricted version of the generic FVG-retrace continuation already reported by agent J (J at 15m: +0.44R/+0.37R, t~6) — this concept is strictly weaker and lower-frequency than plain FVG continuation.",
            "Multiple-testing caveat: 286/1200 random configs were positive-in-both (~24% ~= noise base rate); the best config is selection-inflated. Only the local-neighbourhood robustness (23/27) and the placebo/structure-vs-bare controls argue the edge is not pure noise.",
        ],
        notes=[
            "Engine: fractal swings (pivot = strict local extreme over +/-L bars, confirmed L bars later), structure state = direction of last break; BOS = break in the SAME direction, CHoCH = break in the OPPOSITE direction, INIT = first break. Fills only AFTER the arm bar: with the FVG requirement the order arms at close d+1 and can fill from d+2 (min fill-signal = 2 bars, verified); without FVG it arms at d (OB entry).",
            "Cost 1.0 NQ pt round-trip (reported 0.5/2.0). R denominator = planned limit->stop distance. Gap-through the limit fills at OPEN; fills that gap clean through the stop are dropped as invalidated setups. Stop-first when a bar hits both. One position, flat at session close.",
            "Attribution (toggle one component): base +0.120/+0.136; no_displacement +0.098/+0.127 (inert); no_gap_filter +0.083/+0.020 (gap matters OOS); label_BOS +0.038/+0.128; label_CHoCH +0.139/+0.168; wick +0.109/-0.058 (fails); stop_origin -0.017/+0.025 (fails); no_session_gate +0.236/+0.136 (RTH not essential for A).",
            "Random-entry placebo at matched frequency and matched risk distribution: mean avgR IS -0.004 (sd 0.098), OOS -0.019 (sd 0.079) -> the setup beats random timing by ~1.3-1.9 sigma, i.e. weak but present.",
            "MSS/BOS label marginal value (matched mechanics, same displacement threshold): with-structure beats bare large-candle+FVG decisively for the best config, so the label is not purely decorative; BUT it is a *filter* on the FVG universe, and the underlying edge is the FVG-continuation edge, not a structure-specific edge.",
            "OOS file 2022-01..2024-07 (642 RTH days), IS 2025-01..2026-10 (460 RTH days). Both-regime gate: best config PASSES (positive IS and OOS).",
        ],
    )
    return result


if __name__ == "__main__":
    r = build()
    json.dump(r, open("/tmp/opencode/agent_AD_result.json", "w"), indent=1, default=str)
    print("wrote agent_AD_result.json")
    print("IS ", r["IS"]["n"], r["IS"]["avgR"], r["IS"]["PF"], r["IS"]["t"])
    print("OOS", r["OOS"]["n"], r["OOS"]["avgR"], r["OOS"]["PF"], r["OOS"]["t"])
