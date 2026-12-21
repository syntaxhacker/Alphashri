// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalystToday } from "@/api/catalysts";
import { homeMarketDescriptor } from "@/config/homeMarket";
import { SessionPulseBar } from "./SessionPulseBar";

const store = vi.hoisted(() => ({
  data: null as unknown,
  loading: false,
  error: null as string | null,
  refresh: vi.fn(),
}));

vi.mock("@/state/catalystStore", () => ({
  useCatalystToday: () => ({
    data: () => store.data,
    loading: () => store.loading,
    error: () => store.error,
    sector: () => "auto",
    sectors: () => [],
    setSector: () => {},
    refresh: store.refresh,
  }),
}));

function snapshot(overrides: Partial<CatalystToday> = {}): CatalystToday {
  return {
    as_of: "2026-11-19T11:13:00+05:30",
    market_id: "india",
    market: {
      nifty: { last: 25304.2, change_pct: 0.3 },
      sensex: { last: 82300, change_pct: 0.4 },
      vix: 16.31,
      indices: [],
    },
    sector: {
      id: "auto",
      label: "NIFTY AUTO",
      change_pct: 3.75,
      relative_strength_pct: 3.45,
      breadth: { advancing: 12, declining: 3, total: 15 },
    },
    available_sectors: [
      { id: "auto", label: "NIFTY AUTO", count: 15 },
      { id: "it", label: "NIFTY IT", count: 10 },
    ],
    rows: [],
    counts: { high: 2, medium: 1, low: 0, total: 3 },
    warnings: [],
    ...overrides,
  };
}

const pulse = () => screen.getByTestId("home-pulse-bar");

beforeEach(() => {
  store.data = null;
  store.loading = false;
  store.error = null;
  store.refresh.mockClear();
});

afterEach(cleanup);

