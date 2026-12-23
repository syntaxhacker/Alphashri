// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import type { MarketConnectionsResponse } from "@/api/marketConnections";
import { TYPE_SCALE } from "@/ui";
import {
  buildConnectionsMatrix,
  buildConnectionsSankey,
  buildConnectionsSourceTree,
  connectionNodeTotalWeight,
  connectionsWeightMode,
  ConnectionsView,
  DEFAULT_CONNECTIONS_MIN_FLOW_PCT,
  formatMcapCr,
  formatMcapUsdB,
  formatMemberMcap,
  formatSharePct,
  formatSharedValue,
  intersectionMembers,
  isCountWeightedConnections,
  matrixSelectionFromParams,
  overlapNodeScores,
  sankeyNodeGap,
  sankeyRightLabelVisibility,
  sankeySideMargin,
} from "./ConnectionsView";

const captured = vi.hoisted(() => ({
  option: undefined as any,
  onEvents: undefined as any,
  testId: undefined as string | undefined,
  style: undefined as any,
}));

vi.mock("@/components/common/EChart", async () => {
  const { createEffect } = await import("solid-js");
  return {
    EChart: (props: any) => {
      createEffect(() => {
        captured.option = props.option;
        captured.onEvents = props.onEvents;
        captured.testId = props["data-testid"];
        captured.style = props.style;
      });
      return <div data-testid={props["data-testid"]} role="img" aria-label={props["data-testid"]} />;
    },
  };
});

vi.mock("@/api/marketConnections", () => ({
  fetchMarketConnections: vi.fn(),
}));

import { fetchMarketConnections } from "@/api/marketConnections";

const mockedFetch = vi.mocked(fetchMarketConnections);

const m = (symbol: string, sector: string, mcap_cr: number | null) => ({ symbol, sector, mcap_cr });
const mu = (symbol: string, sector: string, mcap_usd_b: number | null) => ({ symbol, sector, mcap_cr: null, mcap_usd_b });

const GRAPH: MarketConnectionsResponse = {
  meta: { generated_at: "2026-12-11T01:58:56+05:30", snapshot_as_of: "2026-12-11T01:43:36+05:30" },
  nodes: [
    {
      id: "NIFTY500",
      label: "NIFTY 500",
      kind: "index",
      members_count: 4,
      in_snapshot_count: 4,
      mcap_cr: 1000,
      empty: false,
      members: [m("AAA", "Energy", 100), m("BBB", "Energy", 300), m("CCC", "Finance", 200), m("DDD", "Finance", 400)],
    },
    {
      id: "Energy",
      label: "Energy",
      kind: "sector",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: 1399,
      empty: false,
      members: [m("AAA", "Energy", 100), m("BBB", "Energy", 300), m("EEE", "Energy", 999)],
    },
    {
      id: "Finance",
      label: "Finance",
      kind: "sector",
      members_count: 2,
      in_snapshot_count: 2,
      mcap_cr: 600,
      empty: false,
      members: [m("CCC", "Finance", 200), m("DDD", "Finance", 400)],
    },
    {
      id: "NIFTY50",
      label: "NIFTY 50",
      kind: "index",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: 350,
      empty: false,
      members: [m("AAA", "Energy", 100), m("CCC", "Finance", 200), m("XXX", "Finance", 50)],
    },
  ],
  edges: [
    { source: "NIFTY500", target: "Energy", pair: "index-sector", shared_symbols: 2, shared_mcap_cr: 400, top_symbols: ["AAA", "BBB"] },
    { source: "NIFTY500", target: "Finance", pair: "index-sector", shared_symbols: 2, shared_mcap_cr: 600, top_symbols: ["CCC", "DDD"] },
    { source: "NIFTY500", target: "NIFTY50", pair: "index-index", shared_symbols: 2, shared_mcap_cr: 300, top_symbols: ["AAA", "CCC"] },
    { source: "Energy", target: "NIFTY50", pair: "sector-index", shared_symbols: 1, shared_mcap_cr: 100, top_symbols: ["AAA"] },
    { source: "Finance", target: "NIFTY50", pair: "sector-index", shared_symbols: 1, shared_mcap_cr: 200, top_symbols: ["CCC"] },
  ],
};

// Pure-count US payload: neither mcap_cr nor mcap_usd_b is present anywhere
// (cap-less rows / old cached payloads), so weighting must fall back to counts.
const US_GRAPH: MarketConnectionsResponse = {
  meta: { universe: "us", snapshot_as_of: "2026-12-11" },
  nodes: [
    {
      id: "SP500",
      label: "S&P 500",
      kind: "index",
      members_count: 4,
      in_snapshot_count: 4,
      mcap_cr: null,
      empty: false,
      members: [m("AAA", "Energy", null), m("BBB", "Energy", null), m("CCC", "Finance", null), m("DDD", "Finance", null)],
    },
    {
      id: "Energy",
      label: "Energy",
      kind: "sector",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: null,
      empty: false,
      members: [m("AAA", "Energy", null), m("BBB", "Energy", null), m("EEE", "Energy", null)],
    },
    {
      id: "Finance",
      label: "Finance",
      kind: "sector",
      members_count: 2,
      in_snapshot_count: 2,
      mcap_cr: null,
      empty: false,
      members: [m("CCC", "Finance", null), m("DDD", "Finance", null)],
    },
    {
      id: "NASDAQ100",
      label: "NASDAQ 100",
      kind: "index",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: null,
      empty: false,
      members: [m("AAA", "Energy", null), m("CCC", "Finance", null), m("XXX", "Finance", null)],
    },
  ],
  edges: [
    { source: "SP500", target: "Energy", pair: "index-sector", shared_symbols: 2, shared_mcap_cr: null, top_symbols: ["AAA", "BBB"] },
    { source: "SP500", target: "Finance", pair: "index-sector", shared_symbols: 2, shared_mcap_cr: 0, top_symbols: ["CCC", "DDD"] },
    { source: "SP500", target: "NASDAQ100", pair: "index-index", shared_symbols: 2, shared_mcap_cr: null, top_symbols: ["AAA", "CCC"] },
    { source: "Energy", target: "NASDAQ100", pair: "sector-index", shared_symbols: 1, shared_mcap_cr: 0, top_symbols: ["AAA"] },
    { source: "Finance", target: "NASDAQ100", pair: "sector-index", shared_symbols: 1, shared_mcap_cr: null, top_symbols: ["CCC"] },
  ],
};

