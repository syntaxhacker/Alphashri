// @vitest-environment happy-dom
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { MemoryRouter, Route, createMemoryHistory, _mergeSearchString } from "@solidjs/router";
import { createMemo, createRoot } from "solid-js";
import type { PatternHitDTO } from "@/types/chartPatterns";

const pagePropsCapture = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
const harness = vi.hoisted(() => ({
  history: null as { get: () => string } | null,
  listeners: [] as Array<{ fields: readonly string[] | null; cb: () => void }>,
}));
const navCalls = vi.hoisted(() => [] as Array<{ to: string; options: Record<string, unknown> }>);

vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@solidjs/router")>();
  return {
    ...actual,
    useNavigate: () => (to: string, options: Record<string, unknown>) => {
      navCalls.push({ to, options });
    },
  };
});

vi.mock("@/state/chartPatterns", () => ({
  subscribe: vi.fn((cb: () => void) => {
    const entry = { fields: null as readonly string[] | null, cb };
    harness.listeners.push(entry);
    return () => {
      const index = harness.listeners.indexOf(entry);
      if (index >= 0) harness.listeners.splice(index, 1);
    };
  }),
  subscribeToFields: vi.fn((fields: readonly string[], cb: () => void) => {
    const entry = { fields, cb };
    harness.listeners.push(entry);
    return () => {
      const index = harness.listeners.indexOf(entry);
      if (index >= 0) harness.listeners.splice(index, 1);
    };
  }),
  getChartPatternsState: vi.fn(),
  loadCatalog: vi.fn(),
  triggerReplayScan: vi.fn(),
  selectTimeframe: vi.fn(),
  selectTimeframes: vi.fn(),
  selectUniverse: vi.fn(),
  selectSymbols: vi.fn(),
  setFilter: vi.fn(),
  setLookbackBars: vi.fn(),
  resetFilters: vi.fn(),
  applyFilters: vi.fn(),
  batchSelectionLoads: vi.fn((fn: () => void) => fn()),
  triggerScan: vi.fn(),
  refresh: vi.fn(),
  forceRefresh: vi.fn(),
  DEFAULT_TIMEFRAME: "1D",
  CUSTOM_UNIVERSE: "custom",
  isKnownPatternUniverse: vi.fn((universe: string | null | undefined, universes: readonly { id: string }[]) => {
    if (!universe) return false;
    if (universes.length === 0) return true;
    return universes.some((u) => u.id === universe) || universe === "custom" || universe === "live";
  }),
  DEFAULT_PATTERN_FILTERS: {
    family: [],
    pattern_id: [],
    direction: [],
    status: [],
    quality: null,
    formed_within_bars: null,
    volume_confirmed: null,
    min_rr: null,
    symbol: null,
    symbols: [],
    q: "",
    min_base_days: null,
    max_range_pct: null,
    sort: "confidence",
    history: 1,
  },
}));

vi.mock("./PatternsPage", () => ({
  PatternsPage: (props: Record<string, unknown>) => {
    pagePropsCapture.current = props;
    return (
      <div>
        <div data-testid="patterns-page-stub" />
        <div data-testid="view-probe">{String(props.view)}</div>
        <div data-testid="tab-probe">{String(props.tab)}</div>
        <div data-testid="igroup-probe">{String(props.indexGroup)}</div>
      </div>
    );
  },
}));

import {
  applyFilters,
  getChartPatternsState,
  loadCatalog,
  selectTimeframe,
  selectTimeframes,
  selectUniverse,
} from "@/state/chartPatterns";
import { PatternsContainer } from "./PatternsContainer";
import { parsePatternParams } from "@/hooks/usePatternUrlSync";

const mockGetState = vi.mocked(getChartPatternsState);
const mockLoadCatalog = vi.mocked(loadCatalog);
const mockSelectTimeframes = vi.mocked(selectTimeframes);

function makeHit(): PatternHitDTO {
  return {
    id: 1,
    symbol: "IRCON",
    name: "IRCON International Ltd.",
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 78.4,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 129.8,
    end_price: 112.6,
    breakout_level: 112.6,
    target: 129.6,
    stop: 102.5,
    rr: 1.7,
    bars_ago: 1,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
  };
}

