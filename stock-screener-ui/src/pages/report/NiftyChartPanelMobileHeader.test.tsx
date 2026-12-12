// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { UIProvider } from "@/ui";
import { CHART_HEADER_METRICS } from "./NiftyChartPanel";
import { computeFeedView, FEED_CLOSED_TITLE } from "./NiftyChartPanel.annotations";
import { REPORT_FONT } from "./reportTokens";

const env = vi.hoisted(() => ({
  mobile: false,
  resizeCallbacks: [] as Array<(entries: Array<{ target: Element; contentRect: { width: number } }>) => void>,
}));

vi.mock("@/components/chart/TradingViewChart", () => ({
  TradingViewChart: () => <div data-testid="tradingview-chart" />,
}));
vi.mock("@/hooks/useFyersTickStream", () => ({
  useFyersTickStream: () => ({
    isLive: () => false,
    isReconnecting: () => false,
    isMarketClosed: () => false,
    isDisconnected: () => false,
    lastTick: () => null,
  }),
}));
vi.mock("./useNiftyPatternScan", () => ({
  PATTERN_LOOKBACK_BARS: 40,
  useNiftyPatternScan: () => ({
    state: () => ({ status: "idle", hits: [], tf: "1m", dataThrough: null, message: "" }),
    scan: () => {},
  }),
}));

