// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test } from "vitest";
import type { JSX } from "solid-js";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import type { NiftyPremiumEdge, NiftyStrike } from "@/types/niftyReport";
import {
  IV_DASH,
  IV_MAX_PCT,
  NiftyIvSkew,
  buildIvSkewChart,
  buildIvSkewPoints,
  formatIv,
  formatVolPts,
  ivSkewRead,
  ivSkewStats,
  ivSkewTone,
  legIvAtDelta,
  nearestIvPoint,
} from "./NiftyIvSkew";

function TestWrapper(props: { children?: JSX.Element }) {
  return <UIProvider>{props.children}</UIProvider>;
}

function r(jsx: () => JSX.Element) {
  return render(jsx, { wrapper: TestWrapper });
}

function leg(iv: number | null, delta: number | null) {
  return {
    ltp: 100,
    close: 100,
    oi: 1000,
    prevOi: 900,
    oiChange: 100,
    priceChange: 1,
    sentiment: "Neutral",
    iv,
    delta,
  };
}

function strike(
  value: number,
  ceIv: number | null,
  peIv: number | null,
  ceDelta: number | null,
  peDelta: number | null,
): NiftyStrike {
  return { strike: value, ce: leg(ceIv, ceDelta), pe: leg(peIv, peDelta) };
}

const CHAIN: NiftyStrike[] = [
  strike(27000, 40, 42, 0.95, -0.05),
  strike(25750, 18, 19, 0.5, -0.5),
  strike(25000, 24, 30, 0.05, -0.95),
  strike(26050, 17, 17.8, 0.7, -0.3),
  strike(25300, 16.5, 24, 0.22, -0.78),
  strike(26200, 18.2, 20.5, 0.78, -0.25),
  strike(25450, 16.8, 21, 0.3, -0.7),
];

describe("buildIvSkewPoints", () => {
  test("sorts ascending and drops rows with no IV at all", () => {
    const points = buildIvSkewPoints(
      [...CHAIN, strike(25600, null, null, 0.4, -0.6)],
      25750,
    );
    expect(points.map((p) => p.strike)).toEqual([
      25300, 25450, 25750, 26050, 26200,
    ]);
  });

  test("windows to ±500 around spot", () => {
    const points = buildIvSkewPoints(CHAIN, 25750);
    expect(points.some((p) => p.strike === 27000)).toBe(false);
    expect(points.some((p) => p.strike === 25000)).toBe(false);
    expect(points[0].strike).toBe(25300);
    expect(points[points.length - 1].strike).toBe(26200);
  });

  test("keeps a one-legged strike (one side's greeks are missing)", () => {
    const points = buildIvSkewPoints([strike(25750, 18, null, 0.5, null)], 25750);
    expect(points).toEqual([{ strike: 25750, ceIv: 18, peIv: null }]);
  });

  test("treats 0 / null IV as missing, never as a real 0% vol", () => {
    const points = buildIvSkewPoints([strike(25750, 0, null, 0.5, null)], 25750);
    expect(points).toEqual([]);
  });

  test("no spot keeps the whole chain instead of going blank", () => {
    const points = buildIvSkewPoints(CHAIN, null);
    expect(points.map((p) => p.strike)).toContain(27000);
  });

  test("empty / malformed input yields []", () => {
    expect(buildIvSkewPoints([], 25750)).toEqual([]);
    expect(buildIvSkewPoints(undefined as never, 25750)).toEqual([]);
  });
});

describe("nearestIvPoint", () => {
  const points = buildIvSkewPoints(CHAIN, 25750);

  test("returns the closest strike", () => {
    expect(nearestIvPoint(points, 25440)?.strike).toBe(25450);
    expect(nearestIvPoint(points, 25990)?.strike).toBe(26050);
  });

  test("absent target or empty list returns null", () => {
    expect(nearestIvPoint(points, null)).toBeNull();
    expect(nearestIvPoint([], 25750)).toBeNull();
  });
});