const SUMMARY = {
  scanned: 500,
  patterns: 12,
  in_view: 8,
  confirmed: 5,
  bullish: 7,
  bearish: 3,
  data_through: "2026-09-30",
};

function makeState(overrides: Record<string, unknown> = {}) {
  return {
    timeframes: [{ id: "1D", label: "1D", minutes: 1440, native: "days/1", source_tf: null, max_lookback_days: 730, min_bars: 60 }],
    universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }],
    patterns: [
      { pattern_id: "falling_wedge", name: "Falling Wedge", family: "reversal", direction: "bullish", description: "…" },
    ],
    timeframe: "1D",
    selectedTimeframes: ["1D"],
    lookbackBars: null,
    universe: "nifty500",
    filters: {
      family: [],
      pattern_id: [],
      direction: [],
      status: [],
      quality: null,
      formed_within_bars: null,
      volume_confirmed: null,
      min_rr: null,
      symbol: null,
      symbols: [],
      q: "",
      min_base_days: null,
      max_range_pct: null,
      sort: "confidence",
    },
    job: null,
    scanning: false,
    queuePosition: null,
    summary: SUMMARY,
    results: [makeHit()],
    total: 1,
    streaming: false,
    loading: false,
    error: null,
    lastScanAsOf: null,
    lastScanFrom: null,
    ...overrides,
  };
}

function renderContainer(initialEntry = "/patterns") {
  const history = createMemoryHistory();
  harness.history = history;
  history.set({ value: initialEntry, replace: true });
  return render(() => (
    <MemoryRouter history={history}>
      <Route path="/patterns" component={PatternsContainer} />
    </MemoryRouter>
  ));
}

function paramsOf(to: string): URLSearchParams {
  return new URLSearchParams(to.split("?")[1] ?? "");
}

/**
 * Deliver one store notify to the listeners registered for `fields` (or to
 * every listener when omitted, which is the old global-notify behaviour).
 */
function notify(fields?: readonly string[]) {
  for (const listener of harness.listeners) {
    if (!fields || listener.fields === null || listener.fields.some((f) => fields.includes(f))) {
      listener.cb();
    }
  }
}

