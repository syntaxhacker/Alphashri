// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import type { OptionsAnalytics } from "@/api/optionsAnalytics";
import type { DockLeg } from "@/state/optionsDock";

const chartStub = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), on: vi.fn(), off: vi.fn() };
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: vi.fn(() => chartStub) })),
}));

import { ProbPanel } from "./ProbPanel";

const legs: DockLeg[] = [
  { key: "CE|105", expiry: "2026-11-19", side: "buy", type: "CE", strike: 105, premium: 3, lots: 1, lotSize: 75 },
  { key: "PE|95", expiry: "2026-11-19", side: "buy", type: "PE", strike: 95, premium: 2, lots: 1, lotSize: 75 },
];

/** Long 100 put at ₹3: payoff = max(100−S, 0) − 3, so BE = 97. */
const longPut: DockLeg[] = [
  { key: "PE|100", expiry: "2026-11-19", side: "buy", type: "PE", strike: 100, premium: 3, lots: 1, lotSize: 1 },
];

function analytics(
  overrides: Partial<OptionsAnalytics["probability"]> = {},
  expiries: OptionsAnalytics["expiries"] = [],
): OptionsAnalytics {
  return {
    symbol: "NIFTY",
    spot: 100,
    asOf: null,
    quotesLive: true,
    expiries,
    term: [],
    surface: { strikes: [], expiries: [], iv: [], missing: [] },
    levels: {
      callWall: null,
      putWall: null,
      maxPain: 100,
      gex: { support: null, resistance: null, fuelUp: null, fuelDown: null },
    },
    probability: {
      model: "rnd-svi",
      flatPop: 0.61,
      skewPop: 0.58,
      expectedPnl: -268,
      sigma: 39,
      density: [{ spot: 100, prob: 1 }],
      quantiles: { p05: null, p25: null, p50: null, p75: null, p95: null },
      cone: [],
      ...overrides,
    },
    warnings: [],
  };
}

type Option = {
  series?: { name?: string; markLine?: { data?: any[] }; markArea?: { data?: any[] } }[];
  graphic?: { style?: { text?: string } }[];
};
const option = (): Option => (chartStub.setOption.mock.calls.at(-1)?.[0] ?? {}) as Option;

function view(overrides: Partial<Parameters<typeof ProbPanel>[0]> = {}) {
  return render(() => (
    <UIProvider>
      <ProbPanel
        legs={legs}
        spot={100}
        iv={13.8}
        dteYears={7 / 365}
        data={analytics()}
        {...overrides}
      />
    </UIProvider>
  ));
}

afterEach(() => {
  cleanup();
  chartStub.setOption.mockClear();
  chartStub.dispose.mockClear();
});

describe("ProbPanel payoff canvas", () => {
  test("adds leg-strike and max-pain guides plus the probability visuals", async () => {
    view();
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const guides = option().series!.find((series) => series.name === "guides")!.markLine!.data!;
    expect(
      guides.some(
        (guide) => guide.xAxis === "105" && guide.lineStyle?.color === palette.INFO && guide.lineStyle?.type === "dotted",
      ),
    ).toBe(true);
    expect(
      guides.some(
        (guide) => guide.xAxis === "100" && guide.lineStyle?.color === palette.PRIMARY && guide.lineStyle?.type === "dashed",
      ),
    ).toBe(true);
    // Spot and max pain share x=100, so their captions stagger onto different
    // rows (spot takes the first free row, MP the next) instead of the old
    // rotated stack; every leg strike is captioned in its guide colour.
    const byFormatter = (text: string) => guides.find((guide) => guide.label?.formatter === text)!;
    expect(byFormatter("CE 105")).toMatchObject({
      xAxis: "105",
      label: {
        show: true,
        formatter: "CE 105",
        color: palette.INFO,
        position: "insideEndTop",
        rotate: 0,
        align: "left",
      },
    });
    expect(byFormatter("PE 95")).toMatchObject({
      xAxis: "95",
      label: {
        show: true,
        formatter: "PE 95",
        color: palette.WARNING,
        position: "insideEndTop",
        rotate: 0,
      },
    });
    const spotGuide = byFormatter("Spot");
    const mpGuide = byFormatter("MP");
    expect(spotGuide.label).toMatchObject({
      show: true,
      color: palette.INFO,
      position: "insideEndTop",
      rotate: 0,
    });
    expect(mpGuide).toMatchObject({
      xAxis: "100",
      label: {
        show: true,
        formatter: "MP",
        color: palette.PRIMARY,
        position: "insideEndTop",
        rotate: 0,
      },
    });
    expect(spotGuide.label.offset).toEqual([6, 1]);
    expect(mpGuide.label.offset).toEqual([6, 16]);

    const bands = option().series!.find((series) => series.name === "prob-bands");
    expect(bands?.markArea?.data).toHaveLength(3); // profit wash, loss wash, ±1σ band
    expect(bands!.markArea!.data![2][0].label?.formatter).toBe("±1σ");
  });

  test("keeps the flat-vol disclosure in the chart", async () => {
    view();
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    expect(option().graphic?.[0]?.style?.text).toBe("flat vol 13.8%");
  });

  test("labels a long put's breakeven at strike − premium", async () => {
    view({ legs: longPut });
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const data = option().series!.find((series) => series.name === "guides")!.markLine!.data!;
    expect(data.find((item) => item.label?.formatter === "BE ₹97")).toMatchObject({
      xAxis: "97",
      lineStyle: { color: palette.WARNING, type: "dotted" },
    });
  });
});

