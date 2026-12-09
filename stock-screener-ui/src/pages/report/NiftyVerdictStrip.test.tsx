// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as palette from "@/ui/palette";

vi.mock("@/state/auth", () => ({ fetchWithAuth: vi.fn() }));

import { normalizeReport } from "@/api/reportNifty";
import { UIProvider } from "@/ui";
import {
  NiftyVerdictStrip,
  REGIME_LABELS,
  VERDICT_DASH,
  controlAccent,
  controlDetail,
  controlHint,
  controlLabel,
  fmtVerdictChange,
  fmtVerdictNum,
  fmtVerdictOi,
  regimeAccent,
  regimeDetail,
  resolveRegimeLabel,
  strengthAccent,
  vixAccent,
} from "./NiftyVerdictStrip";
import type {
  NiftyControlBlock,
  NiftyPremiumEdge,
  NiftyRegimeBlock,
} from "@/types/niftyReport";

afterEach(cleanup);

describe("normalizeReport verdict blocks (snake_case -> typed, null-safe)", () => {
  const raw = {
    mode: "live",
    control: {
      verdict: "call_writers",
      ce_doi: 5_530_000,
      pe_doi: -1_200_000,
      atm_ce_iv: 12.5,
      atm_pe_iv: 13.1,
      skew: -2.4,
      gex_regime: "short",
    },
    regime: {
      verdict: "range_sell_premium",
      range_pts: 180,
      range_baseline_pts: 210,
      range_pct: 0.7,
      rv: 11.2,
      iv: 12.4,
      straddle_open: 150,
      straddle_now: 120,
      straddle_pct: -20,
    },
    vix: {
      ltp: 13.45,
      prev_close: 13.8,
      change_pct: -2.54,
      day_high: 13.9,
      day_low: 13.2,
    },
    strength: {
      verdict: "strong",
      score: 72.5,
      ema20: 25700,
      ema50: 25600,
      rsi: 61.3,
      pos_in_range: 0.8,
    },
  };

  test("maps every control/regime/vix/strength field", () => {
    const rep = normalizeReport(raw as Record<string, unknown>);
    expect(rep.control).toEqual({
      verdict: "call_writers",
      ce_doi: 5_530_000,
      pe_doi: -1_200_000,
      atm_ce_iv: 12.5,
      atm_pe_iv: 13.1,
      put_skew: -2.4,
      skew: -2.4,
      gex_regime: "short",
      flow_bias: null,
      flow_reason: null,
      build_side: null,
      spot_change: null,
    });
    expect(rep.regime?.verdict).toBe("range_sell_premium");
    expect(rep.regime?.straddle_pct).toBe(-20);
    expect(rep.vix).toEqual({
      ltp: 13.45,
      prev_close: 13.8,
      change_pct: -2.54,
      day_high: 13.9,
      day_low: 13.2,
    });
    expect(rep.strength?.verdict).toBe("strong");
    expect(rep.strength?.rsi).toBe(61.3);
  });

  test("accepts camelCase keys too", () => {
    const rep = normalizeReport({
      control: { verdict: "put_writers", ceDoi: 1, peDoi: 2, gexRegime: "long" },
      regime: { rangePts: 10, rangeBaselinePts: 20, straddlePct: 5 },
      vix: { changePct: 1.1, dayHigh: 2, dayLow: 1 },
      strength: { posInRange: 0.5 },
    } as Record<string, unknown>);
    expect(rep.control?.verdict).toBe("put_writers");
    expect(rep.control?.ce_doi).toBe(1);
    expect(rep.regime?.range_pts).toBe(10);
    expect(rep.vix?.change_pct).toBe(1.1);
    expect(rep.strength?.pos_in_range).toBe(0.5);
  });

  test("accepts buyer and neutral OI-build verdicts", () => {
    for (const verdict of [
      "put_buyers",
      "call_buyers",
      "net_put_build",
      "net_call_build",
    ]) {
      const rep = normalizeReport({
        control: { verdict },
      } as Record<string, unknown>);
      expect(rep.control?.verdict).toBe(verdict);
    }
  });

  test("accepts the direction-agnostic trend regime", () => {
    const rep = normalizeReport({
      regime: { verdict: "trend" },
    } as Record<string, unknown>);
    expect(rep.regime?.verdict).toBe("trend");
  });

  test("absent or empty blocks stay undefined", () => {
    const rep = normalizeReport({ mode: "live" } as Record<string, unknown>);
    expect(rep.control).toBeUndefined();
    expect(rep.regime).toBeUndefined();
    expect(rep.vix).toBeUndefined();
    expect(rep.strength).toBeUndefined();
    const empty = normalizeReport({
      control: {},
      regime: {},
      vix: {},
      strength: {},
    } as Record<string, unknown>);
    expect(empty.control).toBeUndefined();
    expect(empty.vix).toBeUndefined();
  });

  test("partial block -> unknown verdict is null, missing fields are null", () => {
    const rep = normalizeReport({
      control: { verdict: "bogus", ce_doi: 1000 },
      regime: { verdict: "TREND_BUY" },
      strength: {},
    } as Record<string, unknown>);
    expect(rep.control?.verdict).toBeNull();
    expect(rep.control?.ce_doi).toBe(1000);
    expect(rep.control?.pe_doi).toBeNull();
    expect(rep.control?.skew).toBeNull();
    expect(rep.regime?.verdict).toBe("trend_buy");
    expect(rep.regime?.range_pts).toBeNull();
    expect(rep.strength).toBeUndefined();
  });

  test("non-finite / empty-string numbers become null", () => {
    const rep = normalizeReport({
      vix: { ltp: "abc", prev_close: "", change_pct: NaN, day_high: null },
    } as Record<string, unknown>);
    expect(rep.vix).toEqual({
      ltp: null,
      prev_close: null,
      change_pct: null,
      day_high: null,
      day_low: null,
    });
  });
});

