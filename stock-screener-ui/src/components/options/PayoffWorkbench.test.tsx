// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";

const chartStub = {
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
};
vi.mock("../../utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: vi.fn(() => chartStub) })),
}));

// Spy on the payoff integral so the "single published snapshot" contract is
// provable: recomputing in the host would call payoffCurve a second time.
const { payoffCurveSpy } = vi.hoisted(() => ({ payoffCurveSpy: vi.fn() }));
vi.mock("@/utils/optionsMath", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/optionsMath")>();
  return {
    ...actual,
    payoffCurve: (...args: Parameters<typeof actual.payoffCurve>) => {
      payoffCurveSpy(...args);
      return actual.payoffCurve(...args);
    },
  };
});

import {
  PayoffWorkbench,
  buildLegGuides,
  expectedPnlInBounds,
  toDockLegs,
  type WorkbenchLeg,
} from "./PayoffWorkbench";
import { buildPayoff, formatPop } from "@/components/options-dock/PayoffChartCore";
import { dteYearsBetween } from "@/utils/optionsMath";
import { formatNumberIN } from "@/utils/ui-helpers";
import * as palette from "@/ui/palette";

const SPOT = 24031.5;
const ASOF = "2026-11-17T09:15:00+05:30";
const EXPIRY = "2026-11-23";

function legs(): WorkbenchLeg[] {
  return [
    { action: "SELL", opt: "CE", strike: 24200, qty: 65, entryPremium: 36.6 },
    { action: "BUY", opt: "CE", strike: 24500, qty: 65, entryPremium: 3.5 },
    { action: "SELL", opt: "PE", strike: 23800, qty: 65, entryPremium: 23.1 },
    { action: "BUY", opt: "PE", strike: 23500, qty: 65, entryPremium: 1.8 },
  ];
}

