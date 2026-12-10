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
    // Spot and max pain share x=100, so their captions stagger onto their
    // role tiers (spot tier 2, MP tier 3 in the core allocator) instead of
    // the old rotated stack; every leg strike is captioned in its guide colour.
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
    expect(spotGuide.label.offset).toEqual([6, 38]);
    expect(mpGuide.label.offset).toEqual([6, 56]);

    const bands = option().series!.find((series) => series.name === "prob-bands");
    expect(bands?.markArea?.data).toHaveLength(3); // profit wash, loss wash, ±1σ band
    expect(bands!.markArea!.data![2][0].label?.formatter).toBe("±1σ");
  });

  test("keeps the flat-vol disclosure in the chart", async () => {
    view();
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    expect(option().graphic?.[0]?.style?.text).toBe("flat vol 13.8%");
  });

  test("omits the flat-vol disclosure entirely when no IV quote feeds it", async () => {
    view({ iv: null });
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    const texts = (option().graphic ?? []).map((item) => item.style?.text ?? "");
    expect(texts.some((text) => text.startsWith("flat vol"))).toBe(false);
    expect(texts.some((text) => text.includes("—%"))).toBe(false);
  });

  test("chart slot flex-fills the panel height instead of hugging the top", async () => {
    view();
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const root = screen.getByTestId("analytics-prob");
    expect(root.className).toContain("h-full");
    expect(root.className).toContain("flex-1");
    const slot = screen.getByTestId("prob-chart-slot");
    expect(slot.className).toContain("flex-1");
    expect(slot.className).toContain("min-h-[220px]");
    expect(slot.contains(screen.getByTestId("prob-chart"))).toBe(true);
    // PayoffChartCore root link: its fragment-root box is the slot's flex
    // item and the canvas div fills it absolutely (AnalyticsChartCore idiom).
    const coreRoot = screen.getByTestId("prob-chart").parentElement!;
    expect(slot.contains(coreRoot)).toBe(true);
    expect(coreRoot.className).toContain("relative");
    expect(coreRoot.className).toContain("flex-1");
    expect(coreRoot.className).toContain("min-h-0");
    // Mirrors the smile slot contract: no fixed pixel height anywhere
    // between the panel root and the canvas, so a tall panel hands its
    // spare height to the chart (and 390 keeps its floor, then scrolls).
    for (let node: HTMLElement | null = screen.getByTestId("prob-chart"); node && node !== root; ) {
      expect(node.style.height).not.toMatch(/^\d+px$/);
      node = node.parentElement as HTMLElement | null;
    }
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
    // Compact density: scenario strip hugs the chart/footer at the 2px step.
    expect(row.className).toContain("px-1.5");
    expect(row.className).toContain("py-0.5");
    expect(row.className).not.toContain("py-1 ");
    // The ladder is chart-adjacent text: 10px is the readability floor.
    expect((screen.getByTestId("prob-scenario-0") as HTMLElement).style.fontSize).toBe("12px");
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

  test("keeps the flat POP value and puts the skew note on its own line, dash-free", async () => {
    view({ data: analytics({ skewPop: null }) });
    await waitFor(() =>
      expect(screen.getByTestId("prob-metric-pop-value")).toHaveTextContent("61.0%"),
    );

    expect(screen.getByTestId("prob-metric-pop-value")).not.toHaveTextContent("—");
    expect(screen.getByTestId("prob-metric-pop-value")).not.toHaveTextContent("unavailable");
    const note = screen.getByTestId("prob-skew-note");
    // Neutral wording: this panel has no instrument-type signal, and the
    // note also renders on indices where "for stocks" is wrong context.
    expect(note).toHaveTextContent("Skew POP unavailable");
    expect(note).not.toHaveTextContent("for stocks");
    expect((note as HTMLElement).style.fontSize).toBe("12px");
  });

  test("falls back to flat-vol wording without an analytics payload", async () => {
    view({ data: null });
    await waitFor(() => expect(screen.getByTestId("prob-metric-density-value")).toHaveTextContent("flat vol"));
    await waitFor(() => expect(screen.getByTestId("prob-skew-note")).toBeInTheDocument());
    expect(screen.getByTestId("prob-metric-pop-value")).toHaveTextContent(/\d+\.\d+%/);
    expect(screen.getByTestId("prob-metric-pop-value")).not.toHaveTextContent("—");
  });

  test("omits POP / EXPECTED P&L / 1σ segments entirely when every input is absent", async () => {
    view({
      iv: null,
      data: analytics({ flatPop: null, skewPop: null, expectedPnl: null, sigma: null }),
    });
    await waitFor(() => expect(screen.getByTestId("prob-scenarios")).toBeInTheDocument());

    expect(screen.queryByTestId("prob-metric-pop")).not.toBeInTheDocument();
    expect(screen.queryByTestId("prob-metric-pnl")).not.toBeInTheDocument();
    expect(screen.queryByTestId("prob-metric-sigma")).not.toBeInTheDocument();
    expect(screen.queryByTestId("prob-skew-note")).not.toBeInTheDocument();
    const footer = screen.getByTestId("prob-footer");
    expect(footer.textContent).not.toContain("—");
    // Only MODEL remains, and as the sole cell it spans the phone row
    // instead of stranding a half-width orphan (AnalyticsFooter pattern).
    expect(footer.children).toHaveLength(1);
    expect(footer.children[0].className).toContain("w-full");
  });

  test("ProbFooter mirrors AnalyticsFooter: min-height (not fixed) plus bottom clearance", async () => {
    view();
    await waitFor(() => expect(screen.getByTestId("prob-metric-pop-value")).toHaveTextContent("61.0% / 58.0%"));

    const footer = screen.getByTestId("prob-footer");
    const tokens = footer.className.split(" ");
    // Fixed sm:h-[24px] clipped label+value glyphs (~28px) against
    // overflow-hidden ancestors; AnalyticsFooter uses min-height + pb-1.5
    // so glyphs clear the panel bottom edge (verifier minor, IV lane).
    expect(tokens).toContain("sm:min-h-[24px]");
    expect(tokens).not.toContain("sm:h-[24px]");
    expect(tokens).toContain("pb-1.5");
    expect(tokens).toContain("sm:flex-nowrap");
  });

  test("omits the whole footer when MODEL has no source either (all-null)", async () => {
    view({
      iv: null,
      data: analytics({ model: null, flatPop: null, skewPop: null, expectedPnl: null, sigma: null }),
    });
    await waitFor(() => expect(screen.getByTestId("prob-scenarios")).toBeInTheDocument());

    expect(screen.queryByTestId("prob-footer")).not.toBeInTheDocument();
    expect(screen.queryByTestId("prob-metric-density")).not.toBeInTheDocument();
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