describe("ivSkewStats", () => {
  const points = buildIvSkewPoints(CHAIN, 25750);
  const stats = ivSkewStats(points, CHAIN, 25750);

  test("ATM averages the two legs at the nearest strike", () => {
    expect(stats.atmStrike).toBe(25750);
    expect(stats.atmCe).toBe(18);
    expect(stats.atmPe).toBe(19);
    expect(stats.atmIv).toBe(18.5);
  });

  test("25Δ anchors use the strike closest to |delta| 0.25", () => {
    expect(legIvAtDelta(CHAIN, "ce", 0.25)).toBe(16.5);
    expect(legIvAtDelta(CHAIN, "pe", 0.25)).toBe(20.5);
    expect(stats.call25).toBe(16.5);
    expect(stats.put25).toBe(20.5);
    expect(stats.rr25).toBeCloseTo(-4.0, 10);
  });

  test("missing deltas / IV degrade to null rather than 0", () => {
    const bare = CHAIN.map((s) => ({
      ...s,
      ce: { ...s.ce, delta: null },
      pe: { ...s.pe, delta: null },
    }));
    const s = ivSkewStats(points, bare, 25750);
    expect(s.rr25).toBeNull();
    expect(s.put25).toBeNull();
    expect(s.call25).toBeNull();
    expect(s.atmIv).toBe(18.5);
  });

  test("empty input yields an all-null stat block", () => {
    const s = ivSkewStats([], [], 25750);
    expect(s).toEqual({
      atmStrike: null,
      atmIv: null,
      atmCe: null,
      atmPe: null,
      put25: null,
      call25: null,
      rr25: null,
    });
  });
});

describe("formatters + read", () => {
  test("formatIv is one decimal with a percent sign, dash when absent", () => {
    expect(formatIv(18)).toBe("18.0%");
    expect(formatIv(18.456)).toBe("18.5%");
    expect(formatIv(null)).toBe(IV_DASH);
    expect(formatIv(Number.NaN)).toBe(IV_DASH);
  });

  test("formatVolPts signs the value and keeps plain zero", () => {
    expect(formatVolPts(4)).toBe("+4.0 vp");
    expect(formatVolPts(-0.4)).toBe("-0.4 vp");
    expect(formatVolPts(0)).toBe("0.0 vp");
    expect(formatVolPts(null)).toBe(IV_DASH);
  });

  test("skew tone follows the richer wing (blue calls / orange puts)", () => {
    expect(ivSkewTone(2)).toBe(palette.TERM_CE);
    expect(ivSkewTone(-2)).toBe(palette.TERM_PE);
    expect(ivSkewTone(0)).toBe(palette.TEXT_MUTED);
    expect(ivSkewTone(null)).toBe(palette.TEXT_MUTED);
  });

  test("read names the richer 25Δ wing, flat wings, or nothing", () => {
    const points = buildIvSkewPoints(CHAIN, 25750);
    const stats = ivSkewStats(points, CHAIN, 25750);
    expect(ivSkewRead(stats)).toBe(
      "25Δ puts 4.0 vp over calls — downside hedging is bid",
    );
    expect(ivSkewRead({ ...stats, rr25: 0 })).toBe(
      "25Δ wings flat — no directional vol bid",
    );
    expect(ivSkewRead({ ...stats, rr25: -2 })).toBe(
      "25Δ puts 2.0 vp over calls — downside hedging is bid",
    );
    expect(ivSkewRead({ ...stats, rr25: 2 })).toBe(
      "25Δ calls 2.0 vp over puts — upside calls are richer",
    );
    expect(ivSkewRead({ ...stats, rr25: null })).toBeNull();
  });
});

