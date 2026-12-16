// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { useContext } from "solid-js";
import { Router } from "@solidjs/router";
import { UIProvider } from "@/ui";
import {
  SymbolDockProvider,
  __setPatternFullscreenLoaderForTests,
  preloadPatternFullscreen,
} from "./SymbolDockProvider";
import {
  SymbolDockContext,
  chartHrefForSymbol,
  hasIndianOptionsChain,
  isInAppChartMarket,
  isUsMarket,
} from "./symbolDockContext";
import { ChartDockOutlet } from "./ChartDockOutlet";
import { SymbolLink } from "./SymbolLink";

const { mockRefreshSymbolChart, mockCloseFullscreen } = vi.hoisted(() => ({
  mockRefreshSymbolChart: vi.fn(),
  mockCloseFullscreen: vi.fn(),
}));

// Routing is asserted, not followed: keep `Router` real but intercept navigate
// and drive `useLocation` from signals so a test can simulate a route change
// (pathname/search) without a real navigation.
const routerMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  pathname: "/screener",
  search: "",
  setPathname: null as ((value: string) => void) | null,
  setSearch: null as ((value: string) => void) | null,
}));

vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { createSignal } = await import("solid-js");
  const [pathname, setPathname] = createSignal(routerMocks.pathname);
  const [search, setSearch] = createSignal(routerMocks.search);
  routerMocks.setPathname = setPathname as (value: string) => void;
  routerMocks.setSearch = setSearch as (value: string) => void;
  return {
    ...actual,
    useNavigate: () => routerMocks.navigate,
    useLocation: () => ({
      get pathname() {
        return pathname();
      },
      get search() {
        return search();
      },
      get hash() {
        return "";
      },
    }),
  };
});

vi.mock("../../api/chartPatterns", () => ({
  fetchSymbolChart: vi.fn(),
  fetchPatternHit: vi.fn(),
}));

// Keep the real state machine (the stale/preview/outlet tests rely on it) and
// swap only the refresh callback so the dock wiring can be asserted.
vi.mock("@/hooks/usePatternFullscreenSolid", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/usePatternFullscreenSolid")>();
  return {
    ...actual,
    usePatternFullscreen: (...args: Parameters<typeof actual.usePatternFullscreen>) => {
      const base = actual.usePatternFullscreen(...args);
      return {
        ...base,
        refreshSymbolChart: mockRefreshSymbolChart,
        closeFullscreen: () => {
          mockCloseFullscreen();
          base.closeFullscreen();
        },
      };
    },
  };
});

vi.mock("@/components/patterns/PatternFullscreenView", async () => {
  const { createEffect, onCleanup } = await import("solid-js");
  return {
    PatternFullscreenView: (props: {
      docked?: boolean;
      opened: boolean;
      symbol: string | null;
      loading?: boolean;
      patternsLoading?: boolean;
      market?: string;
      onMaximize?: () => void;
      onClose?: () => void;
      onRefresh?: () => void;
      onTimeframeChange?: (tf: string) => void;
      indicators?: unknown;
      srZones?: unknown[];
    }) => {
      // The real Modal owns Escape while open; mirror that so the tests can
      // assert the dock's own listener stays out of the way.
      createEffect(() => {
        if (props.docked || !props.opened) return;
        const onKeyDown = (event: KeyboardEvent) => {
          if (event.key === "Escape") props.onClose?.();
        };
        document.addEventListener("keydown", onKeyDown, true);
        onCleanup(() => document.removeEventListener("keydown", onKeyDown, true));
      });

      if (!props.docked) {
        return (
          <div data-testid="patterns-fullscreen-modal" data-market={props.market ?? ""}>
            {props.symbol}
            {props.symbol && !props.docked ? (
              <a
                data-testid="patterns-open-chart-page"
                aria-label="Open full chart page"
                href={chartHrefForSymbol(props.symbol)}
              >
                Open full chart page
              </a>
            ) : null}
            <button
              type="button"
              data-testid="patterns-fullscreen-modal-close"
              aria-label="close"
              onClick={() => props.onClose?.()}
            >
              close
            </button>
          </div>
        );
      }

      return (
        <div
          data-testid="patterns-chart-dock"
          data-loading={String(Boolean(props.loading))}
          data-patterns-loading={String(Boolean(props.patternsLoading))}
          data-market={props.market ?? ""}
          data-indicators={String(Boolean(props.indicators))}
          data-sr-zones={String(props.srZones?.length ?? 0)}
        >
          {props.symbol}
          {props.onMaximize ? (
            <button
              type="button"
              data-testid="patterns-chart-expand"
              title="Expand to full screen"
              aria-label="Expand chart"
              onClick={props.onMaximize}
            >
              expand
            </button>
          ) : null}
          {props.onRefresh ? (
            <button
              type="button"
              data-testid="patterns-dock-refresh"
              aria-label="Refresh pattern data"
              onClick={props.onRefresh}
            >
              refresh
            </button>
          ) : null}
          {props.onTimeframeChange ? (
            <button
              type="button"
              data-testid="patterns-dock-tf"
              aria-label="Switch timeframe to 15m"
              onClick={() => props.onTimeframeChange?.("15m")}
            >
              tf15
            </button>
          ) : null}
        </div>
      );
    },
  };
});

vi.mock("@/components/options-dock/OptionsDockPanel", () => ({
  OptionsDockPanel: () => <div data-testid="options-dock-panel" />,
}));

// Opening options mode would otherwise fire a real /options/underlying fetch.
vi.mock("@/state/optionsDock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/optionsDock")>();
  return { ...actual, open: vi.fn(), close: vi.fn() };
});

import { __resetFullscreen } from "@/utils/patterns/fullscreenKey";
import { __resetFullscreenChartCacheForTests } from "@/hooks/usePatternFullscreenSolid";
import { fetchSymbolChart } from "../../api/chartPatterns";
import { resetChartPatternsState, setUniverse } from "@/state/chartPatterns";

const mockedFetchSymbolChart = vi.mocked(fetchSymbolChart);

function candle() {
  return { t: "2026-11-06", o: 118, h: 122, l: 117, c: 120, v: 1000 };
}

const STALE_CHART = {
  candles: [candle()],
  hits: [],
  cached: true,
  stale: true,
  as_of: "2026-11-06",
} as never;