describe("ProbPanel scenario row", () => {
  test("shows five spot shocks with profit/loss signs for a long put", async () => {
    view({ legs: longPut });
    await waitFor(() => expect(screen.getByTestId("prob-scenarios")).toBeInTheDocument());

    const row = screen.getByTestId("prob-scenarios");
    // Each rung is its own cell (label over value), never one run-on line:
    // a wrapped sentence at 390px split "-10% +5,498" across readings.
    expect(row.className).toContain("grid-cols-5");
    for (const [label, value] of [
      ["−10%", "+₹7"],
      ["−5%", "+₹2"],
      ["spot", "−₹3"],
      ["+5%", "−₹3"],
      ["+10%", "−₹3"],
    ] as const) {
      const cell = screen.getByTestId(`prob-scenario-${["−10%", "−5%", "spot", "+5%", "+10%"].indexOf(label)}`);
      expect(cell).toHaveTextContent(label);
      expect(cell).toHaveTextContent(value);
      expect(cell.getAttribute("title")).toBe(`${label} ${value}`);
    }
    expect(screen.getAllByTestId(/^prob-scenario-\d+$/)).toHaveLength(5);
    expect(screen.getByTestId("prob-scenario-1").className).toContain("border-l");
    expect(screen.getByTestId("prob-scenario-0").className).not.toContain("border-l");
    // The ladder is chart-adjacent text: 12px is the readability floor.
    const valueEl = screen.getByTestId("prob-scenario-0").children[1] as HTMLElement;
    expect(valueEl.style.fontSize).toBe("12px");
    // Footer band: AnalyticsFooter parity — a 24px min-height floor (not a
    // fixed height, so the two 12px lines are never clipped) plus pb-1.5
    // glyph clearance; phone row two is divided.
    const footer = screen.getByTestId("prob-footer");
    expect(footer.className).toContain("sm:min-h-[24px]");
    expect(footer.className).toContain("pb-1.5");
    expect(footer.className).not.toContain("sm:h-[24px]");
    expect(screen.getByTestId("prob-metric-pnl").parentElement!.className).toContain("border-t");
  });
});

