// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { Swing52wPanel } from "./Swing52wPanel";
import { HIGH_DEFAULT_GATE_RULE } from "./config";
import {
  SWING_52W_HIGH_SECTION,
  SWING_52W_LOW_SECTION,
  type Swing52wPayload,
} from "../../../api/screener";

const baseStock = {
  score: 80,
  tv_price: 0,
  upstox_price: 3000,
  broker_diff: 0,
  high_52w: 3050,
  low_52w: 1400,
  to_52w_high: -1.6,
  recent_return_5d: 1.2,
  perf_w: 2.4,
  sector: "Energy",
  touched_52w: false,
};

const PAYLOAD: Swing52wPayload = {
  screener: "52w_high",
  source: "upstox_daily",
  as_of: "2026-12-24T10:15:00+05:30",
  delay_label: "15 min delayed",
  range_updated_at: "2026-12-23T18:30:00+05:30",
  stale: true,
  stale_reason: "Causal 1D candle enrichment unavailable; indicators are null, not zero.",
  trade_expression: "SL 2% / TP 3% / 30 bars",
  expectancy_evidence: {
    full: {
      expectancy_pct: -0.145404,
      trades: 8234,
      basis: "SL-first conservative (same-bar SL+TP ties resolved as SL)",
      tp_first_optimistic_pct: 0.790083,
    },
  },
  approaching: [
    {
      ...baseStock,
      symbol: "RELIANCE",
      upstox_price: 3020,
      section: SWING_52W_HIGH_SECTION,
      trade_expression: "SL 2% / TP 3% / 30 bars",
      swing_gate: {
        passed: true,
        rule: "dist_low_pct>=100 + vol_ratio20>=1.5 + gap_pct>=0.5 + turnover20>=10000000",
        reasons: [],
      },
      indicators: {
        dist_high_pct: 1.0,
        dist_low_pct: 115.7,
        gap_pct: 0.2,
        bars_since_touch: 3,
        rsi14: 61.4,
        adx14: 18.2,
        vol_ratio20: 2.1,
        ema20: 2990,
        ema50: 2920,
        ema200: 2700,
        atr14_pct: 1.7,
        mom5: 2.3,
        mom20: 5.1,
        mom60: 8.8,
        turnover20: 412.6,
      },
    },
    {
      ...baseStock,
      symbol: "INFY",
      upstox_price: 1880,
      section: SWING_52W_HIGH_SECTION,
      swing_gate: { passed: false, rule: "vol_ratio20>=1.5", reasons: ["vol_ratio20 below 1.5"] },
      // Missing indicators are null, never 0.
      indicators: {
        dist_high_pct: null,
        dist_low_pct: 104.2,
        gap_pct: null,
        bars_since_touch: null,
        rsi14: null,
        adx14: null,
        vol_ratio20: 0.9,
        ema20: null,
        ema50: null,
        ema200: null,
        atr14_pct: null,
        mom5: null,
        mom20: null,
        mom60: null,
        turnover20: null,
      },
    },
    {
      ...baseStock,
      symbol: "HINDALCO",
      upstox_price: 610,
      low_52w: 590,
      section: SWING_52W_LOW_SECTION,
      indicators: {
        rsi14: 29.4,
        vol_ratio20: 1.9,
        mom5: -4.2,
        adx14: null,
        dist_low_pct: 3.4,
        gap_pct: -1.1,
        mom20: -7.6,
        bars_since_touch: 2,
      },
      expectancy_evidence: {
        proxy: true,
        note: "ATM CE proxy; 6Y option chains unavailable",
      },
    },
  ],
};

const renderPanel = () =>
  render(() => (
    <UIProvider>
      <Swing52wPanel />
    </UIProvider>
  ));

const jsonResponse = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const HIGH_PAYLOAD: Swing52wPayload = {
  ...PAYLOAD,
  screener: "52w_high",
  section: SWING_52W_HIGH_SECTION,
  approaching: PAYLOAD.approaching!.filter((r) => r.section === SWING_52W_HIGH_SECTION),
  expectancy_evidence: {
    ...PAYLOAD.expectancy_evidence,
    label: "RESEARCH-ONLY SIMULATION — NOT DEPLOYABLE (SL-first conservative; NSE_EQ 6Y 1D)",
    note: "SL-first -0.145%/trade (8,234 trades); TP-first +0.790% is a tie-break artifact; delivery STT/stamp adds ~0.20pp drag; +2.484% trailing is unimplemented and not deployable.",
  },
};