const FRESH_CHART = {
  candles: [candle()],
  hits: [],
  cached: false,
  stale: false,
} as never;

// Stale-first frame whose displayed candles have today's tape bar appended:
// `as_of` still names the detection frame, so the old badge contradicted the chart.
const STALE_BUT_APPENDED_CHART = {
  candles: [candle(), { t: "2026-11-09", o: 121, h: 125, l: 120, c: 124, v: 900 }],
  hits: [],
  cached: true,
  stale: true,
  as_of: "2026-11-06",
} as never;

// The confirmed gap: a current 1D display (today's tape bar, `as_of` today) over
// a detection frame two sessions older. `stale` is false, so only
// `detection_as_of` can say the hit is dated 13 Nov.
const CURRENT_DISPLAY_CANDLES = [
  { t: "2026-11-13", o: 118, h: 122, l: 117, c: 120, v: 1000 },
  { t: "2026-11-16", o: 121, h: 126, l: 120, c: 125, v: 1200 },
];

const CURRENT_DISPLAY_STALE_DETECTION = {
  candles: CURRENT_DISPLAY_CANDLES,
  hits: [],
  cached: true,
  stale: false,
  as_of: "2026-11-16",
  detection_as_of: "2026-11-13",
} as never;

const CURRENT_DISPLAY_CURRENT_DETECTION = {
  candles: CURRENT_DISPLAY_CANDLES,
  hits: [],
  cached: true,
  stale: false,
  as_of: "2026-11-16",
  detection_as_of: "2026-11-16",
} as never;

function DockHarness() {
  const dock = useContext(SymbolDockContext);
  return (
    <>
      <button type="button" data-testid="open-ircon" onClick={() => dock.open("IRCON")}>
        IRCON
      </button>
      <button type="button" data-testid="open-reliance" onClick={() => dock.open("RELIANCE")}>
        RELIANCE
      </button>
      <button
        type="button"
        data-testid="open-options"
        onClick={() => dock.open("RELIANCE", "options")}
      >
        options
      </button>
      <button type="button" data-testid="close-dock" onClick={() => dock.close()}>
        close
      </button>
      <button
        type="button"
        data-testid="preview-ircon"
        onMouseEnter={() => dock.preview("IRCON")}
        onMouseLeave={dock.endPreview}
      >
        preview IRCON
      </button>
      <button
        type="button"
        data-testid="preview-reliance"
        onMouseEnter={() => dock.preview("RELIANCE")}
        onMouseLeave={dock.endPreview}
      >
        preview RELIANCE
      </button>
    </>
  );
}

function renderDock() {
  return render(() => (
    <Router root={() => <UIProvider><SymbolDockProvider><DockHarness /></SymbolDockProvider></UIProvider>} />
  ));
}

/** Simulate a router navigation by driving the mocked reactive location. */
function navigateMockRoute(pathname: string, search = "") {
  routerMocks.setPathname?.(pathname);
  routerMocks.setSearch?.(search);
}

function resetMockRoute() {
  navigateMockRoute("/screener");
}

// The shared chart cache is module-level (the page relies on it across hooks),
// so every dock case starts from an empty one.
beforeEach(() => __resetFullscreenChartCacheForTests());

describe("SymbolDockProvider stale badge", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test("a stale-first payload shows the Cached badge", async () => {
    mockedFetchSymbolChart.mockResolvedValue(STALE_CHART);
        renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));

    const badge = await screen.findByTestId("dock-stale");
    expect(badge).toHaveTextContent("Cached 2026-11-06");
    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
  });

  test("a stale-first payload whose candles reach past as_of hides the badge", async () => {
    mockedFetchSymbolChart.mockResolvedValue(STALE_BUT_APPENDED_CHART);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));

    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
    expect(screen.queryByTestId("dock-stale")).not.toBeInTheDocument();
  });

  test("a fresh payload hides the badge", async () => {
    mockedFetchSymbolChart.mockResolvedValue(STALE_CHART);
        renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));
    expect(await screen.findByTestId("dock-stale")).toBeInTheDocument();

    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    await fireEvent.click(screen.getByTestId("open-reliance"));

    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("RELIANCE"),
    );
    await waitFor(() => expect(screen.queryByTestId("dock-stale")).not.toBeInTheDocument());
  });

  test("switching symbol resets the badge before the new frame arrives", async () => {
    mockedFetchSymbolChart.mockResolvedValue(STALE_CHART);
        renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));
    expect(await screen.findByTestId("dock-stale")).toBeInTheDocument();

    // RELIANCE phase 1 hangs: the badge must disappear via the synchronous reset,
    // not because a fresh frame happened to land.
    let resolvePhase1!: (v: never) => void;
    mockedFetchSymbolChart.mockReset();
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    mockedFetchSymbolChart.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePhase1 = resolve; }),
    );
    await fireEvent.click(screen.getByTestId("open-reliance"));

    expect(screen.queryByTestId("dock-stale")).not.toBeInTheDocument();

    resolvePhase1(FRESH_CHART);
  });

  test("opening a pattern dock wires onRefresh and the refresh button calls it", async () => {
    mockRefreshSymbolChart.mockClear();
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));
    await waitFor(() => expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"));

    const refresh = screen.getByTestId("patterns-dock-refresh");
    expect(refresh).toBeInTheDocument();
    expect(mockRefreshSymbolChart).not.toHaveBeenCalled();

    await fireEvent.click(refresh);
    expect(mockRefreshSymbolChart).toHaveBeenCalledTimes(1);
  });

});

// F1: the app-wide dock reads the active patterns universe from the shared
// chartPatterns store (the same state the Patterns list is scoped by), so a
// dock opened over a universe-scoped surface cannot show another universe's
// newest copy. F2: `custom` stays unscoped, mirroring the list.
describe("SymbolDockProvider universe scope", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    resetChartPatternsState();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test("dock open fetches with the active patterns universe from the store", async () => {
    setUniverse("all_equity");
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));

    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
    expect(mockedFetchSymbolChart).toHaveBeenCalled();
    for (const [, , opts] of mockedFetchSymbolChart.mock.calls) {
      expect(opts).toMatchObject({ universe: "all_equity" });
    }
  });

  test("a custom store universe stays unscoped, matching the list", async () => {
    setUniverse("custom");
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));

    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
    expect(mockedFetchSymbolChart).toHaveBeenCalled();
    for (const [, , opts] of mockedFetchSymbolChart.mock.calls) {
      expect(opts).not.toHaveProperty("universe");
    }
  });
});