describe("verdict formatting helpers", () => {
  test("regimeDetail carries the vol vote and the straddle's move from open", () => {
    const detail = regimeDetail({
      verdict: "range_sell_premium",
      range_pts: 180,
      range_baseline_pts: 210,
      range_pct: 0.7,
      rv: 12.5,
      iv: 15,
      straddle_open: 150,
      straddle_now: 120,
      straddle_pct: -20,
    });
    expect(detail).toContain("180 vs ~210 pts");
    expect(detail).toContain("RV 12.50 / IV 15.00");
    expect(detail).toContain("straddle -20.00%");
    expect(detail).toContain("Δ -30.00 pts");
  });

  test("regimeDetail omits the RV/IV and Δ clauses when inputs are absent", () => {
    const detail = regimeDetail(null);
    expect(detail).toContain("— vs ~— pts");
    expect(detail).toContain("straddle —%");
    expect(detail).not.toContain("RV");
    expect(detail).not.toContain("Δ");
  });

  test("fmtVerdictNum groups (Indian) and dashes absent values", () => {
    expect(fmtVerdictNum(5_530_000)).toBe("55,30,000");
    expect(fmtVerdictNum(-1_200_000)).toBe("-12,00,000");
    expect(fmtVerdictNum(-2.4, 2)).toBe("-2.40");
    expect(fmtVerdictNum(72.5, 1)).toBe("72.5");
    expect(fmtVerdictNum(null)).toBe(VERDICT_DASH);
    expect(fmtVerdictNum(undefined, 2)).toBe(VERDICT_DASH);
    expect(fmtVerdictNum(NaN)).toBe(VERDICT_DASH);
  });

  test("fmtVerdictChange always signs, dashes absent values", () => {
    expect(fmtVerdictChange(2.5)).toBe("+2.50");
    expect(fmtVerdictChange(-2.54)).toBe("-2.54");
    expect(fmtVerdictChange(0)).toBe("0.00");
    expect(fmtVerdictChange(null)).toBe(VERDICT_DASH);
  });

  test("fmtVerdictOi compacts millions/thousands and dashes absent values", () => {
    expect(fmtVerdictOi(5_530_000)).toBe("+5.5M");
    expect(fmtVerdictOi(-1_200_000)).toBe("-1.2M");
    expect(fmtVerdictOi(44_000)).toBe("+44K");
    expect(fmtVerdictOi(1_000)).toBe("+1,000");
    expect(fmtVerdictOi(null)).toBe(VERDICT_DASH);
  });

  test("controlDetail names the chain as the ΔOI source", () => {
    expect(
      controlDetail({
        verdict: "call_writers",
        ce_doi: 5_530_000,
        pe_doi: -1_200_000,
        atm_ce_iv: 12.5,
        atm_pe_iv: 13.1,
        skew: -2.4,
        gex_regime: "short",
      }),
    ).toBe("ΔOI (chain) C +5.5M P -1.2M · skew -2.40");
    expect(controlDetail(null)).toBe("ΔOI (chain) C — P — · skew —");
  });
});