describe("PatternsContainer", () => {
  test("setSearchParams' null-bearing write removes hist without double-encoding", () => {
    const next: Record<string, string | null> = {
      hist: null, avgvol: "150", universe: "nifty500", view: "grid",
    };
    const merged = _mergeSearchString("?hist=3", next);
    expect(merged).toBe("?avgvol=150&universe=nifty500&view=grid");
    expect(merged).not.toContain("??");
    expect(merged).not.toContain("%3F");
  });

  test("writes state changes with one non-resolving navigate and no reactive readback", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    mockGetState.mockReturnValue(makeState({
      filters: { ...state.filters, history: 1, symbols: ["IRCON", "TCS"] },
    }));
    notify();

    await waitFor(() => expect(navCalls.length).toBeGreaterThan(0));
    const write = navCalls.at(-1)!;
    expect(write.to).toBe("/patterns?universe=nifty500&symbol=IRCON&symbol=TCS");
    expect(write.to).not.toContain("hist=");
    expect(write.to).not.toContain("??");
    expect(write.to).not.toContain("%3F");
    expect(write.options).toEqual({ replace: true, scroll: false, resolve: false });
    expect(vi.mocked(applyFilters)).not.toHaveBeenCalled();
  });

  test("writes the setup-state filter as a comma list", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    mockGetState.mockReturnValue(makeState({
      filters: { ...state.filters, display_statuses: ["armed", "breakout"] },
    }));
    notify();

    await waitFor(() => expect(navCalls.length).toBeGreaterThan(0));
    const write = navCalls.at(-1)!;
    expect(write.to).toContain("setup=armed%2Cbreakout");
  });

  test("writes the sequence params and clears them when the toggle turns off", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    mockGetState.mockReturnValue(makeState({
      filters: {
        ...state.filters,
        sequence: true,
        sequence_gap_days: 5,
        sequence_max_bars: 3,
        sequence_step_status: ["confirmed"],
      },
    }));
    notify();

    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("seq=1"));
    const on = navCalls.at(-1)!;
    expect(on.to).toContain("seqgap=5");
    expect(on.to).toContain("seqbars=3");
    expect(on.to).toContain("seqstatus=confirmed");

    mockGetState.mockReturnValue(makeState());
    notify();

    await waitFor(() => expect(navCalls.at(-1)?.to).not.toContain("seq=1"));
    const off = navCalls.at(-1)!;
    expect(off.to).not.toContain("seqgap=");
    expect(off.to).not.toContain("seqbars=");
    expect(off.to).not.toContain("seqstatus=");
  });

  test("canonicalizes plural CSV aliases into singular params without stale keys", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer(
      "/patterns?families=reversal,continuation&directions=bullish,bearish&avgvol=150",
    );
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());
    expect(vi.mocked(applyFilters)).toHaveBeenCalledWith(
      expect.objectContaining({
        family: ["reversal", "continuation"],
        direction: ["bullish", "bearish"],
        min_avg_volume_10d: 150,
      }),
    );

    mockGetState.mockReturnValue(
      makeState({
        filters: {
          ...state.filters,
          family: ["reversal", "continuation"],
          direction: ["bullish", "bearish"],
          min_avg_volume_10d: 150,
        },
      }),
    );
    notify();
    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("family=reversal"));
    const write = navCalls.at(-1)!.to;
    const params = paramsOf(write);
    expect(params.getAll("family")).toEqual(["reversal", "continuation"]);
    expect(params.getAll("direction")).toEqual(["bullish", "bearish"]);
    expect(params.get("avgvol")).toBe("150");
    expect(params.has("families")).toBe(false);
    expect(params.has("directions")).toBe(false);
    expect(write).not.toContain("%2C");
  });

  test("does not adopt an unknown universe from the URL; canonicalizes to the default", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer("/patterns?universe=banana");
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());
    expect(vi.mocked(selectUniverse)).not.toHaveBeenCalledWith("banana");

    mockGetState.mockReturnValue(
      makeState({ filters: { ...state.filters, symbols: ["IRCON"] } }),
    );
    notify();
    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("universe=nifty500"));
    expect(navCalls.at(-1)!.to).not.toContain("banana");
  });

  test("popstate adopts back/forward URL state", async () => {
    mockGetState.mockReturnValue(makeState());
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    window.history.replaceState({}, "", "/patterns?tab=watch&view=grid");
    window.dispatchEvent(new Event("popstate"));

    await waitFor(() => expect(screen.getByTestId("view-probe")).toHaveTextContent("grid"));
    expect(screen.getByTestId("tab-probe")).toHaveTextContent("watch");
  });

  test("tf=all hydrates the matrix all-timeframes flag and writes it back to the URL", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer("/patterns?tf=all");
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    await waitFor(() => expect(pagePropsCapture.current?.matrixAllTimeframes).toBe(true));
    // The concrete store selection is untouched by the matrix-only sentinel.
    expect(mockSelectTimeframes).not.toHaveBeenCalledWith(["all"]);
    // A later store change serializes the hydrated flag back onto the URL.
    mockGetState.mockReturnValue(
      makeState({ filters: { ...state.filters, symbols: ["IRCON"] } }),
    );
    notify();
    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("tf=all"));
  });

  test("selecting All from List keeps the List view and serializes tf=all with view=list", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer("/patterns?view=list");
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("view-probe")).toHaveTextContent("list"));

    // The toolbar's All handler: flip only the All flag, never the view.
    const props = pagePropsCapture.current as unknown as {
      setMatrixAllTimeframes: (value: boolean) => void;
    };
    props.setMatrixAllTimeframes(true);

    expect(screen.getByTestId("view-probe")).toHaveTextContent("list");
    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("tf=all"));
    expect(navCalls.at(-1)?.to).toContain("view=list");
    // The concrete store selection still carries no "all" sentinel.
    expect(mockSelectTimeframes).not.toHaveBeenCalledWith(["all"]);
  });

  test("deep link with a catalog-absent timeframe does not wedge URL writes or popstate", async () => {
    // 3m is a valid ladder id but absent from this catalog (server-disabled /
    // matrix-only): the store drops it and keeps its fallback primary.
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer("/patterns?tf=3m");
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    // URL writes must proceed (hydration gate treats the absent TF as satisfied).
    mockGetState.mockReturnValue(
      makeState({ filters: { ...state.filters, symbols: ["IRCON"] } }),
    );
    notify();
    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("symbol=IRCON"));

    // And popstate adopts again instead of being dead behind the wedge.
    window.history.replaceState({}, "", "/patterns?view=grid");
    window.dispatchEvent(new Event("popstate"));
    await waitFor(() => expect(screen.getByTestId("view-probe")).toHaveTextContent("grid"));
  });

  test("Matrix-All serializes the concrete primary as tf=all,<primary> and reload restores it", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer("/patterns?tf=all,5m&view=list");
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    // Reload half: sentinel sets the flag, concrete part adopts as primary.
    await waitFor(() => expect(pagePropsCapture.current?.matrixAllTimeframes).toBe(true));
    expect(mockSelectTimeframes).toHaveBeenCalledWith(["5m"]);
    await waitFor(() => expect(screen.getByTestId("view-probe")).toHaveTextContent("list"));

    // Write-back half: with 5m as the stored primary, All keeps it in the URL.
    mockGetState.mockReturnValue(
      makeState({
        selectedTimeframes: ["5m"],
        timeframe: "5m",
        filters: { ...state.filters, symbols: ["IRCON"] },
      }),
    );
    notify();
    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("tf=all%2C5m"));
    expect(navCalls.at(-1)?.to).toContain("view=list");
  });

  test("popstate to a param-less URL resets view, tab, index group and timeframe to defaults", async () => {
    mockGetState.mockReturnValue(makeState());
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    window.history.replaceState({}, "", "/patterns?view=list&tab=watch&igroup=big&tf=5m");
    window.dispatchEvent(new Event("popstate"));
    await waitFor(() => expect(screen.getByTestId("view-probe")).toHaveTextContent("list"));
    expect(screen.getByTestId("tab-probe")).toHaveTextContent("watch");
    expect(screen.getByTestId("igroup-probe")).toHaveTextContent("big");

    vi.mocked(selectTimeframe).mockClear();
    window.history.replaceState({}, "", "/patterns");
    window.dispatchEvent(new Event("popstate"));

    await waitFor(() => expect(screen.getByTestId("view-probe")).toHaveTextContent("matrix"));
    expect(screen.getByTestId("tab-probe")).toHaveTextContent("scan");
    expect(screen.getByTestId("igroup-probe")).toHaveTextContent("all");
    expect(selectTimeframe).toHaveBeenCalledWith("1D");
  });

  test("view changes write with replace (no history entries for in-page navigation)", async () => {
    mockGetState.mockReturnValue(makeState());
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    const props = pagePropsCapture.current as unknown as {
      setView: (view: "matrix" | "list" | "grid") => void;
    };
    props.setView("list");

    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("view=list"));
    expect(navCalls.at(-1)?.options).toEqual({ replace: true, scroll: false, resolve: false });
    expect(navCalls.every((c) => c.options.replace === true)).toBe(true);
  });

  test("writes table sort and dock selection with replace, omitting defaults", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    const props = pagePropsCapture.current as unknown as {
      setListSorting: (next: Array<{ id: string; desc: boolean }>) => void;
      setDockSelection: (
        next: { symbol: string; timeframe: string | null; asOf: string | null; fromDate: string | null } | null,
      ) => void;
    };

    props.setListSorting([{ id: "bars_ago", desc: false }]);
    await waitFor(() => expect(navCalls.length).toBeGreaterThan(0));
    let write = navCalls.at(-1)!;
    expect(paramsOf(write.to).get("tsort")).toBe("bars_ago:asc");
    expect(write.options).toEqual({ replace: true, scroll: false, resolve: false });

    // The rail seed (confidence desc) is the default: no tsort param.
    props.setListSorting([{ id: "confidence", desc: true }]);
    await waitFor(() => expect(paramsOf(navCalls.at(-1)!.to).get("tsort")).toBeNull());

    props.setDockSelection({
      symbol: "IRCON",
      timeframe: "15m",
      asOf: "2026-09-30T14:30",
      fromDate: "2026-06-01",
    });
    await waitFor(() => expect(paramsOf(navCalls.at(-1)!.to).get("chart")).toBe("IRCON"));
    write = navCalls.at(-1)!;
    let p = paramsOf(write.to);
    expect(p.get("ctf")).toBe("15m");
    expect(p.get("asof")).toBe("2026-09-30T14:30");
    expect(p.get("cfrom")).toBe("2026-06-01");
    expect(write.options).toEqual({ replace: true, scroll: false, resolve: false });

    // A chart on the page primary timeframe omits ctf; live replay omits frame dates.
    props.setDockSelection({ symbol: "IRCON", timeframe: "1D", asOf: null, fromDate: null });
    await waitFor(() => expect(paramsOf(navCalls.at(-1)!.to).get("ctf")).toBeNull());
    p = paramsOf(navCalls.at(-1)!.to);
    expect(p.get("chart")).toBe("IRCON");
    expect(p.get("asof")).toBeNull();
    expect(p.get("cfrom")).toBeNull();

    // Closing the dock clears every frame key.
    props.setDockSelection(null);
    await waitFor(() => expect(paramsOf(navCalls.at(-1)!.to).get("chart")).toBeNull());
    p = paramsOf(navCalls.at(-1)!.to);
    expect(p.get("ctf")).toBeNull();
    expect(p.get("asof")).toBeNull();
    expect(p.get("cfrom")).toBeNull();
    expect(navCalls.every((call) => call.options.replace === true)).toBe(true);
  });

  test("adopts tsort and dock from a deep link, writes them back, and round-trips through the parser", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer(
      "/patterns?view=list&tsort=bars_ago%3Aasc" +
        "&chart=ircon&ctf=15M&asof=2026-09-30T14%3A30&cfrom=2026-06-01",
    );
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());
    const props = pagePropsCapture.current as unknown as {
      listSorting: Array<{ id: string; desc: boolean }>;
      dockSelection: {
        symbol: string;
        timeframe: string | null;
        asOf: string | null;
        fromDate: string | null;
      } | null;
    };
    await waitFor(() => expect(props.dockSelection).not.toBeNull());
    expect(props.listSorting).toEqual([{ id: "bars_ago", desc: false }]);
    expect(props.dockSelection).toEqual({
      symbol: "IRCON",
      timeframe: "15m",
      asOf: "2026-09-30T14:30",
      fromDate: "2026-06-01",
    });

    // The next write re-emits the adopted state in canonical compact form.
    mockGetState.mockReturnValue(
      makeState({
        timeframe: "5m",
        selectedTimeframes: ["5m"],
        filters: { ...state.filters, q: "nifty", history: 3 },
      }),
    );
    notify();
    await waitFor(() => expect(navCalls.length).toBeGreaterThan(0));
    const write = navCalls.at(-1)!;
    expect(write.options).toEqual({ replace: true, scroll: false, resolve: false });
    const written = new URLSearchParams(write.to.split("?")[1] ?? "");
    expect(written.get("tsort")).toBe("bars_ago:asc");
    expect(written.get("chart")).toBe("IRCON");
    expect(written.get("ctf")).toBe("15m");
    expect(written.get("asof")).toBe("2026-09-30T14:30");
    expect(written.get("cfrom")).toBe("2026-06-01");

    const reparsed = parsePatternParams(written);
    expect(reparsed.tableSort).toEqual([{ id: "bars_ago", desc: false }]);
    expect(reparsed.dock).toEqual({
      symbol: "IRCON",
      timeframe: "15m",
      asOf: "2026-09-30T14:30",
      fromDate: "2026-06-01",
    });
    expect(reparsed.filters.q).toBe("nifty");
    expect(reparsed.filters.history).toBe(3);
  });

  test("popstate adopts and clears tsort/dock and preserves replace-only writes", async () => {
    mockGetState.mockReturnValue(makeState());
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());
    const props = pagePropsCapture.current as unknown as {
      listSorting: Array<{ id: string; desc: boolean }>;
      dockSelection: {
        symbol: string;
        timeframe: string | null;
        asOf: string | null;
        fromDate: string | null;
      } | null;
    };

    window.history.replaceState(
      {},
      "",
      "/patterns?tsort=confidence%3Aasc&chart=TCS&ctf=5m&asof=2026-09-30T14%3A30",
    );
    window.dispatchEvent(new Event("popstate"));
    await waitFor(() =>
      expect(props.dockSelection).toEqual({
        symbol: "TCS",
        timeframe: "5m",
        asOf: "2026-09-30T14:30",
        fromDate: null,
      }),
    );
    expect(props.listSorting).toEqual([{ id: "confidence", desc: false }]);

    window.history.replaceState({}, "", "/patterns");
    window.dispatchEvent(new Event("popstate"));
    await waitFor(() => expect(props.dockSelection).toBeNull());
    expect(props.listSorting).toEqual([{ id: "confidence", desc: true }]);
    expect(navCalls.every((call) => call.options.replace === true)).toBe(true);
  });

  test("popstate back to a filter-less URL resets active filters", async () => {
    const state = makeState({ filters: { ...makeState().filters, q: "bank" } });
    mockGetState.mockReturnValue(state);
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());
    vi.mocked(applyFilters).mockClear();

    window.history.replaceState({}, "", "/patterns");
    window.dispatchEvent(new Event("popstate"));
    await waitFor(() => expect(applyFilters).toHaveBeenCalledWith({}));
  });

  test("invalid tsort/dock values fall back to defaults and are cleaned on the next write", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer(
      "/patterns?tsort=banana%3Asideways&chart=bad%20symbol&ctf=nope&asof=not-a-date&cfrom=2026-06-01",
    );
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());
    const props = pagePropsCapture.current as unknown as {
      listSorting: Array<{ id: string; desc: boolean }>;
      dockSelection: unknown;
    };
    expect(props.listSorting).toEqual([{ id: "confidence", desc: true }]);
    expect(props.dockSelection).toBeNull();

    mockGetState.mockReturnValue(makeState({ filters: { ...state.filters, q: "bank" } }));
    notify();
    await waitFor(() => expect(navCalls.length).toBeGreaterThan(0));
    const written = paramsOf(navCalls.at(-1)!.to);
    expect(written.get("q")).toBe("bank");
    expect(written.get("tsort")).toBeNull();
    expect(written.get("chart")).toBeNull();
    expect(written.get("ctf")).toBeNull();
    expect(written.get("asof")).toBeNull();
    expect(written.get("cfrom")).toBeNull();
  });

  test("unchanged tsort/dock state writes nothing (no history spam)", async () => {
    mockGetState.mockReturnValue(makeState());
    renderContainer("/patterns?universe=nifty500&tsort=bars_ago%3Aasc&chart=IRCON&ctf=15m");
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());
    const props = pagePropsCapture.current as unknown as {
      dockSelection: {
        symbol: string;
        timeframe: string | null;
        asOf: string | null;
        fromDate: string | null;
      } | null;
    };
    await waitFor(() => expect(props.dockSelection).not.toBeNull());
    expect(props.dockSelection).toEqual({
      symbol: "IRCON",
      timeframe: "15m",
      asOf: null,
      fromDate: null,
    });

    notify();
    await Promise.resolve();
    expect(navCalls).toHaveLength(0);

    (pagePropsCapture.current as unknown as {
      setListSorting: (next: Array<{ id: string; desc: boolean }>) => void;
    }).setListSorting([{ id: "symbol", desc: false }]);
    await waitFor(() => expect(navCalls).toHaveLength(1));
    expect(navCalls[0].options).toEqual({ replace: true, scroll: false, resolve: false });
    expect(paramsOf(navCalls[0].to).get("tsort")).toBe("symbol:asc");
  });

  test("writes the selection keys and repeated filter arrays", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    mockGetState.mockReturnValue(makeState({
      universe: "nifty50",
      selectedTimeframes: ["5m", "15m"],
      timeframe: "5m",
      lookbackBars: 250,
      filters: {
        ...state.filters,
        pattern_id: ["double_bottom"],
        family: ["reversal"],
        direction: ["bullish"],
        status: ["confirmed"],
        sort: "newest",
        formed_within_bars: 3,
        q: "bank",
      },
    }));
    notify();

    await waitFor(() => expect(navCalls.length).toBeGreaterThan(0));
    const write = navCalls.at(-1)!;
    expect(write.to).toContain("universe=nifty50");
    expect(write.to).toContain("tf=5m%2C15m");
    expect(write.to).toContain("lookback=250");
    expect(write.to).toContain("pattern=double_bottom");
    expect(write.to).toContain("family=reversal");
    expect(write.to).toContain("direction=bullish");
    expect(write.to).toContain("status=confirmed");
    expect(write.to).toContain("sort=newest");
    expect(write.to).toContain("within=3");
    expect(write.to).toContain("q=bank");
  });

  test("writes from/to and omits them when cleared", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    mockGetState.mockReturnValue(makeState({
      filters: { ...state.filters, from_date: "2026-06-01", to_date: "2026-09-30T14:30" },
    }));
    notify();

    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("from=2026-06-01"));
    const dated = navCalls.at(-1)!;
    expect(dated.to).toContain("to=2026-09-30T14%3A30");

    mockGetState.mockReturnValue(makeState());
    notify();

    await waitFor(() => expect(navCalls.at(-1)?.to).not.toContain("from="));
    const cleared = navCalls.at(-1)!;
    expect(cleared.to).not.toContain("to=");
  });

  test("writes tab/view/igroup/members adopted from a back/forward URL", async () => {
    mockGetState.mockReturnValue(makeState());
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    window.history.replaceState({}, "", "/patterns?tab=watch&view=grid&igroup=big&members=NIFTY");
    window.dispatchEvent(new Event("popstate"));

    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("tab=watch"));
    const write = navCalls.at(-1)!;
    expect(write.to).toContain("view=grid");
    expect(write.to).toContain("igroup=big");
    expect(write.to).toContain("members=NIFTY");
  });

  test("writes volume_confirmed, min_rr and the singular symbol", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    mockGetState.mockReturnValue(makeState({
      filters: {
        ...state.filters,
        volume_confirmed: true,
        min_rr: 1.5,
        symbol: "IRCON",
      },
    }));
    notify();

    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("volume_confirmed=true"));
    const write = navCalls.at(-1)!;
    expect(write.to).toContain("min_rr=1.5");
    expect(write.to).toContain("symbol=IRCON");
  });

  test("writes the numeric result floors and volume filters", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    mockGetState.mockReturnValue(makeState({
      filters: {
        ...state.filters,
        max_52w_gap: 3,
        min_range_pos: 80,
        min_confidence: 70,
        min_breakout_score: 60,
        min_rel_volume: 1.5,
        min_volume_m: 5,
        min_avg_volume_10d: 150,
        history: 3,
      },
    }));
    notify();

    await waitFor(() => expect(navCalls.at(-1)?.to).toContain("gap52=3"));
    const write = navCalls.at(-1)!;
    expect(write.to).toContain("pos=80");
    expect(write.to).toContain("score=70");
    expect(write.to).toContain("breakout=60");
    expect(write.to).toContain("relvol=1.5");
    expect(write.to).toContain("volm=5");
    expect(write.to).toContain("avgvol=150");
    expect(write.to).toContain("hist=3");
  });

  test("a results-only stream flush leaves filter and toolbar derivations untouched", async () => {
    const state = makeState();
    mockGetState.mockReturnValue(state);
    renderContainer();
    await waitFor(() => expect(mockLoadCatalog).toHaveBeenCalled());

    const counts = { filters: 0, toolbar: 0, results: 0 };
    const dispose = createRoot((dispose) => {
      // Mirrors the derivations the page builds from these props: one per
      // field group, so a notify for an unrelated group must not re-run them.
      createMemo(() => {
        counts.filters++;
        return pagePropsCapture.current!.filters;
      });
      createMemo(() => {
        counts.toolbar++;
        return pagePropsCapture.current!.timeframe;
      });
      createMemo(() => {
        counts.results++;
        return pagePropsCapture.current!.results;
      });
      return dispose;
    });
    expect(counts).toEqual({ filters: 1, toolbar: 1, results: 1 });

    mockGetState.mockReturnValue(
      makeState({ results: [makeHit(), makeHit()], total: 2, streaming: true }),
    );
    notify(["results"]);
    await Promise.resolve();

    // A 50ms stream flush only patches results/total/streaming. With the old
    // whole-store subscription every memo re-ran (filters 2, toolbar 2,
    // results 2); with field groups only the results group wakes.
    expect(counts).toEqual({ filters: 1, toolbar: 1, results: 2 });
    dispose();
  });

  afterEach(() => cleanup());

  beforeEach(() => {
    vi.clearAllMocks();
    harness.listeners.length = 0;
    harness.history = null;
    navCalls.length = 0;
  });

  test("bootstraps the catalog on each mount", () => {
    mockLoadCatalog.mockClear();
    mockGetState.mockReturnValue(makeState());
    renderContainer();
    cleanup();
    renderContainer();
    expect(mockLoadCatalog).toHaveBeenCalledTimes(2);
  });

  test("adopts the timeframe from the URL on mount", async () => {
    mockGetState.mockReturnValue(makeState({ selectedTimeframes: ["1D"], timeframe: "1D" }));
    renderContainer("/patterns?tf=5m");
    await waitFor(() => expect(mockSelectTimeframes).toHaveBeenCalledWith(["5m"]));
  });

  test("passes every view-model prop through to PatternsPage", () => {
    const vm = makeState();
    mockGetState.mockReturnValue(vm);
    pagePropsCapture.current = null;
    renderContainer();
    expect(screen.getByTestId("patterns-page-stub")).toBeInTheDocument();
    const props = pagePropsCapture.current as unknown as Record<string, unknown>;
    const expectedKeys = [
      "timeframes", "universes", "patterns",
      "timeframe", "setTimeframe",
      "selectedTimeframes", "setSelectedTimeframes",
      "matrixAllTimeframes", "setMatrixAllTimeframes",
      "lookbackBars", "setLookbackBars",
      "universe", "setUniverse",
      "filters", "setFilter", "resetFilters", "applyFilters",
      "customUniverse", "selectSymbols",
      "job", "scanning", "queuePosition", "summary",
      "results", "total", "streaming", "loading", "error",
      "scan", "refresh", "forceRefresh", "scanRetryAfterMs", "apiError",
      "scanReplay", "replayAsOf",
      "tab", "setTab",
      "view", "setView",
      "indexGroup", "setIndexGroup",
      "members", "setMembers",
      "listSorting", "setListSorting", "reseedListSorting",
      "dockSelection", "setDockSelection",
    ];
    expect(Object.keys(props).sort()).toEqual([...expectedKeys].sort());

    expect(props.timeframes).toBe(vm.timeframes);
    expect(props.universes).toBe(vm.universes);
    expect(props.patterns).toBe(vm.patterns);
    expect(props.timeframe).toBe(vm.timeframe);
    expect(props.selectedTimeframes).toBe(vm.selectedTimeframes);
    expect(props.lookbackBars).toBe(vm.lookbackBars);
    expect(props.universe).toBe(vm.universe);
    expect(props.filters).toBe(vm.filters);
    expect(props.customUniverse).toBe("custom");
    expect(props.job).toBe(vm.job);
    expect(props.scanning).toBe(vm.scanning);
    expect(props.queuePosition).toBe(vm.queuePosition);
    expect(props.summary).toBe(vm.summary);
    expect(props.results).toBe(vm.results);
    expect(props.total).toBe(vm.total);
    expect(props.streaming).toBe(vm.streaming);
    expect(props.loading).toBe(vm.loading);
    expect(props.error).toBe(vm.error);

    expect(typeof props.setTimeframe).toBe("function");
    expect(typeof props.setSelectedTimeframes).toBe("function");
    expect(typeof props.setLookbackBars).toBe("function");
    expect(typeof props.setUniverse).toBe("function");
    expect(typeof props.setFilter).toBe("function");
    expect(typeof props.resetFilters).toBe("function");
    expect(typeof props.applyFilters).toBe("function");
    expect(typeof props.selectSymbols).toBe("function");
    expect(typeof props.scan).toBe("function");
    expect(typeof props.refresh).toBe("function");
    expect(typeof props.forceRefresh).toBe("function");
    expect(typeof props.scanReplay).toBe("function");
    expect(props.replayAsOf).toBe(vm.lastScanAsOf);
    expect(props.tab).toBe("scan");
    expect(typeof props.setTab).toBe("function");
    expect(props.view).toBe("matrix");
    expect(typeof props.setView).toBe("function");
    expect(props.indexGroup).toBe("all");
    expect(typeof props.setIndexGroup).toBe("function");
    expect(props.members).toBeNull();
    expect(typeof props.setMembers).toBe("function");
    expect(props.listSorting).toEqual([{ id: "confidence", desc: true }]);
    expect(typeof props.setListSorting).toBe("function");
    expect(typeof props.reseedListSorting).toBe("function");
    expect(props.dockSelection).toBeNull();
    expect(typeof props.setDockSelection).toBe("function");
  });
});