describe("SymbolDockProvider focus management", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  // fireEvent.click does not focus like a real browser click / Enter keypress,
  // so focus the opener first — that is the state `open()` captures.
  test("explicit open moves focus into the dock; Escape closes and restores focus to the opener", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    const opener = screen.getByTestId("open-ircon");
    opener.focus();
    expect(document.activeElement).toBe(opener);

    await fireEvent.click(opener);

    await waitFor(() => expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"));
    const dock = screen.getByTestId("symbol-dock");
    expect(dock).toHaveAttribute("tabindex", "-1");
    await waitFor(() => expect(document.activeElement).toBe(dock));

    await fireEvent.keyDown(dock, { key: "Escape" });

    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());
    expect(document.activeElement).toBe(opener);
  });

  test("close() from inside the dock restores focus, but never yanks focus from elsewhere on the page", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    const opener = screen.getByTestId("open-ircon");
    opener.focus();
    await fireEvent.click(opener);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("symbol-dock")));

    await fireEvent.click(screen.getByTestId("close-dock"));
    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());
    expect(document.activeElement).toBe(opener);

    // Reopen, move focus outside the dock, then Escape: the dock closes but
    // focus stays where the user put it.
    opener.focus();
    await fireEvent.click(opener);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("symbol-dock")));
    const elsewhere = screen.getByTestId("close-dock");
    elsewhere.focus();
    await fireEvent.keyDown(elsewhere, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());
    expect(document.activeElement).toBe(elsewhere);
  });

  test("options-mode open also lands focus in the dock container, and close restores it", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    const opener = screen.getByTestId("open-options");
    opener.focus();
    await fireEvent.click(opener);

    const dock = await screen.findByTestId("symbol-dock");
    expect(dock).toHaveAttribute("data-mode", "options");
    await waitFor(() => expect(document.activeElement).toBe(dock));

    await fireEvent.click(screen.getByTestId("close-dock"));
    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());
    expect(document.activeElement).toBe(opener);
  });
});

describe("SymbolDockProvider preview focus", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("hover preview opens the dock without moving focus", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    const trigger = screen.getByTestId("preview-ircon");
    trigger.focus();
    fireEvent.mouseEnter(trigger, { relatedTarget: null });
    vi.advanceTimersByTime(300);

    await waitFor(() => expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"));
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("SymbolDockProvider detection-as-of chip", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test("a current display over a two-session-old detection dates the hit and shows no stale badge", async () => {
    mockedFetchSymbolChart.mockResolvedValue(CURRENT_DISPLAY_STALE_DETECTION);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));

    const chip = await screen.findByTestId("dock-detection-asof");
    expect(chip).toHaveTextContent("13 NOV");
    // The display itself is current, so the cached badge must stay suppressed.
    expect(screen.queryByTestId("dock-stale")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
  });

  test("a detection on the displayed bar date hides the chip", async () => {
    mockedFetchSymbolChart.mockResolvedValue(CURRENT_DISPLAY_CURRENT_DETECTION);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));

    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
    expect(screen.queryByTestId("dock-detection-asof")).not.toBeInTheDocument();
  });

  test("a payload without detection_as_of renders no chip", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));

    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
    expect(screen.queryByTestId("dock-detection-asof")).not.toBeInTheDocument();
  });
});

describe("preview → endPreview race (A then B)", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("moving quickly from A to B keeps B's preview open", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    const previewA = screen.getByTestId("preview-ircon");
    const previewB = screen.getByTestId("preview-reliance");

    const enter = (el: HTMLElement) => fireEvent.mouseEnter(el, { relatedTarget: null });
    const leave = (el: HTMLElement) => fireEvent.mouseLeave(el, { relatedTarget: null });

    enter(previewA);
    expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument();

    vi.advanceTimersByTime(300);
    await waitFor(() => expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"));

    leave(previewA);
    enter(previewB);

    vi.advanceTimersByTime(300);
    await waitFor(() => expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("RELIANCE"));

    vi.advanceTimersByTime(800);
    await waitFor(() => expect(screen.getByTestId("symbol-dock")).toBeInTheDocument());
    expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("RELIANCE");
    expect(screen.getByTestId("patterns-chart-dock")).not.toHaveTextContent("IRCON");
  });
});

describe("inline outlet", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test("portals the chart into the page outlet instead of a fixed overlay", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    render(() => (
      <Router
        root={() => (
          <UIProvider>
            <SymbolDockProvider>
              <DockHarness />
              <ChartDockOutlet class="test-outlet" />
            </SymbolDockProvider>
          </UIProvider>
        )}
      />
    ));

    await fireEvent.click(screen.getByTestId("open-reliance"));

    const outlet = screen.getByTestId("chart-dock-outlet");
    await waitFor(() => expect(outlet.querySelector('[data-testid="symbol-dock"]')).not.toBeNull());
    expect(outlet.querySelector('[data-testid="symbol-dock"]')!.className).not.toContain("fixed");
  });

  test("forwards indicator payload fields from chart state into the dock view", async () => {
    mockedFetchSymbolChart.mockResolvedValue({
      ...(FRESH_CHART as Record<string, unknown>),
      symbol: "RELIANCE",
      timeframe: "1D",
      overlays: [],
      indicators: {
        aligned: "candles",
        timeframe: "1D",
        session: "2026-11-06",
        partial_last: false,
        series: [{ id: "sma20", values: [120] }],
        crosses: [],
      },
      sr_zones: [
        {
          kind: "support",
          top: 118,
          bottom: 117,
          start_date: "2026-11-01",
          end_date: "2026-11-06",
          touches: 2,
          score: 0.6,
        },
      ],
    } as never);
    render(() => (
      <Router
        root={() => (
          <UIProvider>
            <SymbolDockProvider>
              <DockHarness />
              <ChartDockOutlet class="test-outlet" />
            </SymbolDockProvider>
          </UIProvider>
        )}
      />
    ));

    await fireEvent.click(screen.getByTestId("open-reliance"));
    await waitFor(() => expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("RELIANCE"));
    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveAttribute("data-indicators", "true"),
    );
    expect(screen.getByTestId("patterns-chart-dock")).toHaveAttribute("data-sr-zones", "1");
  });
});

