// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { createSignal } from "solid-js";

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

import {
  PAYOFF_GRID_BOTTOM,
  PAYOFF_GRID_TOP,
  PAYOFF_Y_NARROW_SPLIT_NUMBER,
  PAYOFF_Y_PAD_FRACTION,
  PAYOFF_Y_SPLIT_NUMBER,
  SIGMA_LABEL_OFFSET_Y,
  PayoffChartCore,
  buildPayoff,
  payoffYDomain,
  type PayoffSnapshot,
} from "./PayoffChartCore";
import type { DockLeg } from "@/state/optionsDock";
import * as palette from "@/ui/palette";

function condor(): DockLeg[] {
  return [
    { key: "CE|24200", expiry: "2026-03-26", side: "sell", type: "CE", strike: 24200, premium: 36.6, lots: 1, lotSize: 65 },
    { key: "CE|24500", expiry: "2026-03-26", side: "buy", type: "CE", strike: 24500, premium: 3.5, lots: 1, lotSize: 65 },
    { key: "PE|23800", expiry: "2026-03-26", side: "sell", type: "PE", strike: 23800, premium: 23.1, lots: 1, lotSize: 65 },
    { key: "PE|23500", expiry: "2026-03-26", side: "buy", type: "PE", strike: 23500, premium: 1.8, lots: 1, lotSize: 65 },
  ];
}

type Area = { color?: string; origin?: number };
type Series = {
  name?: string;
  data?: (number | null)[];
  connectNulls?: boolean;
  lineStyle?: { color?: string; width?: number };
  areaStyle?: Area;
  z?: number;
  markLine?: {
    data?: MarkLineDatum[];
  };
  markArea?: {
    data?: MarkAreaDatum[][];
  };
};
type MarkLineDatum = {
  yAxis?: number;
  xAxis?: string;
  lineStyle?: { color?: string; type?: string };
  label?: {
    show?: boolean;
    formatter?: string;
    color?: string;
    fontSize?: number;
    position?: string;
    align?: string;
    rotate?: number;
    offset?: [number, number];
  };
};
type MarkAreaDatum = {
  itemStyle?: { color?: string };
  label?: { show?: boolean; formatter?: string; fontSize?: number; position?: string; offset?: [number, number] };
  xAxis?: string;
};
type AxisLabel = {
  fontSize?: number;
  formatter?: (value: number) => string;
  hideOverlap?: boolean;
};
type ChartOption = {
  grid?: { containLabel?: boolean; top?: number; bottom?: number };
  xAxis?: { axisLabel?: AxisLabel & { showMinLabel?: boolean } };
  yAxis?: { axisLabel?: AxisLabel; splitNumber?: number; min?: number; max?: number };
  series?: Series[];
  graphic?: {
    type?: string;
    left?: number;
    right?: number;
    top?: number;
    style?: { text?: string; fontSize?: number };
  }[];
};

function lastOption(): ChartOption {
  return (chartStub.setOption.mock.calls.at(-1)?.[0] ?? {}) as ChartOption;
}

afterEach(() => {
  cleanup();
  chartStub.setOption.mockClear();
});

