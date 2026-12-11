// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import type { MarketConnectionsResponse } from "@/api/marketConnections";
import {
  buildConnectionsChord,
  buildConnectionsSankey,
  ConnectionsView,
  formatMcapCr,
  intersectionMembers,
} from "./ConnectionsView";

const captured = vi.hoisted(() => ({
  option: undefined as any,
  onEvents: undefined as any,
  testId: undefined as string | undefined,
}));

vi.mock("@/components/common/EChart", async () => {
  const { createEffect } = await import("solid-js");
  return {
    EChart: (props: any) => {
      createEffect(() => {
        captured.option = props.option;
        captured.onEvents = props.onEvents;
        captured.testId = props["data-testid"];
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

const m = (symbol: string, sector: string, mcap_cr: number) => ({ symbol, sector, mcap_cr });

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

  test("gates the USA universe without fetching", () => {
    renderView({ currency: "USD" });
    expect(screen.getByTestId("connections-india-only")).toHaveTextContent(
      "Connections available for India universe",
    );
    expect(mockedFetch).not.toHaveBeenCalled();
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
    const select = screen.getByTestId("connections-source").querySelector("select") as HTMLSelectElement;
    expect(select.value).toBe("NIFTY500");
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

  test("chord mode shows the matrix, kind legend and drill on segment and ribbon clicks", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    fireEvent.click(within(screen.getByTestId("connections-mode")).getByText("Chord"));

    await waitFor(() => expect(screen.getByTestId("connections-chord")).toBeInTheDocument());
    expect(sankeySeries().type).toBe("chord");
    expect(sankeySeries().matrix).toHaveLength(4);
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

  test("choosing a sector source routes flows through indices", async () => {
    mockedFetch.mockResolvedValue(GRAPH);
    renderView();

    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    const select = screen.getByTestId("connections-source").querySelector("select") as HTMLSelectElement;
    fireEvent.input(select, { target: { value: "Energy" } });

    await waitFor(() => {
      const labels = sankeySeries().data.map((datum: any) => datum.displayLabel);
      expect(labels).toContain("Other indices");
    });
    const labels = sankeySeries().data.map((datum: any) => datum.displayLabel);
    expect(labels).toContain("Energy");
    expect(labels).toContain("NIFTY 500");
    expect(labels).toContain("NIFTY 50");
    expect(sankeySeries().links.length).toBeGreaterThan(0);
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

  test("intersectionMembers returns the exact shared symbols, mcap-sorted", () => {
    expect(intersectionMembers(GRAPH, ["NIFTY500", "NIFTY50"]).map((member) => member.symbol)).toEqual([
      "CCC",
      "AAA",
    ]);
    expect(intersectionMembers(GRAPH, ["Energy", "NIFTY50"]).map((member) => member.symbol)).toEqual(["AAA"]);
    expect(intersectionMembers(GRAPH, []).map((member) => member.symbol)).toEqual([]);
    expect(intersectionMembers(GRAPH, ["MISSING"]).map((member) => member.symbol)).toEqual([]);
  });

  test("formatMcapCr groups crore values and never prints NaN", () => {
    expect(formatMcapCr(1257409.91)).toBe("₹12,57,410 Cr");
    expect(formatMcapCr(null)).toBe("—");
    expect(formatMcapCr(Number.NaN)).toBe("—");
  });
});