// USD-weighted US payload: mcap_cr stays null, caps ride in mcap_usd_b / shared_usd_b
// (values mirror GRAPH x0.1 so the expected flows/scores are easy to audit).
const USD_GRAPH: MarketConnectionsResponse = {
  meta: { universe: "us", snapshot_as_of: "2026-12-11" },
  nodes: [
    {
      id: "SP500",
      label: "S&P 500",
      kind: "index",
      members_count: 4,
      in_snapshot_count: 4,
      mcap_cr: null,
      empty: false,
      members: [mu("AAA", "Energy", 10), mu("BBB", "Energy", 30), mu("CCC", "Finance", 20), mu("DDD", "Finance", 40)],
    },
    {
      id: "Energy",
      label: "Energy",
      kind: "sector",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: null,
      empty: false,
      members: [mu("AAA", "Energy", 10), mu("BBB", "Energy", 30), mu("EEE", "Energy", 99)],
    },
    {
      id: "Finance",
      label: "Finance",
      kind: "sector",
      members_count: 2,
      in_snapshot_count: 2,
      mcap_cr: null,
      empty: false,
      members: [mu("CCC", "Finance", 20), mu("DDD", "Finance", 40)],
    },
    {
      id: "NASDAQ100",
      label: "NASDAQ 100",
      kind: "index",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: null,
      empty: false,
      members: [mu("AAA", "Energy", 10), mu("CCC", "Finance", 20), mu("XXX", "Finance", 5)],
    },
  ],
  edges: [
    { source: "SP500", target: "Energy", pair: "index-sector", shared_symbols: 2, shared_mcap_cr: null, shared_usd_b: 40, top_symbols: ["AAA", "BBB"] },
    { source: "SP500", target: "Finance", pair: "index-sector", shared_symbols: 2, shared_mcap_cr: 0, shared_usd_b: 60, top_symbols: ["CCC", "DDD"] },
    { source: "SP500", target: "NASDAQ100", pair: "index-index", shared_symbols: 2, shared_mcap_cr: null, shared_usd_b: 30, top_symbols: ["AAA", "CCC"] },
    { source: "Energy", target: "NASDAQ100", pair: "sector-index", shared_symbols: 1, shared_mcap_cr: 0, shared_usd_b: 10, top_symbols: ["AAA"] },
    { source: "Finance", target: "NASDAQ100", pair: "sector-index", shared_symbols: 1, shared_mcap_cr: null, shared_usd_b: 20, top_symbols: ["CCC"] },
  ],
};

// Kind-block ordering fixture: Z Sector (700) outweighs both indices but must
// still sort after them; Idx B (400) beats Idx A (300) on value, not label.
const BLOCK_ORDER_GRAPH: MarketConnectionsResponse = {
  meta: { snapshot_as_of: "2026-12-11" },
  nodes: [
    {
      id: "SRC",
      label: "Source",
      kind: "index",
      members_count: 4,
      in_snapshot_count: 4,
      mcap_cr: 1000,
      empty: false,
      members: [m("A", "Energy", 400), m("B", "Energy", 300), m("C", "Finance", 200), m("D", "Finance", 100)],
    },
    {
      id: "IdxA",
      label: "Idx A",
      kind: "index",
      members_count: 1,
      in_snapshot_count: 1,
      mcap_cr: 300,
      empty: false,
      members: [m("B", "Energy", 300)],
    },
    {
      id: "IdxB",
      label: "Idx B",
      kind: "index",
      members_count: 1,
      in_snapshot_count: 1,
      mcap_cr: 400,
      empty: false,
      members: [m("A", "Energy", 400)],
    },
    {
      id: "ZSec",
      label: "Z Sector",
      kind: "sector",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: 700,
      empty: false,
      members: [m("A", "Energy", 400), m("C", "Finance", 200), m("D", "Finance", 100)],
    },
    {
      id: "TTheme",
      label: "T Theme",
      kind: "theme",
      members_count: 1,
      in_snapshot_count: 1,
      mcap_cr: 100,
      empty: false,
      members: [m("D", "Finance", 100)],
    },
  ],
  edges: [],
};

