// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createComponent, createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  MarketFilterRail,
  capTierChipLabel,
  formatRailMcap,
  formatRailPrice,
  hasFnoAffordance,
  railMcapDomain,
  railMcapStep,
  railPriceLabel,
} from "./MarketFilterRail";
import { defaultMarketFilters } from "./marketFilters";

afterEach(cleanup);

describe("MarketFilterRail currency labels", () => {
  test("keeps India's label and bounds byte-identical by default", () => {
    expect(railPriceLabel()).toBe("Price ₹");
    expect(formatRailPrice(1339.7)).toBe("₹1339.7");
    expect(formatRailMcap(500000)).toBe("₹500k Cr");
    expect(formatRailMcap(0)).toBe("₹0k Cr");
  });

  test("uses dollars and billions for USD", () => {
    expect(railPriceLabel("USD")).toBe("Price $");
    expect(formatRailPrice(1339.7, "USD")).toBe("$1339.7");
    expect(formatRailMcap(500, "USD")).toBe("$500B");
    expect(formatRailMcap(12.5, "USD")).toBe("$12.5B");
  });

  test("keeps a sub-thousand INR bound from rounding up to a full thousand crore", () => {
    // 500 Cr used to print "₹1k Cr" — twice the bound it described.
    expect(formatRailMcap(500)).toBe("₹0.5k Cr");
    expect(formatRailMcap(1500)).toBe("₹1.5k Cr");
  });

  test("the cap axis is $B-native for USD and ₹ Cr for India", () => {
    expect(railMcapDomain()).toEqual([0, 500000]);
    expect(railMcapStep()).toBe(1000);
    expect(railMcapDomain("USD")).toEqual([0, 3000]);
    expect(railMcapStep("USD")).toBe(1);
  });

  test("renders the quote-currency price label without a new caller prop", () => {
    render(() =>
      createComponent(MarketFilterRail, {
        filters: defaultMarketFilters(),
        onChange: () => {},
        sectors: [],
      }),
    );
    expect(screen.getByText("Price ₹")).toBeInTheDocument();
  });

  test("renders the USD label when the caller opts in", () => {
    render(() =>
      createComponent(MarketFilterRail, {
        filters: defaultMarketFilters(),
        onChange: () => {},
        sectors: [],
        currency: "USD",
      }),
    );
    expect(screen.getByText("Price $")).toBeInTheDocument();
  });
});