describe("PayoffChartCore series", () => {
  async function renderCondor() {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} iv={0.138} dteYears={2 / 365} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
  }

  test("profit and loss keep one side each and meet at every breakeven", async () => {
    await renderCondor();
    const snapshot = buildPayoff(condor(), 24031.5, 0.138, 2 / 365)!;
    const series = lastOption().series ?? [];
    const profit = series.find((s) => s.lineStyle?.color === palette.POSITIVE)!;
    const loss = series.find((s) => s.lineStyle?.color === palette.NEGATIVE)!;
    const categories = ((lastOption().xAxis as { data?: string[] } | undefined)?.data ?? []) as string[];

    // The sampled grid plus one exact crossing column per breakeven.
    expect(categories).toHaveLength(241 + snapshot.breakevens.length);
    expect(profit.data).toHaveLength(categories.length);
    expect(loss.data).toHaveLength(categories.length);
    expect(profit.connectNulls).toBe(false);
    expect(loss.connectNulls).toBe(false);
    expect(profit.areaStyle?.origin).toBe(0);
    expect(loss.areaStyle?.origin).toBe(0);

    let winners = 0;
    let losers = 0;
    snapshot.points.forEach((point) => {
      const i = categories.indexOf(String(Math.round(point.spot)));
      expect(i).toBeGreaterThanOrEqual(0);
      if (point.pnl >= 0.5) {
        winners += 1;
        expect(profit.data![i]).not.toBeNull();
        expect(loss.data![i]).toBeNull();
      } else if (point.pnl <= -0.5) {
        losers += 1;
        expect(loss.data![i]).not.toBeNull();
        expect(profit.data![i]).toBeNull();
      }
    });
    // The two colours must actually meet: a zero at the crossing in both.
    for (const be of snapshot.breakevens) {
      const i = categories.indexOf(String(Math.round(be)));
      expect(i).toBeGreaterThanOrEqual(0);
      expect(profit.data![i]).toBe(0);
      expect(loss.data![i]).toBe(0);
    }
    expect(winners).toBeGreaterThan(0);
    expect(losers).toBeGreaterThan(0);
  });

  test("fills are solid tints of POSITIVE / NEGATIVE and probability sits behind", async () => {
    await renderCondor();
    const series = lastOption().series ?? [];
    const profit = series.find((s) => s.lineStyle?.color === palette.POSITIVE)!;
    const loss = series.find((s) => s.lineStyle?.color === palette.NEGATIVE)!;
    expect(profit.areaStyle?.color).toBe(palette.alpha(palette.POSITIVE, 0.22));
    expect(loss.areaStyle?.color).toBe(palette.alpha(palette.NEGATIVE, 0.22));

    const probability = series.find((s) => s.name === "P(S)")!;
    expect(probability.z).toBeLessThan(profit.z!);
    expect(probability.areaStyle?.color).toBe(palette.alpha(palette.INFO, 0.1));
    // The bell outline traces the density over the translucent payoff fills;
    // an area-only wash was indistinguishable from the background.
    expect(probability.lineStyle).toMatchObject({ width: 1, color: palette.INFO });
    expect(Math.max(...(probability.data ?? []).map((value) => value ?? 0))).toBeGreaterThan(1);
    expect(
      lastOption().graphic?.some((item) => item.style?.text === "P(S) density · scaled"),
    ).toBe(true);
    // Caption sits top-right inside the plot: containLabel expands the
    // LEFT tick gutter for widest ticks (₹1.8L-class overran both the old
    // left:48 and left:72 anchors), so right-anchored placement clears
    // widest tick glyphs by construction.
    const densityCaption = (
      lastOption().graphic as
        | Array<{ left?: number; right?: number; top?: number; style?: { text?: string } }>
        | undefined
    )?.find((item) => item.style?.text === "P(S) density · scaled");
    expect(densityCaption?.right).toBe(8);
    expect(densityCaption?.top).toBe(16);
    expect(densityCaption?.left).toBeUndefined();
  });

  test("density caption is suppressed when the density series is empty", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} dteYears={2 / 365} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const texts = (lastOption().graphic ?? []).map((item) => item.style?.text);
    expect(texts).not.toContain("P(S) density · scaled");
    const probability = (lastOption().series ?? []).find((s) => s.name === "P(S)")!;
    expect(Math.max(...(probability.data ?? []).map((value) => value ?? 0))).toBe(0);
  });

  // Lane-10 precedence flipped deliberately (backend-wins everywhere): the
  // backend expectedMove prop is now FIRST; the gated snapshot σ is only the
  // fallback when the backend value is absent/NaN. These two pins reverse
  // the former snapshot-first expectations on purpose.
  test("footer ±1σ uses the backend expectedMove when the model has no IV (backend first, was fallback)", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} dteYears={2 / 365} expectedMove={300} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    expect(screen.getByTestId("options-expected-move-value")).toHaveTextContent("300");
  });

  test("footer ±1σ prefers backend expectedMove over the live snapshot σ (lane10 backend-wins, deliberately reversed from snapshot-first pin)", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} iv={0.138} dteYears={2 / 365} expectedMove={999} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    // Was 245 (snapshot σ) under snapshot-first precedence; backend 999 now wins.
    expect(screen.getByTestId("options-expected-move-value")).toHaveTextContent("999");
    expect(screen.getByTestId("options-expected-move-value")).not.toHaveTextContent("245");
  });

  test("footer ±1σ falls back to the snapshot σ only when backend expectedMove is absent/NaN", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} iv={0.138} dteYears={2 / 365} expectedMove={Number.NaN} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    expect(screen.getByTestId("options-expected-move-value")).toHaveTextContent("245");
  });

  test("an unbounded basket scales density from the plotted high, not ₹1", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore
          legs={[
            { key: "CE|24200", expiry: "2026-03-26", side: "buy", type: "CE", strike: 24200, premium: 100, lots: 1, lotSize: 65 },
          ]}
          spot={24031.5}
          iv={0.138}
          dteYears={2 / 365}
        />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    // maxProfit is null for a long call; the old ₹1 fallback flattened the
    // bell to the zero line while its caption still rendered.
    const probability = (lastOption().series ?? []).find((s) => s.name === "P(S)")!;
    expect(Math.max(...(probability.data ?? []).map((value) => value ?? 0))).toBeGreaterThan(100);
    expect(
      lastOption().graphic?.some((item) => item.style?.text === "P(S) density · scaled"),
    ).toBe(true);
  });

  test("an unbounded long call pads the y domain so the line never touches the top", async () => {
    const legs: DockLeg[] = [
      { key: "CE|24200", expiry: "2026-03-26", side: "buy", type: "CE", strike: 24200, premium: 100, lots: 1, lotSize: 65 },
    ];
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={legs} spot={24031.5} iv={0.138} dteYears={2 / 365} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const snapshot = buildPayoff(legs, 24031.5, 0.138, 2 / 365)!;
    const pnls = snapshot.points.map((point) => point.pnl);
    const yAxis = lastOption().yAxis!;
    expect(yAxis.max).toBeGreaterThan(Math.max(...pnls));
    expect(yAxis.min).toBeLessThan(Math.min(...pnls));
    // First strike tick must not collide with the lowest rupee tick.
    expect(lastOption().xAxis?.axisLabel?.showMinLabel).toBe(false);
    // The pure helper carries the same contract for bounded/flat curves.
    expect(payoffYDomain([0, 0]).max).toBeGreaterThan(0);
    expect(payoffYDomain([0, 0]).min).toBeLessThan(0);
    expect(payoffYDomain([-500, 300]).max).toBeGreaterThan(300);
    expect(payoffYDomain([-500, 300]).min).toBeLessThan(-500);
  });

  test("footer is a 28px minimum band, not a fixed 24px that clips two 12px lines", async () => {
    await renderCondor();
    const footer = screen.getByTestId("options-payoff-footer");
    expect(footer.className).not.toContain("h-[24px]");
    expect(footer.className).toContain("min-h-[28px]");
    // pb-1 lifts the value glyphs 4px off the viewport edge in the maximised
    // dock, where the footer bottom sits flush at 1000px (V416 diagnostics).
    expect(footer.className).toContain("pb-1");
    // Truncated cell values stay readable via their full text tooltip.
    expect(screen.getByTestId("options-max-pnl-value").getAttribute("title") ?? "").toContain("/");
  });

  test("the flat-vol disclosure is printed with the host's decimal IV", async () => {
    await renderCondor();
    expect(lastOption().graphic?.[0]?.style?.text).toBe("flat vol 13.8%");
  });

  test("axis ticks are 10px and contained inside the grid box", async () => {
    await renderCondor();
    const option = lastOption();
    // 9px labels were clipped by the band edge on the POSITION ODDS tab.
    expect(option.grid?.containLabel).toBe(true);
    expect(option.xAxis?.axisLabel?.fontSize).toBeGreaterThanOrEqual(10);
    expect(option.yAxis?.axisLabel?.fontSize).toBeGreaterThanOrEqual(10);
    expect(option.graphic?.[0]?.style?.fontSize).toBeGreaterThanOrEqual(10);
  });

  test("the payoff y axis budget stays at four intervals and prints rupees", async () => {
    await renderCondor();
    const option = lastOption();

    // The default six ticks stacked 10k labels 9px apart in the 1000px band.
    expect(option.yAxis?.splitNumber).toBe(PAYOFF_Y_SPLIT_NUMBER);
    expect(PAYOFF_Y_SPLIT_NUMBER).toBeLessThanOrEqual(3);
    expect(option.yAxis?.axisLabel?.formatter?.(60000)).toBe("₹60.0K");
  });

  test("guide captions reserve top room and stay inside the plot", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore
          legs={condor()}
          spot={24031.5}
          iv={0.138}
          dteYears={2 / 365}
          guides={[{ x: 24200, color: palette.INFO, dash: "dotted", label: "CE 1420" }]}
          breakevens={[24250]}
          sigmaBand={[23800, 24300]}
        />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const option = lastOption();
    expect(option.grid?.top).toBe(PAYOFF_GRID_TOP);
    expect(option.grid!.top!).toBeGreaterThanOrEqual(24);

    const guides = option.series!.find((s) => s.name === "guides")!.markLine!.data!;
    const captions = guides.filter((item) => item.label?.show);
    // Breakeven, spot and strike guides are all captioned on the canvas.
    expect(captions.map((item) => item.label!.formatter)).toEqual(["BE ₹24,250", "Spot", "CE 1420"]);
    for (const caption of captions) expect(caption.label!.position).toBe("insideEndTop");

    const bands = option.series!.find((s) => s.name === "prob-bands")!.markArea!.data!;
    const sigma = bands.find((entry) => entry[0].label?.formatter === "±1σ")![0];
    expect(sigma.label!.position).toBe("insideTopLeft");
  });

  test("the 390 option places no two guide captions in the same column", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      render(() => (
        <UIProvider>
          <PayoffChartCore
            legs={condor()}
            spot={24031.5}
            iv={0.138}
            dteYears={2 / 365}
            guides={[{ x: 24200, color: palette.INFO, dash: "dotted", label: "CE 24,200" }]}
            breakevens={[24250]}
          />
        </UIProvider>
      ));
      await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

      const option = lastOption();
      expect(option.grid?.bottom).toBe(PAYOFF_GRID_BOTTOM);

      const data = option.series!.find((s) => s.name === "guides")!.markLine!.data!;
      // At 390 the horizontal captions stay but stagger onto separate rows,
      // so no two share a pixel row and none is rotated over its guide.
      const captions = data.filter((item) => item.label?.formatter);
      expect(captions.map((item) => item.label!.formatter)).toEqual(["BE ₹24,250", "Spot", "CE 24,200"]);
      for (const caption of captions) {
        expect(caption.label!.rotate).toBe(0);
        expect(caption.label!.position).toBe("insideEndTop");
      }
      const spotCaption = data.find((item) => item.label?.formatter === "Spot")!;
      const strikeCaption = data.find((item) => item.label?.formatter === "CE 24,200")!;
      expect(spotCaption.label!.offset?.[1]).not.toBe(strikeCaption.label!.offset?.[1]);

      // The vertical guides themselves survive so the strikes stay locatable.
      expect(data.find((item) => item.xAxis === "24200")).toMatchObject({
        lineStyle: { color: palette.INFO, type: "dotted" },
      });
      expect(data.find((item) => item.xAxis === "24250")).toMatchObject({
        lineStyle: { color: palette.WARNING, type: "dotted" },
      });
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  test("the 390 option hides the ±1σ plot caption but keeps the band", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      render(() => (
        <UIProvider>
          <PayoffChartCore
            legs={condor()}
            spot={24031.5}
            iv={0.138}
            dteYears={2 / 365}
            sigmaBand={[23800, 24300]}
            shadeProfitLoss={true}
          />
        </UIProvider>
      ));
      await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

      const bands = lastOption().series!.find((s) => s.name === "prob-bands")!;
      const data = bands.markArea!.data! as MarkAreaDatum[][];
      expect(data).toHaveLength(3);
      const sigma = data[2][0];
      // The shaded band and both boundaries stay; only the text yields to the
      // footer cell, which still prints the computed expected move.
      expect(sigma.xAxis).toBe("23800");
      expect(data[2][1].xAxis).toBe("24300");
      expect(sigma.itemStyle?.color).toBe(palette.alpha(palette.INFO, 0.08));
      expect(sigma.label?.formatter).toBe("±1σ");
      expect(sigma.label?.show).toBe(false);
      expect(screen.getByTestId("options-expected-move")).toHaveTextContent("±1σ");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  test("the 390 option thins y ticks and drops overlapping labels", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      render(() => (
        <UIProvider>
          <PayoffChartCore legs={condor()} spot={24031.5} iv={0.138} dteYears={2 / 365} />
        </UIProvider>
      ));
      await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

      const option = lastOption();
      // The 390 plot is too short for the wide four-interval budget: five
      // 12px labels landed on the same rows. Ask for fewer ticks and let
      // ECharts drop any that still collide.
      expect(option.yAxis?.axisLabel?.hideOverlap).toBe(true);
      expect(option.yAxis?.splitNumber).toBeLessThan(PAYOFF_Y_SPLIT_NUMBER);
      expect(option.yAxis?.splitNumber).toBe(PAYOFF_Y_NARROW_SPLIT_NUMBER);
      // The axis, its rupee units and its font size are all still there.
      expect(option.yAxis?.axisLabel?.formatter?.(60000)).toBe("₹60.0K");
      expect(option.yAxis?.axisLabel?.fontSize).toBeGreaterThanOrEqual(10);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  test("wide widths keep the full y tick budget without hideOverlap", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
    try {
      render(() => (
        <UIProvider>
          <PayoffChartCore legs={condor()} spot={24031.5} iv={0.138} dteYears={2 / 365} />
        </UIProvider>
      ));
      await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

      const option = lastOption();
      expect(option.yAxis?.splitNumber).toBe(PAYOFF_Y_SPLIT_NUMBER);
      expect(option.yAxis?.axisLabel?.hideOverlap).toBeUndefined();
      expect(option.yAxis?.axisLabel?.formatter?.(60000)).toBe("₹60.0K");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  test("wide widths label the breakeven, spot and strike guides", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
    try {
      render(() => (
        <UIProvider>
          <PayoffChartCore
            legs={condor()}
            spot={24031.5}
            iv={0.138}
            dteYears={2 / 365}
            guides={[{ x: 24200, color: palette.INFO, dash: "dotted", label: "CE 24,200" }]}
            breakevens={[24250]}
          />
        </UIProvider>
      ));
      await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

      const data = lastOption().series!.find((s) => s.name === "guides")!.markLine!.data!;
      const captions = data.filter((item) => item.label?.show);
      expect(captions.map((item) => item.label!.formatter!)).toEqual(["BE ₹24,250", "Spot", "CE 24,200"]);
      expect(captions[0].label!.rotate).toBe(0);
      const guide = data.find((item) => item.xAxis === "24200")!;
      expect(guide.label).toMatchObject({
        show: true,
        formatter: "CE 24,200",
        color: palette.INFO,
        position: "insideEndTop",
        rotate: 0,
      });
      const spot = data.find((item) => item.lineStyle?.type === "solid")!;
      expect(spot.label).toMatchObject({ show: true, formatter: "Spot", color: palette.INFO });
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  test("the probability band keeps its σ caption and cannot collide with guides", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore
          legs={condor()}
          spot={24031.5}
          iv={0.138}
          dteYears={2 / 365}
          guides={[{ x: 24200, color: palette.INFO, dash: "dotted", label: "CE 24,200" }]}
          sigmaBand={[23800, 24300]}
        />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const option = lastOption();
    const guide = option.series!.find((s) => s.name === "guides")!.markLine!.data!.find(
      (item) => item.xAxis === "24200",
    )!;
    const bands = option.series!.find((s) => s.name === "prob-bands")!.markArea!.data!;
    const sigma = bands.find((entry) => entry[0].label?.formatter === "±1σ")![0];

    expect(guide.label).toMatchObject({ show: true, formatter: "CE 24,200", position: "insideEndTop" });
    expect(sigma.label!.position).toBe("insideTopLeft");
    expect(sigma.label!.offset).toEqual([4, SIGMA_LABEL_OFFSET_Y]);
    // 40 keeps ±1σ below the top:16 density row (26 put them on one line);
    // V286 measured 6 blank ink rows between density and σ.
    expect(SIGMA_LABEL_OFFSET_Y).toBe(40);
  });

  test("density legend sits on its own row below the flat-vol row", async () => {
    await renderCondor();
    const graphics = lastOption().graphic ?? [];
    const density = graphics.find((item) => item.style?.text === "P(S) density · scaled")!;
    const flatVol = graphics.find((item) => item.style?.text?.startsWith("flat vol"))!;

    // Anchors only: flat-vol top:2, density top:16 (+14 vs the top:2
    // intermediate staging baseline; see source comment for guide row 0).
    expect(flatVol).toMatchObject({ right: 8, top: 2 });
    expect(density).toMatchObject({ left: 48, top: 16 });
    // Anchor delta >=12, not glyph separation: V286 measured 4 blank ink
    // rows flat-vol->density (6 rows σ->density).
    expect(density.top! - flatVol.top!).toBeGreaterThanOrEqual(12);
  });

  test("zero, breakeven and spot guides ride their own empty series", async () => {
    await renderCondor();
    const snapshot = buildPayoff(condor(), 24031.5, 0.138, 2 / 365)!;
    const guides = lastOption().series!.find((s) => s.name === "guides")!;
    expect(guides.data).toEqual([]);

    const data = guides.markLine!.data!;
    expect(data[0]).toMatchObject({ yAxis: 0, lineStyle: { type: "dashed" } });
    expect(data[1]).toMatchObject({
      xAxis: Math.round(snapshot.breakevens[0]).toString(),
      lineStyle: { color: palette.WARNING, type: "dotted" },
    });
    expect(data.at(-1)).toMatchObject({
      xAxis: Math.round(24031.5).toString(),
      lineStyle: { color: palette.INFO, type: "solid" },
    });
    expect(data.at(-1)!.label).toMatchObject({
      show: true,
      formatter: "Spot",
      color: palette.INFO,
      position: "insideEndTop",
      rotate: 0,
    });
  });

  test("host guides add strike lines without replacing the model guides", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore
          legs={condor()}
          spot={24031.5}
          iv={0.138}
          dteYears={2 / 365}
          guides={[
            { x: 24200, color: palette.INFO, dash: "dotted", label: "CE 24.2K" },
            { x: 24000, color: palette.PRIMARY, dash: "dashed", label: "MP" },
          ]}
        />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const data = lastOption().series!.find((s) => s.name === "guides")!.markLine!.data! as any[];
    expect(data.find((item) => item.xAxis === "24200")).toMatchObject({
      lineStyle: { color: palette.INFO, type: "dotted" },
    });
    expect(data.find((item) => item.xAxis === "24000")).toMatchObject({
      lineStyle: { color: palette.PRIMARY, type: "dashed" },
    });
    expect(data[0]).toMatchObject({ yAxis: 0 });
    for (const [x, text] of [
      ["24200", "CE 24.2K"],
      ["24000", "MP"],
    ] as const) {
      expect(data.find((entry) => entry.xAxis === x).label).toMatchObject({
        show: true,
        formatter: text,
        position: "insideEndTop",
        rotate: 0,
      });
    }
  });

  test("adjacent spot and strike captions stagger to different rows and flip at the right edge", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore
          legs={condor()}
          spot={24031.5}
          iv={0.138}
          dteYears={2 / 365}
          guides={[
            { x: 24046, color: palette.WARNING, dash: "dotted", label: "PE 24,046" },
            { x: 26000, color: palette.INFO, dash: "dotted", label: "CE 26,000" },
          ]}
        />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const data = lastOption().series!.find((s) => s.name === "guides")!.markLine!.data!;
    const spot = data.find((item) => item.label?.formatter === "Spot")!;
    const adjacent = data.find((item) => item.label?.formatter === "PE 24,046")!;
    expect(spot.label!.show).toBe(true);
    expect(adjacent.label).toMatchObject({ show: true, color: palette.WARNING });
    // Lines a few pixels apart must not print their captions over each other.
    expect(spot.label!.offset?.[1]).not.toBe(adjacent.label!.offset?.[1]);
    const edge = data.find((item) => item.label?.formatter === "CE 26,000")!;
    expect(edge.label).toMatchObject({ show: true, align: "right", offset: [-6, edge.label!.offset![1]] });
  });

  test("leg, BE, spot and max-pain captions at one strike take four distinct role tiers", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore
          legs={condor()}
          spot={24000}
          iv={0.138}
          dteYears={2 / 365}
          guides={[
            { x: 24000, color: palette.INFO, dash: "dotted", label: "CE 24,000" },
            { x: 24000, color: palette.PRIMARY, dash: "dashed", label: "MP" },
          ]}
          breakevens={[24000]}
        />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const data = lastOption().series!.find((s) => s.name === "guides")!.markLine!.data! as any[];
    const byFormatter = (text: string) => data.find((item) => item.label?.formatter === text)!;
    // Role order leg > BE > spot > max-pain: four distinct baselines, so
    // no two captions share a row (or glyphs) at the dashed spot line.
    expect(byFormatter("CE 24,000").label.offset).toEqual([6, 2]);
    expect(byFormatter("BE ₹24,000").label.offset).toEqual([6, 20]);
    expect(byFormatter("Spot").label.offset).toEqual([6, 38]);
    expect(byFormatter("MP").label.offset).toEqual([6, 56]);
    const rows = ["CE 24,000", "BE ₹24,000", "Spot", "MP"].map(
      (text) => byFormatter(text).label.offset[1] as number,
    );
    expect(new Set(rows).size).toBe(4);
  });
});

describe("PayoffChartCore footer", () => {
  test("four labelled cells carry the shared testids", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} iv={0.138} dteYears={2 / 365} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const footer = screen.getByTestId("options-payoff-footer");
    expect(footer.children).toHaveLength(4);
    expect(screen.getByTestId("options-breakevens")).toHaveTextContent("BE");
    expect(screen.getByTestId("options-max-pnl")).toHaveTextContent("MAX P/L");
    expect(screen.getByTestId("options-expected-pnl")).toHaveTextContent("MODEL E[P&L]");
    expect(screen.getByTestId("options-expected-move")).toHaveTextContent("±1σ");
  });

  test("footer={false} drops the whole band", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} iv={0.138} footer={false} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    expect(screen.queryByTestId("options-payoff-footer")).not.toBeInTheDocument();
  });

  test("a missing DTE uses the 7/365 model fallback but hides ±1σ", async () => {
    let published: PayoffSnapshot | null = null;
    render(() => (
      <UIProvider>
        <PayoffChartCore
          legs={condor()}
          spot={24031.5}
          iv={0.138}
          onSnapshot={(snapshot) => (published = snapshot)}
        />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    // The payoff and POP are computed, but the DTE-dependent move is not shown.
    expect(published).not.toBeNull();
    expect(published!.pop).toBe(buildPayoff(condor(), 24031.5, 0.138, 7 / 365)!.pop);
    expect(screen.queryByTestId("options-expected-move")).not.toBeInTheDocument();
    expect(screen.getByTestId("options-payoff-footer").children).toHaveLength(3);
  });
});