describe("buildIvSkewChart", () => {
  const points = buildIvSkewPoints(CHAIN, 25750);
  const stats = ivSkewStats(points, CHAIN, 25750);
  const chart = buildIvSkewChart(points, stats);

  test("labels are grouped strikes and series keep the leg hues", () => {
    expect(chart.labels[0]).toBe("25,300");
    expect(chart.series.map((s) => s.name)).toEqual(["CE IV", "PE IV"]);
    expect(chart.series[0].color).toBe(palette.TERM_CE);
    expect(chart.series[1].color).toBe(palette.TERM_PE);
  });

  test("plots the OTM smile: calls at/above ATM, puts at/below it", () => {
    const atmIdx = chart.band.findIndex((p) => p.strike === 25750);
    expect(atmIdx).toBe(2);
    expect(chart.series[0].points.slice(0, atmIdx)).toEqual([null, null]);
    expect(chart.series[1].points.slice(0, atmIdx)).toEqual([24, 21]);
    expect(chart.series[0].points.slice(atmIdx + 1)).toEqual([17, 18.2]);
    expect(chart.series[1].points.slice(atmIdx + 1)).toEqual([null, null]);
    expect(chart.series[0].points[atmIdx]).toBe(18);
    expect(chart.series[1].points[atmIdx]).toBe(19);
  });

  test("drops legs above the IV sanity cut and counts them", () => {
    const wild = [
      ...points,
      { strike: 26250, ceIv: 466.8, peIv: null },
      { strike: 25050, ceIv: null, peIv: IV_MAX_PCT + 10 },
    ];
    const c = buildIvSkewChart(
      wild,
      { ...stats, atmStrike: 25750 },
    );
    expect(c.clipped).toBe(2);
    expect(c.band.some((p) => p.strike === 26250)).toBe(false);
    expect(c.band.some((p) => p.strike === 25050)).toBe(false);
  });

  test("ATM marker lands on the ATM strike index", () => {
    const idx = chart.band.findIndex((p) => p.strike === 25750);
    expect(chart.markers).toEqual([
      { index: idx, label: "ATM", color: palette.TERM_FLIP },
    ]);
  });

  test("no ATM strike means no marker", () => {
    expect(buildIvSkewChart([], ivSkewStats([], [], null)).markers).toEqual([]);
  });
});

describe("NiftyIvSkew render", () => {
  test("renders all four stats, the read line and the coverage caption", () => {
    r(() =>
    <NiftyIvSkew strikes={CHAIN} spot={25750} />);
    const panel = screen.getByTestId("nifty-iv-skew-panel");
    expect(panel).toBeInTheDocument();
    expect(panel).toHaveTextContent("IV skew");

    expect(screen.getByTestId("nifty-iv-skew-atm")).toHaveTextContent("18.5%");
    expect(screen.getByTestId("nifty-iv-skew-atm")).toHaveTextContent(
      "CE 18.0% · PE 19.0%",
    );
    expect(screen.getByTestId("nifty-iv-skew-rr")).toHaveTextContent("-4.0 vp");
    expect(screen.getByTestId("nifty-iv-skew-put")).toHaveTextContent("20.5%");
    expect(screen.getByTestId("nifty-iv-skew-call")).toHaveTextContent("16.5%");
    expect(screen.getByTestId("nifty-iv-skew-read")).toHaveTextContent(
      "25Δ puts 4.0 vp over calls",
    );
    expect(screen.getByTestId("nifty-iv-skew-coverage")).toHaveTextContent(
      "25,300–26,200",
    );
    expect(screen.getByTestId("nifty-iv-skew-chart")).toBeInTheDocument();
  });

  test("legend explains the leg hues and ATM", () => {
    r(() =>
    <NiftyIvSkew strikes={CHAIN} spot={25750} />);
    expect(screen.getByText("CALL IV")).toBeInTheDocument();
    expect(screen.getByText("PUT IV")).toBeInTheDocument();
    expect(screen.getByText("ATM")).toBeInTheDocument();
  });

  test("no strikes renders dashes and the chart empty state", () => {
    r(() =>
    <NiftyIvSkew strikes={[]} spot={25750} />);
    expect(screen.getByTestId("nifty-iv-skew-atm")).toHaveTextContent(IV_DASH);
    expect(screen.getByTestId("nifty-iv-skew-rr")).toHaveTextContent(IV_DASH);
    expect(screen.getByText("No IV in this expiry")).toBeInTheDocument();
    expect(screen.queryByTestId("nifty-iv-skew-coverage")).not.toBeInTheDocument();
    expect(screen.queryByTestId("nifty-iv-skew-read")).not.toBeInTheDocument();
  });

  test("undefined props do not crash", () => {
    r(() =>
    <NiftyIvSkew />);
    expect(screen.getByTestId("nifty-iv-skew-panel")).toBeInTheDocument();
    expect(screen.getByText("No IV in this expiry")).toBeInTheDocument();
  });
});

