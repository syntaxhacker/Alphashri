import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSwing52wUrl,
  fetchSwing52wPayload,
  formatEvidenceMetric,
  normalizeSwing52wPayload,
  nullableNumber,
  resolveSectionId,
  SWING_52W_HIGH_SECTION,
  SWING_52W_LOW_SECTION,
  type Swing52wPayload,
} from "./screener";
import { ApiError } from "./apiError";

afterEach(() => {
  vi.unstubAllGlobals();
});

const HIGH_ROW = {
  symbol: "RELIANCE",
  score: 88,
  tv_price: 0,
  upstox_price: 3020,
  broker_diff: 0,
  high_52w: 3040,
  to_52w_high: -0.65,
  recent_return_5d: 2.1,
  perf_w: 3.4,
  sector: "Energy",
  touched_52w: false,
  section: SWING_52W_HIGH_SECTION,
  trade_expression: "SL 2% / TP 3% / 30 bars",
  swing_gate: { passed: true, rule: "vol_ratio20>=1.5", thresholds: { vol_ratio20: 1.5 }, reasons: [] },
  indicators: {
    dist_low_pct: 112.4,
    vol_ratio20: 2.1,
    gap_pct: 0.2,
    rsi14: 61.2,
    adx14: 18.4,
    ema20: 2980,
    ema50: 2910,
    ema200: 2700,
    atr14_pct: 1.8,
    bars_since_touch: 4,
    mom5: 2.1,
    mom20: 5.3,
    mom60: 9.1,
    turnover20: 420.5,
    dist_high_pct: null,
  },
};

const LOW_ROW = {
  symbol: "HINDALCO",
  score: 72,
  tv_price: 0,
  upstox_price: 610,
  broker_diff: 0,
  high_52w: 760,
  low_52w: 590,
  to_52w_high: -19.7,
  recent_return_5d: -3.2,
  perf_w: -6.1,
  sector: "Metals",
  touched_52w: false,
  section: SWING_52W_LOW_SECTION,
  indicators: {
    rsi14: 29.4,
    vol_ratio20: 1.9,
    mom5: -4.2,
    adx14: null,
    dist_high_pct: null,
  },
  expectancy_evidence: {
    proxy: true,
    note: "ATM CE proxy; 6Y option chains unavailable",
  },
};

const PAYLOAD: Swing52wPayload = {
  screener: "52w_high",
  source: "upstox_daily",
  as_of: "2026-12-24T10:15:00+05:30",
  delay_label: "15 min delayed",
  stale: true,
  range_updated_at: "2026-12-23T18:30:00+05:30",
  trade_expression: "SL 2% / TP 3% / 30 bars",
  expectancy_evidence: {
    train: { expectancy_pct: 0.808, trades: 9729, profit_factor: 1.84 },
    heldout: { expectancy_pct: 0.753, trades: 2100, profit_factor: 1.71 },
    full: { expectancy_pct: 0.801, trades: 9729, profit_factor: 1.84 },
    note: "ADX display-only",
  },
  approaching: [HIGH_ROW, LOW_ROW],
};