describe("PayoffChartCore recompute gate", () => {
  test("IV and DTE changes refresh POP; a sub-epsilon spot move does not", async () => {
    const [iv, setIv] = createSignal(0.138);
    const [dte, setDte] = createSignal(2 / 365);
    const [spot, setSpot] = createSignal(24031.5);
    const snapshots: PayoffSnapshot[] = [];
    render(() => (
      <UIProvider>
        <PayoffChartCore
          legs={condor()}
          spot={spot()}
          iv={iv()}
          dteYears={dte()}
          onSnapshot={(snapshot) => snapshot && snapshots.push(snapshot)}
        />
      </UIProvider>
    ));
    await waitFor(() => expect(snapshots.length).toBeGreaterThan(0));
    const initialPop = snapshots.at(-1)!.pop;

    setSpot(24036.5); // +₹5 on 24 031 = 0.02 % — inside the gate.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(snapshots).toHaveLength(1);

    setIv(0.25);
    await waitFor(() => expect(snapshots.at(-1)!.pop).not.toBe(initialPop));
    const afterIv = snapshots.at(-1)!.pop;
    // The in-gate nudge did not recompute, so the next real recompute uses the
    // current spot (24 036.5) even though the displayed curve has not moved yet.
    expect(afterIv).toBe(buildPayoff(condor(), 24036.5, 0.25, 2 / 365)!.pop);

    setDte(10 / 365);
    await waitFor(() => expect(snapshots.at(-1)!.pop).not.toBe(afterIv));
    expect(snapshots.at(-1)!.pop).toBe(buildPayoff(condor(), 24036.5, 0.25, 10 / 365)!.pop);
  });

  test("a sub-epsilon spot tick does not repaint the canvas", async () => {
    const [spot, setSpot] = createSignal(24031.5);
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={spot()} iv={0.138} dteYears={2 / 365} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalledTimes(1));

    // A real move recomputes the snapshot; from then on the paint effect has a
    // live `props.spot` dependency and must still respect the gate.
    setSpot(24200); // +0.7 % — outside the gate.
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalledTimes(2));

    chartStub.setOption.mockClear();
    setSpot(24205); // +₹5 on 24 200 = 0.02 % — inside the gate.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(chartStub.setOption).not.toHaveBeenCalled();
  });

  test("a fixed canvas height is applied to the chart container", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore
          legs={condor()}
          spot={24031.5}
          iv={0.138}
          height={180}
          data-testid="core-fixed-height"
        />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    const chart = screen.getByTestId("core-fixed-height");
    expect(chart.parentElement?.style.height).toBe("180px");
  });
});