// Threshold fixture: source total 1000, groups at 60% / 2% / 1% of it.
const THRESHOLD_GRAPH: MarketConnectionsResponse = {
  meta: { snapshot_as_of: "2026-12-11" },
  nodes: [
    {
      id: "SRC2",
      label: "Source",
      kind: "index",
      members_count: 4,
      in_snapshot_count: 4,
      mcap_cr: 1000,
      empty: false,
      members: [m("BIG", "Energy", 600), m("MID", "Energy", 20), m("SMALL", "Finance", 10), m("FILL", "Finance", 370)],
    },
    {
      id: "BigSec",
      label: "Big Sector",
      kind: "sector",
      members_count: 1,
      in_snapshot_count: 1,
      mcap_cr: 600,
      empty: false,
      members: [m("BIG", "Energy", 600)],
    },
    {
      id: "MidSec",
      label: "Mid Sector",
      kind: "sector",
      members_count: 1,
      in_snapshot_count: 1,
      mcap_cr: 20,
      empty: false,
      members: [m("MID", "Energy", 20)],
    },
    {
      id: "SmallTheme",
      label: "Small Theme",
      kind: "theme",
      members_count: 1,
      in_snapshot_count: 1,
      mcap_cr: 10,
      empty: false,
      members: [m("SMALL", "Finance", 10)],
    },
  ],
  edges: [
    { source: "SRC2", target: "BigSec", pair: "index-sector", shared_symbols: 1, shared_mcap_cr: 600, top_symbols: ["BIG"] },
    { source: "SRC2", target: "MidSec", pair: "index-sector", shared_symbols: 1, shared_mcap_cr: 20, top_symbols: ["MID"] },
    { source: "SRC2", target: "SmallTheme", pair: "index-theme", shared_symbols: 1, shared_mcap_cr: 10, top_symbols: ["SMALL"] },
  ],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderView(props: { currency?: "INR" | "USD"; hasActiveFilters?: boolean; onSymbolClick?: (symbol: string) => void } = {}) {
  return renderWithProviders(() => (
    <ConnectionsView rows={[]} currency={props.currency} hasActiveFilters={props.hasActiveFilters} onSymbolClick={props.onSymbolClick} />
  ));
}

const sankeySeries = () => captured.option?.series?.[0];
const chartSeries = sankeySeries;
const drillRows = () => screen.getAllByTestId("connections-drill-row").map((row) => row.getAttribute("data-symbol"));

beforeEach(() => {
  vi.clearAllMocks();
  captured.option = undefined;
  captured.onEvents = undefined;
  captured.style = undefined;
});

afterEach(cleanup);

describe("ConnectionsView", () => {
  test("shows a loading skeleton while fetching", () => {
    mockedFetch.mockReturnValue(deferred<MarketConnectionsResponse>().promise);
    renderView();
    expect(screen.getByTestId("connections-loading")).toBeInTheDocument();
    expect(screen.getAllByTestId("connections-skeleton").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("connections-sankey")).not.toBeInTheDocument();
  });

  test("shows an error and retries to a loaded sankey", async () => {
    mockedFetch
      .mockRejectedValueOnce(new Error("connections unavailable"))
      .mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-error")).toBeInTheDocument());
    expect(screen.getByTestId("connections-error")).toHaveTextContent("connections unavailable");

    fireEvent.click(screen.getByTestId("connections-retry"));
    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  test("renders the empty state for an empty graph", async () => {
    mockedFetch.mockResolvedValue({ meta: {}, nodes: [], edges: [] });
    renderView();
    await waitFor(() => expect(screen.getByTestId("connections-empty")).toBeInTheDocument());
    expect(screen.queryByTestId("connections-sankey")).not.toBeInTheDocument();
  });

  test("fetches and renders the USA universe with universe=us (pure count fallback)", async () => {
    mockedFetch.mockResolvedValue(US_GRAPH);
    renderView({ currency: "USD" });

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.objectContaining({ minShared: 1, universe: "us" }),
    );
    expect(screen.getByTestId("connections-toolbar")).toBeInTheDocument();
    // Neither ₹Cr nor USD caps anywhere: count-weighted flows, not a blank canvas.
    expect(sankeySeries().links.length).toBeGreaterThan(0);
    expect(sankeySeries().links.every((link: any) => link.value > 0)).toBe(true);
    const note = screen.getByTestId("connections-sankey-note");
    expect(note).toHaveTextContent("Flow = shared members (count)");
    expect(note).not.toHaveTextContent("shared market cap (₹Cr)");
  });

  test("renders the USA universe in USD B when caps ride in mcap_usd_b", async () => {
    mockedFetch.mockResolvedValue(USD_GRAPH);
    renderView({ currency: "USD" });

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.objectContaining({ minShared: 1, universe: "us" }),
    );
    // Sankey flows are USD B sums (AAA10+BBB30, CCC20+DDD40), not counts or ₹Cr.
    const byTitle = new Map(sankeySeries().links.map((link: any) => [link.drillTitle, link] as const));
    expect(byTitle.get("S&P 500 ∩ Energy")?.value).toBe(40);
    expect(byTitle.get("S&P 500 ∩ Finance")?.value).toBe(60);
    expect(sankeySeries().links).toHaveLength(3);
    const note = screen.getByTestId("connections-sankey-note");
    expect(note.textContent?.trim()).toBe(
      "Flow = shared market cap (USD B) between the source and each group; a member may appear in several flows. Click a node or flow for members.",
    );
    expect(note).not.toHaveTextContent("(count)");
    expect(note).not.toHaveTextContent("₹Cr");

    // Tooltip and drill panel format the USD values as $B, never ₹Cr.
    const formatter = (captured.option as any).tooltip.formatter as (p: unknown) => string;
    expect(formatter({ data: byTitle.get("S&P 500 ∩ Energy") })).toBe(
      "S&amp;P 500 ∩ Energy<br/>shared mcap $40B",
    );
    captured.onEvents.click({ data: byTitle.get("S&P 500 ∩ Energy"), dataType: "edge" });
    await waitFor(() => expect(drillRows()).toEqual(["BBB", "AAA"]));
    expect(screen.getByTestId("connections-drill")).toHaveTextContent("$30B");
    expect(screen.getByTestId("connections-drill")).not.toHaveTextContent("₹");

    // Matrix mode carries the USD cell note and shared_usd_b edge values.
    fireEvent.click(within(screen.getByTestId("connections-mode")).getByText("Matrix"));
    await waitFor(() => expect(screen.getByTestId("connections-matrix")).toBeInTheDocument());
    const cell = chartSeries().data.find(
      (datum: any) => datum.rowId === "SP500" && datum.colId === "NASDAQ100",
    );
    expect(cell.value).toEqual([2, 0, 30]);
    const matrixNote = screen.getByTestId("connections-matrix-note");
    expect(matrixNote.textContent?.trim()).toBe(
      "Cell = shared market cap (USD B) between the pair; tooltip % is of the smaller node's total. Click a cell for members.",
    );
    expect(matrixNote).not.toHaveTextContent("(count)");
    expect(matrixNote).not.toHaveTextContent("₹Cr");
  });

  test("shows the whole-market filter-scope note only when filters are active", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView({ hasActiveFilters: true });

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(screen.getByTestId("connections-filter-scope-note")).toHaveTextContent(
      "Whole-market graph — left filters don't apply.",
    );
    // Graph data/weighting are unchanged; the note only discloses scope.
    expect(screen.getByTestId("connections-sankey-note")).toHaveTextContent(
      "Flow = shared market cap (₹Cr)",
    );

    fireEvent.click(within(screen.getByTestId("connections-mode")).getByText("Matrix"));
    await waitFor(() => expect(screen.getByTestId("connections-matrix")).toBeInTheDocument());
    expect(screen.getByTestId("connections-filter-scope-note")).toBeInTheDocument();
    expect(screen.getByTestId("connections-matrix-note")).toHaveTextContent(
      "Cell = shared market cap (₹Cr)",
    );
  });

  test("omits the filter-scope note when hasActiveFilters is false", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView({ hasActiveFilters: false });

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(screen.queryByTestId("connections-filter-scope-note")).not.toBeInTheDocument();
  });

  test("fetches the India universe with universe=all_equity", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView({ currency: "INR" });

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.objectContaining({ minShared: 1, universe: "all_equity" }),
    );
  });

  test("builds the sankey from the fixture with the default NIFTY500 source", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(sankeySeries().type).toBe("sankey");
    // Two columns only: source -> Finance/Energy/NIFTY 50, no fabricated middle.
    expect(sankeySeries().links).toHaveLength(3);
    expect(sankeySeries().links.every((link: any) => link.source.startsWith("src:"))).toBe(true);
    expect(sankeySeries().nodeWidth).toBe(12);
    const labels = sankeySeries().data.map((datum: any) => datum.displayLabel);
    expect(labels).toEqual(["NIFTY 500", "NIFTY 50", "Finance", "Energy"]);
    expect(screen.getByTestId("connections-sankey-wrap")).toBeInTheDocument();
    expect(screen.getByTestId("connections-chart-wrap")).toBeInTheDocument();
    expect(captured.style).toMatchObject({ height: "100%", flex: "1 1 0%", width: "100%" });
    expect(captured.style?.["min-height"]).toBeUndefined();
    expect(screen.getByTestId("connections-min-flow")).toBeInTheDocument();
    expect(screen.getByTestId("connections-source-chip-NIFTY500")).toHaveTextContent("NIFTY 500");
    expect(screen.getByTestId("connections-sankey-note")).toHaveTextContent(
      "Flow = shared market cap (₹Cr)",
    );
    // hasActiveFilters undefined: no filter-scope disclosure.
    expect(screen.queryByTestId("connections-filter-scope-note")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connections-source-search")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connections-source").querySelector("select")).toBeNull();
  });

  test("sankey link click drills to the exact pair intersection and rows open the chart", async () => {
    const onSymbolClick = vi.fn();
    mockedFetch.mockResolvedValue(GRAPH);
    renderView({ onSymbolClick });

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    const link = sankeySeries().links.find(
      (entry: any) => entry.drillTitle === "NIFTY 500 ∩ Energy",
    );
    expect(link).toBeDefined();
    expect(link.value).toBe(400);

    captured.onEvents.click({ data: link, dataType: "edge" });
    await waitFor(() => expect(screen.getByTestId("connections-drill")).toBeInTheDocument());
    expect(screen.getByTestId("connections-drill-title")).toHaveTextContent("NIFTY 500 ∩ Energy");
    expect(drillRows()).toEqual(["BBB", "AAA"]);
    expect(screen.getByTestId("connections-drill")).toHaveTextContent("₹300 Cr");

    fireEvent.click(screen.getAllByTestId("connections-drill-row")[0]!);
    expect(onSymbolClick).toHaveBeenCalledWith("BBB");
  });

  test("minimum-flow control collapses and restores small groups", async () => {
    mockedFetch.mockResolvedValue(THRESHOLD_GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    // Default ≥3%: Big Sector plus Other (2 groups).
    await waitFor(() => expect(sankeySeries().links).toHaveLength(2));
    expect(sankeySeries().data.map((d: any) => d.displayLabel)).toContain("Other (2 groups)");
    expect(screen.getByTestId("connections-min-flow")).toHaveTextContent("≥3%");

    fireEvent.click(within(screen.getByTestId("connections-min-flow")).getByText("≥1%"));
    await waitFor(() => expect(sankeySeries().links).toHaveLength(3));
    expect(sankeySeries().data.map((d: any) => d.displayLabel)).not.toContain("Other (2 groups)");

    fireEvent.click(within(screen.getByTestId("connections-min-flow")).getByText("≥5%"));
    await waitFor(() => expect(sankeySeries().links).toHaveLength(2));
    expect(sankeySeries().data.map((d: any) => d.displayLabel)).toContain("Other (2 groups)");
  });

  test("drill search filters members and clear removes the panel", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    const link = sankeySeries().links.find(
      (entry: any) => entry.source.startsWith("src:") && entry.drillTitle === "NIFTY 500 ∩ Finance",
    );
    captured.onEvents.click({ data: link, dataType: "edge" });
    await waitFor(() => expect(drillRows()).toEqual(["DDD", "CCC"]));

    const searchEl = screen.getByTestId("connections-drill-search");
    const input = (searchEl.tagName === "INPUT" ? searchEl : searchEl.querySelector("input")) as HTMLInputElement;
    fireEvent.input(input, { target: { value: "ccc" } });
    await waitFor(() => expect(drillRows()).toEqual(["CCC"]));

    fireEvent.click(screen.getByTestId("connections-drill-clear"));
    await waitFor(() => expect(screen.queryByTestId("connections-drill")).not.toBeInTheDocument());
  });

  test("matrix mode shows the heatmap, kind legend and drill on cell clicks", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(screen.queryByTestId("connections-matrix")).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId("connections-mode")).getByText("Matrix"));

    await waitFor(() => expect(screen.getByTestId("connections-matrix")).toBeInTheDocument());
    expect(screen.queryByTestId("connections-sankey")).not.toBeInTheDocument();
    expect(chartSeries().type).toBe("heatmap");
    expect(chartSeries()).not.toHaveProperty("edges");
    const cell = chartSeries().data.find(
      (datum: any) => datum.rowId === "NIFTY500" && datum.colId === "NIFTY50",
    );
    expect(cell.value).toEqual([2, 0, 300]);
    expect(captured.style).toMatchObject({ height: "100%", flex: "1 1 0%", width: "100%" });
    expect(captured.style?.["min-height"]).toBeUndefined();
    expect(screen.getByTestId("connections-kind-legend")).toHaveTextContent("Index (2)");
    expect(screen.getByTestId("connections-kind-legend")).toHaveTextContent("Sector (2)");
    expect(screen.queryByTestId("connections-min-flow")).not.toBeInTheDocument();

    captured.onEvents.click({ data: cell });
    await waitFor(() => expect(screen.getByTestId("connections-drill-title")).toHaveTextContent("NIFTY 500 ∩ NIFTY 50"));
    expect(drillRows()).toEqual(["CCC", "AAA"]);

    // Masked diagonal cell drills to the node's own members.
    const diagonal = chartSeries().data.find((datum: any) => datum.isDiagonal && datum.rowId === "NIFTY500");
    captured.onEvents.click({ data: diagonal });
    await waitFor(() => expect(drillRows()).toEqual(["DDD", "BBB", "CCC", "AAA"]));
    expect(screen.getByTestId("connections-drill-title")).toHaveTextContent("NIFTY 500");

    // Switching back restores the sankey testid.
    fireEvent.click(within(screen.getByTestId("connections-mode")).getByText("Sankey"));
    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(screen.queryByTestId("connections-matrix")).not.toBeInTheDocument();
  });

  test("source picker is sankey-only and preserves the chosen source across matrix", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(screen.getByTestId("connections-source")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("connections-source-trigger"));
    fireEvent.click(screen.getByTestId("connections-source-leaf-Energy"));
    await waitFor(() =>
      expect(screen.getByTestId("connections-source-chip-Energy")).toHaveTextContent("Energy"),
    );

    fireEvent.click(within(screen.getByTestId("connections-mode")).getByText("Matrix"));
    await waitFor(() => expect(screen.getByTestId("connections-matrix")).toBeInTheDocument());
    expect(screen.queryByTestId("connections-source")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connections-source-chip-Energy")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connections-min-flow")).not.toBeInTheDocument();
    expect(screen.getByTestId("connections-kind-legend")).toBeInTheDocument();

    fireEvent.click(within(screen.getByTestId("connections-mode")).getByText("Sankey"));
    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(screen.getByTestId("connections-source")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("connections-source-chip-Energy")).toHaveTextContent("Energy"),
    );
    expect(sankeySeries().links.every((link: any) => link.source === "src:Energy")).toBe(true);
  });

  test("source picker lists index and sector groups with leaf counts", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("connections-source-trigger"));

    expect(screen.getByTestId("connections-source-group-indices")).toHaveTextContent("Indices");
    expect(screen.getByTestId("connections-source-count-indices")).toHaveTextContent("2");
    expect(screen.getByTestId("connections-source-group-sectors")).toHaveTextContent("Sectors");
    expect(screen.getByTestId("connections-source-count-sectors")).toHaveTextContent("2");
    expect(screen.queryByTestId("connections-source-group-themes")).not.toBeInTheDocument();
    expect(screen.getByTestId("connections-source-leaf-Energy")).toHaveTextContent("3 stocks");
    expect(screen.getByTestId("connections-source-leaf-NIFTY500")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("connections-source-leaf-Energy")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  test("choosing a sector source makes it the left column directly", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("connections-source-trigger"));
    fireEvent.click(screen.getByTestId("connections-source-leaf-Energy"));

    await waitFor(() => {
      const labels = sankeySeries().data.map((datum: any) => datum.displayLabel);
      expect(labels[0]).toBe("Energy");
    });
    const labels = sankeySeries().data.map((datum: any) => datum.displayLabel);
    expect(labels).toContain("Energy");
    expect(labels).toContain("NIFTY 500");
    expect(labels).toContain("NIFTY 50");
    expect(labels).not.toContain("Other indices");
    // Every link still starts at the chosen source — no middle column.
    expect(sankeySeries().links.every((link: any) => link.source === "src:Energy")).toBe(true);
    expect(screen.getByTestId("connections-source-chip-Energy")).toHaveTextContent("Energy");
  });

  test("clearing the source chip reverts to the default NIFTY500 source", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("connections-source-trigger"));
    fireEvent.click(screen.getByTestId("connections-source-leaf-Energy"));
    await waitFor(() =>
      expect(screen.getByTestId("connections-source-chip-Energy")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("connections-source-chip-remove-Energy"));

    await waitFor(() =>
      expect(screen.getByTestId("connections-source-chip-NIFTY500")).toHaveTextContent("NIFTY 500"),
    );
    await waitFor(() => {
      const labels = sankeySeries().data.map((datum: any) => datum.displayLabel);
      expect(labels).toContain("Finance");
      expect(labels).not.toContain("Other indices");
    });
  });
});

