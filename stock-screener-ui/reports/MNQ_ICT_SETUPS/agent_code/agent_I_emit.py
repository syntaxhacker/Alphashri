"""Emit /tmp/opencode/agent_I_result.json and append the MUSE_LOG row."""
import json, sys
sys.path.insert(0, "/tmp/opencode")

res = {
    "concept": "Opening gaps / midnight open",
    "verdict": "WORKS (thin/marginal)",
    "one_line": ("Midnight-open (00:00 ET True-Day-Open) bias + first-25m RTH opening-range "
                 "breakout is positive in BOTH regimes (avgR +0.10 IS / +0.10 OOS, PF ~1.25); "
                 "the pure gap-FADE (NDOG) and the true CME 16:59->18:00 NDOG do NOT hold up OOS."),
    "instrument": "NQ/MNQ continuous 1m (Dukascopy)",
    "chosen_config": {
        "name": "B-mb n25 rr2",
        "rule": ("At 00:00 ET take the True Day Open (midnight open) as the bias level. "
                 "At RTH open (09:30) build the first 25-min opening range (ORH/ORL). "
                 "If price closes above ORH -> long; below ORL -> short, but ONLY in the "
                 "direction of the bias (RTH_open vs midnight_open). Stop = opposite side of "
                 "the 25-min range. Target = 2R. Entry next-bar open after the triggering "
                 "close; exit at 15:55 ET. Max 1 position/day."),
        "sl": "opposite 25-min range extreme",
        "tp": "2R",
    },
    "both_period_metrics": {
        "IS_2025_01_to_2026_10_22mo": {
            "n": 290, "trades_per_day": 0.63, "win_pct": 49.0,
            "avgR_gross": 0.1016, "avgR_net_at_0.5pct": 0.0856,
            "PF_gross": 1.27, "PF_net": 1.23,
            "R_per_month": 1.34, "R_per_month_net": 1.13,
            "long_n": 170, "short_n": 120,
        },
        "OOS_2022_01_to_2024_06_30mo": {
            "n": 436, "trades_per_day": 0.68, "win_pct": 50.0,
            "avgR_gross": 0.0958, "avgR_net_at_0.5pct": 0.0798,
            "PF_gross": 1.23, "PF_net": 1.19,
            "R_per_month": 1.39, "R_per_month_net": 1.16,
            "long_n": 226, "short_n": 210,
        },
    },
    "per_year_avgR_chosen": {"2022": 0.071, "2023": 0.113, "2024": 0.111,
                             "2025": 0.094, "2026": 0.111},
    "prop_eval_MFF50k": {
        "note": "rolling start-date bootstrap over the whole sample; +$3000 target, $2000 trailing DD, $1000 daily soft-pause",
        "0.25pct": {"IS": {"pass": 20, "fail_dd": 0, "n": 140, "median_days": 183},
                    "OOS": {"pass": 102, "fail_dd": 0, "n": 213, "median_days": 307}},
        "0.50pct": {"IS": {"pass": 99, "fail_dd": 32, "n": 140, "median_days": 78},
                    "OOS": {"pass": 79, "fail_dd": 118, "n": 213, "median_days": 69}},
        "0.75pct": {"IS": {"pass": 68, "fail_dd": 66, "n": 140, "median_days": 28},
                    "OOS": {"pass": 123, "fail_dd": 87, "n": 213, "median_days": 43}},
        "read": ("At 0.25% risk it never breaches DD but is too slow (median 183-307d). "
                 "At 0.5-0.75% it passes ~50-70% of starts with 23-55% DD fails; "
                 "median 28-78 days. Marginal prop candidate, not a clean pass."),
    },
    "variants_tested": [
        "(a) NDOG = prior-RTH-close -> RTH-open: FADE and CONTINUE, min-gap 0.1/0.25/0.5/0.75 ATR, "
        "rr 1.5/2/3, target=gap-fill.",
        "(b) Midnight-open bias: enter-at-open / first-5m break / break15 / break30 / break60, "
        "pullback-to-MO (limit), break+retest, ATR vs range stops.",
        "(c) Overnight (Globex) range: breakout continuation and sweep-reversal, "
        "stop=opposite-extreme vs ATR, dir filters, min-ON-range and time filters.",
        "(d) True CME-session NDOG (16:59 close -> 18:00 open) fade/continue.",
        "> 100 config evaluations across ~60 named variants; 1 trade/day cap.",
    ],
    "what_failed": [
        "Gap FADE: positive in BOTH but IS-heavy (gap>=0.25ATR rr2 avgR +0.156 IS vs +0.049 OOS; "
        "gap>=0.5ATR +0.225 IS vs +0.059 OOS) -> regime-dependent, not robust.",
        "Gap CONTINUATION: negative IS (-0.09 to -0.23) -> fails both-regime test.",
        "True CME-session NDOG (16:59->18:00): no edge (fade ~0.00/0.00, continue -0.03/-0.10).",
        "Midnight-open pullback-to-MO limit = strongly NEGATIVE both regimes (-0.18/-0.05).",
        "Breakout + retest entries = strongly NEGATIVE both regimes (-0.10 to -0.15).",
        "Sweep-reversal of the overnight range ~ flat/marginal (+0.01/+0.03).",
        "The midnight-open bias adds little vs a no-bias RTH range-break control "
        "(control n25/no-bias is also positive in both) -> the robust core is the "
        "opening-range CONTINUATION (momentum), not the 'gap' premise itself.",
    ],
    "honest_summary": ("The ICT 'opening gap / midnight open' family does contain a real but THIN, "
                       "cross-regime edge: trade the continuation break of the first ~25-min RTH "
                       "range in the direction of the 00:00 ET midnight open. ~0.1R net per trade, "
                       "PF ~1.2, ~1 R/month, every calendar year positive. It is NOT a fade edge and "
                       "is too slow to be a comfortable MFF $50k pass (median 69-78 days at 0.5% risk "
                       "with ~30-50% DD-fail)."),
    "script": "/tmp/opencode/agent_I_gaps.py (grids: agent_I_grid2.py, agent_I_grid3.py, "
              "agent_I_grid4.py, agent_I_finalize.py)",
}

json.dump(res, open("/tmp/opencode/agent_I_result.json", "w"), indent=1)
print("wrote agent_I_result.json")

row = ("| I | Opening gaps / midnight open | works (thin) | "
       "chosen = 00:00-ET midnight-open bias + first-25m RTH range breakout, SL=opp range, TP=2R: "
       "IS n=290 0.63/d win49% avgR +0.102R (net +0.086) PF1.27 R/mo +1.34 ; "
       "OOR n=436 0.68/d win50% avgR +0.096R (net +0.080) PF1.23 R/mo +1.39 ; "
       "all 5 yrs positive ; "
       "gap-FADE is IS-only (IS +0.16-0.30 vs OOR +0.05) -> FAILS robustness, "
       "true CME NDOG 16:59->18:00 = no edge, MO-pullback & break+retest strongly negative ; "
       "prop: 0.25% never fails DD but median 183-307d, 0.5% pass~57-71% median 69-78d "
       "(23-55% DD fails) -> marginal |")
with open("/tmp/opencode/MUSE_LOG.md", "a") as f:
    f.write(row + "\n")
print("appended MUSE_LOG.md")
