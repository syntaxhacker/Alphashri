// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import type { MarketConnectionsResponse } from "@/api/marketConnections";
import {
  buildConnectionsChord,
  buildConnectionsSankey,
  buildConnectionsSourceTree,
  chordSelectionFromParams,
  ConnectionsView,
  formatMcapCr,
  intersectionMembers,
  sankeyNodeGap,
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

// US payload shape: every member mcap_cr is null and edge shared_mcap_cr is 0/null
// (backend carries marketCapUsdB, deliberately not converted to ₹Cr).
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderView(props: { currency?: "INR" | "USD"; onSymbolClick?: (symbol: string) => void } = {}) {
  return renderWithProviders(() => (
    <ConnectionsView rows={[]} currency={props.currency} onSymbolClick={props.onSymbolClick} />
  ));
}

const sankeySeries = () => captured.option?.series?.[0];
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

  test("fetches and renders the USA universe with universe=us (no theme nodes)", async () => {
    mockedFetch.mockResolvedValue(US_GRAPH);
    renderView({ currency: "USD" });

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.objectContaining({ minShared: 1, universe: "us" }),
    );
    expect(screen.getByTestId("connections-toolbar")).toBeInTheDocument();
    // Null-mcap US payload must still produce count-weighted flows, not a blank canvas.
    expect(sankeySeries().links.length).toBeGreaterThan(0);
    expect(sankeySeries().links.every((link: any) => link.value > 0)).toBe(true);
    const note = screen.getByTestId("connections-sankey-note");
    expect(note).toHaveTextContent("Flow = shared members (count)");
    expect(note).not.toHaveTextContent("shared market cap (₹Cr)");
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
    expect(sankeySeries().links).toHaveLength(6);
    expect(sankeySeries().links.length).toBeGreaterThan(0);
    const labels = sankeySeries().data.map((datum: any) => datum.displayLabel);
    expect(labels).toContain("NIFTY 500");
    expect(labels).toContain("Energy");
    expect(labels).toContain("Finance");
    expect(labels).toContain("NIFTY 50");
    expect(screen.getByTestId("connections-sankey-wrap")).toBeInTheDocument();
    expect(captured.style).toMatchObject({ height: "100%", flex: "1 1 0%", "min-height": "380px" });
    expect(screen.getByTestId("connections-source-chip-NIFTY500")).toHaveTextContent("NIFTY 500");
    expect(screen.getByTestId("connections-sankey-note")).toHaveTextContent(
      "Flow = shared market cap (₹Cr)",
    );
    expect(screen.queryByTestId("connections-source-search")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connections-source").querySelector("select")).toBeNull();
  });

  test("sankey link click drills to the exact triple intersection and rows open the chart", async () => {
    const onSymbolClick = vi.fn();
    mockedFetch.mockResolvedValue(GRAPH);
    renderView({ onSymbolClick });

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    const link = sankeySeries().links.find(
      (entry: any) => entry.drillTitle === "NIFTY 500 ∩ Energy ∩ NIFTY 50",
    );
    expect(link).toBeDefined();
    expect(link.value).toBe(100);

    captured.onEvents.click({ data: link, dataType: "edge" });
    await waitFor(() => expect(screen.getByTestId("connections-drill")).toBeInTheDocument());
    expect(screen.getByTestId("connections-drill-title")).toHaveTextContent("NIFTY 500 ∩ Energy ∩ NIFTY 50");
    expect(drillRows()).toEqual(["AAA"]);
    expect(screen.getByTestId("connections-drill")).toHaveTextContent("₹100 Cr");

    fireEvent.click(screen.getByTestId("connections-drill-row"));
    expect(onSymbolClick).toHaveBeenCalledWith("AAA");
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

  test("chord mode shows the edges, kind legend and drill on segment and ribbon clicks", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    fireEvent.click(within(screen.getByTestId("connections-mode")).getByText("Chord"));

    await waitFor(() => expect(screen.getByTestId("connections-chord")).toBeInTheDocument());
    expect(sankeySeries().type).toBe("chord");
    // ECharts 6 chord has no matrix support: B sends graph edges instead
    // (upper triangle of the builder matrix, ranked node order). The
    // builder still returns `matrix` for existing callers (asserted below).
    expect(sankeySeries()).not.toHaveProperty("matrix");
    const edges = sankeySeries().edges;
    expect(edges.length).toBeGreaterThan(0);
    expect(edges).toContainEqual({ source: "NIFTY500", target: "NIFTY50", value: 300 });
    // Data items carry unique node ids (the graph keys ECharts links edges by).
    const dataIds = sankeySeries().data.map((datum: any) => datum.id);
    expect(dataIds).toEqual(["NIFTY500", "Finance", "NIFTY50", "Energy"]);
    expect(new Set(dataIds).size).toBe(dataIds.length);
    // Tooltip edge branch labels the intersection by node labels.
    const formatter = (captured.option as any).tooltip.formatter as (p: unknown) => string;
    expect(formatter({ data: { source: "NIFTY500", target: "NIFTY50" } })).toBe(
      "NIFTY 500 ∩ NIFTY 50",
    );
    expect(captured.style).toMatchObject({ height: "100%", flex: "1 1 0%", "min-height": "440px" });
    expect(screen.getByTestId("connections-kind-legend")).toHaveTextContent("Index (2)");
    expect(screen.getByTestId("connections-kind-legend")).toHaveTextContent("Sector (2)");
    expect(screen.getByTestId("connections-chord-top")).toBeInTheDocument();

    captured.onEvents.click({ data: { nodeId: "NIFTY500" } });
    await waitFor(() => expect(drillRows()).toEqual(["DDD", "BBB", "CCC", "AAA"]));
    expect(screen.getByTestId("connections-drill-title")).toHaveTextContent("NIFTY 500");

    const chordNodes = sankeySeries().data;
    const srcIndex = chordNodes.findIndex((datum: any) => datum.nodeId === "NIFTY500");
    const nifty50Index = chordNodes.findIndex((datum: any) => datum.nodeId === "NIFTY50");
    captured.onEvents.click({ data: { source: srcIndex, target: nifty50Index } });
    await waitFor(() => expect(screen.getByTestId("connections-drill-title")).toHaveTextContent("NIFTY 500 ∩ NIFTY 50"));
    expect(drillRows()).toEqual(["CCC", "AAA"]);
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

  test("choosing a sector source routes flows through indices", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("connections-source-trigger"));
    fireEvent.click(screen.getByTestId("connections-source-leaf-Energy"));

    await waitFor(() => {
      const labels = sankeySeries().data.map((datum: any) => datum.displayLabel);
      expect(labels).toContain("Other indices");
    });
    const labels = sankeySeries().data.map((datum: any) => datum.displayLabel);
    expect(labels).toContain("Energy");
    expect(labels).toContain("NIFTY 500");
    expect(labels).toContain("NIFTY 50");
    expect(sankeySeries().links.length).toBeGreaterThan(0);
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
  test("sankey flows are triple intersections by shared mcap", () => {
    const { links, nodes } = buildConnectionsSankey(GRAPH, "NIFTY500");
    const byTitle = new Map(links.map((link) => [link.drillTitle, link] as const));
    expect(byTitle.get("NIFTY 500 ∩ Energy")?.value).toBe(400);
    expect(byTitle.get("NIFTY 500 ∩ Finance")?.value).toBe(600);
    expect(byTitle.get("NIFTY 500 ∩ Energy ∩ NIFTY 50")?.value).toBe(100);
    expect(byTitle.get("NIFTY 500 ∩ Energy ∩ NIFTY 50")?.drillSymbols).toEqual(["AAA"]);
    expect(byTitle.get("NIFTY 500 ∩ Finance ∩ NIFTY 50")?.drillSymbols).toEqual(["CCC"]);
    expect(nodes.find((node) => node.displayLabel === "Other groups")?.drillSymbols).toEqual(
      expect.arrayContaining(["BBB", "DDD"]),
    );
  });

  test("chord ranks by summed shared mcap and mirrors the matrix", () => {
    const { nodes, matrix } = buildConnectionsChord(GRAPH, 20);
    expect(nodes.map((node) => node.id)).toEqual(["NIFTY500", "Finance", "NIFTY50", "Energy"]);
    expect(nodes[0]?.score).toBe(1300);
    const i = nodes.findIndex((node) => node.id === "NIFTY500");
    const j = nodes.findIndex((node) => node.id === "NIFTY50");
    expect(matrix[i]![j]).toBe(300);
    expect(matrix[j]![i]).toBe(300);
    expect(buildConnectionsChord(GRAPH, "all").nodes).toHaveLength(4);
  });

  test("chord Top-N scopes matrix and edges to included nodes", () => {
    const { nodes, matrix, option } = buildConnectionsChord(GRAPH, 2);
    expect(nodes.map((node) => node.id)).toEqual(["NIFTY500", "Finance"]);
    expect(matrix).toEqual([
      [0, 600],
      [600, 0],
    ]);
    expect((option as any).series[0].edges).toEqual([{ source: "NIFTY500", target: "Finance", value: 600 }]);
  });

  test("chordSelectionFromParams resolves edge and node params", () => {
    const { nodes } = buildConnectionsChord(GRAPH, 20);
    expect(
      chordSelectionFromParams(
        { dataType: "edge", data: { source: "Energy", target: "NIFTY50", value: 100 } },
        nodes,
        GRAPH,
      ),
    ).toEqual({ title: "Energy ∩ NIFTY 50", symbols: ["AAA"] });
    expect(
      chordSelectionFromParams({ dataType: "node", name: "Finance", data: { name: "Finance" } }, nodes, GRAPH),
    ).toEqual({ title: "Finance", symbols: ["DDD", "CCC"] });
    expect(chordSelectionFromParams({ dataType: "node", name: "MISSING" }, nodes, GRAPH)).toBeNull();
    expect(chordSelectionFromParams(null, nodes, GRAPH)).toBeNull();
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

  test("sankey falls back to shared-member counts when all US mcap values are null", () => {
    const { links, nodes } = buildConnectionsSankey(US_GRAPH, "SP500");
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((link) => link.value > 0)).toBe(true);
    const byTitle = new Map(links.map((link) => [link.drillTitle, link] as const));
    expect(byTitle.get("S&P 500 ∩ Energy")?.value).toBe(2);
    expect(byTitle.get("S&P 500 ∩ Finance")?.value).toBe(2);
    expect(byTitle.get("S&P 500 ∩ Energy ∩ NASDAQ 100")?.value).toBe(1);
    expect(byTitle.get("S&P 500 ∩ Energy ∩ NASDAQ 100")?.drillSymbols).toEqual(["AAA"]);
    expect(nodes.map((node) => node.displayLabel)).toContain("Energy");
    expect(nodes.map((node) => node.displayLabel)).toContain("NASDAQ 100");
  });

  test("chord falls back to shared_symbols when shared_mcap_cr is 0/null", () => {
    const { nodes, matrix, option } = buildConnectionsChord(US_GRAPH, 20);
    expect(nodes.map((node) => node.id)).toEqual(["SP500", "NASDAQ100", "Energy", "Finance"]);
    expect(nodes[0]?.score).toBe(6);
    const i = nodes.findIndex((node) => node.id === "SP500");
    const j = nodes.findIndex((node) => node.id === "NASDAQ100");
    expect(matrix[i]![j]).toBe(2);
    expect(matrix[j]![i]).toBe(2);
    const edges = (option as any).series[0].edges;
    expect(edges).toHaveLength(5);
    expect(edges).toContainEqual({ source: "SP500", target: "NASDAQ100", value: 2 });
    expect(edges.every((edge: any) => edge.value > 0)).toBe(true);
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
});
