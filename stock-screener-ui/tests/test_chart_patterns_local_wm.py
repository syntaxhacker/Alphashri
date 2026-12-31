"""Parity and policy tests for the shared local W / Inverse-W scanner.

The MNQ report artifacts are the oracle. ``events.csv`` was regenerated
mid-task (2026-12-19) with the improved policy - ``min_span=4``, the central
pivot as neckline with a wick tolerance, ``+2`` confirmation-delay grace and
``outer_pct_max=0.35`` - so the improved-settings test reproduces the
*current* CSV. The legacy expectations (``min_span=6``, exact-equality
neckline, no grace, outer 0.20) are pinned from the pre-regeneration oracle,
which this module reproduced exactly before the other lane overwrote it.

The report directory is tracked test data but is not checked out in every
worktree (sparse checkout), so the module skips when the artifacts are absent.

Causal contract: the enriched record is emitted at the confirmation close, so
every field must be decidable from bars <= conf. The post-confirmation hold is
therefore a quality flag on the confirmation close's clearance beyond the
neckline (``post_confirm_close`` is that close), not a gate; ``events.csv`` was
generated while the next-bar hold still gated ``chart_gate_pass``, so its
``charted`` column is checked as the causal gate plus that next-bar hold.
"""

from __future__ import annotations

import functools
from collections import Counter
from pathlib import Path

import pandas as pd
import pytest

from chart_patterns import features as F
from chart_patterns.local_wm import QUALITY_TIERS, _quality_key, quality_tier_for, scan_local_wm

IST = "Asia/Kolkata"
START = pd.Timestamp("2026-12-01 00:00", tz=IST)
TFS = ("5m", "15m", "30m", "60m")
REPORT = Path(__file__).resolve().parents[1] / "reports" / "MNQ_W_PATTERN"
DATA = REPORT / "data"
EVENTS_CSV = REPORT / "events.csv"

pytestmark = [
    pytest.mark.unit,
    pytest.mark.skipif(
        not EVENTS_CSV.exists() or not DATA.is_dir(),
        reason="MNQ report artifacts not checked out (reports/ is optional test data)",
    ),
]

# Legacy policy (the pre-regeneration events.csv, verified exact).
LEGACY_COUNTS = {
    "5m": {"W": 59, "Inverse W": 61},
    "15m": {"W": 22, "Inverse W": 21},
    "30m": {"W": 12, "Inverse W": 11},
    "60m": {"W": 4, "Inverse W": 6},
}
# Re-pinned for the causal gate (compact + envelope + Inverse-W outer
# symmetry): the previous pin was the look-ahead gate that also required the
# close of bar conf+1.
LEGACY_CHARTED_GRADES = {"A+": 2, "A": 46, "B": 33, "C": 2, "D": 23}
# min_span=4 with the legacy neckline/grace: totals and 4/5-bar paired spans.
MIN4_LEGACY_TOTALS = {"5m": 141, "15m": 48, "30m": 26, "60m": 11}
MIN4_SPAN45_COUNTS = {"5m": 30, "15m": 7, "30m": 5, "60m": 1}

# Current events.csv (improved policy, 2026-12-19 regeneration).
IMPROVED = dict(min_span=4, neckline_tol="auto", conf_delay_grace=2, outer_pct_max=0.35)
IMPROVED_COUNTS = {
    "5m": {"W": 69, "Inverse W": 62},
    "15m": {"W": 15, "Inverse W": 21},
    "30m": {"W": 11, "Inverse W": 9},
    "60m": {"W": 5, "Inverse W": 5},
}
# The CSV's charted set still reflects the old next-bar hold; chart_gate_pass
# is now the causal gate (compact + envelope + Inverse-W outer symmetry) and
# the hold is reported as a quality flag only.


@functools.lru_cache(maxsize=None)
def _frame(tf: str) -> pd.DataFrame:
    df = pd.read_csv(DATA / f"MNQ_{tf}_UTC.csv", index_col=0, parse_dates=True)
    df.index = pd.to_datetime(df.index, utc=True).tz_convert(IST)
    return F.normalize_ohlcv(df.rename(columns=str.lower))


@functools.lru_cache(maxsize=None)
def _utc_frame(tf: str) -> pd.DataFrame:
    return pd.read_csv(DATA / f"MNQ_{tf}_UTC.csv", index_col=0, parse_dates=True).rename(
        columns=str.lower
    )


@functools.lru_cache(maxsize=None)
def _events() -> pd.DataFrame:
    return pd.read_csv(EVENTS_CSV)


