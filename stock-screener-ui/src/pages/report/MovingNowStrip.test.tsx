// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal, type JSX } from "solid-js";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import type { OiPoint } from "./niftyFlowRead";

const [oiPoints, setOiPoints] = createSignal<OiPoint[]>([]);
const [report, setReport] = createSignal<any>(null);
const [mode, setMode] = createSignal("live");

const mockStore = {
  data: { oiPoints, report },
  selection: { mode },
};

vi.mock("./ReportContext", () => ({ useNiftyReport: () => mockStore }));

const { MovingNowStrip } = await import("./MovingNowStrip");

function mount() {
  return render(() => (
    <UIProvider>
      <MovingNowStrip />
    </UIProvider>
  ) as JSX.Element);
}

function at(min: number): string {
  const total = 9 * 60 + min;
  const hh = String(Math.floor(total / 60)).padStart(2, "0");
  const mm = String(total % 60).padStart(2, "0");
  return `2026-11-17T${hh}:${mm}:00+05:30`;
}

/** Points from 09:16 (min 1) to 09:31 (min 16), spot rising by `step`. A stale
 *  09:10 point sits outside the 15m window and must not enter the deltas. */
function risingPoints(step = 0.6666667): OiPoint[] {
  const points: OiPoint[] = [
    { t: at(0 - 5), ce: 60_000_000, pe: 10_000_000, spot: 24_900 },
  ];
  for (let i = 0; i <= 15; i++) {
    const net = -10_000_000 + i * 850_000; // -10.0M → +2.75M
    const ce = 20_000_000;
    points.push({
      t: at(1 + i),
      ce,
      pe: ce + net,
      spot: 25_002 + i * step,
    });
  }
  return points;
}

function futuresReport(over: Record<string, unknown> = {}) {
  return {
    spot: 25_012,
    futures: {
      symbol: "NIFTY-FUT",
      instrument_key: "NSE_FO|NIFTY26NOVFUT",
      expiry: "2026-11-26",
      series: [
        { t: at(15), close: 25_010, oi: 1_000_000, volume: 10 },
        { t: at(16), close: 25_020.5, oi: 1_100_000, volume: 12 },
      ],
      change_pts: 10.5,
      oi_change: 100_000,
      regime: "long_buildup",
      as_of: at(16),
    },
    ...over,
  };
}

afterEach(() => {
  cleanup();
  setOiPoints([]);
  setReport(null);
  setMode("live");
});