describe("SessionPulseBar", () => {
  it("(values) renders the snapshot clock, indices, auto pulse, breadth and counts", () => {
    store.data = snapshot();
    render(() => <SessionPulseBar market={homeMarketDescriptor("india")} />);

    expect(screen.getByTestId("pulse-clock")).toHaveTextContent("11:13 IST");
    expect(screen.getByTestId("pulse-nifty")).toHaveTextContent("25,304.20");
    expect(screen.getByTestId("pulse-nifty")).toHaveTextContent("+0.30%");
    expect(screen.getByTestId("pulse-sensex")).toHaveTextContent("82,300.00");
    expect(screen.getByTestId("pulse-vix")).toHaveTextContent("INDIA VIX");
    expect(screen.getByTestId("pulse-vix")).toHaveTextContent("16.31");
    expect(screen.getByTestId("pulse-sector")).toHaveTextContent("NIFTY AUTO");
    expect(screen.getByTestId("pulse-sector")).toHaveTextContent("+3.75%");
    expect(screen.getByTestId("pulse-sector")).toHaveTextContent("+3.45%");
    expect(screen.getByTestId("pulse-breadth")).toHaveTextContent("12 / 3 of 15");
    expect(screen.getByTestId("pulse-catalysts")).toHaveTextContent("2H 1M 0L");
    expect(screen.getByTestId("pulse-alerts")).toHaveTextContent("2 HIGH");
    expect(screen.getByTestId("pulse-refresh")).toHaveTextContent("CONNECTED");
  });

  it("(alerts) zero high-priority catalysts reads Quiet instead of a zero", () => {
    store.data = snapshot({ counts: { high: 0, medium: 1, low: 0, total: 1 } });
    render(() => <SessionPulseBar market={homeMarketDescriptor("india")} />);

    const alerts = screen.getByTestId("pulse-alerts");
    expect(alerts).toHaveTextContent("Quiet");
    expect(alerts).not.toHaveTextContent("0");
  });

  it("(null) absent readings are dashes, never zero-filled values", () => {
    store.data = snapshot({
      as_of: null,
      market: null,
      sector: null,
      counts: null,
    });
    render(() => <SessionPulseBar market={homeMarketDescriptor("india")} />);

    expect(screen.getByTestId("pulse-clock")).toHaveTextContent("—");
    expect(screen.getByTestId("pulse-nifty")).toHaveTextContent("—");
    expect(screen.getByTestId("pulse-breadth")).toHaveTextContent("—");
    expect(screen.getByTestId("pulse-sector")).toHaveTextContent("—");
    expect(screen.getByTestId("pulse-catalysts")).toHaveTextContent("—");
    expect(screen.getByTestId("pulse-alerts")).toHaveTextContent("—");
    expect(pulse()).not.toHaveTextContent("0.00");
  });

  it("(loading) the first load is explicit while prices stay blank", () => {
    store.loading = true;
    render(() => <SessionPulseBar market={homeMarketDescriptor("india")} />);

    expect(pulse()).toHaveTextContent("LOADING");
    expect(screen.getByTestId("pulse-nifty")).toHaveTextContent("—");
  });

  it("(error) a failed refresh keeps the last good readings and says so", () => {
    store.data = snapshot();
    store.error = "Feed unavailable";
    store.loading = true;
    render(() => <SessionPulseBar market={homeMarketDescriptor("india")} />);

    expect(screen.getByTestId("pulse-refresh")).toHaveTextContent("LAST GOOD");
    expect(screen.getByTestId("pulse-nifty")).toHaveTextContent("25,304.20");
  });

  it("(warnings) partial sources are surfaced, not hidden behind CONNECTED", () => {
    store.data = snapshot({ warnings: ["event_source_unavailable", "wire_timeout"] });
    render(() => <SessionPulseBar market={homeMarketDescriptor("india")} />);

    const refresh = screen.getByTestId("pulse-refresh");
    expect(refresh).toHaveTextContent("PARTIAL");
    expect(refresh.querySelector("[title]")?.getAttribute("title")).toContain(
      "event_source_unavailable",
    );
  });

  it("(aria) only alert and feed status changes are announced, not price ticks", () => {
    store.data = snapshot();
    render(() => <SessionPulseBar market={homeMarketDescriptor("india")} />);

    expect(screen.getByTestId("pulse-alerts")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByTestId("pulse-refresh")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByTestId("pulse-nifty")).not.toHaveAttribute("aria-live");
    expect(screen.getByTestId("pulse-sector")).not.toHaveAttribute("aria-live");
  });

  it("(format) a sub-centi negative move reads +0.00%, never -0.00%", () => {
    const base = snapshot();
    store.data = snapshot({
      market: { ...base.market!, nifty: { last: 25304.2, change_pct: -0.001 } },
      sector: { ...base.sector!, change_pct: -0.002, relative_strength_pct: -0.003 },
    });
    render(() => <SessionPulseBar market={homeMarketDescriptor("india")} />);

    expect(pulse()).not.toHaveTextContent("-0.00%");
    expect(screen.getByTestId("pulse-nifty")).toHaveTextContent("0.00%");
    expect(screen.getByTestId("pulse-sector")).toHaveTextContent("0.00%");
  });

  it("(narrow) wraps by container width when the dock narrows the column, instead of overflowing", () => {
    store.data = snapshot();
    render(() => <SessionPulseBar market={homeMarketDescriptor("india")} />);

    const bar = pulse();
    // The viewport-driven nowrap that caused the dock-open overlap is gone:
    // the strip sizes to its own container and clips any residual overflow.
    expect(bar.className).toContain("@container");
    expect(bar.className).toContain("overflow-hidden");
    expect(bar.className).toContain("min-w-0");
    expect(bar.className).not.toContain("min-[900px]:flex-nowrap");
    expect(bar.className).not.toContain("min-[900px]:border-l");

    const wrapRow = bar.firstElementChild;
    expect(wrapRow?.className).toContain("flex-wrap");
    expect(wrapRow?.className).toContain("@6xl:flex-nowrap");

    const segmentIds = [
      "pulse-clock",
      "pulse-nifty",
      "pulse-sensex",
      "pulse-breadth",
      "pulse-vix",
      "pulse-sector",
      "pulse-catalysts",
      "pulse-alerts",
      "pulse-refresh",
    ];
    for (const id of segmentIds) {
      const segment = screen.getByTestId(id);
      // Single-line item that may shrink and clip instead of painting over
      // the next segment: every label/value span truncates with an ellipsis.
      expect(segment.className).toContain("min-w-0");
      expect(segment.className).toContain("max-w-full");
      expect(segment.className).toContain("whitespace-nowrap");
      for (const span of segment.querySelectorAll(":scope > span")) {
        expect(span.style.overflow).toBe("hidden");
        expect(span.style.textOverflow).toBe("ellipsis");
        expect(span.style.whiteSpace).toBe("nowrap");
      }
      // The wrapping groups carry the wide-only single-line/divider rules.
      expect(segment.parentElement?.className).toContain("flex-wrap");
      expect(segment.parentElement?.className).toContain("@6xl:flex-nowrap");
    }
    expect(screen.getByTestId("pulse-sector").parentElement?.className).toContain("@6xl:border-l");
  });

  it("(usa) renders generic payload indices in order, the VIX label and the ET clock", () => {
    store.data = snapshot({
      market_id: "america",
      market: {
        nifty: null,
        sensex: null,
        vix: 15.2,
        indices: [
          { id: "spx", label: "S&P 500", last: 6000, change_pct: 0.5 },
          { id: "ndx", label: "NASDAQ 100", last: 21000, change_pct: -0.2 },
        ],
      },
    });
    render(() => <SessionPulseBar market={homeMarketDescriptor("usa")} />);

    const spx = screen.getByTestId("pulse-index-spx");
    expect(spx).toHaveTextContent("S&P 500");
    expect(spx).toHaveTextContent("6,000.00");
    expect(spx).toHaveTextContent("+0.50%");
    const ndx = screen.getByTestId("pulse-index-ndx");
    expect(ndx).toHaveTextContent("NASDAQ 100");
    expect(ndx).toHaveTextContent("21,000.00");
    expect(ndx).toHaveTextContent("-0.20%");
    const text = pulse().textContent ?? "";
    expect(text.indexOf("S&P 500")).toBeLessThan(text.indexOf("NASDAQ 100"));

    expect(screen.getByTestId("pulse-vix")).toHaveTextContent("VIX");
    expect(screen.getByTestId("pulse-vix")).toHaveTextContent("15.20");
    expect(pulse()).not.toHaveTextContent("INDIA VIX");
    // 11:13 IST is 00:43 EST on 2026-11-19.
    expect(screen.getByTestId("pulse-clock")).toHaveTextContent("00:43 ET");
    expect(screen.getByTestId("pulse-clock")).not.toHaveTextContent("IST");
  });

  it("(usa) source chips never read live for a delayed or unknown-delay row", () => {
    store.data = snapshot({
      market_id: "america",
      market: {
        nifty: null,
        sensex: null,
        vix: 15.2,
        indices: [
          {
            id: "spx",
            label: "S&P 500",
            last: 6000,
            change_pct: 0.5,
            source: "upstox_global",
            delayed: true,
            as_of: "2026-12-19T20:00:00+05:30",
          },
          // Missing delayed flag: unknown counts as delayed, never live.
          { id: "ndx", label: "NASDAQ 100", last: 21000, change_pct: -0.2, source: "yahoo" },
          {
            id: "us30",
            label: "US 30",
            last: 44000,
            change_pct: 0.1,
            source: "tradingview",
            delayed: false,
          },
        ],
        source: "mixed",
        delayed: true,
        as_of: "2026-12-19T20:00:00+05:30",
      },
    });
    render(() => <SessionPulseBar market={homeMarketDescriptor("usa")} />);

    expect(screen.getByTestId("pulse-index-spx-source")).toHaveTextContent(
      "Upstox · delayed",
    );
    expect(screen.getByTestId("pulse-index-ndx-source")).toHaveTextContent(
      "Yahoo · delayed",
    );
    // Only an explicit not-delayed row drops the suffix; it never says live.
    expect(screen.getByTestId("pulse-index-us30-source")).toHaveTextContent(
      "TradingView",
    );
    expect(screen.getByTestId("pulse-index-us30-source")).not.toHaveTextContent(
      "delayed",
    );
    expect(pulse()).not.toHaveTextContent("live");
  });

  it("(usa) a row without its own source falls back to the strip source", () => {
    store.data = snapshot({
      market_id: "america",
      market: {
        nifty: null,
        sensex: null,
        vix: 15.2,
        indices: [{ id: "spx", label: "S&P 500", last: 6000, change_pct: 0.5 }],
        source: "yahoo",
        delayed: true,
      },
    });
    render(() => <SessionPulseBar market={homeMarketDescriptor("usa")} />);

    expect(screen.getByTestId("pulse-index-spx-source")).toHaveTextContent(
      "Yahoo · delayed",
    );
  });

  it("(usa) the feed status never says LIVE beside delayed index quotes", () => {
    store.data = snapshot({
      market_id: "america",
      market: {
        nifty: null,
        sensex: null,
        vix: 15.2,
        indices: [
          {
            id: "spx",
            label: "S&P 500",
            last: 6000,
            change_pct: 0.5,
            source: "upstox_global",
            delayed: true,
          },
        ],
        source: "upstox_global",
        delayed: true,
      },
    });
    render(() => <SessionPulseBar market={homeMarketDescriptor("usa")} />);

    const feed = screen.getByTestId("pulse-refresh");
    expect(feed).toHaveTextContent("CONNECTED");
    expect(feed).not.toHaveTextContent("LIVE");
    expect(pulse()).not.toHaveTextContent("LIVE");
  });

  it("(india) no provenance means no source chip", () => {
    store.data = snapshot();
    render(() => <SessionPulseBar market={homeMarketDescriptor("india")} />);

    expect(screen.queryByTestId("pulse-nifty-source")).toBeNull();
    expect(screen.queryByTestId("pulse-sensex-source")).toBeNull();
  });
});