@functools.lru_cache(maxsize=None)
def _scan(
    tf: str,
    *,
    min_span: int = 4,
    neckline_tol: float | str | None = None,
    conf_delay_grace: int = 0,
    outer_pct_max: float = 0.20,
    direction: int | None = None,
    variant: str | None = None,
    include_gates: bool = True,
) -> tuple[dict, ...]:
    return tuple(
        scan_local_wm(
            _frame(tf),
            tf,
            min_span=min_span,
            neckline_tol=neckline_tol,
            conf_delay_grace=conf_delay_grace,
            outer_pct_max=outer_pct_max,
            direction=direction,
            variant=variant,
            include_gates=include_gates,
        )
    )


def _key(r: dict) -> tuple:
    return (r["variant"], r["b1_time"], r["p_time"], r["b2_time"], r["conf_time"])


def _csv_key(row) -> tuple:
    return (row["variant"], row["b1_time"], row["p_time"], row["b2_time"], row["conf_time"])


def _after_start(records) -> list[dict]:
    return [r for r in records if pd.Timestamp(r["conf_time"]) >= START]


def _csv_records(tf: str) -> dict[tuple, object]:
    ev = _events()
    return {_csv_key(row): row for _, row in ev[ev.tf == tf].iterrows()}


def _assert_causal_hold(tf: str, r: dict) -> None:
    """The reported hold uses only bars <= conf: the confirmation close's
    clearance beyond the neckline, never the next bar's close."""
    assert r["post_confirm_close"] == r["conf_close"]
    df = _frame(tf)
    conf = r["conf"]
    tol = max(0.0005 * r["neck"], 0.1 * F.atr_value(df.iloc[: conf + 1]))
    expected = (
        r["conf_close"] - r["neck"] >= tol
        if r["direction"] == 1
        else r["neck"] - r["conf_close"] >= tol
    )
    assert r["post_hold_pass"] == bool(expected)


def _find(records, *, variant: str, b1: str, p: str, b2: str, conf: str | None = None):
    return [
        r
        for r in records
        if r["variant"] == variant
        and r["b1_time"].startswith(b1)
        and r["p_time"].startswith(p)
        and r["b2_time"].startswith(b2)
        and (conf is None or r["conf_time"].startswith(conf))
    ]


@pytest.mark.parametrize("tf", TFS)
def test_improved_policy_reproduces_current_events_csv(tf):
    got = {_key(r): r for r in _after_start(_scan(tf, **IMPROVED))}
    exp = _csv_records(tf)
    assert set(got) == set(exp)
    assert Counter(k[0] for k in got) == Counter(IMPROVED_COUNTS[tf])
    for key, r in got.items():
        e = exp[key]
        # events.csv was generated while the next-bar hold still gated the
        # record. chart_gate_pass is now the causal gate: every input is a bar
        # at or before the confirmation (no c[conf+1]).
        _causal_gate = bool(
            e.compact_gate_pass and e.envelope_pass
            and (e.variant == "W" or e.outer_gate_pass)
        )
        assert bool(r["chart_gate_pass"]) == _causal_gate, key
        # The oracle's charted column is the old look-ahead gate; it must be
        # exactly the causal gate plus the next-bar hold.
        assert bool(e.chart_gate_pass) == bool(_causal_gate and e.post_hold_pass), key
        assert bool(e.charted) == bool(e.chart_gate_pass), key
        assert r["quality_grade"] == e.quality_grade, key
        for field in (
            "neck", "neck_overshoot", "depth", "depth_pct", "sim_pct",
            "min_side_frac", "diff_depth", "leg_l", "leg_r", "leg_symmetry",
            "paired_span", "outer_span", "outer_leg", "conf_horizon",
            "conf_delay", "L_frac", "R_frac", "outer_diff", "outer_pct",
            "span_bars", "max_gap_hours", "quality_score", "quality_raw_score",
            "avg_wick", "max_wick", "conf_close", "target", "L_price",
            "R_price", "b1_price", "p_price", "b2_price",
        ):
            assert r[field] == pytest.approx(float(e[field]), abs=1e-9), (key, field)
        for flag in ("outer_gate_pass", "compact_gate_pass", "envelope_pass",
                     "wick_dominated"):
            assert bool(r[flag]) == bool(e[flag]), (key, flag)
        _assert_causal_hold(tf, r)


def test_improved_policy_charted_quality_distribution():
    charted = [
        r
        for tf in TFS
        for r in _after_start(_scan(tf, **IMPROVED))
        if r["chart_gate_pass"]
    ]
    expected = Counter(
        e.quality_grade
        for _, e in _events().iterrows()
        if e.compact_gate_pass and e.envelope_pass
        and (e.variant == "W" or e.outer_gate_pass)
    )
    assert Counter(r["quality_grade"] for r in charted) == expected