const { NiftyChartPanel: Panel } = await import("./NiftyChartPanel");

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: query.includes("max-width: 600px") ? env.mobile : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
  Object.defineProperty(window, "ResizeObserver", {
    writable: true,
    value: class {
      constructor(
        callback: (entries: Array<{ target: Element; contentRect: { width: number } }>) => void,
      ) {
        env.resizeCallbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
});

afterEach(() => {
  cleanup();
  env.mobile = false;
  env.resizeCallbacks = [];
  window.localStorage.clear();
});

function setContainerWidth(width: number) {
  for (const callback of env.resizeCallbacks) {
    callback([{ target: document.body, contentRect: { width } }]);
  }
}

const report = {
  mode: "live",
  date: "2026-10-12",
  expiry: "weekly",
  spot: 25_750,
  ohlc: { open: 25_600, high: 25_800, low: 25_550, close: 25_750 },
  pcrOi: 1.1,
  pcrVol: 0.9,
  maxPain: 25_700,
  strikes: [],
  walls: null,
  gex: null,
  candles: [
    { time: "2026-10-12T09:15:00", open: 25_600, high: 25_650, low: 25_580, close: 25_620 },
    { time: "2026-10-12T09:16:00", open: 25_620, high: 25_680, low: 25_600, close: 25_640 },
  ],
} as any;

function mount() {
  return render(() => (
    <UIProvider>
      <Panel report={report} mode="live" view="chart" onExpand={() => {}} />
    </UIProvider>
  ));
}

describe("NiftyChartPanel — header controls (desktop arm)", () => {
  test("desktop keeps the original single control row", () => {
    env.mobile = false;
    mount();
    expect(screen.queryByTestId("nifty-chart-controls-mobile")).not.toBeInTheDocument();
    for (const id of ["nifty-chart-source", "nifty-tf-toggle", "nifty-chart-size", "nifty-patterns-scan", "nifty-chart-expand"]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
  });
});

describe("NiftyChartPanel — expand button accessible name", () => {
  test("names itself in text with no visible text glyph (axe label-content-name)", () => {
    env.mobile = false;
    mount();
    const button = screen.getByTestId("nifty-chart-expand");
    const label = button.getAttribute("aria-label");
    expect(label).toBe("Expand chart fullscreen");
    expect(button.getAttribute("title")?.startsWith(label!)).toBe(true);
    expect(button.textContent?.trim()).toBe("");
    const icon = button.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute("aria-hidden", "true");
    // Four diagonal arrowheads merge into a speck at 14px; corner brackets
    // at 16px (inside the 20px button's 24px hit floor) stay readable.
    expect(icon).toHaveAttribute("width", "16");
    expect(icon!.querySelector("path")?.getAttribute("d")).toBe("M9 4H4v5M15 4h5v5M15 20h5v-5M9 20H4v-5");
  });
});

describe("NiftyChartPanel — renamed control keyboard parity", () => {
  test("the chart-options control keeps focus and reports both states by content", () => {
    env.mobile = true;
    mount();
    const more = screen.getByTestId("nifty-chart-controls-more");
    more.focus();
    expect(document.activeElement).toBe(more);
    expect(more).toHaveTextContent("CHART OPTIONS");
    fireEvent.click(more);
    expect(more).toHaveTextContent("HIDE OPTIONS");
  });
});

describe("NiftyChartPanel — feed label in the header", () => {
  test("every feed state is a whole single word, not a clipped two-word badge", () => {
    const states = [
      computeFeedView(true, true, false, false, false),
      computeFeedView(true, false, true, false, false),
      computeFeedView(true, false, false, true, false),
      computeFeedView(true, false, false, false, true),
      computeFeedView(true, false, false, false, false),
    ];
    expect(states.map((s) => s?.label)).toEqual(["LIVE", "RECON", "CLOSED", "OFFLINE", "LINK…"]);
    for (const state of states) {
      expect(state?.title).toContain("Fyers tick feed");
      expect(state?.label).not.toContain("FYERS ");
    }
    expect(computeFeedView(false, false, false, false, false)).toBeNull();
  });

  test("the bell outranks a still-connected socket: closed reads CLOSED, open reads LIVE", () => {
    const closedWithLiveSocket = computeFeedView(true, true, false, true, false);
    expect(closedWithLiveSocket?.state).toBe("market-closed");
    expect(closedWithLiveSocket?.label).toBe("CLOSED");
    expect(closedWithLiveSocket?.title).toBe(FEED_CLOSED_TITLE);

    const openWithLiveSocket = computeFeedView(true, true, false, false, false);
    expect(openWithLiveSocket?.state).toBe("live");
    expect(openWithLiveSocket?.label).toBe("LIVE");
    expect(openWithLiveSocket?.title).toContain("Fyers tick feed");
  });
});

describe("NiftyChartPanel — header hierarchy and spacing", () => {
  test("the title is the primary step and the feed badge is secondary metadata", () => {
    env.mobile = true;
    mount();

    expect(CHART_HEADER_METRICS.titleSize).toBe(REPORT_FONT.value);
    expect(CHART_HEADER_METRICS.metaSize).toBe(REPORT_FONT.micro);
    expect(CHART_HEADER_METRICS.gap).toBeGreaterThanOrEqual(8);

    const title = screen.getByTestId("nifty-chart-title");
    expect(title).toHaveAttribute("data-header-role", "title");
    expect(title).toHaveStyle({
      "font-size": `${CHART_HEADER_METRICS.titleSize}px`,
      "font-weight": "800",
      "margin-right": `${CHART_HEADER_METRICS.gap}px`,
    });
    expect(title.style.letterSpacing).not.toBe("");
    expect(title.style.textOverflow).not.toBe("ellipsis");
    expect(title).not.toHaveClass("truncate");
    expect(title).toHaveTextContent("NIFTY chart");

    // The feed label stays whole: no mid-word ellipsis, only the glyph its
    // "connecting" state itself prints.
    const feed = screen.getByTestId("nifty-fyers-feed");
    expect(feed).toHaveStyle({ "font-size": `${CHART_HEADER_METRICS.metaSize}px` });
    expect(feed).toHaveTextContent("LINK…");
    expect(feed.style.textOverflow).not.toBe("ellipsis");
  });

  test("desktop uses one compact 8px row with a source/secondary divider", () => {
    env.mobile = false;
    mount();

    const panel = screen.getByTestId("nifty-chart-panel");
    expect(panel.className).toContain("[&>div:first-child]:gap-x-2");
    const row = screen.getByTestId("nifty-chart-controls-desktop");
    expect(row).toHaveStyle({ gap: `${CHART_HEADER_METRICS.gap}px` });
    const divider = row.children[1] as HTMLElement;
    expect(divider).toHaveAttribute("aria-hidden", "true");
    expect(divider.className).toContain("w-px");
    expect(divider.className).toContain("bg-fin-border");
  });

});

describe("NiftyChartPanel — narrow container header (desktop arm)", () => {
  test("the desktop header also collapses its caption when the window is narrow", () => {
    env.mobile = false;
    mount();
    const more = screen.getByTestId("nifty-chart-controls-more-desktop");
    expect(more).toHaveTextContent("CHART OPTIONS");

    setContainerWidth(216);
    expect(more).toHaveTextContent("⋯");
    expect(more).toHaveAttribute("aria-label", "Chart options");
    expect(more).toHaveAttribute("title", "Chart options");
  });
});