const LOW_PAYLOAD: Swing52wPayload = {
  ...PAYLOAD,
  screener: "52w_low",
  section: SWING_52W_LOW_SECTION,
  approaching: PAYLOAD.approaching!.filter((r) => r.section === SWING_52W_LOW_SECTION),
  expectancy_evidence: {
    label: "PROXY, NOT FILLED OPTION BACKTEST",
    proxy: true,
    data_gap: "6Y option chains unavailable",
    note: "ATM CE proxy; 6Y option chains unavailable",
  },
};

let fetchMock: ReturnType<typeof vi.fn>;
let screenerStatus = 200;
let screenerBody: unknown = null;

beforeEach(() => {
  screenerStatus = 200;
  screenerBody = null;
  fetchMock = vi.fn((input: unknown) => {
    const url = String(input);
    if (url.includes("/api/user-configs/")) {
      return Promise.resolve(jsonResponse({ saved: false, config: {}, version: 1 }));
    }
    if (url.includes("/api/screener?")) {
      if (screenerBody) return Promise.resolve(jsonResponse(screenerBody, screenerStatus));
      const payload = url.includes("screener=52w_low") ? LOW_PAYLOAD : HIGH_PAYLOAD;
      return Promise.resolve(jsonResponse(payload, screenerStatus));
    }
    return Promise.resolve(jsonResponse({}, 404));
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Swing52wPanel — composed two-section render", () => {
  it("renders two distinct, clearly labelled surfaces", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("swing52w-high-title")).toBeInTheDocument());
    expect(screen.getByTestId("swing52w-high-title")).toHaveTextContent("52W HIGH — CASH LONG (2)");
    expect(screen.getByTestId("swing52w-low-title")).toHaveTextContent("52W LOW — OPTIONS ONLY (1)");
    const screenerCalls = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.includes("/api/screener?"));
    expect(screenerCalls).toHaveLength(2);
    expect(screenerCalls.some((url) => url.includes("screener=52w_high"))).toBe(true);
    expect(screenerCalls.some((url) => url.includes("screener=52w_low"))).toBe(true);
  });

  it("shows HIGH gate pass/fail badges, trade expression, conservative SL-first expectancy and informational ADX14", async () => {
    expect(HIGH_DEFAULT_GATE_RULE).toContain("gap_pct >= 0.5");
    expect(HIGH_DEFAULT_GATE_RULE).not.toContain("gap_pct <= 0.5");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("swing52w-gate-RELIANCE")).toBeInTheDocument());

    expect(screen.getByTestId("swing52w-gate-RELIANCE")).toHaveTextContent("Gate PASS");
    expect(screen.getByTestId("swing52w-gate-INFY")).toHaveTextContent("Gate FAIL");
    expect(screen.getByTestId("swing52w-high-expression")).toHaveTextContent("SL 2% / TP 3% / 30 bars");
    expect(screen.getByTestId("swing52w-high-evidence")).toHaveTextContent("Train / held-out expectancy");
    expect(screen.getByTestId("swing52w-high-evidence")).toHaveTextContent("-0.145%");
    expect(screen.getByTestId("swing52w-high-evidence").textContent).not.toContain("+0.801%");
    expect(screen.getByTestId("swing52w-high-evidence-label")).toHaveTextContent("RESEARCH-ONLY");
    expect(screen.getByTestId("swing52w-high-evidence-label")).toHaveTextContent("NOT DEPLOYABLE");
    expect(screen.getByTestId("swing52w-high-evidence-note")).toHaveTextContent("not deployable");
    const highTable = within(screen.getByTestId("screener-table-swing52w-high"));
    expect(highTable.getByText("ADX14 (info)")).toBeInTheDocument();
    expect(screen.getByTestId("swing52w-high-gate-rule")).toHaveTextContent("ADX14 informational only");
    expect(screen.getByTestId("swing52w-high-gate-rule")).toHaveTextContent("gap_pct>=0.5");
  });

  it("uses the corrected prior-252d-high + gap_pct >= 0.5 fallback gate rule when backend rule is absent", async () => {
    const rowsWithoutGate = HIGH_PAYLOAD.approaching!.map((row) => ({
      ...row,
      swing_gate: null,
    }));
    screenerBody = {
      ...HIGH_PAYLOAD,
      swing_gate: null,
      approaching: rowsWithoutGate,
      sections: [
        {
          id: "swing52w-high",
          label: SWING_52W_HIGH_SECTION,
          rows: rowsWithoutGate,
          trade_expression: HIGH_PAYLOAD.trade_expression,
          expectancy_evidence: HIGH_PAYLOAD.expectancy_evidence,
          swing_gate: null,
        },
      ],
    };
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("swing52w-high-gate-rule")).toBeInTheDocument());
    expect(screen.getByTestId("swing52w-high-gate-rule")).toHaveTextContent(HIGH_DEFAULT_GATE_RULE);
    expect(screen.getByTestId("swing52w-high-gate-rule")).not.toHaveTextContent("gap_pct <= 0.5");
  });

  it("renders null indicators as — (never 0)", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("swing52w-gate-INFY")).toBeInTheDocument());
    const infyRow = screen.getByTestId("swing52w-gate-INFY").closest("tr")!;
    expect(within(infyRow).getAllByText("—").length).toBeGreaterThanOrEqual(8);
    expect(infyRow.textContent).not.toContain("0.00");
    expect(within(infyRow).getByText("0.90x")).toBeInTheDocument();
    expect(within(infyRow).getByText("104.2")).toBeInTheDocument();
  });

  it("renders LOW as options-only with banner and proxy caveat, with no cash-long gate or fabricated option P&L", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("swing52w-low-options-banner")).toBeInTheDocument());

    const lowSection = screen.getByTestId("swing52w-low-section");
    expect(within(lowSection).getByText("Options only — no cash long, no short stock")).toBeInTheDocument();
    expect(screen.getByTestId("swing52w-low-proxy-note")).toHaveTextContent("6Y option chains are unavailable");
    expect(screen.getByTestId("swing52w-low-evidence-label")).toHaveTextContent("PROXY, NOT FILLED OPTION BACKTEST");
    expect(screen.getByTestId("swing52w-low-data-gap")).toHaveTextContent("6Y option chains unavailable");
    expect(screen.getByTestId("swing52w-low-evidence-note")).toHaveTextContent("ATM CE proxy");

    const lowTable = within(screen.getByTestId("screener-table-swing52w-low"));
    expect(lowTable.getByText("RSI14")).toBeInTheDocument();
    expect(lowTable.getByText("Vol Ratio 20")).toBeInTheDocument();
    expect(lowTable.getByText("Mom5 %")).toBeInTheDocument();
    expect(lowTable.getByText("ADX14 (info)")).toBeInTheDocument();
    expect(lowTable.getByText("29.4")).toBeInTheDocument();
    expect(lowTable.getByText("1.90x")).toBeInTheDocument();
    expect(lowTable.getByText("-4.20%")).toBeInTheDocument();

    expect(lowSection.textContent).not.toContain("Gate PASS");
    expect(lowSection.textContent).not.toContain("Gate FAIL");
    expect(lowSection.textContent).not.toContain("Cash Long");
    expect(lowSection.textContent).not.toContain("BUY");
    expect(lowSection.textContent).not.toContain("₹");
  });

  it("shows source, as_of, delay and stale honesty strip", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("swing52w-honesty-strip")).toBeInTheDocument());
    const strip = within(screen.getByTestId("swing52w-honesty-strip"));
    expect(strip.getByTestId("swing52w-honesty-source")).toHaveTextContent("Source: upstox_daily");
    expect(strip.getByTestId("swing52w-honesty-as-of")).toHaveTextContent("2026-12-24T10:15:00+05:30");
    expect(strip.getByTestId("swing52w-honesty-delay")).toHaveTextContent("15 min delayed");
    expect(strip.getByTestId("swing52w-honesty-range-updated")).toHaveTextContent("2026-12-23T18:30:00+05:30");
    expect(strip.getByTestId("swing52w-stale-badge")).toHaveTextContent("Stale data");
    expect(strip.getByTestId("swing52w-honesty-warning")).toHaveTextContent("indicators are null, not zero");
  });

  it("surfaces a network failure with a retry action instead of fabricated rows", async () => {
    screenerStatus = 503;
    screenerBody = { message: "Upstream unavailable" };
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("swing52w-error")).toBeInTheDocument());
    expect(screen.getByTestId("swing52w-error")).toHaveTextContent("Upstream unavailable");
    expect(screen.getByTestId("swing52w-retry")).toBeInTheDocument();
    expect(screen.queryByTestId("swing52w-high-title")).not.toBeInTheDocument();
  });
});