describe("resolveRegimeLabel (trend_buy follows the live RV/IV vote)", () => {
  const block = (rv: number | null, iv: number | null): NiftyRegimeBlock => ({
    verdict: "trend_buy",
    range_pts: null,
    range_baseline_pts: null,
    range_pct: null,
    rv,
    iv,
    straddle_open: null,
    straddle_now: null,
    straddle_pct: null,
  });

  test("rv > iv keeps the buy-premium read", () => {
    expect(resolveRegimeLabel("trend_buy", block(15.0, 12.5))).toBe(
      "BUY PREMIUM · RV > IV",
    );
  });

  test("iv > rv reuses the sell-premium vocabulary (premium-rich tape)", () => {
    expect(resolveRegimeLabel("trend_buy", block(12.5, 15.0))).toBe(
      "SELL PREMIUM · IV > RV",
    );
  });

  test("tied or absent vote falls back to TREND", () => {
    expect(resolveRegimeLabel("trend_buy", block(12.5, 12.5))).toBe("TREND");
    expect(resolveRegimeLabel("trend_buy", block(null, 15.0))).toBe("TREND");
    expect(resolveRegimeLabel("trend_buy", block(12.5, null))).toBe("TREND");
    expect(resolveRegimeLabel("trend_buy", null)).toBe("TREND");
  });

  test("other verdicts keep the static mapping", () => {
    expect(resolveRegimeLabel("range_sell_premium", block(15.0, 12.5))).toBe(
      "SELL PREMIUM",
    );
    expect(resolveRegimeLabel("neutral", block(15.0, 12.5))).toBe("NEUTRAL");
    expect(resolveRegimeLabel("trend", block(15.0, 12.5))).toBe("TREND");
    expect(resolveRegimeLabel(null, block(15.0, 12.5))).toBe(VERDICT_DASH);
  });

  test("the trend verdict has its own label (never blank)", () => {
    expect(REGIME_LABELS.trend).toBe("TREND");
  });
});

describe("control verdict labels", () => {
  test("buyer verdicts name the action, not control", () => {
    expect(controlLabel("put_buyers")).toBe("SESSION · PUT BUYING");
    expect(controlLabel("call_buyers")).toBe("SESSION · CALL BUYING");
  });

  test("the rendered control cell carries the full SESSION label, never a truncated prefix", () => {
    const report = normalizeReport({
      control: {
        verdict: "call_buyers",
        ce_doi: 5_530_000,
        pe_doi: -1_200_000,
        atm_ce_iv: 12.5,
        atm_pe_iv: 13.1,
        skew: -2.4,
        gex_regime: "short",
      },
    } as Record<string, unknown>);
    render(() => <UIProvider><NiftyVerdictStrip report={report} /></UIProvider>);
    const primary = screen.getByTestId("nifty-verdict-control-primary");
    expect(primary).toHaveTextContent("SESSION · CALL BUYING");
    expect(primary.textContent).toBe("SESSION · CALL BUYING");
  });

  test("withheld attribution degrades to an unconfirmed-writer OI-build label", () => {
    expect(controlLabel("net_put_build")).toBe("OI BUILD · WRITER UNCONFIRMED");
    expect(controlLabel("net_call_build")).toBe("OI BUILD · WRITER UNCONFIRMED");
  });

  test("known verdicts keep their existing labels, absent -> dash", () => {
    expect(controlLabel("call_writers")).toBe("SESSION · CALL WRITING");
    expect(controlLabel("put_writers")).toBe("SESSION · PUT WRITING");
    expect(controlLabel("balanced")).toBe("SESSION · BALANCED");
    expect(controlLabel(null)).toBe(VERDICT_DASH);
    expect(controlLabel(undefined)).toBe(VERDICT_DASH);
  });
});