describe("ConnectionsView builders", () => {
  test("sankey is two-column pair intersections by shared mcap, value-labelled", () => {
    const { links, nodes, option } = buildConnectionsSankey(GRAPH, "NIFTY500");
    const byTitle = new Map(links.map((link) => [link.drillTitle, link] as const));
    expect(byTitle.get("NIFTY 500 ∩ Energy")?.value).toBe(400);
    expect(byTitle.get("NIFTY 500 ∩ Finance")?.value).toBe(600);
    expect(byTitle.get("NIFTY 500 ∩ NIFTY 50")?.value).toBe(300);
    expect(byTitle.get("NIFTY 500 ∩ Energy")?.drillSymbols).toEqual(["BBB", "AAA"]);
    expect(byTitle.get("NIFTY 500 ∩ NIFTY 50")?.drillSymbols).toEqual(["CCC", "AAA"]);
    // Links only ever run source -> group; no mid/right fabricated columns.
    expect(links.every((link) => link.source === "src:NIFTY500")).toBe(true);
    expect(links.every((link) => link.lineStyle.color === "gradient" && link.lineStyle.opacity === 0.45)).toBe(true);
    expect(nodes.map((node) => node.name)).not.toContain("rgt:other");
    const series = (option as any).series[0];
    expect(series.nodeWidth).toBe(12);
    expect(series.emphasis).toEqual({ focus: "adjacency" });
    expect(series.lineStyle).toMatchObject({ color: "gradient", opacity: 0.45 });
    expect(series.labelLayout).toEqual({ hideOverlap: true });
    // Two-line labels need an explicit line pitch from the type scale: at the
    // ECharts default the name/value lines strike through each other (measured
    // ~8px pitch at 12px font in the regression-smoke capture).
    expect(series.label.lineHeight).toBe(TYPE_SCALE.micro.lineHeight);
    expect(series.label.lineHeight).toBeGreaterThan(series.label.fontSize);
    // Labels outside with the shared value on the second line.
    const energy = nodes.find((node) => node.displayLabel === "Energy")!;
    expect(energy.label.position).toBe("right");
    expect(series.label.formatter({ data: energy })).toBe("Energy\n₹400 Cr");
    const sourceNode = nodes.find((node) => node.displayLabel === "NIFTY 500")!;
    expect(sourceNode.label.position).toBe("left");
    expect(series.label.formatter({ data: sourceNode })).toBe("NIFTY 500\n₹1,000 Cr");
  });

  test("sankey groups are blocked by kind and value-desc within each block", () => {
    const { links, nodes } = buildConnectionsSankey(BLOCK_ORDER_GRAPH, "SRC");
    expect(nodes.map((node) => node.displayLabel)).toEqual([
      "Source",
      "Idx B",
      "Idx A",
      "Z Sector",
      "T Theme",
    ]);
    expect(links.map((link) => link.value)).toEqual([400, 300, 700, 100]);
  });

  test("sankey threshold collapses small groups into Other with summed value and names", () => {
    expect(DEFAULT_CONNECTIONS_MIN_FLOW_PCT).toBe(3);
    const atDefault = buildConnectionsSankey(THRESHOLD_GRAPH, "SRC2");
    expect(atDefault.nodes.map((node) => node.displayLabel)).toEqual([
      "Source",
      "Big Sector",
      "Other (2 groups)",
    ]);
    const otherLink = atDefault.links.find((link) => link.target === "other")!;
    expect(otherLink.value).toBe(30);
    expect(otherLink.collapsedLabels).toEqual(["Mid Sector", "Small Theme"]);
    expect(otherLink.drillSymbols).toEqual(["MID", "SMALL"]);
    const otherNode = atDefault.nodes.find((node) => node.name === "other")!;
    expect(otherNode.sharedValue).toBe(30);
    expect(otherNode.collapsedLabels).toEqual(["Mid Sector", "Small Theme"]);
    // Tooltip for the Other node/link lists the collapsed names.
    const formatter = (atDefault.option as any).tooltip.formatter as (p: unknown) => string;
    expect(formatter({ data: otherLink })).toBe(
      "Source ∩ Other (2 groups)<br/>shared mcap ₹30 Cr<br/>Includes: Mid Sector, Small Theme",
    );

    // Switching the threshold changes the node count in both directions.
    const at1 = buildConnectionsSankey(THRESHOLD_GRAPH, "SRC2", { minFlowPct: 1 });
    expect(at1.nodes).toHaveLength(4);
    expect(at1.links).toHaveLength(3);
    expect(at1.nodes.map((node) => node.displayLabel)).not.toContain("Other (2 groups)");
    const at5 = buildConnectionsSankey(THRESHOLD_GRAPH, "SRC2", { minFlowPct: 5 });
    expect(at5.nodes).toHaveLength(3);
    expect(at5.links.find((link) => link.target === "other")?.value).toBe(30);
  });

  test("dense sankey declutters colliding right labels but keeps nodes, tooltip and drill", () => {
    // 20 equal groups of 2x100 Cr over a 40x100 Cr source: at the default
    // 608px plot height adjacent centres sit ~31px apart, under the 44px
    // two-line label spacing, so roughly every other label must be suppressed.
    const members = Array.from({ length: 40 }, (_, i) => m(`S${String(i).padStart(2, "0")}`, "Energy", 100));
    const graph: MarketConnectionsResponse = {
      meta: { snapshot_as_of: "2026-12-11" },
      nodes: [
        {
          id: "SRC",
          label: "Source",
          kind: "index",
          members_count: 40,
          in_snapshot_count: 40,
          mcap_cr: 4000,
          empty: false,
          members,
        },
        ...Array.from({ length: 20 }, (_, i) => ({
          id: `G${String(i).padStart(2, "0")}`,
          label: `Group ${String(i).padStart(2, "0")}`,
          kind: "sector" as const,
          members_count: 2,
          in_snapshot_count: 2,
          mcap_cr: 200,
          empty: false,
          members: [members[i * 2]!, members[i * 2 + 1]!],
        })),
      ],
      edges: [],
    };
    const { links, nodes, option } = buildConnectionsSankey(graph, "SRC", { minFlowPct: 1 });
    const series = (option as any).series[0];
    // The declutter centres replay the proportional stack, so the rendered
    // layout must not relax nodes away from it.
    expect(series.layoutIterations).toBe(0);
    const right = nodes.slice(1);
    expect(right).toHaveLength(20);
    expect(links).toHaveLength(20);

    const visibleIdx = right.flatMap((node, i) => (node.labelVisible ? [i] : []));
    expect(visibleIdx.length).toBeLessThan(20);
    expect(visibleIdx.length).toBeGreaterThan(0);
    // No two kept labels are adjacent in the dense column.
    for (let k = 1; k < visibleIdx.length; k++) {
      expect(visibleIdx[k]! - visibleIdx[k - 1]!).toBeGreaterThanOrEqual(2);
    }
    // The suppression reaches the option data, not just the builder return.
    expect(series.data.slice(1).filter((d: any) => d.label.show === false)).toHaveLength(
      20 - visibleIdx.length,
    );

    const suppressed = right.find((node) => !node.labelVisible)!;
    expect(suppressed.label.show).toBe(false);
    expect(series.label.formatter({ data: suppressed })).toBe("");
    // Full identity survives for tooltip/drill on the suppressed node + link.
    expect(suppressed.displayLabel).toMatch(/^Group \d+$/);
    expect(suppressed.drillSymbols).toHaveLength(2);
    const suppressedLink = links.find((link) => link.target === suppressed.name)!;
    expect(suppressedLink.value).toBe(200);
    expect(suppressedLink.drillSymbols).toEqual(suppressed.drillSymbols);
    const tooltip = (option as any).tooltip.formatter as (p: unknown) => string;
    expect(tooltip({ data: suppressed })).toContain(suppressed.drillTitle);

    const kept = right.find((node) => node.labelVisible)!;
    expect(kept.label.show).toBe(true);
    expect(series.label.formatter({ data: kept })).toBe("Group 00\n₹200 Cr");

    // Left source label is never decluttered.
    expect(nodes[0]?.labelVisible).toBe(true);
    expect(series.label.formatter({ data: nodes[0] })).toContain("Source");

    // Sparse columns keep every label; the pure helper agrees.
    expect(sankeyRightLabelVisibility([100, 100, 100], 608, 16)).toEqual([true, true, true]);
    expect(sankeyRightLabelVisibility([], 608, 16)).toEqual([]);
  });

  test("matrix ranks by summed shared mcap and mirrors the matrix", () => {
    const { nodes, matrix, option } = buildConnectionsMatrix(GRAPH);
    expect(nodes.map((node) => node.id)).toEqual(["NIFTY500", "Finance", "NIFTY50", "Energy"]);
    expect(nodes[0]?.score).toBe(1300);
    expect(overlapNodeScores(GRAPH).get("NIFTY500")).toBe(1300);
    const i = nodes.findIndex((node) => node.id === "NIFTY500");
    const j = nodes.findIndex((node) => node.id === "NIFTY50");
    expect(matrix[i]![j]).toBe(300);
    expect(matrix[j]![i]).toBe(300);
    const series = (option as any).series[0];
    expect(series.type).toBe("heatmap");
    expect(series).not.toHaveProperty("edges");
    expect((option as any).xAxis.data).toEqual(nodes.map((node) => node.label));
    expect((option as any).yAxis.inverse).toBe(true);
    expect((option as any).visualMap.min).toBe(0);
    expect((option as any).visualMap.max).toBe(600);
  });

  test("matrix top-N scopes rows, columns and cells to included nodes", () => {
    const { nodes, matrix, data } = buildConnectionsMatrix(GRAPH, 2);
    expect(nodes.map((node) => node.id)).toEqual(["NIFTY500", "Finance"]);
    expect(matrix).toEqual([
      [0, 600],
      [600, 0],
    ]);
    expect(data).toHaveLength(4);
    expect(data.filter((cell) => !cell.isDiagonal)).toEqual([
      expect.objectContaining({ rowId: "NIFTY500", colId: "Finance", sharedValue: 600 }),
      expect.objectContaining({ rowId: "Finance", colId: "NIFTY500", sharedValue: 600 }),
    ]);
  });

  test("matrix keeps only the top 16 nodes by total overlap", () => {
    const spokes = Array.from({ length: 20 }, (_, idx) => ({
      id: `SP${String(idx + 1).padStart(2, "0")}`,
      value: (20 - idx) * 10,
    }));
    const graph: MarketConnectionsResponse = {
      meta: { snapshot_as_of: "2026-12-11" },
      nodes: [
        {
          id: "HUB",
          label: "Hub",
          kind: "index",
          members_count: 1,
          in_snapshot_count: 1,
          mcap_cr: 999,
          empty: false,
          members: [m("AAA", "Energy", 999)],
        },
        ...spokes.map((spoke) => ({
          id: spoke.id,
          label: spoke.id,
          kind: "index" as const,
          members_count: 1,
          in_snapshot_count: 1,
          mcap_cr: spoke.value,
          empty: false,
          members: [m("AAA", "Energy", spoke.value)],
        })),
      ],
      edges: spokes.map((spoke) => ({
        source: "HUB",
        target: spoke.id,
        pair: "index-index",
        shared_symbols: 1,
        shared_mcap_cr: spoke.value,
        top_symbols: ["AAA"],
      })),
    };
    const { nodes, data } = buildConnectionsMatrix(graph);
    expect(nodes).toHaveLength(16);
    expect(nodes[0]?.id).toBe("HUB");
    expect(nodes[0]?.score).toBe(2100);
    expect(nodes.map((node) => node.id)).toContain("SP15");
    expect(nodes.map((node) => node.id)).not.toContain("SP16");
    expect(nodes.map((node) => node.id)).not.toContain("SP20");
    expect(data).toHaveLength(16 * 16);
  });

  test("matrix diagonal is masked and its tooltip explains the mask", () => {
    const { nodes, matrix, data, option } = buildConnectionsMatrix(GRAPH);
    for (let i = 0; i < nodes.length; i++) expect(matrix[i]![i]).toBe(0);
    const diagonal = data.find((cell) => cell.isDiagonal && cell.rowId === "NIFTY500")!;
    expect(diagonal.value).toEqual([0, 0, null]);
    expect(diagonal.itemStyle).toEqual({ color: "transparent" });
    const formatter = (option as any).tooltip.formatter as (p: unknown) => string;
    expect(formatter({ data: diagonal })).toBe(
      "NIFTY 500<br/>self-overlap masked<br/>total mcap ₹1,000 Cr",
    );
    const labelFormatter = (option as any).series[0].label.formatter as (p: unknown) => string;
    expect(labelFormatter({ data: diagonal })).toBe("");
    // Off-diagonal cells carry edgeWeight as the heatmap value.
    const cell = data.find((c) => c.rowId === "Energy" && c.colId === "NIFTY50")!;
    expect(cell.value).toEqual([2, 3, 100]);
    expect(cell.sharedValue).toBe(100);
  });

  test("matrix tooltip shows shared value and % of the smaller node", () => {
    const { data, option } = buildConnectionsMatrix(GRAPH);
    const formatter = (option as any).tooltip.formatter as (p: unknown) => string;
    const pair = data.find((c) => c.rowId === "NIFTY500" && c.colId === "NIFTY50")!;
    // Smaller node is NIFTY 50 (total 350): 300/350 = 85.7%.
    expect(formatter({ data: pair })).toBe(
      "NIFTY 500 ∩ NIFTY 50<br/>shared mcap ₹300 Cr · 85.7% of smaller node",
    );
    const full = data.find((c) => c.rowId === "NIFTY500" && c.colId === "Finance")!;
    expect(formatter({ data: full })).toContain("100% of smaller node");

    const count = buildConnectionsMatrix(US_GRAPH);
    const countFormatter = (count.option as any).tooltip.formatter as (p: unknown) => string;
    const countPair = count.data.find((c) => c.rowId === "SP500" && c.colId === "Energy")!;
    expect(countFormatter({ data: countPair })).toBe(
      "S&amp;P 500 ∩ Energy<br/>shared members 2 · 66.7% of smaller node",
    );
  });

  test("matrix cell labels are gated by measured cell size", () => {
    const wide = buildConnectionsMatrix(GRAPH, { plotWidth: 1600, plotHeight: 900 });
    expect((wide.option as any).series[0].label.show).toBe(true);
    const narrow = buildConnectionsMatrix(GRAPH, { plotWidth: 320, plotHeight: 900 });
    expect((narrow.option as any).series[0].label.show).toBe(false);
  });

  test("matrixSelectionFromParams resolves pair, diagonal and empty cells", () => {
    const { nodes, data } = buildConnectionsMatrix(GRAPH);
    const pair = data.find((c) => c.rowId === "Energy" && c.colId === "NIFTY50")!;
    expect(matrixSelectionFromParams({ dataType: "item", data: pair }, nodes, GRAPH)).toEqual({
      title: "Energy ∩ NIFTY 50",
      symbols: ["AAA"],
    });
    const diagonal = data.find((c) => c.isDiagonal && c.rowId === "Finance")!;
    expect(matrixSelectionFromParams({ dataType: "item", data: diagonal }, nodes, GRAPH)).toEqual({
      title: "Finance",
      symbols: ["DDD", "CCC"],
    });
    const empty = data.find((c) => c.rowId === "Energy" && c.colId === "Finance")!;
    expect(matrixSelectionFromParams({ dataType: "item", data: empty }, nodes, GRAPH)).toBeNull();
    expect(matrixSelectionFromParams(null, nodes, GRAPH)).toBeNull();
    expect(matrixSelectionFromParams({ data: { rowId: "MISSING", colId: "Energy" } }, nodes, GRAPH)).toBeNull();
  });

  test("sankeySideMargin grows with the longest label and sankeyNodeGap adapts to height and column size", () => {
    expect(sankeySideMargin([])).toBe(160);
    expect(sankeySideMargin(["Other groups"])).toBe(160);
    expect(sankeySideMargin(["NIFTY 500"], 120)).toBe(120);
    expect(sankeySideMargin(["x".repeat(30)])).toBe(234);
    expect(sankeySideMargin(["x".repeat(50)])).toBe(300);
    expect(sankeyNodeGap(348, 22)).toBe(9);
    expect(sankeyNodeGap(748, 22)).toBe(16);
    expect(sankeyNodeGap(348, 2)).toBe(16);
    expect(sankeyNodeGap(100, 40)).toBe(6);
    expect(sankeyNodeGap(Number.NaN, 10)).toBe(16);
  });

  test("sankey builder wires label margins and adaptive nodeGap into the option", () => {
    const { option } = buildConnectionsSankey(GRAPH, "NIFTY500", 348);
    const series = (option as any).series[0];
    expect(series.left).toBe(120);
    expect(series.right).toBe(160);
    expect(series.nodeGap).toBe(16);
    expect(series.animation).toBe(false);
    expect(series.labelLayout).toEqual({ hideOverlap: true });

    const withLongTheme: MarketConnectionsResponse = {
      ...GRAPH,
      nodes: [
        ...GRAPH.nodes,
        {
          id: "theme:long",
          label: "x".repeat(30),
          kind: "theme",
          members_count: 1,
          in_snapshot_count: 1,
          mcap_cr: 100,
          empty: false,
          members: [m("AAA", "Energy", 100)],
        },
      ],
    };
    expect((buildConnectionsSankey(withLongTheme, "NIFTY500", 348).option as any).series[0].right).toBe(234);
  });

  test("intersectionMembers returns the exact shared symbols, mcap-sorted", () => {
    expect(intersectionMembers(GRAPH, ["NIFTY500", "NIFTY50"]).map((member) => member.symbol)).toEqual([
      "CCC",
      "AAA",
    ]);
    expect(intersectionMembers(GRAPH, ["Energy", "NIFTY50"]).map((member) => member.symbol)).toEqual(["AAA"]);
    expect(intersectionMembers(GRAPH, []).map((member) => member.symbol)).toEqual([]);
    expect(intersectionMembers(GRAPH, ["MISSING"]).map((member) => member.symbol)).toEqual([]);
  });

  test("source tree groups payload nodes by kind with member-count hints", () => {
    const withTheme: MarketConnectionsResponse = {
      ...GRAPH,
      nodes: [
        ...GRAPH.nodes,
        {
          id: "theme:green-energy",
          label: "Green Energy",
          kind: "theme",
          members_count: 1,
          in_snapshot_count: 1,
          mcap_cr: 100,
          empty: false,
          members: [m("AAA", "Energy", 100)],
        },
      ],
    };
    const tree = buildConnectionsSourceTree(withTheme);
    expect(tree.map((group) => [group.id, group.label, group.kind])).toEqual([
      ["indices", "Indices", "group"],
      ["sectors", "Sectors", "group"],
      ["themes", "Themes", "group"],
    ]);
    expect(tree[0]?.children?.map((leaf) => leaf.id)).toEqual(["NIFTY50", "NIFTY500"]);
    expect(tree[0]?.children?.map((leaf) => leaf.kind)).toEqual(["index", "index"]);
    expect(tree[1]?.children?.find((leaf) => leaf.id === "Energy")).toMatchObject({
      label: "Energy",
      kind: "sector",
      hint: "3 stocks",
    });
    expect(tree[2]?.children).toEqual([
      { id: "theme:green-energy", label: "Green Energy", kind: "theme", hint: "1 stock" },
    ]);
    expect(buildConnectionsSourceTree(GRAPH).map((group) => group.id)).toEqual([
      "indices",
      "sectors",
    ]);
  });

  test("formatMcapCr groups crore values and never prints NaN", () => {
    expect(formatMcapCr(1257409.91)).toBe("₹12,57,410 Cr");
    expect(formatMcapCr(null)).toBe("—");
    expect(formatMcapCr(Number.NaN)).toBe("—");
  });

  test("sankey falls back to shared-member counts when both cap units are absent", () => {
    const { links, nodes } = buildConnectionsSankey(US_GRAPH, "SP500");
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((link) => link.value > 0)).toBe(true);
    expect(links.every((link) => link.source === "src:SP500")).toBe(true);
    const byTitle = new Map(links.map((link) => [link.drillTitle, link] as const));
    expect(byTitle.get("S&P 500 ∩ Energy")?.value).toBe(2);
    expect(byTitle.get("S&P 500 ∩ Finance")?.value).toBe(2);
    expect(byTitle.get("S&P 500 ∩ NASDAQ 100")?.value).toBe(2);
    expect(byTitle.get("S&P 500 ∩ NASDAQ 100")?.drillSymbols).toEqual(["AAA", "CCC"]);
    expect(nodes.map((node) => node.displayLabel)).toContain("Energy");
    expect(nodes.map((node) => node.displayLabel)).toContain("NASDAQ 100");
  });

  test("matrix falls back to shared_symbols when neither shared cap unit is present", () => {
    const { nodes, matrix, data, option } = buildConnectionsMatrix(US_GRAPH);
    expect(nodes.map((node) => node.id)).toEqual(["SP500", "NASDAQ100", "Energy", "Finance"]);
    expect(nodes[0]?.score).toBe(6);
    const i = nodes.findIndex((node) => node.id === "SP500");
    const j = nodes.findIndex((node) => node.id === "NASDAQ100");
    expect(matrix[i]![j]).toBe(2);
    expect(matrix[j]![i]).toBe(2);
    const series = (option as any).series[0];
    expect(series.type).toBe("heatmap");
    expect(series).not.toHaveProperty("edges");
    const positive = data.filter((cell) => !cell.isDiagonal && cell.sharedValue > 0);
    expect(positive).toHaveLength(10);
    expect(data.find((c) => c.rowId === "SP500" && c.colId === "NASDAQ100")?.value).toEqual([1, 0, 2]);
  });

  test("a null-mcap minority member contributes one count unit without disturbing India flows", () => {
    const mixed: MarketConnectionsResponse = {
      ...GRAPH,
      nodes: GRAPH.nodes.map((node, index) =>
        index === 0
          ? { ...node, members: node.members.map((member) => (member.symbol === "AAA" ? { ...member, mcap_cr: null } : member)) }
          : node,
      ),
    };
    const { links } = buildConnectionsSankey(mixed, "NIFTY500");
    const byTitle = new Map(links.map((link) => [link.drillTitle, link] as const));
    // AAA now weighs 1 instead of 100: Energy intersection = AAA(1) + BBB(300).
    expect(byTitle.get("NIFTY 500 ∩ Energy")?.value).toBe(301);
    expect(byTitle.get("NIFTY 500 ∩ Finance")?.value).toBe(600);
  });

  test("USD caps weight sankey flows and matrix scores in USD B, not counts", () => {
    const { links, nodes, option } = buildConnectionsSankey(USD_GRAPH, "SP500");
    const byTitle = new Map(links.map((link) => [link.drillTitle, link] as const));
    expect(byTitle.get("S&P 500 ∩ Energy")?.value).toBe(40);
    expect(byTitle.get("S&P 500 ∩ Finance")?.value).toBe(60);
    expect(byTitle.get("S&P 500 ∩ NASDAQ 100")?.value).toBe(30);
    expect(byTitle.get("S&P 500 ∩ NASDAQ 100")?.drillSymbols).toEqual(["CCC", "AAA"]);
    // Source drill symbols sort by USD cap desc (DDD40, BBB30, CCC20, AAA10).
    expect(nodes.find((node) => node.displayLabel === "S&P 500")?.drillSymbols).toEqual([
      "DDD",
      "BBB",
      "CCC",
      "AAA",
    ]);
    expect(intersectionMembers(USD_GRAPH, ["SP500", "NASDAQ100"]).map((member) => member.symbol)).toEqual([
      "CCC",
      "AAA",
    ]);
    const labelFormatter = (option as any).series[0].label.formatter as (p: unknown) => string;
    expect(
      labelFormatter({ data: nodes.find((node) => node.displayLabel === "Energy") }),
    ).toBe("Energy\n$40B");

    const matrix = buildConnectionsMatrix(USD_GRAPH);
    expect(matrix.nodes.map((node) => node.id)).toEqual(["SP500", "Finance", "NASDAQ100", "Energy"]);
    expect(matrix.nodes.map((node) => node.score)).toEqual([130, 80, 60, 50]);
    const i = matrix.nodes.findIndex((node) => node.id === "SP500");
    const j = matrix.nodes.findIndex((node) => node.id === "NASDAQ100");
    expect(matrix.matrix[i]![j]).toBe(30);
    expect(matrix.matrix[j]![i]).toBe(30);
    expect(matrix.data.find((c) => c.rowId === "SP500" && c.colId === "NASDAQ100")?.sharedValue).toBe(30);
  });

  test("weight mode picks ₹Cr, then USD B, then count; USD formatting never prints ₹Cr", () => {
    expect(connectionsWeightMode(GRAPH)).toBe("inr");
    expect(isCountWeightedConnections(GRAPH)).toBe(false);
    expect(connectionsWeightMode(USD_GRAPH)).toBe("usd");
    expect(isCountWeightedConnections(USD_GRAPH)).toBe(false);
    expect(connectionsWeightMode(US_GRAPH)).toBe("count");
    expect(isCountWeightedConnections(US_GRAPH)).toBe(true);
    expect(isCountWeightedConnections({ meta: {}, nodes: [], edges: [] })).toBe(false);
    expect(isCountWeightedConnections(null)).toBe(false);

    expect(formatMcapUsdB(40)).toBe("$40B");
    expect(formatMcapUsdB(12.5)).toBe("$12.5B");
    expect(formatMcapUsdB(1000)).toBe("$1T");
    expect(formatMcapUsdB(0.5)).toBe("$500M");
    expect(formatMcapUsdB(null)).toBe("—");
    expect(formatMcapUsdB(Number.NaN)).toBe("—");
    expect(formatMemberMcap({ symbol: "AAA", sector: "Energy", mcap_cr: null, mcap_usd_b: 10 })).toBe("$10B");
    expect(formatMemberMcap({ symbol: "AAA", sector: "Energy", mcap_cr: 100, mcap_usd_b: null })).toBe("₹100 Cr");
    expect(formatMemberMcap({ symbol: "AAA", sector: "Energy", mcap_cr: null })).toBe("—");
    expect(formatSharedValue(400, "inr")).toBe("₹400 Cr");
    expect(formatSharedValue(40, "usd")).toBe("$40B");
    expect(formatSharedValue(2, "count")).toBe("2");
    expect(formatSharePct(300, 350)).toBe("85.7%");
    expect(formatSharePct(600, 600)).toBe("100%");
    expect(formatSharePct(1, 0)).toBe("—");
    expect(connectionNodeTotalWeight(GRAPH.nodes[0]!)).toBe(1000);

    // Sankey tooltip unit follows the payload mode in all three modes.
    const tooltipOf = (graph: MarketConnectionsResponse, sourceId: string) =>
      (buildConnectionsSankey(graph, sourceId).option as any).tooltip.formatter as (p: unknown) => string;
    expect(tooltipOf(GRAPH, "NIFTY500")({ data: { drillTitle: "X", value: 400 } })).toBe(
      "X<br/>shared mcap ₹400 Cr",
    );
    expect(tooltipOf(USD_GRAPH, "SP500")({ data: { drillTitle: "X", value: 40 } })).toBe(
      "X<br/>shared mcap $40B",
    );
    expect(tooltipOf(US_GRAPH, "SP500")({ data: { drillTitle: "X", value: 2 } })).toBe(
      "X<br/>shared members 2",
    );
  });

  test("₹Cr wins over USD B when both caps are present on a member or edge", () => {
    const mixed: MarketConnectionsResponse = {
      ...GRAPH,
      nodes: GRAPH.nodes.map((node, index) =>
        index === 0
          ? {
              ...node,
              members: node.members.map((member) =>
                member.symbol === "AAA" ? { ...member, mcap_cr: null, mcap_usd_b: 100 } : member,
              ),
            }
          : node,
      ),
      edges: GRAPH.edges.map((edge) =>
        edge.source === "NIFTY500" && edge.target === "NIFTY50" ? { ...edge, shared_usd_b: 999 } : edge,
      ),
    };
    const { links } = buildConnectionsSankey(mixed, "NIFTY500");
    const byTitle = new Map(links.map((link) => [link.drillTitle, link] as const));
    // AAA weighs its USD B (100) once ₹Cr is null: Energy = 100 + BBB(300).
    expect(byTitle.get("NIFTY 500 ∩ Energy")?.value).toBe(400);

    const { nodes, matrix } = buildConnectionsMatrix(mixed);
    const i = nodes.findIndex((node) => node.id === "NIFTY500");
    const j = nodes.findIndex((node) => node.id === "NIFTY50");
    // Edge keeps shared_mcap_cr (300) ahead of shared_usd_b (999).
    expect(matrix[i]![j]).toBe(300);
  });
});

describe("connection label escaping (tooltip is innerHTML)", () => {
  const payload = `<img src=x onerror="alert(1)">`;
  const poisoned: MarketConnectionsResponse = {
    ...GRAPH,
    nodes: GRAPH.nodes.map((node) => (node.id === "NIFTY500" ? { ...node, label: payload } : node)),
  };

  test("sankey tooltip escapes node labels", () => {
    const { option, links } = buildConnectionsSankey(poisoned, "NIFTY500");
    const formatter = (option as any).tooltip.formatter as (p: unknown) => string;
    const poisonedLink = links.find((link) => link.drillTitle.includes(payload));
    expect(poisonedLink).toBeDefined();
    const html = formatter({ data: poisonedLink });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  test("matrix tooltip escapes node labels", () => {
    const { option, data } = buildConnectionsMatrix(poisoned);
    const formatter = (option as any).tooltip.formatter as (p: unknown) => string;
    const cell = data.find((datum) => datum.isDiagonal && datum.rowLabel.includes(payload));
    expect(cell).toBeDefined();
    const html = formatter({ data: cell });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});