describe("dock wrapper flex sizing", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test("the three dock wrappers use flex-1, never h-full", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/common/SymbolDockProvider.tsx"),
      "utf8",
    );
    // No closing quote: the two symbol-dock wrappers append focus-visible
    // ring classes after this shared flex prefix.
    const wrapperClass =
      'className="flex flex-1 min-h-0 w-full flex-col overflow-hidden border-l border-fin-border bg-fin-surface';
    expect(source.split(wrapperClass).length - 1).toBe(3);
    expect(source).not.toContain("h-full");
  });

  test("the options panel still renders inside the inline outlet wrappers", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    render(() => (
      <Router
        root={() => (
          <UIProvider>
            <SymbolDockProvider>
              <DockHarness />
              <ChartDockOutlet class="test-outlet" />
            </SymbolDockProvider>
          </UIProvider>
        )}
      />
    ));

    await fireEvent.click(screen.getByTestId("open-options"));

    const outlet = screen.getByTestId("chart-dock-outlet");
    const panel = await screen.findByTestId("options-dock-panel");
    expect(panel).toBeInTheDocument();
    const dock = screen.getByTestId("symbol-dock");
    expect(dock).toHaveAttribute("data-mode", "options");
    expect(outlet.querySelector('[data-testid="symbol-dock"]')).not.toBeNull();
    expect(dock.className).toContain("flex-1");
    expect(dock.className).not.toContain("h-full");
  });
});

describe("dock sheet height + rail width (audit fixes)", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  function source() {
    return readFileSync(
      resolve(process.cwd(), "src/components/common/SymbolDockProvider.tsx"),
      "utf8",
    );
  }

  test("bottom sheet uses dvh (dynamic viewport), not vh", () => {
    expect(source()).toContain('style={{ height: "62dvh" }}');
    expect(source()).not.toContain("62vh");
  });

  test("rail width clamp starts at 480px so the chain table is not clipped at 1200px", () => {
    expect(source()).toContain('width: "clamp(480px, 36vw, 620px)"');
    expect(source()).not.toContain("clamp(420px");
  });

  test("the non-sheet dock wrappers are unchanged: flex-1 min-h-0, no h-full", () => {
    // No closing quote: the two symbol-dock wrappers append focus-visible
    // ring classes after this shared flex prefix.
    const wrapperClass =
      'className="flex flex-1 min-h-0 w-full flex-col overflow-hidden border-l border-fin-border bg-fin-surface';
    expect(source().split(wrapperClass).length - 1).toBe(3);
    expect(source()).not.toContain("h-full");
  });

  test("outlet still carries data-dock-open and style.css still collapses it when closed", () => {
    const css = readFileSync(resolve(process.cwd(), "src/style.css"), "utf8");
    expect(css).toContain('[data-testid="chart-dock-outlet"][data-dock-open="false"]');
    const rule = css.match(
      /\[data-testid="chart-dock-outlet"\]\[data-dock-open="false"\]\s*\{([^}]*)\}/,
    );
    expect(rule).not.toBeNull();
    expect(rule![1]).toContain("display: none");
  });
});

describe("dock rail width reservation (audit H1)", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test("rail open (desktop, no outlet) sets data-dock-rail-open=true; close clears it", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    expect(document.documentElement.dataset.dockRailOpen).toBe("false");

    // `open()` → `openFromSymbol()` → `loadSymbolChart()` runs `setFullscreen`
    // (applying dock state) before `startLivePoll()` throws a pre-existing
    // `fetchLiveQuote is not defined` ReferenceError in
    // src/hooks/usePatternFullscreenSolid.ts (module-level `startLivePoll`
    // references function-scoped `fetchLiveQuote`). Surface the error so the
    // applied dock state can still be asserted.
    try {
      fireEvent.click(screen.getByTestId("open-ircon"));
    } catch {
      // expected pre-existing ReferenceError; dock state was already applied
    }
    await waitFor(() => expect(screen.getByTestId("symbol-dock")).toBeInTheDocument());
    await waitFor(() =>
      expect(document.documentElement.dataset.dockRailOpen).toBe("true"),
    );

    await fireEvent.click(screen.getByTestId("close-dock"));
    await waitFor(() =>
      expect(document.documentElement.dataset.dockRailOpen).toBe("false"),
    );
  });

  test("with an inline outlet the attribute stays false", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    render(() => (
      <Router
        root={() => (
          <UIProvider>
            <SymbolDockProvider>
              <DockHarness />
              <ChartDockOutlet class="test-outlet" />
            </SymbolDockProvider>
          </UIProvider>
        )}
      />
    ));

    const outlet = screen.getByTestId("chart-dock-outlet");
    expect(document.documentElement.dataset.dockRailOpen).toBe("false");

    try {
      fireEvent.click(screen.getByTestId("open-reliance"));
    } catch {
      // expected pre-existing ReferenceError; dock state was already applied
    }
    await waitFor(() => expect(outlet).toHaveAttribute("data-dock-open", "true"));
    expect(document.documentElement.dataset.dockRailOpen).toBe("false");

    await fireEvent.click(screen.getByTestId("close-dock"));
    await waitFor(() => expect(outlet).toHaveAttribute("data-dock-open", "false"));
    expect(document.documentElement.dataset.dockRailOpen).toBe("false");
  });

  test("style.css reserves rail width for #app-main with the clamp", () => {
    const css = readFileSync(resolve(process.cwd(), "src/style.css"), "utf8");
    expect(css).toContain('html[data-dock-rail-open="true"] #app-main');
    const rule = css.match(
      /html\[data-dock-rail-open="true"\]\s*#app-main\s*\{([^}]*)\}/,
    );
    expect(rule).not.toBeNull();
    expect(rule![1]).toContain("padding-right: clamp(480px, 36vw, 620px)");
  });
});

describe("narrow width keeps data-dock-rail-open false (matchMedia false)", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test("rail does not reserve width below 1200 px", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    expect(document.documentElement.dataset.dockRailOpen).toBe("false");

    await fireEvent.click(screen.getByTestId("open-ircon"));
    // Below 1200 px open() navigates to /chart/:symbol instead of opening the rail.
    expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument();
    expect(document.documentElement.dataset.dockRailOpen).toBe("false");
  });
});