describe("controlHint (backend reason for withheld attribution)", () => {
  const block = (over: Partial<NiftyControlBlock>): NiftyControlBlock => ({
    verdict: "net_call_build",
    ce_doi: 1,
    pe_doi: 1,
    atm_ce_iv: 1,
    atm_pe_iv: 1,
    skew: 1,
    gex_regime: "short",
    ...over,
  });

  test("no_flow says the OI build is real but the participant is unknown", () => {
    expect(controlHint(block({ flow_reason: "no_flow" }))).toBe(
      "No flow evidence in this frame — OI build is real, but buyer/writer is unknown.",
    );
  });

  test("price_conflict names the build side and the contradicting 15m move", () => {
    expect(
      controlHint(
        block({ flow_reason: "price_conflict", build_side: "call", spot_change: 12.5 }),
      ),
    ).toBe("Calls build, but the 15m move (+12.5 pts) contradicts call writers.");
    expect(
      controlHint(
        block({ flow_reason: "price_conflict", build_side: "put", spot_change: -8.4 }),
      ),
    ).toBe("Puts build, but the 15m move (-8.4 pts) contradicts put writers.");
  });

  test("price_conflict omits the move when spot_change is null or non-finite", () => {
    expect(
      controlHint(block({ flow_reason: "price_conflict", build_side: "call", spot_change: null })),
    ).toBe("Calls build, but the 15m move contradicts call writers.");
    expect(
      controlHint(block({ flow_reason: "price_conflict", build_side: "call", spot_change: NaN })),
    ).toBe("Calls build, but the 15m move contradicts call writers.");
  });

  test("price_conflict without a build_side never invents a side", () => {
    const withMove =
      "OI build, but the 15m move (+12.5 pts) contradicts the writer claim.";
    expect(
      controlHint(block({ flow_reason: "price_conflict", build_side: null, spot_change: 12.5 })),
    ).toBe(withMove);
    expect(
      controlHint(block({ flow_reason: "price_conflict", build_side: undefined, spot_change: 12.5 })),
    ).toBe(withMove);
    expect(
      controlHint(block({ flow_reason: "price_conflict", spot_change: 12.5 })),
    ).toBe(withMove);

    for (const hint of [
      withMove,
      controlHint(block({ flow_reason: "price_conflict", build_side: null, spot_change: null })),
    ]) {
      expect(hint).not.toContain("Calls");
      expect(hint).not.toContain("Puts");
      expect(hint).toContain("contradicts the writer claim");
    }
    expect(
      controlHint(block({ flow_reason: "price_conflict", build_side: null, spot_change: null })),
    ).toBe("OI build, but the 15m move contradicts the writer claim.");
  });

  test("confirmed and absent reasons produce no hint", () => {
    expect(controlHint(block({ flow_reason: null }))).toBe("");
    expect(controlHint(block({}))).toBe("");
    expect(controlHint(null)).toBe("");
    expect(controlHint(undefined)).toBe("");
  });

  test("the control cell carries the hint in its title tooltip", () => {
    const report = normalizeReport({
      control: {
        verdict: "net_call_build",
        flow_reason: "no_flow",
        ce_doi: 1,
        pe_doi: 1,
        atm_ce_iv: 1,
        atm_pe_iv: 1,
        skew: 1,
        gex_regime: "short",
      },
    } as Record<string, unknown>);
    render(() => (
      <UIProvider>
        <NiftyVerdictStrip report={report} />
      </UIProvider>
    ));
    expect(screen.getByTestId("nifty-verdict-control")).toHaveAttribute(
      "title",
      expect.stringContaining("No flow evidence in this frame"),
    );
  });
});