describe("MarketFilterRail cap-tier labels", () => {
  test("India keeps the bare tier names, with counts, by default", () => {
    render(() =>
      createComponent(MarketFilterRail, {
        filters: defaultMarketFilters(),
        onChange: () => {},
        sectors: [],
        tierCounts: { large: 3, mid: 2, small: 1, micro: 4 },
      }),
    );
    for (const label of ["Large (3)", "Mid (2)", "Small (1)", "Micro (4)"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  test("USD reads the descriptor's absolute thresholds with the dollar on every bound", () => {
    render(() =>
      createComponent(MarketFilterRail, {
        filters: defaultMarketFilters(),
        onChange: () => {},
        sectors: [],
        currency: "USD",
      }),
    );
    for (const label of [
      "Mega ≥$200B",
      "Large $10–$200B",
      "Mid $2–$10B",
      "Small $0.3–$2B",
      "Micro <$0.3B",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  test("USD tier counts append to the threshold label", () => {
    render(() =>
      createComponent(MarketFilterRail, {
        filters: defaultMarketFilters(),
        onChange: () => {},
        sectors: [],
        currency: "USD",
        tierCounts: { large: 2 },
      }),
    );
    expect(screen.getByText("Large $10–$200B (2)")).toBeInTheDocument();
  });

  test("capTierChipLabel symbolises USD bounds and leaves India's rank tiers alone", () => {
    expect(capTierChipLabel("Mega ≥200B", "USD")).toBe("Mega ≥$200B");
    expect(capTierChipLabel("Large 10–200B", "USD")).toBe("Large $10–$200B");
    expect(capTierChipLabel("Micro <0.3B", "USD")).toBe("Micro <$0.3B");
    expect(capTierChipLabel("Large", "USD")).toBe("Large");
    expect(capTierChipLabel("Large")).toBe("Large");
  });

  test("India renders an ETF group with its count; the US rail has no ETF tier", () => {
    const india = render(() =>
      createComponent(MarketFilterRail, {
        filters: defaultMarketFilters(),
        onChange: () => {},
        sectors: [],
        tierCounts: { large: 3, mid: 2, small: 1, micro: 4, etf: 2 },
      }),
    );
    expect(screen.getByTestId("market-cap-etf")).toBeInTheDocument();
    expect(screen.getByText("ETF (2)")).toBeInTheDocument();
    // ETF sits in its own band, after the four size tiers — not in the size ladder.
    const sizes = ["market-cap-large", "market-cap-mid", "market-cap-small", "market-cap-micro"].map(
      (id) => screen.getByTestId(id),
    );
    const etf = screen.getByTestId("market-cap-etf");
    for (const size of sizes) {
      expect(size.compareDocumentPosition(etf) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    india.unmount();

    render(() =>
      createComponent(MarketFilterRail, {
        filters: defaultMarketFilters(),
        onChange: () => {},
        sectors: [],
        currency: "USD",
        tierCounts: { etf: 2 },
      }),
    );
    expect(screen.queryByTestId("market-cap-etf")).toBeNull();
    expect(screen.queryByText("ETF (2)")).toBeNull();
  });

  test("counts stay reactive when the snapshot's tierCounts changes", () => {
    // The rail is mounted once; a snapshot refresh (or India → US hydration)
    // replaces tierCounts without recreating the tier options. The label must
    // follow the new counts instead of freezing the first frame's value.
    const [counts, setCounts] = createSignal<Record<string, number>>({ large: 3, mid: 2 });
    render(() =>
      createComponent(MarketFilterRail, {
        filters: defaultMarketFilters(),
        onChange: () => {},
        sectors: [],
        get tierCounts() {
          return counts();
        },
      }),
    );
    expect(screen.getByText("Large (3)")).toBeInTheDocument();
    expect(screen.getByText("Mid (2)")).toBeInTheDocument();

    setCounts({ large: 739, mid: 1030 });

    expect(screen.getByText("Large (739)")).toBeInTheDocument();
    expect(screen.getByText("Mid (1030)")).toBeInTheDocument();
    expect(screen.queryByText("Large (3)")).toBeNull();
    expect(screen.queryByText("Mid (2)")).toBeNull();
  });
});

describe("MarketFilterRail — sector TreeSelect", () => {
  function mountRail(opts: {
    sectors: string[];
    selected?: string[];
    currency?: "USD";
    onChange?: (patch: Partial<ReturnType<typeof defaultMarketFilters>>) => void;
  }) {
    const onChange = opts.onChange ?? vi.fn();
    render(() =>
      createComponent(MarketFilterRail, {
        filters: { ...defaultMarketFilters(), sectors: opts.selected ?? [] },
        onChange,
        sectors: opts.sectors,
        ...(opts.currency ? { currency: opts.currency } : {}),
      }),
    );
    return onChange;
  }

  function openSectorPanel() {
    fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
    return screen.getByTestId("market-filter-sector-panel");
  }

  test("picker lists facet sectors sorted under the Sectors group, placeholder when empty", () => {
    mountRail({ sectors: ["Technology Services", "Energy", "IT"] });
    expect(screen.getByTestId("market-filter-sector")).toBeInTheDocument();
    expect(screen.getByTestId("market-filter-sector-trigger")).toHaveTextContent("All sectors");

    const panel = openSectorPanel();
    expect(screen.getByTestId("market-filter-sector-group-sectors")).toHaveTextContent("Sectors");
    expect(screen.getByTestId("market-filter-sector-count-sectors")).toHaveTextContent("3");
    const leafIds = [...panel.querySelectorAll("[data-testid^='market-filter-sector-leaf-']")].map(
      (el) => el.getAttribute("data-testid"),
    );
    expect(leafIds).toEqual([
      "market-filter-sector-leaf-Energy",
      "market-filter-sector-leaf-IT",
      "market-filter-sector-leaf-Technology Services",
    ]);
    // Facet rows are plain names (no counts), so leaves carry no hint.
    expect(screen.getByTestId("market-filter-sector-leaf-Energy")).not.toHaveTextContent("stock");
  });

  test("selecting a leaf toggles filters.sectors with the exact array", () => {
    const onChange = mountRail({ sectors: ["Energy", "IT"] });
    openSectorPanel();
    fireEvent.click(screen.getByTestId("market-filter-sector-leaf-Energy"));
    expect(onChange).toHaveBeenCalledWith({ sectors: ["Energy"] });

    cleanup();
    const onChange2 = mountRail({ sectors: ["Energy", "IT"], selected: ["IT"] });
    openSectorPanel();
    fireEvent.click(screen.getByTestId("market-filter-sector-leaf-Energy"));
    expect(onChange2).toHaveBeenCalledWith({ sectors: ["IT", "Energy"] });
    fireEvent.click(screen.getByTestId("market-filter-sector-leaf-IT"));
    expect(onChange2).toHaveBeenLastCalledWith({ sectors: [] });
  });

  test("chip remove drops only that sector", () => {
    const onChange = mountRail({ sectors: ["Energy", "IT"], selected: ["Energy", "IT"] });
    expect(screen.getByTestId("market-filter-sector-chip-Energy")).toHaveTextContent("Energy");
    fireEvent.click(screen.getByTestId("market-filter-sector-chip-remove-Energy"));
    expect(onChange).toHaveBeenCalledWith({ sectors: ["IT"] });
    expect(screen.queryByTestId("market-filter-sector-panel")).toBeNull();
  });

  test("empty facet renders the picker with an empty panel and no phantom leaf", () => {
    const onChange = mountRail({ sectors: [] });
    expect(screen.getByTestId("market-filter-sector-trigger")).toHaveTextContent("All sectors");
    openSectorPanel();
    expect(screen.getByTestId("market-filter-sector-empty")).toHaveTextContent("No matches");
    expect(screen.queryByTestId("market-filter-sector-group-sectors")).toBeNull();
    expect(screen.queryByTestId("market-filter-sector-leaf-sectors")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  test("USD facet names pass through unchanged as leaf ids and values", () => {
    const onChange = mountRail({
      sectors: ["Technology Services", "Health Technology"],
      currency: "USD",
    });
    openSectorPanel();
    fireEvent.click(screen.getByTestId("market-filter-sector-leaf-Technology Services"));
    expect(onChange).toHaveBeenCalledWith({ sectors: ["Technology Services"] });

    cleanup();
    const onChange2 = mountRail({
      sectors: ["Technology Services", "Health Technology"],
      selected: ["Technology Services"],
      currency: "USD",
    });
    openSectorPanel();
    fireEvent.click(screen.getByTestId("market-filter-sector-leaf-Health Technology"));
    expect(onChange2).toHaveBeenCalledWith({
      sectors: ["Technology Services", "Health Technology"],
    });
  });
});

describe("MarketFilterRail cap range is ₹ Cr only", () => {
  test("India keeps the live cap range on the ₹ Cr axis", () => {
    render(() =>
      createComponent(MarketFilterRail, {
        filters: defaultMarketFilters(),
        onChange: () => {},
        sectors: [],
      }),
    );
    expect(screen.queryByTestId("market-filter-mcap-unavailable")).toBeNull();
    expect(screen.getByTestId("market-filter-mcap-min-input")).not.toBeDisabled();
    expect(screen.getByTestId("market-filter-mcap-min-input")).toHaveAttribute("step", "1000");
    expect(screen.getByTestId("market-filter-mcap-slider-min")).toHaveAttribute(
      "aria-valuemax",
      "500000",
    );
  });

  test("USD disables the cap range with a reason and a $B-native axis", () => {
    render(() =>
      createComponent(MarketFilterRail, {
        // A stale bound from a mover preset must not read as applied.
        filters: { ...defaultMarketFilters(), mcapMinCr: 500 },
        onChange: () => {},
        sectors: [],
        currency: "USD",
      }),
    );
    expect(screen.getByTestId("market-filter-mcap-unavailable")).toHaveTextContent(
      /not available for US stocks/,
    );
    expect(screen.getByTestId("market-filter-mcap-min-input")).toBeDisabled();
    expect(screen.getByTestId("market-filter-mcap-max-input")).toBeDisabled();
    expect(screen.getByTestId("market-filter-mcap-min-input")).toHaveAttribute("step", "1");
    // India's 0–500000 axis put a $3T name at 3000; the US axis is $B-native.
    expect(screen.getByTestId("market-filter-mcap-slider-min")).toHaveAttribute(
      "aria-valuemax",
      "3000",
    );
    expect(screen.getByTestId("market-filter-mcap-slider-min")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});

describe("MarketFilterRail F&O toggle is India-only", () => {
  test("India keeps the F&O toggle", () => {
    render(() =>
      createComponent(MarketFilterRail, {
        filters: defaultMarketFilters(),
        onChange: () => {},
        sectors: [],
      }),
    );
    expect(screen.getByTestId("market-filter-fno")).toBeInTheDocument();
  });

  test("USD hides the F&O toggle; ETF is a tier, not a second control", () => {
    render(() =>
      createComponent(MarketFilterRail, {
        filters: { ...defaultMarketFilters(), fnoOnly: true },
        onChange: () => {},
        sectors: [],
        currency: "USD",
      }),
    );
    expect(screen.queryByTestId("market-filter-fno")).toBeNull();
    expect(screen.queryByTestId("market-filter-etf")).toBeNull();
  });

  test("hasFnoAffordance keys off the quote currency alone", () => {
    expect(hasFnoAffordance()).toBe(true);
    expect(hasFnoAffordance("INR")).toBe(true);
    expect(hasFnoAffordance("USD")).toBe(false);
  });
});