describe("NiftyIvSkew fair-value line", () => {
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
        expected_move_pts: 312.5,
        expected_move_pct: 1.21,
        source: "rv_cone_30",
        degraded: false,
      },
      atm: {
        strike: 25900,
        ce_ltp: 105.4,
        pe_ltp: 98.2,
        ce_fair: 92.1,
        pe_fair: 90.5,
        ce_rich_pct: 18,
        pe_rich_pct: 18,
        straddle_mkt: 219,
        straddle_fair: 183,
        straddle_rich_pct: 20,
      },
      warnings: [],
    };
    return { ...base, ...overrides };
  }

  test("renders one dense FAIR@HV30 line above the four stats", () => {
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={edge()} />);
    const fair = screen.getByTestId("nifty-iv-skew-fair");
    expect(fair.textContent).toBe(
      "FAIR@HV30 16.9 · straddle mkt 219 vs fair 183 (+20%) · ATM call +18% / put +18% · F−S +9.2",
    );
    expect(fair.getAttribute("title")).toBe(
      "Fair value is Black-76 on the put-call parity forward at 30-session realised vol (HV30); it is a vol assumption, not a target price.",
    );
    const stats = screen.getByTestId("nifty-iv-skew-atm");
    expect(stats.compareDocumentPosition(fair) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(screen.getByTestId("nifty-iv-skew-rr")).toHaveTextContent("-4.0 vp");
    expect(screen.getByTestId("nifty-iv-skew-put")).toHaveTextContent("20.5%");
    expect(screen.getByTestId("nifty-iv-skew-call")).toHaveTextContent("16.5%");
  });

  test("a non-expiry line is unchanged from the legacy dense string", () => {
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={edge()} />);
    const fair = screen.getByTestId("nifty-iv-skew-fair");
    expect(fair.textContent).toBe(
      "FAIR@HV30 16.9 · straddle mkt 219 vs fair 183 (+20%) · ATM call +18% / put +18% · F−S +9.2",
    );
    // iv_hv is present in the fixture but is not appended on a normal session.
    expect(fair.textContent).not.toContain("IV/HV");
    expect(fair.getAttribute("title")).not.toContain("expiry day");
  });

  test("0-DTE names the expiry day and suppresses straddle/richness", () => {
    const expiry = edge({
      dte: 0,
      warnings: ["expiry_day"],
      vol: { ...edge().vol, hv30: 30.1, iv_hv: 1.12 },
      // Backend nulls these on expiry; arbitrary values here also prove that
      // a stale/partial payload cannot leak a comparison into the line.
      atm: {
        ...edge().atm,
        ce_fair: 12,
        pe_fair: 14,
        ce_rich_pct: 8,
        pe_rich_pct: -4,
        straddle_mkt: 137,
        straddle_fair: 177,
        straddle_rich_pct: -23,
      },
    });
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={expiry} />);
    const fair = screen.getByTestId("nifty-iv-skew-fair");
    const line = fair.textContent ?? "";
    expect(line).toContain("expiry day");
    expect(line).toContain("fair comparison off");
    expect(line).toContain("FAIR@HV30 30.1");
    expect(line).toContain("IV/HV 1.12");
    expect(line).toContain("F−S +9.2");
    expect(line).not.toContain("straddle mkt");
    expect(line).not.toContain("+8%");
    expect(line).not.toContain("-4%");
    expect(line).not.toContain("-23%");
    expect(line).not.toContain("call ");
    expect(line).not.toContain("put ");
    const title = fair.getAttribute("title") ?? "";
    expect(title).toContain("one session");
    expect(title).toContain("not comparable");
    expect(title).toContain("suppressed");
  });

  test("the expiry_day warning alone suppresses when dte is missing", () => {
    const warned = edge({
      dte: null,
      warnings: ["expiry_day"],
      vol: { ...edge().vol, hv30: 18.2 },
    });
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={warned} />);
    const line = screen.getByTestId("nifty-iv-skew-fair").textContent ?? "";
    expect(line).toContain("expiry day — fair comparison off");
    expect(line).not.toContain("straddle mkt");
  });

  test("a nulled fair block still shows the expiry note without IV/HV", () => {
    const nulled = edge({
      dte: 0,
      warnings: [],
      vol: { ...edge().vol, hv30: 16.9, iv_hv: null },
      atm: {
        ...edge().atm,
        ce_fair: null,
        pe_fair: null,
        ce_rich_pct: null,
        pe_rich_pct: null,
        straddle_fair: null,
        straddle_rich_pct: null,
      },
      forward: { ...edge().forward, basis_pts: null },
    });
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={nulled} />);
    expect(screen.getByTestId("nifty-iv-skew-fair").textContent).toBe(
      "FAIR@HV30 16.9 · expiry day — fair comparison off",
    );
  });

  test("renders nothing when the prop is absent or null", () => {
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} />);
    expect(screen.queryByTestId("nifty-iv-skew-fair")).not.toBeInTheDocument();
    cleanup();
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={null} />);
    expect(screen.queryByTestId("nifty-iv-skew-fair")).not.toBeInTheDocument();
  });

  test("renders nothing when all three anchor values are null", () => {
    const blank = edge({
      vol: { ...edge().vol, hv30: null },
      atm: { ...edge().atm, straddle_fair: null },
      forward: { ...edge().forward, basis_pts: null },
    });
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={blank} />);
    expect(screen.queryByTestId("nifty-iv-skew-fair")).not.toBeInTheDocument();
    expect(screen.getByTestId("nifty-iv-skew-atm")).toHaveTextContent("18.5%");
  });

  test("omits segments whose data is missing and signs a negative basis", () => {
    const partial = edge({
      atm: { ...edge().atm, straddle_mkt: null, ce_rich_pct: null },
      forward: { ...edge().forward, basis_pts: -9.2 },
    });
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={partial} />);
    const fair = screen.getByTestId("nifty-iv-skew-fair");
    expect(fair.textContent).toBe("FAIR@HV30 16.9 · ATM put +18% · F−S -9.2");
    expect(fair.textContent).not.toContain("straddle");
    expect(fair.textContent).not.toContain("call");
  });

  test("no conflict flag renders without trend_conflict", () => {
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={edge()} />);
    expect(screen.queryByTestId("nifty-iv-skew-conflict")).not.toBeInTheDocument();
  });

  test("stale appends the as_of HH:MM to the existing fair segments", () => {
    const stale = edge({ stale: true, as_of: "2026-11-30T15:29:00+05:30" });
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={stale} />);
    expect(screen.getByTestId("nifty-iv-skew-fair").textContent).toBe(
      "FAIR@HV30 16.9 · straddle mkt 219 vs fair 183 (+20%) · ATM call +18% / put +18% · F−S +9.2 · stale 15:29",
    );
    expect(screen.getByTestId("nifty-iv-skew-fair").getAttribute("title")).toContain(
      "not the official close",
    );
    expect(screen.queryByTestId("nifty-iv-skew-conflict")).not.toBeInTheDocument();
  });

  test("trend_conflict adds a warning-coloured TREND CONFLICT segment beside fair", () => {
    const conflicting = edge({
      trend_conflict: true,
      conflict: "spot_above_call_wall",
    });
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={conflicting} />);
    const flag = screen.getByTestId("nifty-iv-skew-conflict");
    expect(flag).toHaveTextContent("· TREND CONFLICT");
    expect(flag.getAttribute("style")?.toLowerCase()).toContain(
      palette.WARNING.toLowerCase(),
    );
    expect(flag.getAttribute("title")).toBe(
      "Rich premium, but spot is above the call wall — the edge is not a fade.",
    );
    expect(screen.getByTestId("nifty-iv-skew-fair").getAttribute("title")).toContain(
      "the edge is not a fade",
    );
    // The fair segments stay untouched — conflict is its own visible node.
    expect(screen.getByTestId("nifty-iv-skew-fair").textContent).toBe(
      "FAIR@HV30 16.9 · straddle mkt 219 vs fair 183 (+20%) · ATM call +18% / put +18% · F−S +9.2",
    );
  });

  test("a below-put-wall conflict names the put wall", () => {
    const conflicting = edge({
      trend_conflict: true,
      conflict: "spot_below_put_wall",
    });
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={conflicting} />);
    expect(screen.getByTestId("nifty-iv-skew-conflict").getAttribute("title")).toBe(
      "Rich premium, but spot is below the put wall — the edge is not a fade.",
    );
  });

  test("stale and conflict show together on one dense line", () => {
    const both = edge({
      stale: true,
      as_of: "2026-11-30T15:29:00+05:30",
      trend_conflict: true,
      conflict: "spot_above_call_wall",
    });
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={both} />);
    expect(screen.getByTestId("nifty-iv-skew-fair").textContent).toBe(
      "FAIR@HV30 16.9 · straddle mkt 219 vs fair 183 (+20%) · ATM call +18% / put +18% · F−S +9.2 · stale 15:29",
    );
    expect(screen.getByTestId("nifty-iv-skew-conflict")).toHaveTextContent(
      "· TREND CONFLICT",
    );
  });

  test("all widths wrap the full fair line so the stale tail is never clipped", () => {
    const both = edge({
      stale: true,
      as_of: "2026-11-30T15:29:00+05:30",
      trend_conflict: true,
      conflict: "spot_above_call_wall",
      forward: { value: 25880.5, basis_pts: 72.8, basis_pct: 0.28, strikes_used: 12 },
    });
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} premiumEdge={both} />);
    const fair = screen.getByTestId("nifty-iv-skew-fair");
    const classes = fair.className.split(/\s+/);
    expect(classes).toEqual(
      expect.arrayContaining(["min-w-0", "flex-1", "whitespace-normal", "break-words"]),
    );
    expect(classes.some((c) => c.includes("truncate"))).toBe(false);
    expect(classes.some((c) => c.includes("whitespace-nowrap"))).toBe(false);
    expect(classes.some((c) => c.includes("overflow-hidden"))).toBe(false);
    expect(fair.parentElement?.className.split(/\s+/)).toContain("flex-wrap");
    expect(fair.textContent).toBe(
      "FAIR@HV30 16.9 · straddle mkt 219 vs fair 183 (+20%) · ATM call +18% / put +18% · F−S +72.8 · stale 15:29",
    );
    expect(screen.getByTestId("nifty-iv-skew-conflict")).toHaveTextContent(
      "· TREND CONFLICT",
    );
  });
});