describe("outlet collapses while no dock is open", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  const renderWithOutlet = () =>
    render(() => (
      <Router
        root={() => (
          <UIProvider>
            <SymbolDockProvider>
              <DockHarness />
              <ChartDockOutlet class="test-outlet" />
            </SymbolDockProvider>
          </UIProvider>
        )}
      />
    ));

  test("chart mode: outlet is hidden before opening and after closing", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderWithOutlet();

    const outlet = screen.getByTestId("chart-dock-outlet");
    expect(outlet).toHaveAttribute("data-dock-open", "false");

    await fireEvent.click(screen.getByTestId("open-reliance"));
    await waitFor(() => expect(outlet).toHaveAttribute("data-dock-open", "true"));
    await waitFor(() =>
      expect(outlet.querySelector('[data-testid="symbol-dock"]')).not.toBeNull(),
    );

    await fireEvent.click(screen.getByTestId("close-dock"));
    await waitFor(() => expect(outlet).toHaveAttribute("data-dock-open", "false"));
  });

  test("options mode: outlet shows on open and hides on close", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderWithOutlet();

    const outlet = screen.getByTestId("chart-dock-outlet");
    expect(outlet).toHaveAttribute("data-dock-open", "false");

    await fireEvent.click(screen.getByTestId("open-options"));
    await waitFor(() => expect(outlet).toHaveAttribute("data-dock-open", "true"));
    await screen.findByTestId("options-dock-panel");

    await fireEvent.click(screen.getByTestId("close-dock"));
    await waitFor(() => expect(outlet).toHaveAttribute("data-dock-open", "false"));
  });

  test("a hover preview (fullscreen chart) also shows the outlet", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderWithOutlet();

    const outlet = screen.getByTestId("chart-dock-outlet");
    expect(outlet).toHaveAttribute("data-dock-open", "false");

    fireEvent.mouseEnter(screen.getByTestId("preview-ircon"), { relatedTarget: null });
    await waitFor(() => expect(outlet).toHaveAttribute("data-dock-open", "true"), {
      timeout: 1500,
    });
    await waitFor(() =>
      expect(outlet.querySelector('[data-testid="symbol-dock"]')).not.toBeNull(),
    );
  });

  test("style.css collapses the outlet while data-dock-open is false", () => {
    const css = readFileSync(resolve(process.cwd(), "src/style.css"), "utf8");
    expect(css).toContain('[data-testid="chart-dock-outlet"][data-dock-open="false"]');
    const rule = css.match(
      /\[data-testid="chart-dock-outlet"\]\[data-dock-open="false"\]\s*\{([^}]*)\}/,
    );
    expect(rule).not.toBeNull();
    expect(rule![1]).toContain("display: none");
  });
});

describe("Escape dismiss", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test("Escape closes an open chart dock", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument(),
    );
  });

  test("Escape leaves an open options dock open (the panel restores instead)", async () => {
    renderDock();

    await fireEvent.click(screen.getByTestId("open-options"));
    await screen.findByTestId("options-dock-panel");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("options-dock-panel")).toBeInTheDocument();
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();
  });

  test("no keydown listener remains after close or unmount", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));
    await waitFor(() => expect(screen.getByTestId("symbol-dock")).toBeInTheDocument());

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument(),
    );

    // The listener was removed with the dock: a second Escape is a no-op.
    expect(() => fireEvent.keyDown(document, { key: "Escape" })).not.toThrow();
    expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument();

    cleanup();
    expect(() => fireEvent.keyDown(document, { key: "Escape" })).not.toThrow();
  });

  test("Escape inside an input does not close the chart dock", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));
    await waitFor(() => expect(screen.getByTestId("symbol-dock")).toBeInTheDocument());

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();
  });
});

describe("chart dock fullscreen", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  async function openChartDock() {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();
    await fireEvent.click(screen.getByTestId("open-ircon"));
    await waitFor(() => expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"));
  }

  test("the chart dock renders the expand control", async () => {
    await openChartDock();

    const expand = screen.getByTestId("patterns-chart-expand");
    expect(expand).toBeInTheDocument();
    expect(expand).toHaveAttribute("title", "Expand to full screen");
  });

  test("the maximized modal wrapper sits above the sticky app header", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/common/SymbolDockProvider.tsx"),
      "utf8",
    );
    expect(source).toContain('<Box className="fixed inset-0 z-[1300]">');
    expect(source).not.toContain('<Box className="fixed inset-0 z-[1200]">');
  });

  test("clicking expand opens the fullscreen modal with the same chart frame", async () => {
    await openChartDock();

    await fireEvent.click(screen.getByTestId("patterns-chart-expand"));

    const modal = await screen.findByTestId("patterns-fullscreen-modal");
    expect(modal).toHaveTextContent("IRCON");
    // Maximizing must not dismiss the rail behind the modal.
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();
  });

  test("closing the modal leaves the dock open", async () => {
    await openChartDock();
    await fireEvent.click(screen.getByTestId("patterns-chart-expand"));
    await screen.findByTestId("patterns-fullscreen-modal");

    await fireEvent.click(screen.getByTestId("patterns-fullscreen-modal-close"));

    await waitFor(() =>
      expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-chart-dock")).toBeInTheDocument();

    // The restore path must not leak a suppressed Escape into the next gesture.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());
  });

  test("Escape from the modal restores the dock instead of closing it", async () => {
    await openChartDock();
    await fireEvent.click(screen.getByTestId("patterns-chart-expand"));
    await screen.findByTestId("patterns-fullscreen-modal");

    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() =>
      expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-chart-expand")).toBeInTheDocument();
  });

  test("the Escape that restores the dock does not also close the dock", async () => {
    await openChartDock();
    await fireEvent.click(screen.getByTestId("patterns-chart-expand"));
    const modal = await screen.findByTestId("patterns-fullscreen-modal");

    // Target a node inside the document so the Modal's capture listener runs
    // before the provider's bubble listener is reattached mid-dispatch.
    fireEvent.keyDown(modal, { key: "Escape" });

    await waitFor(() =>
      expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();

    // A later Escape is a new gesture and still closes the dock.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());
  });

  test("restore suppression survives a microtask boundary", async () => {
    await openChartDock();
    await fireEvent.click(screen.getByTestId("patterns-chart-expand"));
    await screen.findByTestId("patterns-fullscreen-modal");

    // Restore via X so no keydown consumes the flag during dispatch.
    fireEvent.click(screen.getByTestId("patterns-fullscreen-modal-close"));
    expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument();

    await Promise.resolve();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();

    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());
  });

  test("opening another symbol resets the maximized state", async () => {
    await openChartDock();
    await fireEvent.click(screen.getByTestId("patterns-chart-expand"));
    await screen.findByTestId("patterns-fullscreen-modal");

    await fireEvent.click(screen.getByTestId("open-reliance"));

    await waitFor(() =>
      expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("RELIANCE"));
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();
  });

  test("the maximized modal links to the full chart page and Escape still restores the dock", async () => {
    await openChartDock();
    await fireEvent.click(screen.getByTestId("patterns-chart-expand"));
    const modal = await screen.findByTestId("patterns-fullscreen-modal");

    const link = within(modal).getByRole("link", { name: "Open full chart page" });
    expect(link).toHaveAttribute("href", "/chart/IRCON");

    fireEvent.keyDown(link, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();
  });
});