describe("ProbPanel metrics", () => {
  test("prints MODEL / POP / EXPECTED P&L / 1σ MOVE with a POP tooltip", async () => {
    view();
    await waitFor(() => expect(screen.getByTestId("prob-metric-density-value")).toHaveTextContent("skew-adjusted"));

    expect(screen.getByTestId("prob-metric-density")).toHaveTextContent("MODEL");
    expect(screen.getByTestId("prob-metric-pop")).toHaveTextContent("POP");
    expect(screen.getByTestId("prob-metric-pop-value")).toHaveTextContent("61.0% / 58.0%");
    expect(screen.getByTestId("prob-metric-pop").getAttribute("title")).toContain(
      "flat-vol POP / skew-adjusted POP",
    );
    expect(screen.getByTestId("prob-metric-pnl")).toHaveTextContent("EXPECTED P&L");
    expect(screen.getByTestId("prob-metric-pnl-value")).toHaveTextContent("₹268");
    expect(screen.getByTestId("prob-metric-sigma")).toHaveTextContent("1σ MOVE");
    expect(screen.getByTestId("prob-metric-sigma-value")).toHaveTextContent("₹39");
  });

  test("names a missing skew model instead of printing a bare slash", async () => {
    view({ data: analytics({ skewPop: null }) });
    await waitFor(() =>
      expect(screen.getByTestId("prob-metric-pop-value")).toHaveTextContent(
        "Skew POP unavailable",
      ),
    );
    expect(screen.getByTestId("prob-metric-pop-value")).not.toHaveTextContent("/ —");
    expect(screen.getByTestId("prob-metric-pop-value")).not.toHaveTextContent("for stocks");
  });

  // Legs-aware backend pops are absent on leg-free payloads: POP/σ must come
  // from the local flat-vol snapshot, never the fixture's backend numbers.
  test("uses the local flat-vol snapshot when backend pops are null", async () => {
    view({ data: analytics({ flatPop: null, skewPop: null, expectedPnl: null, sigma: null }) });
    await waitFor(() => expect(screen.getByTestId("prob-metric-pop-value")).toHaveTextContent("%"));
    expect(screen.getByTestId("prob-metric-pop-value")).not.toHaveTextContent("61.0%");
    expect(screen.getByTestId("prob-metric-sigma-value")).not.toHaveTextContent("₹39");
    expect(screen.getByTestId("prob-metric-sigma-value")).toHaveTextContent("₹");
  });

  test("falls back to flat-vol wording without an analytics payload", async () => {
    view({ data: null });
    await waitFor(() => expect(screen.getByTestId("prob-metric-density-value")).toHaveTextContent("flat vol"));
    expect(screen.getByTestId("prob-metric-pop-value")).toHaveTextContent(
      "Skew POP unavailable",
    );
  });

  // With a selected expiry the per-expiry block wins over both the top-level
  // mirror and the local snapshot (backend-wins precedence on every surface).
  test("reads the SELECTED expiry's probability, not the top-level mirror", async () => {
    const perExpiry = (flatPop: number, skewPop: number, expectedPnl: number, sigma: number) => ({
      model: "rnd-svi",
      flatPop,
      skewPop,
      expectedPnl,
      sigma,
      density: [],
      quantiles: { p05: null, p25: null, p50: null, p75: null, p95: null },
      cone: [],
    });
    const data = analytics({}, [
      {
        date: "2026-11-19",
        dte: 3,
        atmIv: 12.4,
        rr25: null,
        bf25: null,
        slope: null,
        fitR2: null,
        points: [],
        probability: perExpiry(0.41, 0.38, -50, 21),
      },
      {
        date: "2026-11-26",
        dte: 10,
        atmIv: 11.9,
        rr25: null,
        bf25: null,
        slope: null,
        fitR2: null,
        points: [],
        probability: perExpiry(0.71, 0.66, 123, 55),
      },
    ]);

    view({ data, expiry: "2026-11-26" });
    await waitFor(() => expect(screen.getByTestId("prob-metric-pop-value")).toHaveTextContent("71.0%"));

    expect(screen.getByTestId("prob-metric-pop-value")).toHaveTextContent("71.0% / 66.0%");
    expect(screen.getByTestId("prob-metric-pop-value")).not.toHaveTextContent("61.0%");
    expect(screen.getByTestId("prob-metric-pnl-value")).toHaveTextContent("₹123");
    expect(screen.getByTestId("prob-metric-sigma-value")).toHaveTextContent("₹55");
  });

  test("falls back locally when the SELECTED expiry's pops are null, ignoring the top-level mirror", async () => {
    const data = analytics({}, [
      {
        date: "2026-11-26",
        dte: 10,
        atmIv: 11.9,
        rr25: null,
        bf25: null,
        slope: null,
        fitR2: null,
        points: [],
        probability: {
          model: "flat-lognormal",
          flatPop: null,
          skewPop: null,
          expectedPnl: null,
          sigma: null,
          density: [],
          quantiles: { p05: null, p25: null, p50: null, p75: null, p95: null },
          cone: [],
        },
      },
    ]);

    view({ data, expiry: "2026-11-26" });
    await waitFor(() => expect(screen.getByTestId("prob-metric-pop-value")).toHaveTextContent("%"));
    expect(screen.getByTestId("prob-metric-pop-value")).not.toHaveTextContent("61.0%");
    expect(screen.getByTestId("prob-metric-sigma-value")).not.toHaveTextContent("₹39");
  });
});

describe("ProbPanel empty state", () => {
  test("shows an empty state without legs and no chart or scenario row", async () => {
    view({ legs: [] });
    await waitFor(() => expect(screen.getByTestId("prob-empty")).toHaveTextContent("Add a leg to see probability"));
    expect(screen.queryByTestId("prob-chart")).not.toBeInTheDocument();
    expect(screen.queryByTestId("prob-scenarios")).not.toBeInTheDocument();
    expect(chartStub.setOption).not.toHaveBeenCalled();
  });
});