describe("verdict accent colours (from palette tokens)", () => {
  test("control: call writers bearish, put writers bullish, else muted", () => {
    expect(controlAccent("call_writers")).toBe(palette.NEGATIVE);
    expect(controlAccent("put_writers")).toBe(palette.POSITIVE);
    expect(controlAccent("balanced")).toBe(palette.TEXT_MUTED);
    expect(controlAccent(null)).toBe(palette.TEXT_MUTED);
  });

  test("control: call buyers bullish, put buyers bearish", () => {
    expect(controlAccent("call_buyers")).toBe(palette.POSITIVE);
    expect(controlAccent("put_buyers")).toBe(palette.NEGATIVE);
  });

  test("control: neutral OI builds stay muted", () => {
    expect(controlAccent("net_call_build")).toBe(palette.TEXT_MUTED);
    expect(controlAccent("net_put_build")).toBe(palette.TEXT_MUTED);
  });

  test("regime: trend positive, range warning, else muted", () => {
    expect(regimeAccent("trend_buy")).toBe(palette.POSITIVE);
    expect(regimeAccent("range_sell_premium")).toBe(palette.WARNING);
    expect(regimeAccent("neutral")).toBe(palette.TEXT_MUTED);
  });

  test("vix: rising warns, falling positive, flat/absent muted", () => {
    expect(vixAccent(2.1)).toBe(palette.WARNING);
    expect(vixAccent(-1.2)).toBe(palette.POSITIVE);
    expect(vixAccent(0)).toBe(palette.TEXT_MUTED);
    expect(vixAccent(null)).toBe(palette.TEXT_MUTED);
  });

  test("strength: strong positive, weak negative, else muted", () => {
    expect(strengthAccent("strong")).toBe(palette.POSITIVE);
    expect(strengthAccent("weak")).toBe(palette.NEGATIVE);
    expect(strengthAccent("neutral")).toBe(palette.TEXT_MUTED);
    expect(strengthAccent(undefined)).toBe(palette.TEXT_MUTED);
  });
});

