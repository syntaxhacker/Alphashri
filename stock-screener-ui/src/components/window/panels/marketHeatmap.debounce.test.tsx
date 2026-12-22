// @vitest-environment happy-dom
/**
 * The filtered market slice refetches on the hub snapshot version. The hub
 * bumps that version on every stream frame, so a frame burst must settle into
 * one request instead of aborting/restarting the slice per frame.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createMemo, type Accessor } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { DockPanelContext } from "../../dock/types";
import type { MarketRow } from "../../../types/marketScreener";
import { FILTERED_SLICE_DEBOUNCE_MS, MARKET_HEATMAP_PANEL } from "./marketHeatmap";

vi.setConfig({ testTimeout: 15000 });

const ctl = vi.hoisted(() => ({
  setRows: null as unknown as (rows: MarketRow[]) => void,
  setVersion: null as unknown as (value: string | null) => void,
  fetches: [] as Array<Record<string, unknown> | undefined>,
}));

vi.mock("@/api/marketScreener", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/marketScreener")>();
  return {
    ...actual,
    fetchMarketSnapshot: vi.fn(async (params: Record<string, unknown>) => {
      ctl.fetches.push(params);
      return {
        asOf: "2026-11-17T10:00:00Z",
        universe: params.universe,
        total: 0,
        updateMode: "test",
        rows: [],
        aggregates: null,
      };
    }),
  };
});

vi.mock("./marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const [rows, setRows] = createSignal<MarketRow[]>([]);
  const [version, setVersion] = createSignal<string | null>(null);
  ctl.setRows = setRows;
  ctl.setVersion = setVersion;
  const hook = {
    snapshot: () => null,
    rows,
    total: () => rows().length,
    updateMode: () => null,
    asOf: () => null,
    isLoading: () => false,
    error: () => null,
    refresh: () => {},
    lastUpdated: () => null,
    stale: () => false,
    ageSec: () => null,
    warming: () => false,
    snapshotVersion: version,
    applyExternalFrame: () => false,
  };
  return {
    acquireMarketSnapshot: vi.fn(() => ({
      hook,
      refs: 1,
      dispose: vi.fn(),
      streamHealthy: () => false,
      streamVersion: () => null,
    })),
    releaseMarketSnapshot: vi.fn(),
    marketSnapshotStreamState: () => ({ healthy: () => false, version: () => null }),
  };
});

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => ({
      setOption: () => {},
      on: () => {},
      resize: () => {},
      dispose: () => {},
    }),
  }),
}));

vi.mock("../../common/symbolDockContext", () => ({
  useSymbolDock: () => ({
    open: () => {},
    preview: () => {},
    endPreview: () => {},
    close: () => {},
    pinned: false,
    setOutlet: () => {},
  }),
}));

const row = (symbol: string): MarketRow =>
  ({
    symbol,
    name: symbol,
    sector: "Energy",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1,
    marketCapCr: 100_000,
    capTier: "large",
    rsi: 55,
    adx: 20,
    fno: false,
    etf: false,
  }) as unknown as MarketRow;

const CTX: Accessor<DockPanelContext> = () => ({ market: "india" });

function MountPanel() {
  const data = createMemo(() => MARKET_HEATMAP_PANEL.data?.(CTX));
  return <>{MARKET_HEATMAP_PANEL.mount(CTX, { data, commands: MARKET_HEATMAP_PANEL.commands ?? {} })}</>;
}

const renderPanel = () =>
  render(() => (
    <UIProvider>
      <MountPanel />
    </UIProvider>
  ));

beforeEach(() => {
  ctl.setRows([]);
  ctl.setVersion(null);
  ctl.fetches.length = 0;
});

afterEach(cleanup);

describe("market.heatmap filtered slice debounce", () => {
  it("a burst of stream version bumps costs one filtered slice request", async () => {
    ctl.setRows([row("RELIANCE")]);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-heatmap-panel")).toBeInTheDocument());

    // Activate filters so the slice fetch is live.
    fireEvent.click(screen.getByTestId("heatmap-filters-button"));
    fireEvent.click(screen.getByTestId("heatmap-filter-cap-large"));
    await waitFor(() => expect(ctl.fetches.length).toBe(1));

    // Three hub frames in one burst (the SSE stream bumps the version per frame).
    ctl.setVersion("2026-11-17T10:00:05Z");
    ctl.setVersion("2026-11-17T10:00:10Z");
    ctl.setVersion("2026-11-17T10:00:15Z");

    // Nothing fires mid-window: each bump restarts the settle timer.
    await new Promise((resolve) => setTimeout(resolve, FILTERED_SLICE_DEBOUNCE_MS / 2));
    expect(ctl.fetches.length).toBe(1);

    // Exactly one request for the whole burst, after it settles.
    await waitFor(() => expect(ctl.fetches.length).toBe(2));
  });

  it("a filter change still fetches immediately, without waiting for the settle", async () => {
    ctl.setRows([row("RELIANCE")]);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-heatmap-panel")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("heatmap-filters-button"));
    fireEvent.click(screen.getByTestId("heatmap-filter-cap-large"));
    // No version ever changed: the params path is not behind the debounce.
    await waitFor(() => expect(ctl.fetches.length).toBe(1));
  });
});