describe("PayoffChartCore optional probability visuals", () => {
  test("omitted props keep the PAYOFF canvas exactly as before", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} iv={0.138} dteYears={2 / 365} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const series = lastOption().series ?? [];
    expect(series.find((s) => s.name === "prob-bands")).toBeUndefined();
    const data = series.find((s) => s.name === "guides")!.markLine!.data!;
    const beLine = data.find((item) => item.lineStyle?.color === palette.WARNING)!;
    expect(beLine.label).toBeUndefined();
  });

  test("opt-in props add a wash/band series, labelled breakevens and a ±1σ band", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore
          legs={condor()}
          spot={24031.5}
          iv={0.138}
          dteYears={2 / 365}
          shadeProfitLoss={true}
          breakevens={[24000, 24400]}
          sigmaBand={[23800, 24300]}
        />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const bands = lastOption().series!.find((s) => s.name === "prob-bands")!;
    expect(bands.markArea!.data!).toHaveLength(3);
    const [profitWash, lossWash, sigma] = bands.markArea!.data! as any[];
    expect(profitWash[0].itemStyle.color).toBe(palette.alpha(palette.POSITIVE, 0.08));
    expect(lossWash[0].itemStyle.color).toBe(palette.alpha(palette.NEGATIVE, 0.08));
    expect(sigma[0].label.formatter).toBe("±1σ");
    // Wide charts keep the plot caption; only the 390 option suppresses it.
    expect(sigma[0].label.show).toBe(true);
    expect(sigma[0].xAxis).toBe("23800");

    const data = lastOption().series!.find((s) => s.name === "guides")!.markLine!.data! as any[];
    expect(data.find((item) => item.label?.formatter === "BE ₹24,000")).toMatchObject({
      xAxis: "24000",
      lineStyle: { color: palette.WARNING, type: "dotted" },
    });

    // Strike-line marks carry the same readable 10px as the axis ticks.
    expect(sigma[0].label.fontSize).toBeGreaterThanOrEqual(10);
    expect(
      data.find((item) => item.label?.formatter === "BE ₹24,000")!.label.fontSize,
    ).toBeGreaterThanOrEqual(10);
    // Guide captions carry a halo so the density bell (drawn beneath the
    // guides series) cannot strike through the glyphs.
    const beLabel = data.find((item) => item.label?.formatter === "BE ₹24,000")!.label;
    expect(beLabel.backgroundColor).toBe(palette.SURFACE);
    expect(beLabel.padding).toBeDefined();
    const spotLabel = data.find((item) => item.label?.formatter === "Spot")!.label;
    expect(spotLabel.backgroundColor).toBe(palette.SURFACE);
  });

  test("the density bell is scaled inside the domain, never clipped at the plot top", async () => {
    // Bull call spread whose theoretical max profit (₹4,43,250) sits far
    // beyond the ±10% sampled window: scaling the bell to the theoretical
    // value clipped it flat above the sampled-points domain.
    const legs: DockLeg[] = [
      { key: "CE|24000", expiry: "2026-03-26", side: "buy", type: "CE", strike: 24000, premium: 100, lots: 1, lotSize: 75 },
      { key: "CE|30000", expiry: "2026-03-26", side: "sell", type: "CE", strike: 30000, premium: 10, lots: 1, lotSize: 75 },
    ];
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={legs} spot={24031.5} iv={0.138} dteYears={2 / 365} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const option = lastOption() as any;
    const bell = (option.series ?? []).find((s: any) => s.name === "P(S)")!;
    const peak = Math.max(...(bell.data ?? []).map((value: any) => value ?? 0));
    const snapshot = buildPayoff(legs, 24031.5, 0.138, 2 / 365)!;
    const dataMax = Math.max(...snapshot.points.map((point) => point.pnl));

    expect(option.yAxis.max).toBe(payoffYDomain(snapshot.points.map((point) => point.pnl)).max);
    expect(dataMax).toBeLessThan(option.yAxis.max);
    expect(peak).toBeLessThanOrEqual(option.yAxis.max);
    expect(peak).toBeLessThan(443_250);
    expect(peak).toBeGreaterThan(0);
  });
});