describe("MovingNowStrip", () => {
  test("renders spot delta, net OI and basis level over the last 15m", () => {
    setOiPoints(risingPoints());
    setReport(futuresReport());
    mount();

    expect(screen.getByTestId("moving-now-strip")).toBeInTheDocument();
    // Window starts 09:16 (spot 25,002) and ends 09:31 (spot 25,012).
    expect(screen.getByTestId("moving-now-spot-value")).toHaveTextContent("25,012");
    expect(screen.getByTestId("moving-now-spot-delta")).toHaveTextContent("+10.0");
    const spotLine = screen
      .getByTestId("moving-now-spot")
      .querySelector("polyline") as unknown as SVGPolylineElement;
    expect(spotLine).not.toBeNull();
    expect(spotLine.getAttribute("stroke")).toBe(palette.POSITIVE);
    expect(spotLine.getAttribute("points")).not.toBe("");

    // Latest net = PE − CE = +2.75M; the window change is positive.
    expect(screen.getByTestId("moving-now-flow")).toHaveTextContent("NET OI 15m");
    expect(screen.getByTestId("moving-now-flow-value")).toHaveTextContent("+2.8M");
    const flowLine = screen
      .getByTestId("moving-now-flow")
      .querySelector("polyline") as unknown as SVGPolylineElement;
    expect(flowLine.getAttribute("stroke")).toBe(palette.POSITIVE);

    // Basis = last futures close 25,020.5 − spot 25,012 = +8.5.
    expect(screen.getByTestId("moving-now-basis")).toHaveTextContent("BASIS");
    expect(screen.getByTestId("moving-now-basis-value")).toHaveTextContent("+8.5");
  });

  test("a falling spot and a falling net stroke NEGATIVE with signed deltas", () => {
    const points: OiPoint[] = [];
    for (let i = 0; i <= 5; i++) {
      const ce = 20_000_000 + i * 1_000_000;
      points.push({
        t: at(11 + i),
        ce,
        pe: 20_000_000 - i * 500_000,
        spot: 25_100 - i * 4,
      });
    }
    setOiPoints(points);
    setReport(null);
    mount();

    expect(screen.getByTestId("moving-now-spot-delta")).toHaveTextContent("−20.0");
    const spotLine = screen
      .getByTestId("moving-now-spot")
      .querySelector("polyline") as unknown as SVGPolylineElement;
    expect(spotLine.getAttribute("stroke")).toBe(palette.NEGATIVE);
    // Latest net: pe 17.5M − ce 25M = −7.5M, window change negative.
    expect(screen.getByTestId("moving-now-flow-value")).toHaveTextContent("−7.5M");
    const flowLine = screen
      .getByTestId("moving-now-flow")
      .querySelector("polyline") as unknown as SVGPolylineElement;
    expect(flowLine.getAttribute("stroke")).toBe(palette.NEGATIVE);
    // No futures block → honest empty reason, no invented level.
    expect(screen.getByTestId("moving-now-basis")).toHaveTextContent("BASIS");
    expect(screen.getByTestId("moving-now-basis-empty")).toHaveTextContent("No futures series");
    expect(screen.queryByTestId("moving-now-basis-value")).toBeNull();
  });

  test("no series anywhere hides the whole strip instead of showing dash chrome", () => {
    setOiPoints([]);
    setReport(null);
    mount();

    expect(screen.queryByTestId("moving-now-strip")).toBeNull();
  });

  test("a single point is not enough for a line", () => {
    setOiPoints([{ t: at(16), ce: 1_000_000, pe: 2_000_000, spot: 25_012 }]);
    setReport(futuresReport());
    mount();

    expect(screen.getByTestId("moving-now-spot-empty")).toHaveTextContent("Not enough spot points yet");
    expect(screen.getByTestId("moving-now-spot").querySelector("polyline")).toBeNull();
    expect(screen.getByTestId("moving-now-flow-empty")).toHaveTextContent("No 15m OI series");
    // Basis does not depend on the sparkline window.
    expect(screen.getByTestId("moving-now-basis-value")).toHaveTextContent("+8.5");
  });

  test("flat points show +0.0, never NaN", () => {
    setOiPoints([
      { t: at(15), ce: 10_000_000, pe: 12_000_000, spot: 25_000 },
      { t: at(16), ce: 10_000_000, pe: 12_000_000, spot: 25_000 },
    ]);
    setReport(null);
    mount();

    expect(screen.getByTestId("moving-now-spot-delta")).toHaveTextContent("+0.0");
    expect(screen.getByTestId("moving-now-strip").textContent).not.toContain("NaN");
  });

  test("a chain series from another session never prints its spot in this frame", () => {
    // P0: the frame says 22,363 but the 15m chain was the live 25,933.9 series.
    setOiPoints([
      { t: "2026-12-08T09:16:00+05:30", ce: 1, pe: 2, spot: 25_941 },
      { t: "2026-12-08T09:31:00+05:30", ce: 1, pe: 2, spot: 25_933.9 },
    ]);
    setReport({
      ...futuresReport(),
      spot: 22_363.35,
      date: "2026-10-12",
      futures: {
        ...futuresReport().futures,
        series: [{ t: at(16), close: 22_366.35, oi: 1_100_000, volume: 12 }],
      },
    });
    mount();

    expect(screen.queryByTestId("moving-now-spot-value")).toBeNull();
    expect(screen.queryByTestId("moving-now-spot-spark")).toBeNull();
    expect(screen.getByTestId("moving-now-spot-empty")).toHaveTextContent(
      "No spot series for this session",
    );
    expect(screen.getByTestId("moving-now-strip").textContent).not.toContain("25,933.9");
    // The basis cell still uses the frame's one spot, not the chain's.
    expect(screen.getByTestId("moving-now-basis-value")).toHaveTextContent("+3.0");
  });

  test("an in-session chain that disagrees with the frame spot is rejected, not averaged", () => {
    setOiPoints([
      { t: at(15), ce: 1, pe: 2, spot: 25_940 },
      { t: at(16), ce: 1, pe: 2, spot: 25_933.9 },
    ]);
    setReport({ ...futuresReport(), spot: 22_363.35, date: "2026-11-17" });
    mount();

    expect(screen.queryByTestId("moving-now-spot-value")).toBeNull();
    expect(screen.getByTestId("moving-now-spot-empty")).toHaveTextContent(
      "Chain spot does not match this frame",
    );
  });

  test("the strip stacks its three cells on a phone instead of squeezing them", () => {
    setOiPoints(risingPoints());
    setReport(futuresReport());
    mount();

    const strip = screen.getByTestId("moving-now-strip");
    expect(strip.className).toContain("flex-col");
    expect(strip.className).toContain("min-[600px]:flex-row");
    for (const id of ["moving-now-spot", "moving-now-flow", "moving-now-basis"]) {
      expect(screen.getByTestId(id).className).toContain("max-[600px]:flex-row");
    }
  });

  test("renders nothing in EOD mode", () => {
    setMode("eod");
    setOiPoints(risingPoints());
    setReport(futuresReport());
    mount();

    expect(screen.queryByTestId("moving-now-strip")).not.toBeInTheDocument();
  });
});