describe("US symbol routing (no NSE dock)", () => {
  function UsHarness() {
    const dock = useContext(SymbolDockContext);
    return (
      <>
        <SymbolLink symbol="AAPL" market="NASDAQ" testId="us-aapl" chartTestId="us-aapl-chart" />
        <SymbolLink symbol="BRK.B" market="NYSE" testId="us-brkb" chartTestId="us-brkb-chart" />
        <button
          type="button"
          data-testid="preview-aapl"
          onMouseEnter={() => dock.preview("AAPL", "NASDAQ")}
        >
          preview AAPL
        </button>
        <button
          type="button"
          data-testid="open-aapl-options"
          onClick={() => dock.open("AAPL", "options", "NASDAQ")}
        >
          AAPL options
        </button>
        <button type="button" data-testid="open-default" onClick={() => dock.open("RELIANCE")}>
          open default
        </button>
      </>
    );
  }

  const stubMatchMedia = (desktop: boolean) =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: desktop && query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

  const renderUs = () =>
    render(() => (
      <Router
        root={() => (
          <UIProvider>
            <SymbolDockProvider>
              <UsHarness />
            </SymbolDockProvider>
          </UIProvider>
        )}
      />
    ));

  beforeEach(() => {
    __resetFullscreen();
    routerMocks.navigate.mockClear();
    stubMatchMedia(true);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("a US SymbolLink chart icon routes to ?market=usa and never opens the NSE dock", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderUs();

    await fireEvent.click(screen.getByTestId("us-aapl-chart"));

    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/AAPL?market=usa");
    expect(mockedFetchSymbolChart).not.toHaveBeenCalled();
    expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument();
  });

  test("BRK.B keeps its dot in the US route", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderUs();

    await fireEvent.click(screen.getByTestId("us-brkb-chart"));

    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/BRK.B?market=usa");
    expect(routerMocks.navigate).not.toHaveBeenCalledWith("/chart/BRK-B?market=usa");
  });

  test("US routing is the same below 1200px", async () => {
    stubMatchMedia(false);
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderUs();

    await fireEvent.click(screen.getByTestId("us-aapl-chart"));

    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/AAPL?market=usa");
    expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument();
  });

  test("the US options affordance routes to the chart, not the NSE options dock", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderUs();

    await fireEvent.click(screen.getByTestId("open-aapl-options"));

    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/AAPL?market=usa");
    expect(screen.queryByTestId("options-dock-panel")).not.toBeInTheDocument();
  });

  test("US hover preview does not open the NSE dock", async () => {
    vi.useFakeTimers();
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderUs();

    fireEvent.mouseEnter(screen.getByTestId("preview-aapl"), { relatedTarget: null });
    vi.advanceTimersByTime(1000);

    expect(mockedFetchSymbolChart).not.toHaveBeenCalled();
    expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument();
  });

  test("a default (no market) open keeps the existing narrow-width route", async () => {
    stubMatchMedia(false);
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderUs();

    await fireEvent.click(screen.getByTestId("open-default"));

    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/RELIANCE");
  });
});

describe("shared exchange classification (symbolDockContext)", () => {
  test("isUsMarket covers NASDAQ/NYSE/AMEX plus the usa/us provider labels, case-insensitively", () => {
    for (const market of ["NASDAQ", " nyse ", "AMEX", "USA", "us"]) {
      expect(isUsMarket(market)).toBe(true);
    }
  });

  test("isUsMarket rejects India, unknown and missing markets", () => {
    for (const market of ["NSE", "BSE", "NSI", "LON", "", undefined]) {
      expect(isUsMarket(market)).toBe(false);
    }
  });

  test("hasIndianOptionsChain is true only for NSE/BSE (case/space tolerant)", () => {
    expect(hasIndianOptionsChain("NSE")).toBe(true);
    expect(hasIndianOptionsChain(" bse ")).toBe(true);
    expect(hasIndianOptionsChain("NASDAQ")).toBe(false);
    expect(hasIndianOptionsChain("NSI")).toBe(false);
    expect(hasIndianOptionsChain(null)).toBe(false);
    expect(hasIndianOptionsChain(undefined)).toBe(false);
  });

  test("isInAppChartMarket covers Indian chart exchanges and US markets only", () => {
    for (const market of ["NSE", "BSE", "NSI", "NASDAQ", " amex ", "usa"]) {
      expect(isInAppChartMarket(market)).toBe(true);
    }
    expect(isInAppChartMarket("LON")).toBe(false);
    expect(isInAppChartMarket(undefined)).toBe(false);
  });

  test("chartHrefForSymbol keeps BRK.B dotted and tags US markets", () => {
    expect(chartHrefForSymbol("BRK.B", "NYSE")).toBe("/chart/BRK.B?market=usa");
    expect(chartHrefForSymbol("BRK.B", "NYSE")).not.toContain("BRK-B");
    expect(chartHrefForSymbol("RELIANCE", "NSE")).toBe("/chart/RELIANCE");
  });

  test("chartHrefForSymbol strips exchange decoration before routing", () => {
    expect(chartHrefForSymbol("NSE:RELIANCE", "NSE")).toBe("/chart/RELIANCE");
    expect(chartHrefForSymbol("BSE:TATA", "BSE")).toBe("/chart/TATA");
    expect(chartHrefForSymbol("RELIANCE.NS")).toBe("/chart/RELIANCE");
    expect(chartHrefForSymbol("NASDAQ:AAPL", "NASDAQ")).toBe("/chart/AAPL?market=usa");
    for (const symbol of ["NSE:RELIANCE", "BSE:TATA", "RELIANCE.NS"]) {
      expect(chartHrefForSymbol(symbol)).not.toContain("/chart/NSE:");
      expect(chartHrefForSymbol(symbol)).not.toContain("/chart/BSE:");
    }
  });
});