describe("PayoffChartCore sampled window width", () => {
  test("widthPct forwards through buildPayoff and changes the sampled x range", () => {
    const spot = 24031.5;
    const base = buildPayoff(condor(), spot, 0.138, 2 / 365)!;
    const wide = buildPayoff(condor(), spot, 0.138, 2 / 365, { widthPct: 20 })!;

    // Default (10 %) keeps the model's own ±10 % window unchanged.
    expect(base.points[0].spot).toBeCloseTo(spot * 0.9, 3);
    expect(base.points.at(-1)!.spot).toBeCloseTo(spot * 1.1, 3);
    // 20 % widens both ends; the curve is still 241 samples.
    expect(wide.points).toHaveLength(base.points.length);
    expect(wide.points[0].spot).toBeCloseTo(spot * 0.8, 3);
    expect(wide.points.at(-1)!.spot).toBeCloseTo(spot * 1.2, 3);
    expect(wide.points[0].spot).toBeLessThan(base.points[0].spot);
    expect(wide.points.at(-1)!.spot).toBeGreaterThan(base.points.at(-1)!.spot);
  });

  test("the widthPct prop widens the rendered x-axis categories", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} iv={0.138} dteYears={2 / 365} widthPct={20} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const categories = ((lastOption().xAxis as { data?: string[] } | undefined)?.data ?? []) as string[];
    expect(categories).toHaveLength(243);
    expect(Number(categories[0])).toBeCloseTo(24031.5 * 0.8, 0);
    expect(Number(categories.at(-1))).toBeCloseTo(24031.5 * 1.2, 0);
  });

  test("omitting widthPct stays on the default ±10 % window", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} iv={0.138} dteYears={2 / 365} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const categories = ((lastOption().xAxis as { data?: string[] } | undefined)?.data ?? []) as string[];
    expect(Number(categories[0])).toBeCloseTo(24031.5 * 0.9, 0);
    expect(Number(categories.at(-1))).toBeCloseTo(24031.5 * 1.1, 0);
  });
});