function inr(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : value < 0 ? "-" : ""}₹${formatNumberIN(Math.abs(value))}`;
}

function renderWorkbench(overrides: Partial<Parameters<typeof PayoffWorkbench>[0]> = {}) {
  return render(() => (
    <UIProvider>
      <PayoffWorkbench
        legs={legs()}
        spot={SPOT}
        ivVolPoints={13.8}
        asOf={ASOF}
        expiry={EXPIRY}
        {...overrides}
      />
    </UIProvider>
  ));
}

afterEach(() => {
  cleanup();
  chartStub.setOption.mockClear();
  payoffCurveSpy.mockClear();
});

describe("pure leg mapping", () => {
  test("toDockLegs maps action/opt/premium/qty onto the dock contract", () => {
    expect(toDockLegs(legs(), EXPIRY)).toEqual([
      { key: "CE-24200", expiry: EXPIRY, side: "sell", type: "CE", strike: 24200, premium: 36.6, lots: 1, lotSize: 65 },
      { key: "CE-24500", expiry: EXPIRY, side: "buy", type: "CE", strike: 24500, premium: 3.5, lots: 1, lotSize: 65 },
      { key: "PE-23800", expiry: EXPIRY, side: "sell", type: "PE", strike: 23800, premium: 23.1, lots: 1, lotSize: 65 },
      { key: "PE-23500", expiry: EXPIRY, side: "buy", type: "PE", strike: 23500, premium: 1.8, lots: 1, lotSize: 65 },
    ]);
  });

  test("buildLegGuides emits one labelled dotted strike line per leg", () => {
    const guides = buildLegGuides(legs());
    expect(guides).toHaveLength(4);
    expect(guides[0]).toMatchObject({ x: 24200, dash: "dotted", color: palette.INFO, label: "CE 24,200" });
    expect(guides.map((guide) => guide.x)).toEqual([24200, 24500, 23800, 23500]);
  });
});

describe("PayoffWorkbench structure", () => {
  test("renders the workbench root and payoff chart with no dock footer", async () => {
    renderWorkbench({ dataTestId: "custom-workbench" });
    await screen.findByTestId("replay-payoff-chart");

    expect(screen.getByTestId("custom-workbench")).toBeInTheDocument();
    expect(screen.queryByTestId("replay-payoff-workbench")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-payoff-footer")).not.toBeInTheDocument();
    expect(screen.getByTestId("replay-matrix-kpis")).toBeVisible();
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });

  test("defaults to the replay-payoff-workbench testid", async () => {
    renderWorkbench();
    await screen.findByTestId("replay-payoff-workbench");
    expect(screen.getByTestId("replay-payoff-workbench")).toBeInTheDocument();
  });

  test("forwards rangePct into the sampled x range", async () => {
    renderWorkbench({ rangePct: 20 });
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    const categories = ((chartStub.setOption.mock.calls.at(-1)?.[0] as any)?.xAxis?.data ?? []) as string[];
    expect(Number(categories[0])).toBeCloseTo(SPOT * 0.8, 0);
    expect(Number(categories.at(-1))).toBeCloseTo(SPOT * 1.2, 0);
  });
});

describe("PayoffWorkbench credit/debit label", () => {
  function straddle(action: "BUY" | "SELL"): WorkbenchLeg[] {
    return [
      { action, opt: "CE", strike: 24000, qty: 75, entryPremium: 120 },
      { action, opt: "PE", strike: 24000, qty: 75, entryPremium: 100 },
    ];
  }

  test("a sold straddle is a NET CREDIT, never a negative NET DEBIT", async () => {
    renderWorkbench({ legs: straddle("SELL") });
    await screen.findByTestId("replay-matrix-kpi-debit-label");

    expect(screen.getByTestId("replay-matrix-kpi-debit-label")).toHaveTextContent("NET CREDIT");
    const value = screen.getByTestId("replay-matrix-kpi-debit").textContent ?? "";
    expect(value).not.toMatch(/^-/);
    expect(value).toContain("₹");
  });

  test("a bought straddle keeps the NET DEBIT label with an unsigned value", async () => {
    renderWorkbench({ legs: straddle("BUY") });
    await screen.findByTestId("replay-matrix-kpi-debit-label");

    expect(screen.getByTestId("replay-matrix-kpi-debit-label")).toHaveTextContent("NET DEBIT");
    // The label carries the direction: "NET DEBIT ₹16,500", never "-₹16,500".
    const value = screen.getByTestId("replay-matrix-kpi-debit");
    expect(value).toHaveTextContent(`₹${formatNumberIN(16500)}`);
    expect(value.textContent).not.toContain("-₹");
    expect(value.textContent).not.toContain("+₹");
  });
});

describe("model E[P&L] guard", () => {
  test("withholds an estimate that leaves the payoff bounds", () => {
    // The audit's contradiction: +₹8,80,439 beside a ₹3,412.5 max profit.
    expect(expectedPnlInBounds({ expectedPnl: 880439, maxProfit: 3412.5, maxLoss: -16500 })).toBe(false);
    expect(expectedPnlInBounds({ expectedPnl: -20000, maxProfit: 3412.5, maxLoss: -16500 })).toBe(false);
  });

  test("keeps a plausible estimate, an unpriceable one and an unbounded side", () => {
    expect(expectedPnlInBounds({ expectedPnl: 395, maxProfit: 3412.5, maxLoss: -16500 })).toBe(true);
    expect(expectedPnlInBounds({ expectedPnl: Number.NaN, maxProfit: 1, maxLoss: -1 })).toBe(true);
    expect(expectedPnlInBounds({ expectedPnl: 900, maxProfit: null, maxLoss: -16500 })).toBe(true);
    expect(expectedPnlInBounds(null)).toBe(true);
  });
});

describe("PayoffWorkbench KPI strip", () => {
  test("renders every KPI from the single published snapshot", async () => {
    const onSnapshot = vi.fn();
    renderWorkbench({ onSnapshot });
    await waitFor(() => expect(onSnapshot).toHaveBeenCalled());

    const expected = buildPayoff(toDockLegs(legs(), EXPIRY), SPOT, 0.138, dteYearsBetween(ASOF, EXPIRY), {
      widthPct: 10,
    })!;

    // Debit/credit value is unsigned — the label beside it carries the sign.
    expect(screen.getByTestId("replay-matrix-kpi-debit")).toHaveTextContent(
      `₹${formatNumberIN(Math.abs(expected.netPremium))}`,
    );
    expect(screen.getByTestId("replay-matrix-kpi-sigma")).toHaveTextContent(
      formatNumberIN(Math.round(expected.sigma)),
    );
    expect(screen.getByTestId("replay-matrix-kpi-max-profit")).toHaveTextContent(inr(expected.maxProfit));
    expect(screen.getByTestId("replay-matrix-kpi-max-loss")).toHaveTextContent(inr(expected.maxLoss));
    expect(screen.getByTestId("replay-matrix-kpi-pop")).toHaveTextContent(formatPop(expected.pop));
    expect(screen.getByTestId("replay-matrix-kpi-breakevens")).toHaveTextContent(
      expected.breakevens.map((be) => `₹${formatNumberIN(be)}`).join(" / "),
    );
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });

  test("no second payoff integral: the host publishes the core's single snapshot", async () => {
    payoffCurveSpy.mockClear();
    const onSnapshot = vi.fn();
    renderWorkbench({ onSnapshot });
    await waitFor(() => expect(onSnapshot).toHaveBeenCalledTimes(1));

    expect(payoffCurveSpy).toHaveBeenCalledTimes(1);
  });

  test("null IV omits the chance-of-profit, payoff-at-spot and sigma cells entirely", async () => {
    renderWorkbench({ ivVolPoints: null });
    await screen.findByTestId("replay-matrix-kpis");

    // No IV quote → no POP, no model payoff, no σ: the segments are omitted,
    // never printed as bare "—" placeholders.
    expect(screen.queryByTestId("replay-matrix-kpi-pop")).toBeNull();
    expect(screen.queryByTestId("replay-matrix-kpi-pop-tooltip-wrapper")).toBeNull();
    expect(screen.queryByTestId("replay-matrix-kpi-expected")).toBeNull();
    expect(screen.queryByTestId("replay-matrix-kpi-sigma")).toBeNull();
    expect(screen.getByTestId("replay-matrix-kpis").textContent).not.toContain("CHANCE OF PROFIT");
    expect(screen.getByTestId("replay-matrix-kpis").textContent).not.toContain("PAYOFF AT SPOT");
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });

  test("KPI strip is left-aligned label-over-value, 2-up on narrow viewports and 4-up wider", async () => {
    renderWorkbench();
    await screen.findByTestId("replay-matrix-kpis");

    const strip = screen.getByTestId("replay-matrix-kpis");
    expect(strip.className).toContain("grid-cols-2");
    expect(strip.className).toContain("min-[640px]:grid-cols-4");
    expect(strip.className).toContain("border-fin-border-subtle");
    // Values sit under their labels at the cell's left edge — never pushed
    // to the far right of a wide equal-width cell.
    const beValue = screen.getByTestId("replay-matrix-kpi-breakevens").parentElement;
    expect(beValue?.className).not.toContain("text-right");
    // Values are prominent body-size tabular mono under micro labels.
    expect(beValue?.className).toContain("text-ui-body");
    expect(beValue?.className).toContain("tabular-nums");
    expect(beValue?.parentElement?.className).toContain("py-1.5");
    const label = beValue?.previousElementSibling;
    expect(label?.textContent).toBe("BE");
  });

  test("empty legs omit POP/payoff/sigma and show placeholders for the rest, never NaN", async () => {
    renderWorkbench({ legs: [] });
    await screen.findByTestId("replay-matrix-kpis");

    for (const id of [
      "replay-matrix-kpi-debit",
      "replay-matrix-kpi-max-loss",
      "replay-matrix-kpi-max-profit",
      "replay-matrix-kpi-breakevens",
    ]) {
      expect(screen.getByTestId(id)).toHaveTextContent("—");
    }
    expect(screen.queryByTestId("replay-matrix-kpi-pop")).toBeNull();
    expect(screen.queryByTestId("replay-matrix-kpi-expected")).toBeNull();
    expect(screen.queryByTestId("replay-matrix-kpi-sigma")).toBeNull();
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });

  test("an unbounded long call renders +∞ max profit (never —) with a bounded loss", async () => {
    renderWorkbench({
      legs: [{ action: "BUY", opt: "CE", strike: 24000, qty: 75, entryPremium: 120 }],
    });
    await screen.findByTestId("replay-matrix-kpis");
    await waitFor(() =>
      expect(screen.getByTestId("replay-matrix-kpi-max-profit")).toHaveTextContent("+∞"),
    );
    // Bounded side still prints its signed en-IN amount.
    expect(screen.getByTestId("replay-matrix-kpi-max-loss").textContent).toMatch(/₹/);
    expect(screen.getByTestId("replay-matrix-kpi-max-loss").textContent).not.toContain("∞");
  });

  test("a long put renders a finite max profit at spot 0 — left tail is never ∞", async () => {
    renderWorkbench({
      legs: [{ action: "BUY", opt: "PE", strike: 24000, qty: 75, entryPremium: 120 }],
    });
    await screen.findByTestId("replay-matrix-kpis");
    await waitFor(() =>
      expect(screen.getByTestId("replay-matrix-kpi-max-profit").textContent).toContain("17,91,000"),
    );
    expect(screen.getByTestId("replay-matrix-kpi-max-profit").textContent).not.toContain("∞");
    expect(screen.getByTestId("replay-matrix-kpi-max-loss").textContent).toContain("9,000");
    expect(screen.getByTestId("replay-matrix-kpi-max-loss").textContent).not.toContain("∞");
  });

  test("an unbounded sold straddle renders −∞ max loss and en-IN grouped amounts", async () => {
    renderWorkbench({
      legs: [
        { action: "SELL", opt: "CE", strike: 24000, qty: 10000, entryPremium: 120 },
        { action: "SELL", opt: "PE", strike: 24000, qty: 10000, entryPremium: 100 },
      ],
    });
    await screen.findByTestId("replay-matrix-kpis");
    await waitFor(() =>
      expect(screen.getByTestId("replay-matrix-kpi-max-loss")).toHaveTextContent("−∞"),
    );
    // ₹22,00,000 in en-IN grouping — never the Western 2,200,000.
    expect(screen.getByTestId("replay-matrix-kpi-debit").textContent).toContain("22,00,000");
    expect(document.body.textContent).not.toContain("2,200,000");
  });

  test("the expected cell is named PAYOFF AT SPOT, matching the legs tile", async () => {
    renderWorkbench();
    await screen.findByTestId("replay-matrix-kpis");
    expect(screen.getByTestId("replay-matrix-kpis").textContent).toContain("PAYOFF AT SPOT");
    expect(screen.getByTestId("replay-matrix-kpis").textContent).not.toContain("MODEL E[P&L]");
  });

  test("chanceLabel defaults to CHANCE OF PROFIT and honours the host label", async () => {
    renderWorkbench();
    await screen.findByTestId("replay-matrix-kpi-pop");
    expect(document.body.textContent).toContain("CHANCE OF PROFIT");

    cleanup();
    renderWorkbench({ chanceLabel: "CHANCE AT PLAYHEAD" });
    await screen.findByTestId("replay-matrix-kpi-pop");
    expect(document.body.textContent).toContain("CHANCE AT PLAYHEAD");
    expect(document.body.textContent).not.toContain("CHANCE OF PROFIT");
  });
});