def test_legacy_settings_pinned_counts_and_quality():
    # events.csv now holds the improved policy, so the legacy event set is
    # pinned from the pre-regeneration oracle this module reproduced exactly;
    # grades use the current quality formula.
    for tf in TFS:
        recs = _after_start(_scan(tf, min_span=6))
        assert Counter(r["variant"] for r in recs) == Counter(LEGACY_COUNTS[tf])
    charted = [
        r for tf in TFS for r in _after_start(_scan(tf, min_span=6)) if r["chart_gate_pass"]
    ]
    assert Counter(r["quality_grade"] for r in charted) == Counter(LEGACY_CHARTED_GRADES)


@pytest.mark.parametrize("tf", TFS)
def test_gate_flags_are_consistent(tf):
    for r in _after_start(_scan(tf, **IMPROVED)):
        expected = bool(
            r["compact_gate_pass"]
            and r["envelope_pass"]
            and (r["direction"] == 1 or r["outer_gate_pass"])
        )
        assert r["chart_gate_pass"] == expected
        _assert_causal_hold(tf, r)
        if r["wick_dominated"]:
            assert r["quality_grade"] == "D"
            assert r["quality_score"] <= 49


@pytest.mark.parametrize("tf", TFS)
def test_span_4_and_5_events_appear_at_min_span_4(tf):
    r4 = _after_start(_scan(tf, min_span=4))
    r6 = _after_start(_scan(tf, min_span=6))
    assert len(r4) == MIN4_LEGACY_TOTALS[tf]
    assert all(r["paired_span"] >= 6 for r in r6)
    assert len([r for r in r4 if r["paired_span"] in (4, 5)]) == MIN4_SPAN45_COUNTS[tf]
    assert {_key(r) for r in r4} - {_key(r) for r in r6}


def test_min_span_4_includes_the_dec_7_confirmed_w():
    hits = _find(
        _after_start(_scan("5m", min_span=4)),
        variant="W",
        b1="2026-12-07 11:30",
        p="2026-12-07 11:40",
        b2="2026-12-07 11:50",
        conf="2026-12-07 12:15",
    )
    assert len(hits) == 1
    assert hits[0]["paired_span"] == 4
    assert hits[0]["conf_close"] == pytest.approx(26771.75)


@pytest.mark.parametrize(
    "b1,p,b2,conf,close,extra",
    [
        # span-4 W (only eligible at min_span=4)
        ("2026-12-07 11:30", "2026-12-07 11:40", "2026-12-07 11:50",
         "2026-12-07 12:15", 26771.75, {"paired_span": 4}),
        # neckline wick: the span high is a wick 5.25 above P, not a pivot
        ("2026-12-07 23:00", "2026-12-07 23:15", "2026-12-07 23:30",
         "2026-12-07 23:40", 26480.25, {"neck_overshoot": 5.25}),
        # confirmation 13 bars after B2: one past max(12, paired_span)
        ("2026-12-08 05:30", "2026-12-08 06:05", "2026-12-08 06:30",
         "2026-12-08 07:35", 26593.5, {"conf_delay": 13}),
    ],
)
def test_improved_policy_charts_real_cases(b1, p, b2, conf, close, extra):
    hits = _find(
        _after_start(_scan("5m", **IMPROVED)), variant="W", b1=b1, p=p, b2=b2, conf=conf
    )
    assert len(hits) == 1
    r = hits[0]
    assert r["chart_gate_pass"] is True
    assert r["conf_close"] == pytest.approx(close)
    for field, value in extra.items():
        assert r[field] == pytest.approx(value), field


def test_improved_cases_were_rejected_by_the_legacy_rules():
    legacy = _after_start(_scan("5m", min_span=4))
    # neckline wick: no legacy event at all for that triple
    assert not _find(legacy, variant="W", b1="2026-12-07 23:00",
                     p="2026-12-07 23:15", b2="2026-12-07 23:30")
    # delay 13: the event exists but fails the compact gate
    hit = _find(legacy, variant="W", b1="2026-12-08 05:30",
                p="2026-12-08 06:05", b2="2026-12-08 06:30")
    assert len(hit) == 1
    assert hit[0]["chart_gate_pass"] is False


