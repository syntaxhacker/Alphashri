// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createComponent } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test } from "vitest";
import { MarketFilterRail } from "./MarketFilterRail";
import {
  buildMarketFilterChips,
  buildSnapshotFilterParams,
  defaultMarketFilters,
  type MarketFilterState,
} from "./marketFilters";
import {
  defaultMarketConfig,
  parseMarketConfig,
  serializeMarketConfig,
} from "./useMarketConfig";
afterEach(cleanup);

/** One visible rail control per narrowing key. `search` is a momentary lookup
 *  in the panel toolbar and `sort` is a view control, so neither lives here.
 *  `themes`/`indexId` likewise have no rail control by design: they are picked
 *  in the Spotlight palette (MarketScreenerPanel `spotlight-trigger` →
 *  `applySpotlightPatch`) and, once active, render as removable chips
 *  (`market-filter-chip-theme:<name>` / `market-filter-chip-index:<id>`), so
 *  they are visible controls rather than hidden filters. `symbolQuery` is the
 *  persisted form of the panel toolbar search text, controlled there. */
const RAIL_CONTROL_FOR: Record<string, string> = {
  capTiers: "market-cap-etf",
  priceMin: "market-filter-price",
  priceMax: "market-filter-price",
  dayChangeMin: "market-filter-day",
  dayChangeMax: "market-filter-day",
  mcapMinCr: "market-filter-mcap",
  mcapMaxCr: "market-filter-mcap",
  rsiMin: "market-filter-rsi",
  rsiMax: "market-filter-rsi",
  relVolMin: "market-filter-relvol",
  relVolMax: "market-filter-relvol",
  aboveSma20: "market-filter-above-sma20",
  aboveSma50: "market-filter-above-sma50",
  aboveSma200: "market-filter-above-sma200",
  fnoOnly: "market-filter-fno",
  sectors: "market-filter-sector",
  // Value filters live inside the collapsed "Value" band; the test expands it
  // before asserting, so these ids must match the rail's own test ids.
  peMax: "market-filter-peMax",
  psMax: "market-filter-psMax",
  pbMax: "market-filter-pbMax",
  roeMin: "market-filter-roeMin",
  divYieldMin: "market-filter-divYieldMin",
  fcfYieldMin: "market-filter-fcfYieldMin",
  debtToEquityMax: "market-filter-debtToEquityMax",
  revYoyMin: "market-filter-revYoyMin",
  epsYoyMin: "market-filter-epsYoyMin",
  pePctMax: "market-filter-pePctMax",
  roePctMin: "market-filter-roePctMin",
  dePctMax: "market-filter-dePctMax",
  // Mover bounds live inside the collapsed "Mover presets" band; expand it too.
  gapMin: "market-filter-gapMin",
  gapMax: "market-filter-gapMax",
  rangeVsAtrMin: "market-filter-rangeVsAtrMin",
  to52wHighMin: "market-filter-to52wHighMin",
  to52wHighMax: "market-filter-to52wHighMax",
  from52wLowMin: "market-filter-from52wLowMin",
  from52wLowMax: "market-filter-from52wLowMax",
  volumeMin: "market-filter-volumeMin",
  valueTradedMin: "market-filter-valueTradedMin",
};

describe("etfOnly removal — no hidden ETF filter", () => {
  test("(a) a saved payload with etfOnly:true parses without the key and sends no narrowing params", () => {
    const wire = { ...serializeMarketConfig(defaultMarketConfig()), etfOnly: true };
    const parsed = parseMarketConfig(wire);
    expect(parsed).not.toBeNull();

    // The retired wire key must be dropped on read, not carried into state.
    expect("etfOnly" in parsed!.filters).toBe(false);

    // And it must not silently narrow: the restored filters translate to no
    // backend filter params at all, so the server returns every row (plain
    // equities included) even though the saved blob asked for ETF-only.
    expect(buildSnapshotFilterParams(parsed!.filters)).toEqual({});
  });

  test("(b) every row-narrowing filter key has a visible rail control", () => {
    const state: MarketFilterState = defaultMarketFilters();
    expect(Object.keys(state)).not.toContain("etfOnly");

    render(() =>
      createComponent(MarketFilterRail, {
        filters: state,
        onChange: () => {},
        sectors: [],
      }),
    );

    // Every mapped control is actually rendered.
    // The Value band is collapsed by default, so expand it first — otherwise
    // its nine controls legitimately are not in the document.
    fireEvent.click(screen.getByTestId("market-value-toggle"));
    fireEvent.click(screen.getByTestId("market-movers-toggle"));
    for (const [key, id] of Object.entries(RAIL_CONTROL_FOR)) {
      expect(screen.getByTestId(id), `no rail control for filter key ${key}`).toBeInTheDocument();
    }
    // Any narrowing state key with no mapped control is a hidden filter.
    // Exempted: search/sort (toolbar/view controls), and themes/indexId/
    // symbolQuery, which are controlled outside the rail (see above) — for
    // themes/indexId the chip assertions below pin that exemption to a real
    // visible, removable control instead of a bare allowlist entry.
    for (const key of Object.keys(state)) {
      if (
        key === "search" ||
        key === "sort" ||
        key === "themes" ||
        key === "indexId" ||
        key === "symbolQuery"
      )
        continue;
      expect(RAIL_CONTROL_FOR, `filter key ${key} has no visible rail control`).toHaveProperty(
        key,
      );
    }
    const chipKeys = buildMarketFilterChips({
      ...state,
      themes: ["Banks"],
      indexId: "nifty50",
    }).map((chip) => chip.key);
    expect(chipKeys).toContain("theme:Banks");
    expect(chipKeys).toContain("index:nifty50");
    expect(screen.queryByTestId("market-filter-etf")).toBeNull();
  });

  test("(c) the etf cap tier still narrows the grid — via the backend cap_tiers param", () => {
    // Filtering is server-side now: selecting the ETF tier sends cap_tiers=etf
    // and the backend returns only ETF rows.
    expect(
      buildSnapshotFilterParams({
        ...defaultMarketFilters(),
        capTiers: new Set(["etf"]),
      }),
    ).toEqual({ cap_tiers: "etf" });
  });

  test("(d) every numeric filter survives a serialize -> parse round trip", () => {
    // The absolute value gates were declared, applied to rows and rendered as
    // chips, but absent from the serializer — so they worked until a reload and
    // then silently reset. Parse reads them all back, which is what makes the
    // omission invisible without this assertion.
    const configured = {
      ...defaultMarketFilters(),
      peMax: 25,
      psMax: 4,
      pbMax: 5,
      roeMin: 12,
      divYieldMin: 0.5,
      fcfYieldMin: 1.5,
      debtToEquityMax: 1.8,
      revYoyMin: 5,
      epsYoyMin: 8,
      pePctMax: 0.35,
      roePctMin: 0.45,
      dePctMax: 0.3,
      gapMin: 3,
      volumeMin: 100_000,
      valueTradedMin: 5_000_000,
    };
    const wire = serializeMarketConfig({
      ...defaultMarketConfig(),
      filters: configured,
    });
    const parsed = parseMarketConfig(wire);
    expect(parsed).not.toBeNull();
    const restored = parsed!.filters;
    for (const [key, value] of Object.entries(configured)) {
      if (key === "capTiers" || key === "sectors") continue;
      expect(restored[key as keyof typeof restored], `${key} did not persist`).toEqual(value);
    }
  });
});
