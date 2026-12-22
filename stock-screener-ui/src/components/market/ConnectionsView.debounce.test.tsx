// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import type { MarketConnectionsResponse } from "@/api/marketConnections";
import { buildConnectionsSankey, ConnectionsView } from "./ConnectionsView";

const captured = vi.hoisted(() => ({
  option: undefined as any,
  history: [] as any[],
}));

vi.mock("@/components/common/EChart", async () => {
  const { createEffect } = await import("solid-js");
  return {
    EChart: (props: any) => {
      createEffect(() => {
        captured.option = props.option;
        captured.history.push(props.option);
      });
      return <div data-testid={props["data-testid"]} />;
    },
  };
});

vi.mock("@/api/marketConnections", () => ({
  fetchMarketConnections: vi.fn(),
}));

import { fetchMarketConnections } from "@/api/marketConnections";

const member = (symbol: string, sector: string, mcap_cr: number) => ({ symbol, sector, mcap_cr });

const GRAPH: MarketConnectionsResponse = {
  meta: {
    generated_at: "2026-12-11T01:58:56+05:30",
    snapshot_as_of: "2026-12-11T01:43:36+05:30",
  },
  nodes: [
    {
      id: "NIFTY500",
      label: "NIFTY 500",
      kind: "index",
      members_count: 4,
      in_snapshot_count: 4,
      mcap_cr: 1000,
      empty: false,
      members: [
        member("AAA", "Energy", 100),
        member("BBB", "Energy", 300),
        member("CCC", "Finance", 200),
        member("DDD", "Finance", 400),
      ],
    },
    {
      id: "Energy",
      label: "Energy",
      kind: "sector",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: 1399,
      empty: false,
      members: [
        member("AAA", "Energy", 100),
        member("BBB", "Energy", 300),
        member("EEE", "Energy", 999),
      ],
    },
    {
      id: "Finance",
      label: "Finance",
      kind: "sector",
      members_count: 2,
      in_snapshot_count: 2,
      mcap_cr: 600,
      empty: false,
      members: [member("CCC", "Finance", 200), member("DDD", "Finance", 400)],
    },
    {
      id: "NIFTY50",
      label: "NIFTY 50",
      kind: "index",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: 350,
      empty: false,
      members: [
        member("AAA", "Energy", 100),
        member("CCC", "Finance", 200),
        member("XXX", "Finance", 50),
      ],
    },
  ],
  edges: [
    {
      source: "NIFTY500",
      target: "Energy",
      pair: "index-sector",
      shared_symbols: 2,
      shared_mcap_cr: 400,
      top_symbols: ["AAA", "BBB"],
    },
    {
      source: "NIFTY500",
      target: "Finance",
      pair: "index-sector",
      shared_symbols: 2,
      shared_mcap_cr: 600,
      top_symbols: ["CCC", "DDD"],
    },
    {
      source: "NIFTY500",
      target: "NIFTY50",
      pair: "index-index",
      shared_symbols: 2,
      shared_mcap_cr: 300,
      top_symbols: ["AAA", "CCC"],
    },
  ],
};

type ResizeCallback = (entries: Array<{ contentRect: { width: number; height: number } }>) => void;

beforeEach(() => {
  vi.clearAllMocks();
  captured.option = undefined;
  captured.history.length = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ConnectionsView — debounced plot-size geometry", () => {
  function stubResizeObserver(): ResizeCallback[] {
    const callbacks: ResizeCallback[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeCallback) {
          callbacks.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    return callbacks;
  }

  async function renderSankey(): Promise<ResizeCallback> {
    const callbacks = stubResizeObserver();
    vi.mocked(fetchMarketConnections).mockResolvedValue(GRAPH);
    renderWithProviders(() => <ConnectionsView rows={[]} currency="INR" />);
    await waitFor(() => expect(screen.getByTestId("connections-sankey")).toBeInTheDocument());
    await waitFor(() => expect(callbacks.length).toBeGreaterThan(0));
    await waitFor(() => expect(captured.option).toBeDefined());
    return callbacks[0]!;
  }

  const expectedNodeGap = (height: number): number =>
    (
      buildConnectionsSankey(GRAPH, "NIFTY500", {
        minFlowPct: 3,
        plotHeight: height - 32,
      }) as { option: any }
    ).option.series[0].nodeGap;

  test("the first size measurement rebuilds immediately (leading edge, no 150ms wait)", async () => {
    const notify = await renderSankey();
    const initialOption = captured.option;
    const buildsBefore = captured.history.length;

    notify([{ contentRect: { width: 900, height: 700 } }]);

    // Applied synchronously: the chart never paints once with fallback geometry.
    expect(captured.option).not.toBe(initialOption);
    expect(captured.history.length).toBe(buildsBefore + 1);
    expect((captured.option as any).series[0].nodeGap).toBe(expectedNodeGap(700));
  });

  test("a resize burst after the first measurement rebuilds only once, at settle", async () => {
    const notify = await renderSankey();
    notify([{ contentRect: { width: 900, height: 700 } }]);
    await waitFor(() =>
      expect((captured.option as any).series[0].nodeGap).toBe(expectedNodeGap(700)),
    );
    const settledOption = captured.option;
    const buildsBefore = captured.history.length;

    for (const height of [120, 500, 90]) {
      notify([{ contentRect: { width: 900, height } }]);
    }
    // Subsequent ticks are trailing-debounced: nothing rebuilds yet...
    expect(captured.option).toBe(settledOption);

    // ...and the burst settles into exactly one rebuild carrying the final size.
    await waitFor(() => expect(captured.option).not.toBe(settledOption));
    expect(captured.history.length).toBe(buildsBefore + 1);
    expect((captured.option as any).series[0].nodeGap).toBe(expectedNodeGap(90));
  });
});