def test_outer_pct_max_035_accepts_the_december_iw_case():
    hi = {_key(r): r for r in _after_start(_scan("60m", **IMPROVED))}
    lo = {
        _key(r): r
        for r in _after_start(_scan("60m", **{**IMPROVED, "outer_pct_max": 0.20}))
    }
    key = (
        "Inverse W",
        "2026-12-15 12:30:00+05:30",
        "2026-12-15 15:30:00+05:30",
        "2026-12-15 18:30:00+05:30",
        "2026-12-15 20:30:00+05:30",
    )
    assert hi[key]["outer_pct"] == pytest.approx(0.234)
    assert hi[key]["outer_gate_pass"] is True
    assert hi[key]["chart_gate_pass"] is True
    assert lo[key]["outer_gate_pass"] is False
    assert lo[key]["chart_gate_pass"] is False
    assert {k for k in hi if hi[k]["outer_gate_pass"] != lo[k]["outer_gate_pass"]} == {key}


@pytest.mark.parametrize("outer_pct", [0.234, 0.302])
def test_improved_policy_accepts_december_iw_cases_if_present(outer_pct):
    hits = [
        (tf, r)
        for tf in TFS
        for r in _after_start(_scan(tf, **IMPROVED))
        if r["variant"] == "Inverse W" and abs(r["outer_pct"] - outer_pct) <= 0.0015
    ]
    if not hits:
        pytest.skip(f"no Inverse W with outer_pct ~= {outer_pct} in the current data")
    for tf, r in hits:
        assert r["outer_gate_pass"] is True
        strict = {
            _key(x): x
            for x in _after_start(_scan(tf, **{**IMPROVED, "outer_pct_max": 0.20}))
        }
        assert strict[_key(r)]["outer_gate_pass"] is False


def test_direction_and_variant_filters():
    both = _scan("60m", min_span=6)
    w = _scan("60m", min_span=6, direction=1)
    iw = _scan("60m", min_span=6, direction=-1)
    assert {_key(r) for r in w} | {_key(r) for r in iw} == {_key(r) for r in both}
    assert all(r["variant"] == "W" for r in w)
    assert all(r["variant"] == "Inverse W" for r in iw)
    assert {_key(r) for r in _scan("60m", min_span=6, variant="W")} == {_key(r) for r in w}
    assert {_key(r) for r in _scan("60m", min_span=6, variant="Inverse W")} == {
        _key(r) for r in iw
    }
    assert _scan("60m", min_span=6, direction=1, variant="Inverse W") == ()
    with pytest.raises(ValueError):
        scan_local_wm(_frame("60m"), "60m", direction=0)
    with pytest.raises(ValueError):
        scan_local_wm(_frame("60m"), "60m", neckline_tol=-1)
    with pytest.raises(ValueError):
        scan_local_wm(_frame("60m"), "60m", conf_delay_grace=-1)
    with pytest.raises(ValueError):
        scan_local_wm(_frame("60m"), "60m", outer_pct_max=-0.1)


def test_raw_stage_without_gates():
    raw = _scan("60m", min_span=6, include_gates=False)
    enriched = _scan("60m", min_span=6)
    assert raw
    assert {_key(r) for r in enriched} <= {_key(r) for r in raw}
    assert all("chart_gate_pass" not in r for r in raw)
    assert all("R_idx" not in r for r in raw)


def test_utc_input_emits_ist_times():
    utc = _utc_frame("60m")
    assert str(utc.index.tz) == "UTC"
    got = scan_local_wm(utc, "60m", min_span=6)
    ist = _scan("60m", min_span=6)
    assert [_key(r) for r in got] == [_key(r) for r in ist]
    assert all(r["conf_time"].endswith("+05:30") for r in got)


def test_legacy_neckline_is_the_span_extreme():
    df = _frame("60m")
    h = df["high"].to_numpy(float)
    l = df["low"].to_numpy(float)
    raw = _scan("60m", min_span=6, include_gates=False)
    assert raw
    for r in raw:
        b1, b2, p = r["b1"], r["b2"], r["p"]
        if r["direction"] == 1:
            extreme, pivot = float(h[b1:b2 + 1].max()), float(h[p])
        else:
            extreme, pivot = float(l[b1:b2 + 1].min()), float(l[p])
        assert pivot == extreme
        assert r["neck"] == pytest.approx(round(extreme, 2))
        assert r["neck_overshoot"] == pytest.approx(0.0)


def test_improved_neckline_tolerates_a_wick_above_the_central_pivot():
    raw = _after_start(_scan("5m", **IMPROVED))
    wick = [r for r in raw if r["neck_overshoot"] > 0]
    assert wick
    hit = _find(wick, variant="W", b1="2026-12-07 23:00",
                p="2026-12-07 23:15", b2="2026-12-07 23:30", conf="2026-12-07 23:40")
    assert len(hit) == 1
    assert hit[0]["neck_overshoot"] == pytest.approx(5.25)


