import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { ConnectionsView } from "@/components/market/ConnectionsView";
import type {
  ConnectionEdge,
  ConnectionKind,
  ConnectionNode,
  MarketConnectionsResponse,
} from "@/api/marketConnections";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

type ConnectionsScenario = "data" | "empty" | "loading" | "error";
type ConnectionsArgs = { scenario: ConnectionsScenario };

// Graph fixture in the shape ConnectionsView.test.tsx's GRAPH pins (nodes with
// members carrying mcap_cr, edges carrying shared_mcap_cr/top_symbols), but
// over the frozen MARKET_ROWS names so flows are sums of real fixture caps.
const rowBySymbol = new Map(MARKET_ROWS.map((row) => [row.symbol, row]));

const membersOf = (symbols: readonly string[]) =>
  symbols.map((symbol) => {
    const row = rowBySymbol.get(symbol)!;
    return { symbol, sector: row.sector, mcap_cr: row.marketCapCr };
  });

const capSum = (symbols: readonly string[]) =>
  symbols.reduce((sum, symbol) => sum + (rowBySymbol.get(symbol)?.marketCapCr ?? 0), 0);

const node = (
  id: string,
  label: string,
  kind: ConnectionKind,
  symbols: readonly string[],
): ConnectionNode => ({
  id,
  label,
  kind,
  members_count: symbols.length,
  in_snapshot_count: symbols.length,
  mcap_cr: capSum(symbols),
  empty: false,
  members: membersOf(symbols),
});

const edge = (
  source: string,
  target: string,
  pair: string,
  sourceSymbols: readonly string[],
  targetSymbols: readonly string[],
): ConnectionEdge => {
  const shared = sourceSymbols.filter((symbol) => targetSymbols.includes(symbol));
  return {
    source,
    target,
    pair,
    shared_symbols: shared.length,
    shared_mcap_cr: capSum(shared),
    top_symbols: shared,
  };
};

const NIFTY500 = [
  "RELIANCE", "HDFCBANK", "TCS", "ICICIBANK", "INFY",
  "BHARTIARTL", "SBIN", "ITC", "KOTAKBANK", "LT",
] as const;
const NIFTY50 = ["RELIANCE", "HDFCBANK", "ICICIBANK", "BHARTIARTL", "SBIN", "ITC"] as const;
const FINANCE = ["HDFCBANK", "ICICIBANK", "SBIN", "AXISBANK", "KOTAKBANK"] as const;
const ENERGY = ["RELIANCE", "NTPC"] as const;
const PRIVATE_BANKS = ["HDFCBANK", "ICICIBANK", "AXISBANK", "KOTAKBANK"] as const;

const GRAPH: MarketConnectionsResponse = {
  meta: {
    generated_at: "2026-11-20T15:30:00+05:30",
    snapshot_as_of: "2026-11-20T15:30:00+05:30",
  },
  nodes: [
    node("NIFTY500", "NIFTY 500", "index", NIFTY500),
    node("NIFTY50", "NIFTY 50", "index", NIFTY50),
    node("Finance", "Finance", "sector", FINANCE),
    node("Energy", "Energy", "sector", ENERGY),
    node("PrivateBanks", "Private Banks", "theme", PRIVATE_BANKS),
  ],
  edges: [
    edge("NIFTY500", "Finance", "index-sector", NIFTY500, FINANCE),
    edge("NIFTY500", "Energy", "index-sector", NIFTY500, ENERGY),
    edge("NIFTY500", "PrivateBanks", "index-theme", NIFTY500, PRIVATE_BANKS),
    edge("NIFTY500", "NIFTY50", "index-index", NIFTY500, NIFTY50),
    edge("Finance", "PrivateBanks", "sector-theme", FINANCE, PRIVATE_BANKS),
    edge("Finance", "NIFTY50", "sector-index", FINANCE, NIFTY50),
  ],
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * ConnectionsView owns its fetch via fetchMarketConnections/fetchWithAuth (the
 * unit tests mock that api module), so the story intercepts only the
 * connections path at the network boundary and delegates everything else.
 * Refresh replays the same fixture.
 */
function stubConnectionsFetch(scenario: ConnectionsScenario): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/api/market/connections")) return original(input, init);
    if (scenario === "loading") return new Promise<Response>(() => {});
    if (scenario === "error") {
      return Promise.resolve(jsonResponse({ detail: "connections down" }, 503));
    }
    if (scenario === "empty") {
      return Promise.resolve(jsonResponse({ meta: {}, nodes: [], edges: [] }));
    }
    return Promise.resolve(jsonResponse(GRAPH));
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta<ConnectionsArgs> = {
  title: "App/Components/ConnectionsView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Connections' renderer from src/components/market/ConnectionsView.tsx. " +
          "Sankey flows are shared market cap (₹Cr) between the chosen source (default NIFTY 500) " +
          "and each index/sector/theme group with a ≥3% minimum-flow share; a member may appear in " +
          "several flows. The Matrix mode crosses the top-16 overlap nodes. It owns its fetch, so " +
          "this story stubs only /api/market/connections with a frozen graph built from the shared " +
          "MARKET_ROWS caps — no network.",
      },
    },
  },
  args: { scenario: "data" },
  argTypes: {
    scenario: {
      control: "inline-radio",
      options: ["data", "empty", "loading", "error"],
      description: "Frozen connections graph, or the empty / loading / error state.",
    },
  },
};
export default meta;
type Story = StoryObj<ConnectionsArgs>;

const connectionsStory = (args: ConnectionsArgs) => {
  const restore = stubConnectionsFetch(args.scenario);
  return solidStory(() => {
    onCleanup(restore);
    return (
      <DemoStack width={1024}>
        <DemoPanel
          title="Connections · NSE snapshot"
          detail={SNAPSHOT_LABEL}
          meta="stubbed /api/market/connections · flow = shared ₹Cr market cap"
          testId="story-connections-frame"
        >
          <ChartStage height={500}>
            <ConnectionsView rows={MARKET_ROWS} currency="INR" />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    );
  });
};

export const Playground: Story = {
  render: (args) => connectionsStory(args),
};

/** A payload with no nodes/edges is the explicit empty state, never a blank chart. */
export const Empty: Story = {
  render: (args) => connectionsStory({ ...args, scenario: "empty" }),
};

/** The connections request never settles, holding the loading skeleton. */
export const Loading: Story = {
  render: (args) => connectionsStory({ ...args, scenario: "loading" }),
};

export const Error: Story = {
  render: (args) => connectionsStory({ ...args, scenario: "error" }),
};