describe("NiftyIvSkew narrow read/coverage wrapping", () => {
  test("legend read and coverage wrap below 600px but stay truncated at 1600", () => {
    r(() => <NiftyIvSkew strikes={CHAIN} spot={25750} />);
    const read = screen.getByTestId("nifty-iv-skew-read");
    const readClasses = read.className.split(/\s+/);
    expect(readClasses).toContain("whitespace-normal");
    expect(readClasses).toContain("max-[600px]:w-full");
    expect(readClasses).toContain("max-[600px]:break-words");
    expect(readClasses).not.toContain("truncate");
    expect(readClasses).not.toContain("whitespace-nowrap");
    expect(readClasses).not.toContain("overflow-hidden");
    expect(readClasses).toContain("min-[601px]:flex-1");
    expect(readClasses).toContain("min-[601px]:truncate");
    expect(readClasses).toContain("min-[601px]:whitespace-nowrap");

    const coverage = screen.getByTestId("nifty-iv-skew-coverage");
    const coverageClasses = coverage.className.split(/\s+/);
    expect(coverageClasses).toContain("whitespace-normal");
    expect(coverageClasses).toContain("break-words");
    expect(coverageClasses).not.toContain("truncate");
    expect(coverageClasses).not.toContain("whitespace-nowrap");
    expect(coverageClasses).not.toContain("overflow-hidden");
    expect(coverageClasses).toContain("min-[601px]:truncate");
    expect(coverageClasses).toContain("min-[601px]:whitespace-nowrap");
    expect(coverageClasses).toContain("min-[601px]:overflow-hidden");

    // Text unchanged — only the wrapping contract differs at the breakpoint.
    expect(read.textContent).toBe(
      "25Δ puts 4.0 vp over calls — downside hedging is bid",
    );
    expect(coverage.textContent).toContain("gaps = unquoted greeks");
  });
});