describe("payoffYDomain", () => {
  test("pads the data extremes ~8% with no zero clamp", () => {
    expect(PAYOFF_Y_PAD_FRACTION).toBe(0.08);
    // All-profit range: the old min(0, …) clamp stretched the domain to ₹0.
    // Low side never crosses zero → 8% of range; high side pads 8% of itself.
    const domain = payoffYDomain([50_000, 130_000]);
    expect(domain.min).toBe(50_000 - 6_400);
    expect(domain.max).toBe(130_000 + 10_400);
    expect(domain.min).toBeGreaterThan(0);
    expect(domain.max).toBeLessThanOrEqual(130_000 * 1.08);
  });

  test("a long call tops out at exactly dataMax × 1.08, never a range-pad higher", () => {
    // Screenshot shape: debit −₹5,761 at the left edge, curve max ₹1.06L at
    // the right edge of the ±8% window. The old symmetric range pad put the
    // top gridline far above ₹1.06L; per-side pad caps it at 1.08× the max.
    const domain = payoffYDomain([-5_761, 106_000]);
    expect(domain.max).toBe(114_480);
    expect(domain.max).toBeLessThanOrEqual(106_000 * 1.08);
    expect(domain.min).toBe(-6_222);
    expect(domain.min).toBeLessThan(-5_761);
  });

  test("a flat plateau pads around its own level, and empty input stays ±₹1", () => {
    expect(payoffYDomain([50_000, 50_000])).toEqual({ min: 46_000, max: 54_000 });
    expect(payoffYDomain([])).toEqual({ min: -1, max: 1 });
    expect(payoffYDomain([0, 0])).toEqual({ min: -1, max: 1 });
  });

  test("the domain derives from plotted points only — no density-peak datum", () => {
    // The scaled density peak (theoretical maxProfit) must not stretch the
    // axis above the sampled curve high, however large it is.
    const domain = payoffYDomain([-5_000, 100_000]);
    expect(domain.max).toBe(108_000);
    expect(domain.min).toBe(-5_400);
  });

  test("a short structure keeps a negative domain padded past both extremes", () => {
    const domain = payoffYDomain([-130_000, -20_000]);
    expect(domain.min).toBe(-140_400);
    expect(domain.max).toBe(-11_200);
    expect(domain.max).toBeLessThan(0);
    expect(domain.max).toBeGreaterThan(-20_000);
  });

  test("a zero-crossing curve keeps y=0 inside the domain for breakeven dots", () => {
    const domain = payoffYDomain([-100_000, 100_000]);
    expect(domain).toEqual({ min: -108_000, max: 108_000 });
    expect(domain.min).toBeLessThan(0);
    expect(domain.max).toBeGreaterThan(0);
  });

  test("no IV quote omits the flat-vol disclosure and the y grid is dotted", async () => {
    render(() => (
      <UIProvider>
        <PayoffChartCore legs={condor()} spot={24031.5} dteYears={2 / 365} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const texts = (lastOption().graphic ?? []).map((item) => item.style?.text ?? "");
    expect(texts.some((text) => text.startsWith("flat vol"))).toBe(false);
    expect((lastOption().yAxis as any)?.splitLine?.lineStyle?.type).toBe("dotted");
    expect((lastOption().yAxis as any)?.min).toBeLessThan((lastOption().yAxis as any)?.max);
  });
});