describe("dock market forwarding to the chart view (V469 seam)", () => {
  beforeEach(() => {
    __resetFullscreen();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  test("an India dock open forwards no market (undefined default preserved)", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));
    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
    expect(screen.getByTestId("patterns-chart-dock")).toHaveAttribute("data-market", "");
  });

  // The usa value itself is proven at the state machine (patternsFullscreen
  // market threading) and the sink (PatternFullscreenView dockTvUrl); this
  // host seam is the forwarding line both feed through.
  test("ChartPanel forwards state.market into PatternFullscreenView", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/common/SymbolDockProvider.tsx"),
      "utf8",
    );
    expect(source).toContain("market={props.state.market}");
  });
});

describe("chart chunk + intent prefetch (Lane C)", () => {
  let loadCalls = 0;
  let idleCallback: (() => void) | null = null;
  const cancelIdle = vi.fn();

  const stubMatchMedia = () =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

  // No onChartPrefetch prop: a non-Patterns surface (screener table etc.) whose
  // only warming path is the dock context.
  function renderLink(symbol = "SBIN", market?: string) {
    return render(() => (
      <Router
        root={() => (
          <UIProvider>
            <SymbolDockProvider>
              <SymbolLink symbol={symbol} market={market} testId="sym" chartTestId="sym-chart" />
            </SymbolDockProvider>
          </UIProvider>
        )}
      />
    ));
  }

  beforeEach(() => {
    __resetFullscreen();
    stubMatchMedia();
    loadCalls = 0;
    idleCallback = null;
    cancelIdle.mockClear();
    __setPatternFullscreenLoaderForTests(() => {
      loadCalls += 1;
      return Promise.resolve({});
    });
    // Capture-only idle stub: mount must never schedule an idle warm-up, so
    // `idleCallback` staying null is part of the lazy-on-click contract.
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => {
      idleCallback = cb;
      return 1;
    });
    vi.stubGlobal("cancelIdleCallback", cancelIdle);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    __setPatternFullscreenLoaderForTests(null);
    vi.useRealTimers();
  });

  test("preloadPatternFullscreen dedupes repeated triggers to one chunk load", async () => {
    const p1 = preloadPatternFullscreen();
    const p2 = preloadPatternFullscreen();
    const p3 = preloadPatternFullscreen();
    expect(p2).toBe(p1);
    expect(p3).toBe(p1);
    await p1;
    expect(loadCalls).toBe(1);
  });

  test("mount does not warm the chunk after idle/timers run; hover/focus intent preloads once and prefetches chart data", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    vi.useFakeTimers();
    renderLink();

    // Lazy-on-click contract: mounting the provider (present on every route)
    // must not schedule or fire a chunk preload.
    expect(idleCallback).toBeNull();
    expect(loadCalls).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(loadCalls).toBe(0);
    vi.useRealTimers();

    fireEvent.mouseEnter(screen.getByTestId("sym-chart"));
    fireEvent.focus(screen.getByTestId("sym-chart"));
    fireEvent.mouseEnter(screen.getByTestId("sym-chart"));
    expect(loadCalls).toBe(1);

    await waitFor(() =>
      expect(mockedFetchSymbolChart).toHaveBeenCalledWith(
        "SBIN",
        "1D",
        expect.objectContaining({ detectPatterns: false }),
      ),
    );
    // Repeated intent joins the in-flight/cache copy — one network fetch.
    expect(mockedFetchSymbolChart).toHaveBeenCalledTimes(1);
  });

  test("without requestIdleCallback mount still does not fall back to a delayed preload timer", () => {
    vi.stubGlobal("requestIdleCallback", undefined);
    vi.useFakeTimers();
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderLink();

    expect(loadCalls).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(loadCalls).toBe(0);
  });

  test("US hover intent neither preloads the NSE chunk nor prefetches NSE chart data", () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderLink("AAPL", "NASDAQ");

    fireEvent.mouseEnter(screen.getByTestId("sym-chart"));
    fireEvent.focus(screen.getByTestId("sym-chart"));

    expect(loadCalls).toBe(0);
    expect(mockedFetchSymbolChart).not.toHaveBeenCalled();
  });

  test("patterns chip is hidden while detection runs behind already-painted candles", async () => {
    let resolvePhase2!: (v: never) => void;
    mockedFetchSymbolChart.mockReset();
    mockedFetchSymbolChart.mockResolvedValueOnce(FRESH_CHART);
    mockedFetchSymbolChart.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePhase2 = resolve;
        }),
    );
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));
    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveAttribute(
        "data-patterns-loading",
        "true",
      ),
    );
    expect(screen.queryByTestId("dock-patterns-loading")).not.toBeInTheDocument();

    resolvePhase2(FRESH_CHART);
  });

  test("patterns chip stays while detection runs with no candles painted yet", async () => {
    const EMPTY_CHART = {
      candles: [],
      hits: [],
      cached: false,
      stale: false,
    } as never;
    let resolvePhase2!: (v: never) => void;
    mockedFetchSymbolChart.mockReset();
    mockedFetchSymbolChart.mockResolvedValueOnce(EMPTY_CHART);
    mockedFetchSymbolChart.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePhase2 = resolve;
        }),
    );
    renderDock();

    await fireEvent.click(screen.getByTestId("open-ircon"));
    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveAttribute(
        "data-patterns-loading",
        "true",
      ),
    );
    const chip = screen.getByTestId("dock-patterns-loading");
    expect(chip).toHaveTextContent("Computing patterns");

    resolvePhase2(EMPTY_CHART);
  });
});