describe("regimeDetail premium-edge segments", () => {
  const REGIME: NiftyRegimeBlock = {
    verdict: "range_sell_premium",
    range_pts: 180,
    range_baseline_pts: 210,
    range_pct: 0.7,
    rv: 12.5,
    iv: 15,
    straddle_open: 150,
    straddle_now: 120,
    straddle_pct: -20,
  };

  function edge(overrides: Partial<NiftyPremiumEdge> = {}): NiftyPremiumEdge {
    const base: NiftyPremiumEdge = {
      as_of: "2026-11-30T12:00:00+05:30",
      expiry: "2026-11-26",
      dte: 3,
      forward: { value: 25880.5, basis_pts: 9.2, basis_pct: 0.04, strikes_used: 12 },
      vol: {
        atm_iv: 16.4,
        hv30: 16.9,
        iv_hv: 0.97,
        expected_move_pts: null,
        expected_move_pct: null,
        source: "rv_cone_30",
        degraded: false,
      },
      atm: {
        strike: 25900,
        ce_ltp: null,
        pe_ltp: null,
        ce_fair: null,
        pe_fair: null,
        ce_rich_pct: null,
        pe_rich_pct: null,
        straddle_mkt: 219,
        straddle_fair: 183,
        straddle_rich_pct: 20,
      },
      warnings: [],
    };
    return { ...base, ...overrides };
  }

  test("no edge keeps the existing line byte-identical", () => {
    expect(regimeDetail(REGIME)).toBe(
      "180 vs ~210 pts · RV 12.50 / IV 15.00 · straddle -20.00% (Δ -30.00 pts)",
    );
    expect(regimeDetail(REGIME, null)).toBe(regimeDetail(REGIME));
  });

  test("full edge appends HV30/IV-HV and fair in that order, with no F−S segment", () => {
    // F−S is shown once, in the IV panel's premium-edge line; regimeDetail
    // must not restate it even when basis_pts is present.
    const detail = regimeDetail(REGIME, edge());
    expect(detail).toBe(
      "180 vs ~210 pts · RV 12.50 / IV 15.00 · straddle -20.00% (Δ -30.00 pts) · " +
        "HV30 16.90 · IV/HV 0.97 · fair@HV30 183 vs 219 (+20.0%)",
    );
    expect(detail).not.toContain("F−S");
  });

  test("a partial edge omits missing segments but keeps the present ones", () => {
    const partial = edge({
      vol: { ...edge().vol, iv_hv: null },
      atm: { ...edge().atm, straddle_mkt: null },
      forward: { ...edge().forward, basis_pts: null },
    });
    const detail = regimeDetail(REGIME, partial);
    expect(detail).toBe(
      "180 vs ~210 pts · RV 12.50 / IV 15.00 · straddle -20.00% (Δ -30.00 pts) · HV30 16.90",
    );
    expect(detail).not.toContain("IV/HV");
    expect(detail).not.toContain("fair@HV30");
    expect(detail).not.toContain("F−S");
  });

  test("the fair segment does not depend on HV30; a basis_pts value adds no segment", () => {
    const detail = regimeDetail(
      REGIME,
      edge({
        vol: { ...edge().vol, hv30: null, iv_hv: null },
        forward: { ...edge().forward, basis_pts: -9.2 },
      }),
    );
    expect(detail).toContain("· fair@HV30 183 vs 219 (+20.0%)");
    expect(detail).not.toContain("F−S");
    expect(detail).not.toContain("HV30 16");
    expect(detail).not.toContain("IV/HV");
  });

  test("a null regime still carries the premium-edge segments", () => {
    const detail = regimeDetail(null, edge());
    expect(detail).toBe(
      "— vs ~— pts · straddle —% · HV30 16.90 · IV/HV 0.97 · fair@HV30 183 vs 219 (+20.0%)",
    );
  });

  test("warm-up stays the final status flag when the edge is present", () => {
    const detail = regimeDetail({ ...REGIME, warmup: true }, edge());
    expect(detail.endsWith("· warm-up")).toBe(true);
    expect(detail).toContain("fair@HV30 183 vs 219 (+20.0%) · warm-up");
    expect(detail).not.toContain("F−S");
  });

  test("absent close/conflict fields keep the text byte-identical", () => {
    expect(regimeDetail(REGIME, edge())).toBe(regimeDetail(REGIME, {
      ...edge(),
      stale: false,
      trend_conflict: false,
    }));
    expect(regimeDetail(REGIME, edge())).not.toContain("stale close");
    expect(regimeDetail(REGIME, edge())).not.toContain("trend conflict");
  });

  test("stale appends 'stale close' after the numbers", () => {
    const detail = regimeDetail(REGIME, edge({ stale: true }));
    expect(detail.endsWith("· stale close")).toBe(true);
    expect(detail).toContain("fair@HV30 183 vs 219 (+20.0%) · stale close");
  });

  test("trend_conflict appends 'trend conflict' after the numbers", () => {
    const detail = regimeDetail(REGIME, edge({ trend_conflict: true }));
    expect(detail.endsWith("· trend conflict")).toBe(true);
    expect(detail).toContain("fair@HV30 183 vs 219 (+20.0%) · trend conflict");
  });

  test("both flags precede warm-up in a stable order", () => {
    const detail = regimeDetail(
      { ...REGIME, warmup: true },
      edge({ stale: true, trend_conflict: true }),
    );
    expect(detail.endsWith(
      "fair@HV30 183 vs 219 (+20.0%) · stale close · trend conflict · warm-up",
    )).toBe(true);
  });
});