def test_empty_and_short_frames_return_no_events():
    assert scan_local_wm(pd.DataFrame(), "5m") == []
    assert scan_local_wm(_frame("60m").iloc[:10], "60m") == []


def test_quality_key_orders_by_geometry():
    better = {"min_side_frac": 0.8, "sim_pct": 1.0, "leg_symmetry": 0.5, "depth": 10.0}
    worse = {"min_side_frac": 0.7, "sim_pct": 0.5, "leg_symmetry": 1.0, "depth": 20.0}
    assert _quality_key(better) == (0.8, -1.0, 0.5, 10.0)
    assert _quality_key(better) > _quality_key(worse)


def test_pair_arrays_match_the_capped_enumeration():
    import chart_patterns.local_wm as lw

    pivots = [0, 3, 7, 50, 120, 180, 400]
    assert list(zip(*lw._pair_arrays(pivots, 100))) == list(
        lw._capped_pairs(pivots, 100)
    )


def test_pair_prefilter_never_drops_an_event(monkeypatch):
    """The vectorised necessary-condition filter must be exactly transparent."""
    import chart_patterns.local_wm as lw

    df = _frame("60m")
    fast = lw.scan_local_wm(df, "60m", min_span=6)
    monkeypatch.setattr(
        lw,
        "_prefilter_pairs",
        lambda pivots, mids, *a, **k: list(lw._capped_pairs(pivots, lw._PAIR_SPAN_CAP)),
    )
    slow = lw.scan_local_wm(df, "60m", min_span=6)
    assert fast == slow


@pytest.mark.parametrize(
    "score,wick_dominated,grade,tier,meaning",
    [
        (100, False, "A+", "PLATINUM", "tight, symmetric, clean-wick"),
        (90, False, "A+", "PLATINUM", "tight, symmetric, clean-wick"),
        (89, False, "A", "GOLD", "strong geometry"),
        (80, False, "A", "GOLD", "strong geometry"),
        (79, False, "B", "STANDARD", "clean tradable structure"),
        (65, False, "B", "STANDARD", "clean tradable structure"),
        (64, False, "C", "WEAK", "loose/marginal"),
        (50, False, "C", "WEAK", "loose/marginal"),
        (49, False, "D", "REJECT", "wick-dominated or poor geometry"),
        (94, True, "D", "REJECT", "wick-dominated or poor geometry"),
        (90, True, "D", "REJECT", "wick-dominated or poor geometry"),
    ],
)
def test_quality_tier_for_thresholds_and_wick_override(score, wick_dominated, grade, tier, meaning):
    got = quality_tier_for(score, wick_dominated)
    expected_score = min(score, 49) if wick_dominated else score
    assert got == {
        "quality_score": expected_score,
        "quality_grade": grade,
        "quality_tier": tier,
        "quality_label": meaning,
        "quality_badge": f"{tier} · {expected_score}/100 ({grade})",
    }
    assert QUALITY_TIERS[grade] == {
        "tier": tier, "meaning": meaning,
        "min_score": 90 if grade == "A+" else 80 if grade == "A"
        else 65 if grade == "B" else 50 if grade == "C" else 0,
    }


def test_quality_tier_matches_grade_on_all_records():
    seen = set()
    for tf in TFS:
        for r in _after_start(_scan(tf, **IMPROVED)):
            spec = QUALITY_TIERS[r["quality_grade"]]
            assert r["quality_tier"] == spec["tier"], r["quality_grade"]
            assert r["quality_label"] == spec["meaning"], r["quality_grade"]
            assert quality_tier_for(r["quality_raw_score"], r["wick_dominated"]) == {
                "quality_score": r["quality_score"],
                "quality_grade": r["quality_grade"],
                "quality_tier": r["quality_tier"],
                "quality_label": r["quality_label"],
                "quality_badge": (
                    f"{r['quality_tier']} · {r['quality_score']}/100 ({r['quality_grade']})"
                ),
            }
            seen.add(r["quality_grade"])
    assert seen


def test_wick_dominated_records_are_reject():
    wick = [
        r for tf in TFS for r in _after_start(_scan(tf, **IMPROVED))
        if r["wick_dominated"]
    ]
    assert wick
    for r in wick:
        assert r["quality_grade"] == "D"
        assert r["quality_tier"] == "REJECT"
        assert r["quality_score"] <= 49