describe("52W swing API", () => {
  it("builds the canonical screener URL", () => {
    expect(buildSwing52wUrl()).toBe(
      "http://localhost:8765/api/screener?provider=upstox&mode=intraday&screener=52w_high",
    );
    expect(buildSwing52wUrl({ provider: "tv", mode: "eod", screener: "52w_low" })).toContain(
      "screener=52w_low",
    );
  });

  it("resolves the exact two section labels and refuses ambiguous labels", () => {
    expect(resolveSectionId(SWING_52W_HIGH_SECTION)).toBe("high");
    expect(resolveSectionId(SWING_52W_LOW_SECTION)).toBe("low");
    expect(resolveSectionId("APPROACHING 52W HIGH")).toBeNull();
  });

  it("keeps null/undefined/non-finite indicators null, never 0", () => {
    expect(nullableNumber(null)).toBeNull();
    expect(nullableNumber(undefined)).toBeNull();
    expect(nullableNumber(Number.NaN)).toBeNull();
    expect(nullableNumber(0)).toBe(0);
  });

  it("fetches via fetchWithAuth and surfaces typed API errors", async () => {
    const ok = vi.fn().mockResolvedValue(new Response(JSON.stringify(PAYLOAD), { status: 200 }));
    vi.stubGlobal("fetch", ok);
    const payload = await fetchSwing52wPayload({ screener: "52w_high" });
    expect(payload.source).toBe("upstox_daily");
    expect(ok).toHaveBeenCalledWith(expect.stringContaining("screener=52w_high"), expect.anything());

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ code: "upstream_down", message: "Upstream unavailable" }), { status: 503 }),
      ),
    );
    await expect(fetchSwing52wPayload({ screener: "52w_high" })).rejects.toThrow(ApiError);
  });

  it("composes both backend sections when no screener is specified", async () => {
    const highPayload: Swing52wPayload = {
      screener: "52w_high",
      section: SWING_52W_HIGH_SECTION,
      approaching: [HIGH_ROW],
      source: "upstox",
      as_of: "2026-12-24",
      delay_label: "delayed",
      stale: false,
      expectancy_evidence: { label: "HISTORICAL BACKTEST" },
    };
    const lowPayload: Swing52wPayload = {
      screener: "52w_low",
      section: SWING_52W_LOW_SECTION,
      approaching: [LOW_ROW],
      source: "upstox",
      stale: true,
      stale_reason: "Causal 1D candle enrichment unavailable",
    };
    vi.stubGlobal("fetch", vi.fn((url: unknown) => {
      const body = String(url).includes("screener=52w_low") ? lowPayload : highPayload;
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }));

    const merged = await fetchSwing52wPayload();
    const normalized = normalizeSwing52wPayload(merged);
    expect(normalized.high.rows.map((r) => r.symbol)).toEqual(["RELIANCE"]);
    expect(normalized.low.rows.map((r) => r.symbol)).toEqual(["HINDALCO"]);
    expect(normalized.high.expectancy_evidence?.label).toBe("HISTORICAL BACKTEST");
    expect(normalized.honesty.stale).toBe(true);
    expect(normalized.honesty.stale_reason).toBe("Causal 1D candle enrichment unavailable");
  });

  it("partitions HIGH and LOW into distinct surfaces and strips the cash-long gate from LOW", () => {
    const result = normalizeSwing52wPayload(PAYLOAD);
    expect(result.high.label).toBe(SWING_52W_HIGH_SECTION);
    expect(result.low.label).toBe(SWING_52W_LOW_SECTION);
    expect(result.high.rows.map((r) => r.symbol)).toEqual(["RELIANCE"]);
    expect(result.low.rows.map((r) => r.symbol)).toEqual(["HINDALCO"]);
    expect(result.high.rows[0].swing_gate?.passed).toBe(true);
    expect(result.high.swing_gate?.passed).toBe(true);
    expect(result.low.rows[0].swing_gate).toBeNull();
    expect(result.low.swing_gate).toBeNull();
  });

  it("flattens null indicators as null and preserves genuine zeros", () => {
    const result = normalizeSwing52wPayload(PAYLOAD);
    const high = result.high.rows[0];
    expect(high.dist_high_pct).toBeNull();
    expect(high.adx14).toBe(18.4);
    expect(high.gap_pct).toBe(0.2);
    const low = result.low.rows[0];
    expect(low.adx14).toBeNull();
    expect(low.dist_high_pct).toBeNull();
    expect(low.rsi14).toBe(29.4);
    expect(low.mom5).toBe(-4.2);
    expect(low.vol_ratio20).toBe(1.9);
  });

  it("propagates honesty fields and expectancy evidence", () => {
    const result = normalizeSwing52wPayload(PAYLOAD);
    expect(result.honesty).toMatchObject({
      source: "upstox_daily",
      as_of: "2026-12-24T10:15:00+05:30",
      delay_label: "15 min delayed",
      stale: true,
      range_updated_at: "2026-12-23T18:30:00+05:30",
    });
    expect(result.high.expectancy_evidence?.train).toEqual({
      expectancy_pct: 0.808,
      trades: 9729,
      profit_factor: 1.84,
    });
    expect(result.low.expectancy_evidence?.proxy).toBe(true);
  });

  it("deduplicates rows appearing in both approaching and touched", () => {
    const result = normalizeSwing52wPayload({
      ...PAYLOAD,
      touched: [{ ...HIGH_ROW }],
    });
    expect(result.high.rows).toHaveLength(1);
  });

  it("uses screener context when rows omit the section label but never guesses HIGH", () => {
    const unlabelled = { ...LOW_ROW, section: undefined };
    const low = normalizeSwing52wPayload({ approaching: [unlabelled] }, "52w_low");
    expect(low.low.rows.map((r) => r.symbol)).toEqual(["HINDALCO"]);
    expect(low.high.rows).toEqual([]);
    const noContext = normalizeSwing52wPayload({ approaching: [unlabelled] });
    expect(noContext.high.rows).toEqual([]);
    expect(noContext.low.rows).toEqual([]);
  });

  it("formats expectancy evidence honestly, with — when absent", () => {
    expect(formatEvidenceMetric(PAYLOAD.expectancy_evidence?.train)).toBe(
      "+0.808% (9,729 trades, PF 1.84)",
    );
    expect(formatEvidenceMetric(null)).toBe("—");
    expect(formatEvidenceMetric({ expectancy_pct: 0.753 })).toBe("+0.753%");
  });
});
