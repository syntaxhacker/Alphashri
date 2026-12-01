// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test } from "vitest";
import type { JSX } from "solid-js";
import { render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import type { NiftyGex, NiftyTape, NiftyTapeRow } from "@/types/niftyReport";
import {
  NiftyGammaTime,
  buildGammaChart,
  buildGammaSeries,
  formatGammaCr,
  gammaRegime,
  gammaSignColor,
  gammaStats,
  spotVsFlip,
} from "./NiftyGammaTime";


function TestWrapper(props: { children?: JSX.Element }) {
  return <UIProvider>{props.children}</UIProvider>;
}

function row(overrides?: Partial<NiftyTapeRow>): NiftyTapeRow {
  return {
    t: "2026-10-14T09:15:00+05:30",
    spot: 25750,
    call_doi: 0,
    put_doi: 0,
    net: 0,
    net_pct: 0,
    call_tick: 0,
    put_tick: 0,
    pcr_vol: 1,
    pcr_oi: 1,
    pcr_doi: 1,
    spot_flip: null,
    max_pain: 25700,
    flip: 25650,
    walls: { call: 26000, put: 25500 },
    net_gex: 5.5,
    ...overrides,
  };
}

function tape(rows: NiftyTapeRow[], overrides?: Partial<NiftyTape>): NiftyTape {
  return {
    date: "2026-10-14",
    interval_sec: 60,
    rows,
    ...overrides,
  };
}

function gex(overrides?: Partial<NiftyGex>): NiftyGex {
  return {
    strikes: [],
    netTotal: 42.123,
    regime: "long",
    topPositive: [{ strike: 26100, netGex: 12 }],
    topNegative: [{ strike: 25400, netGex: -9 }],
    zeroCross: 25680,
    ...overrides,
  };
}

function strikeNet(strike: number, netGex: number) {
  return { strike, callGex: Math.max(netGex, 0), putGex: Math.min(netGex, 0), netGex };
}

describe("buildGammaSeries", () => {
  test("skips null / undefined / non-finite net_gex and preserves tape order", () => {
    const series = buildGammaSeries([
      row({ t: "09:15", net_gex: 1 }),
      row({ t: "09:16", net_gex: null }),
      row({ t: "09:17", net_gex: undefined }),
      row({ t: "09:18", net_gex: NaN }),
      row({ t: "09:19", net_gex: -2.5 }),
    ]);
    expect(series).toEqual([
      { t: "09:15", netGex: 1 },
      { t: "09:19", netGex: -2.5 },
    ]);
  });

  test("keeps the raw timestamp string untouched", () => {
    const iso = "2026-10-14T13:06:00+05:30";
    expect(buildGammaSeries([row({ t: iso, net_gex: 0 })])).toEqual([
      { t: iso, netGex: 0 },
    ]);
  });

  test("empty / absent rows yield an empty series", () => {
    expect(buildGammaSeries([])).toEqual([]);
    expect(buildGammaSeries(undefined as unknown as NiftyTapeRow[])).toEqual([]);
  });
});

describe("gammaStats fallbacks", () => {
  test("tape-only: uses the last row's gamma, flip and walls", () => {
    const rows = [
      row({
        t: "09:15",
        net_gex: 1,
        flip: 111,
        walls: { call: 1111, put: 2222 },
      }),
      row({
        t: "09:40",
        net_gex: 8.25,
        flip: 25670,
        walls: { call: 26100, put: 25400 },
      }),
    ];
    expect(gammaStats(rows, undefined, 25750)).toEqual({
      now: 8.25,
      flip: 25670,
      callWall: 26100,
      putWall: 25400,
    });
  });

  test("gex-only: uses the GEX snapshot and leaves walls absent", () => {
    expect(gammaStats([], gex(), 25750)).toEqual({
      now: 42.123,
      flip: 25680,
      callWall: null,
      putWall: null,
    });
  });

  test("frame gex.netTotal wins; walls come from the chain's wall list", () => {
    const rows = [
      row({ net_gex: 3.5, flip: 999, walls: { call: 1, put: 2 } }),
    ];
    const stats = gammaStats(rows, gex(), 25750, {
      calls: [{ strike: 26100, oi: 5000 }],
      puts: [{ strike: 25400, oi: 6000 }],
    });
    expect(stats.now).toBe(42.123);
    expect(stats.flip).toBe(25680);
    expect(stats.callWall).toBe(26100);
    expect(stats.putWall).toBe(25400);
  });

  test("tape walls are the fallback when the chain list is absent", () => {
    const rows = [
      row({ net_gex: 3.5, flip: 999, walls: { call: 1, put: 2 } }),
    ];
    const stats = gammaStats(rows, gex(), 25750);
    expect(stats.callWall).toBe(1);
    expect(stats.putWall).toBe(2);
  });

  test("degraded (no greeks) blanks now/flip but keeps the OI walls", () => {
    expect(
      gammaStats([], gex(), 25750, { calls: [{ strike: 26100, oi: 1 }], puts: [] }, true),
    ).toEqual({
      now: null,
      flip: null,
      callWall: 26100,
      putWall: null,
    });
  });

  test("neither source: every stat is null (never NaN)", () => {
    expect(gammaStats([], undefined, 25750)).toEqual({
      now: null,
      flip: null,
      callWall: null,
      putWall: null,
    });
  });

  test("a row without net_gex still contributes flip / walls", () => {
    const rows = [
      row({ net_gex: null, flip: 25400, walls: { call: 26000, put: 25100 } }),
    ];
    expect(gammaStats(rows, undefined, 25750)).toEqual({
      now: null,
      flip: 25400,
      callWall: 26000,
      putWall: 25100,
    });
  });

  test("a zero flip is absent, from the gex payload or the tape fallback", () => {
    expect(gammaStats([], gex({ zeroCross: 0, strikes: [] }), 25958.65).flip).toBeNull();
    expect(gammaStats([row({ flip: 0 })], undefined, 25958.65).flip).toBeNull();
    expect(gammaStats([row({ flip: -1 })], undefined, 25958.65).flip).toBeNull();
  });
});

describe("buildGammaChart", () => {
  test("builds a single area series carrying the plotted values", () => {
    const series = buildGammaSeries([
      row({ t: "2026-10-14T09:15:00+05:30", net_gex: 1 }),
      row({ t: "2026-10-14T09:16:00+05:30", net_gex: -2 }),
    ]);
    const chart = buildGammaChart(series);
    expect(chart.series).toHaveLength(1);
    expect(chart.series[0].name).toBe("Net γ");
    expect(chart.series[0].points).toEqual([1, -2]);
    expect(chart.series[0].axis).toBe(0);
    expect(chart.series[0].area).toBe(true);
    expect(chart.series[0].color).toBe(palette.TERM_GAMMA);
    expect(chart.labels).toEqual(["09:15", "09:16"]);
    expect(chart.zeroLine).toBe(true);
  });

  test("empty series still produces a valid chart with one series and zeroLine", () => {
    const chart = buildGammaChart([]);
    expect(chart.series).toHaveLength(1);
    expect(chart.labels).toEqual([]);
    expect(chart.zeroLine).toBe(true);
  });

  test("sign helper still classifies the current value", () => {
    expect(gammaSignColor(-4)).toBe(palette.TERM_GAMMA_NEG);
    expect(gammaSignColor(0)).toBe(palette.TERM_GAMMA);
    expect(gammaSignColor(null)).toBe(palette.TERM_GAMMA);
  });
});

describe("formatGammaCr", () => {
  test("signs and rounds to 2 dp, dashes the absent values", () => {
    expect(formatGammaCr(5.5)).toBe("+5.50 Cr");
    expect(formatGammaCr(-2.5)).toBe("-2.50 Cr");
    expect(formatGammaCr(0)).toBe("+0.00 Cr");
    expect(formatGammaCr(null)).toBe("—");
    expect(formatGammaCr(undefined)).toBe("—");
    expect(formatGammaCr(NaN)).toBe("—");
  });
});

describe("NiftyGammaTime render", () => {
  test("renders the four stats and the chart from tape + gex", () => {
    render(() => 
      <NiftyGammaTime
        tape={tape([row({ t: "2026-10-14T09:15:00+05:30", net_gex: 2 }), row({ t: "2026-10-14T09:16:00+05:30", net_gex: 5.5 })])}
        gex={gex()}
        spot={25750}
      />,
      { wrapper: TestWrapper },
    );

    expect(screen.getByTestId("nifty-gamma-time-panel")).toBeInTheDocument();
    expect(screen.getByTestId("nifty-gamma-now")).toHaveTextContent("+42.12 Cr");
    expect(screen.getByTestId("nifty-gamma-flip")).toHaveTextContent("25,680");
    expect(screen.getByTestId("nifty-gamma-callwall")).toHaveTextContent("26,000");
    expect(screen.getByTestId("nifty-gamma-putwall")).toHaveTextContent("25,500");

    expect(screen.getByTestId("nifty-gamma-time-chart")).toBeInTheDocument();
    const chart = screen.getByTestId("nifty-gamma-time-chart");
    expect(chart.querySelector("svg")).toBeInTheDocument();
    expect(screen.queryByTestId("nifty-gamma-time-empty")).not.toBeInTheDocument();
    // Source comments must never leak into the rendered panel as text.
    expect(screen.getByTestId("nifty-gamma-time-panel")).not.toHaveTextContent(
      "Explicit px height",
    );
    expect(screen.getByTestId("nifty-gamma-time-panel")).not.toHaveTextContent("// Explicit");
  });

  test("uses the report's wall list for call/put walls", () => {
    render(() => 
      <NiftyGammaTime
        rows={[row({ net_gex: 2, walls: { call: 9999, put: 8888 } })]}
        walls={{
          calls: [{ strike: 26100, oi: 5000 }],
          puts: [{ strike: 25400, oi: 6000 }],
        }}
        spot={25750}
      />,
      { wrapper: TestWrapper },
    );
    expect(screen.getByTestId("nifty-gamma-callwall")).toHaveTextContent("26,100");
    expect(screen.getByTestId("nifty-gamma-putwall")).toHaveTextContent("25,400");
  });

  test("degraded gamma renders n/a instead of a contract count", () => {
    render(() => 
      <NiftyGammaTime
        rows={[row({ net_gex: 17_435_535 })]}
        gex={gex({ netTotal: 17_435_535 })}
        spot={25750}
        degraded
      />,
      { wrapper: TestWrapper },
    );
    expect(screen.getByTestId("nifty-gamma-now")).toHaveTextContent("n/a");
    expect(screen.getByTestId("nifty-gamma-now")).not.toHaveTextContent("17");
    expect(screen.getByTestId("nifty-gamma-flip")).toHaveTextContent("n/a");
    // An OI proxy has no option greeks — no γ regime can be read from it.
    expect(screen.queryByTestId("nifty-gamma-regime")).not.toBeInTheDocument();
  });

  test("tape-only (no gex) still resolves stats from the last row", () => {
    render(() => 
      <NiftyGammaTime
        tape={tape([row({ net_gex: -3.25, flip: 25500, walls: { call: 25900, put: 25200 } })])}
        spot={25750}
      />,
      { wrapper: TestWrapper },
    );
    expect(screen.getByTestId("nifty-gamma-now")).toHaveTextContent("-3.25 Cr");
    expect(screen.getByTestId("nifty-gamma-flip")).toHaveTextContent("25,500");
    expect(screen.getByTestId("nifty-gamma-callwall")).toHaveTextContent("25,900");
    expect(screen.getByTestId("nifty-gamma-putwall")).toHaveTextContent("25,200");
  });

  test("shows the empty state and dashes when no row carries net_gex", () => {
    render(() => 
      <NiftyGammaTime tape={tape([row({ net_gex: null })])} spot={25750} />,
      { wrapper: TestWrapper },
    );
    expect(screen.getByTestId("nifty-gamma-time-panel")).toBeInTheDocument();
    expect(screen.getByTestId("nifty-gamma-time-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("nifty-gamma-time-chart")).not.toBeInTheDocument();
    expect(screen.getByTestId("nifty-gamma-now")).toHaveTextContent("—");
  });

  test("renders without a tape or gex without crashing", () => {
    render(() => <NiftyGammaTime spot={25750} />, { wrapper: TestWrapper });
    expect(screen.getByTestId("nifty-gamma-time-empty")).toBeInTheDocument();
    expect(screen.getByTestId("nifty-gamma-flip")).toHaveTextContent("—");
    expect(screen.getByTestId("nifty-gamma-callwall")).toHaveTextContent("—");
    expect(screen.getByTestId("nifty-gamma-putwall")).toHaveTextContent("—");
  });

  test("a zero flip renders as absent with no spot-vs-flip line", () => {
    render(() =>
      <NiftyGammaTime
        rows={[row({ net_gex: 5.5, flip: 0 })]}
        gex={gex({ zeroCross: 0, strikes: [] })}
        spot={25958.65}
      />,
      { wrapper: TestWrapper },
    );
    expect(screen.getByTestId("nifty-gamma-flip")).toHaveTextContent("—");
    expect(screen.queryByTestId("nifty-gamma-spot-flip")).not.toBeInTheDocument();
  });

  test("explains the regime in words and shows spot vs flip", () => {
    render(() => 
      <NiftyGammaTime
        tape={tape([row({ net_gex: 5.5, flip: 25680 })])}
        spot={25750}
      />,
      { wrapper: TestWrapper },
    );
    expect(screen.getByTestId("nifty-gamma-regime")).toHaveTextContent("LONG γ");
    expect(screen.getByTestId("nifty-gamma-regime")).toHaveTextContent("pinned");
    expect(screen.getByTestId("nifty-gamma-spot-flip")).toHaveTextContent(
      "70 pts above flip",
    );
    expect(screen.getByTestId("nifty-gamma-caption")).toHaveTextContent(
      "the line is the book total; the regime chip reads cumulative gamma at spot",
    );
  });

  test("net-long book but negative cumulative at spot reads SHORT γ", () => {
    render(() =>
      <NiftyGammaTime
        rows={[row({ t: "2026-10-14T10:05:00+05:30", net_gex: 73.62 })]}
        gex={gex({
          strikes: [
            strikeNet(25800, -200),
            strikeNet(25900, -128.12),
            strikeNet(26000, 300),
            strikeNet(26100, 101.74),
          ],
          netTotal: 73.62,
          regime: "long",
          zeroCross: 26250,
        })}
        spot={25959.6}
      />,
      { wrapper: TestWrapper },
    );

    expect(screen.getByTestId("nifty-gamma-regime")).toHaveTextContent("SHORT γ");
    expect(screen.getByTestId("nifty-gamma-regime")).toHaveTextContent("accelerate");
    // The stat stays the book total; only the chip is spot-relative.
    expect(screen.getByTestId("nifty-gamma-now")).toHaveTextContent("+73.62 Cr");
    expect(screen.getByTestId("nifty-gamma-now")).toHaveTextContent("Book net γ");
  });

  test("net-short book but positive cumulative at spot reads LONG γ", () => {
    render(() =>
      <NiftyGammaTime
        rows={[row({ net_gex: -73.62 })]}
        gex={gex({
          strikes: [
            strikeNet(25800, 200),
            strikeNet(25900, 128.12),
            strikeNet(26000, -300),
            strikeNet(26100, -101.74),
          ],
          netTotal: -73.62,
          regime: "short",
          zeroCross: 25700,
        })}
        spot={25959.6}
      />,
      { wrapper: TestWrapper },
    );

    expect(screen.getByTestId("nifty-gamma-regime")).toHaveTextContent("LONG γ");
    expect(screen.getByTestId("nifty-gamma-now")).toHaveTextContent("-73.62 Cr");
  });
});

describe("gammaRegime", () => {
  test("positive net gamma reads as long gamma (moves dampened)", () => {
    const r = gammaRegime(5.5);
    expect(r?.label).toBe("LONG γ");
    expect(r?.tone).toBe(palette.TERM_GAMMA);
    expect(r?.detail).toContain("pinned");
  });

  test("negative net gamma reads as short gamma (moves amplified)", () => {
    const r = gammaRegime(-2.4);
    expect(r?.label).toBe("SHORT γ");
    expect(r?.tone).toBe(palette.TERM_GAMMA_NEG);
    expect(r?.detail).toContain("accelerate");
  });

  test("zero is flat; missing is null", () => {
    expect(gammaRegime(0)?.label).toBe("FLAT γ");
    expect(gammaRegime(null)).toBeNull();
    expect(gammaRegime(undefined)).toBeNull();
    expect(gammaRegime(NaN)).toBeNull();
  });
});

describe("spotVsFlip", () => {
  test("states the distance and side", () => {
    expect(spotVsFlip(23083, 22350)).toBe("733 pts above flip");
    expect(spotVsFlip(22000, 22350)).toBe("350 pts below flip");
    expect(spotVsFlip(22350, 22350)).toBe("at flip");
  });

  test("is null when either level is missing", () => {
    expect(spotVsFlip(null, 22350)).toBeNull();
    expect(spotVsFlip(23083, null)).toBeNull();
    expect(spotVsFlip(undefined, undefined)).toBeNull();
  });

  test("zero / negative levels are absent, not a 25,959-pt flip", () => {
    expect(spotVsFlip(25958.65, 0)).toBeNull();
    expect(spotVsFlip(25958.65, null)).toBeNull();
    expect(spotVsFlip(0, 25680)).toBeNull();
    expect(spotVsFlip(25958.65, -5)).toBeNull();
  });
});