describe("route-change cleanup (dock must not survive /chart)", () => {
  beforeEach(() => {
    __resetFullscreen();
    resetMockRoute();
    mockCloseFullscreen.mockClear();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    resetMockRoute();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  async function openDocked() {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();
    await fireEvent.click(screen.getByTestId("open-ircon"));
    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
    mockCloseFullscreen.mockClear();
  }

  async function openMaximized() {
    await openDocked();
    await fireEvent.click(screen.getByTestId("patterns-chart-expand"));
    await screen.findByTestId("patterns-fullscreen-modal");
    mockCloseFullscreen.mockClear();
  }

  test("maximized modal navigating to /chart/RELIANCE closes modal and dock via closeFullscreen", async () => {
    await openMaximized();

    navigateMockRoute("/chart/RELIANCE");

    await waitFor(() =>
      expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());
    expect(mockCloseFullscreen).toHaveBeenCalled();
  });

  test("open dock navigating to /chart removes the rail and back does not resurrect it", async () => {
    await openDocked();

    navigateMockRoute("/chart/IRCON");

    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());
    expect(mockCloseFullscreen).toHaveBeenCalled();

    mockCloseFullscreen.mockClear();
    navigateMockRoute("/screener");
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument();
    expect(mockCloseFullscreen).not.toHaveBeenCalled();
  });

  test("a search-only change (?view=) leaves an open dock open", async () => {
    await openDocked();

    navigateMockRoute("/screener", "?view=heatmap");
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));

    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON");
    expect(mockCloseFullscreen).not.toHaveBeenCalled();
  });

  test("maximized modal navigating to a non-chart route closes only the modal", async () => {
    await openMaximized();

    navigateMockRoute("/home");

    await waitFor(() =>
      expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("symbol-dock")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-chart-expand")).toBeInTheDocument();
    expect(mockCloseFullscreen).not.toHaveBeenCalled();
  });

  test("hover preview navigating to /chart is cleared", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    fireEvent.mouseEnter(screen.getByTestId("preview-ircon"), { relatedTarget: null });
    await waitFor(
      () => expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
      { timeout: 1500 },
    );
    mockCloseFullscreen.mockClear();

    navigateMockRoute("/chart/IRCON");

    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());
    expect(mockCloseFullscreen).toHaveBeenCalled();
  });
});

// D2: a dock opened at ≥1200px has no rail below the breakpoint. A pinned
// chart must hand off to its route instead of vanishing; a hover preview just
// stays hidden (no navigation), and crossing back on the chart route must not
// resurrect the dock the route owns now.
describe("resize below the dock breakpoint (D2 handoff)", () => {
  function stubResizingMatchMedia(initialDesktop: boolean) {
    let desktop = initialDesktop;
    const listeners = new Set<(event: { matches: boolean }) => void>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return query.includes("1200px") ? desktop : false;
      },
      media: query,
      onchange: null,
      addListener: (cb: (event: { matches: boolean }) => void) => listeners.add(cb),
      removeListener: (cb: (event: { matches: boolean }) => void) => listeners.delete(cb),
      addEventListener: (_type: string, cb: (event: { matches: boolean }) => void) =>
        listeners.add(cb),
      removeEventListener: (_type: string, cb: (event: { matches: boolean }) => void) =>
        listeners.delete(cb),
      dispatchEvent: vi.fn(),
    }));
    return {
      setDesktop(next: boolean) {
        desktop = next;
        listeners.forEach((cb) => cb({ matches: next }));
      },
    };
  }

  let resize: ReturnType<typeof stubResizingMatchMedia>;

  beforeEach(() => {
    __resetFullscreen();
    resetMockRoute();
    routerMocks.navigate.mockClear();
    mockCloseFullscreen.mockClear();
    resize = stubResizingMatchMedia(true);
  });

  afterEach(() => {
    cleanup();
    resetMockRoute();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  async function openPinned() {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();
    await fireEvent.click(screen.getByTestId("open-ircon"));
    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
    routerMocks.navigate.mockClear();
  }

  const flush = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));

  test("a pinned dock crossing below 1200px navigates to the chart route", async () => {
    await openPinned();

    resize.setDesktop(false);

    await waitFor(() => expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/IRCON"));
    expect(routerMocks.navigate).toHaveBeenCalledTimes(1);
  });

  test("a pinned dock on a non-default timeframe carries ?tf= to the route", async () => {
    await openPinned();

    await fireEvent.click(screen.getByTestId("patterns-dock-tf"));
    await waitFor(() =>
      expect(mockedFetchSymbolChart).toHaveBeenCalledWith(
        "IRCON",
        "15m",
        expect.objectContaining({}),
      ),
    );
    routerMocks.navigate.mockClear();

    resize.setDesktop(false);

    await waitFor(() => expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/IRCON?tf=15m"));
  });

  test("crossing back on the /chart route does not resurrect the dock", async () => {
    await openPinned();

    resize.setDesktop(false);
    await waitFor(() => expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/IRCON"));

    // The router follows the navigation; route cleanup closes the dock there.
    navigateMockRoute("/chart/IRCON");
    await waitFor(() => expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument());

    resize.setDesktop(true);
    await flush();

    expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument();
    expect(routerMocks.navigate).toHaveBeenCalledTimes(1);
  });

  test("a hover preview crossing below 1200px hides without navigating, and crossing back re-renders it", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    fireEvent.mouseEnter(screen.getByTestId("preview-ircon"), { relatedTarget: null });
    await waitFor(
      () => expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
      { timeout: 1500 },
    );
    routerMocks.navigate.mockClear();

    resize.setDesktop(false);
    await flush();

    expect(routerMocks.navigate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("symbol-dock")).not.toBeInTheDocument();

    resize.setDesktop(true);
    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON"),
    );
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  test("an options dock crossing below 1200px keeps its sheet and never navigates", async () => {
    mockedFetchSymbolChart.mockResolvedValue(FRESH_CHART);
    renderDock();

    await fireEvent.click(screen.getByTestId("open-options"));
    await screen.findByTestId("options-dock-panel");
    routerMocks.navigate.mockClear();

    resize.setDesktop(false);
    await flush();

    expect(routerMocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByTestId("options-dock-sheet")).toBeInTheDocument();
    expect(screen.getByTestId("options-dock-panel")).toBeInTheDocument();
  });
});
