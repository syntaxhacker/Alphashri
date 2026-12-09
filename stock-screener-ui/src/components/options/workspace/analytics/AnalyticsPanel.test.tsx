// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { createSignal } from "solid-js";
import { __resetAnalytics } from "@/state/optionsAnalytics";
import type { DockLeg } from "@/state/optionsDock";
import type { OptionsAnalytics } from "@/api/optionsAnalytics";
import { AnalyticsPanel } from "./AnalyticsPanel";

// Mock the store, not the wire: the legs-forwarding contract under test is
// the `loadAnalytics(symbol, legs)` call itself.
const storeMocks = vi.hoisted(() => ({
  loadAnalytics: vi.fn(),
  refreshAnalytics: vi.fn(),
  setState: null as ((partial: Record<string, unknown>) => void) | null,
}));
vi.mock("@/state/optionsAnalytics", async () => {
  const { createStore } = await import("solid-js/store");
  const [state, setState] = createStore({
    symbol: null as string | null,
    status: "idle" as string,
    error: null as { kind: string; message: string } | null,
    data: null as OptionsAnalytics | null,
    refreshing: false,
  });
  storeMocks.setState = setState as (partial: Record<string, unknown>) => void;
  return {
    loadAnalytics: (...args: unknown[]) => storeMocks.loadAnalytics(...args),
    refreshAnalytics: (...args: unknown[]) => storeMocks.refreshAnalytics(...args),
    optionsAnalyticsState: state,
    __resetAnalytics: () =>
      setState({ symbol: null, status: "idle", error: null, data: null, refreshing: false }),
  };
});

const chartStub = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), on: vi.fn() };
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: vi.fn(() => chartStub) })),
}));

function payload(): OptionsAnalytics {
  return {
    symbol: "NIFTY",
    spot: 24000,
    asOf: null,
    quotesLive: true,
    expiries: [
      {
        date: "2026-11-19",
        dte: 3,
        atmIv: 12.4,
        rr25: null,
        bf25: null,
        slope: null,
        fitR2: null,
        points: [{ strike: 24000, iv: 12.4, delta: 0.5, oi: 100, moneyness: null }],
      },
      {
        date: "2026-11-26",
        dte: 10,
        atmIv: 11.9,
        rr25: null,
        bf25: null,
        slope: null,
        fitR2: null,
        points: [{ strike: 24000, iv: 11.9, delta: 0.5, oi: 100, moneyness: null }],
      },
    ],
    term: [],
    surface: { strikes: [24000], expiries: ["2026-11-19", "2026-11-26"], iv: [[12.4], [11.9]], missing: [] },
    levels: {
      callWall: null,
      putWall: null,
      maxPain: 24000,
      gex: { support: null, resistance: null, fuelUp: null, fuelDown: null },
    },
    probability: {
      model: "flat lognormal",
      flatPop: 0.6,
      skewPop: 0.58,
      expectedPnl: -10,
      sigma: 390,
      density: [],
      quantiles: { p05: null, p25: null, p50: null, p75: null, p95: null },
      cone: [],
    },
    warnings: [],
  };
}

function renderAnalytics() {
  return renderWithProviders(() => (
    <AnalyticsPanel
      symbol="NIFTY"
      spot={24000}
      atmIv={12.4}
      expiry="2026-11-26"
      dteYears={7 / 365}
    />
  ));
}

let makePayload: () => OptionsAnalytics = payload;

function paintReady() {
  const data = makePayload();
  storeMocks.setState?.({ symbol: "NIFTY", status: "ready", error: null, data, refreshing: false });
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  makePayload = payload;
  __resetAnalytics();
  storeMocks.loadAnalytics.mockImplementation(async () => paintReady());
  storeMocks.refreshAnalytics.mockImplementation(async () => paintReady());
});

afterEach(() => {
  cleanup();
  __resetAnalytics();
});

describe("AnalyticsPanel", () => {
  it("switches one tab set between the reused skew, IV and positioning panels", async () => {
    renderAnalytics();
    expect(screen.getByTestId("analytics-smile")).toBeInTheDocument();
    expect(screen.getByTestId("analytics-workspace-tab-skew")).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByTestId("analytics-workspace-tab-positioning"));
    expect(screen.getByTestId("analytics-prob")).toBeInTheDocument();
    expect(screen.queryByTestId("analytics-smile")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("analytics-workspace-tab-iv"));
    await waitFor(() => expect(screen.getByTestId("analytics-term")).toBeInTheDocument());
    expect(screen.getByTestId("analytics-surface")).toBeInTheDocument();
    expect(screen.getByTestId("analytics-workspace-tab-iv")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("analytics-workspace-tablist").querySelectorAll('[role="tab"]')).toHaveLength(3);
  });

  it("fetches once and reuses the shared analytics store across tabs", async () => {
    renderAnalytics();
    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1));
    expect(storeMocks.loadAnalytics).toHaveBeenCalledWith("NIFTY", undefined);
    fireEvent.click(screen.getByTestId("analytics-workspace-tab-iv"));
    fireEvent.click(screen.getByTestId("analytics-workspace-tab-skew"));
    expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1);
  });

  it("shows one loading line while the IV panels wait for data", () => {
    storeMocks.loadAnalytics.mockImplementation(() => new Promise(() => undefined));
    renderAnalytics();
    fireEvent.click(screen.getByTestId("analytics-workspace-tab-iv"));
    expect(screen.getByTestId("analytics-workspace-loading")).toHaveTextContent("Loading analytics");
    expect(screen.queryByTestId("analytics-term")).not.toBeInTheDocument();
  });

  it("shows one error line with a retry", async () => {
    storeMocks.loadAnalytics.mockImplementationOnce(async () => {
      storeMocks.setState?.({
        symbol: "NIFTY",
        status: "error",
        error: { kind: "unknown", message: "Analytics unavailable" },
        data: null,
        refreshing: false,
      });
      return null;
    });
    renderAnalytics();
    await waitFor(() =>
      expect(screen.getByTestId("analytics-workspace-error")).toHaveTextContent("Analytics unavailable"),
    );
    fireEvent.click(withinErrorRetry());
    await waitFor(() => expect(storeMocks.refreshAnalytics).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId("analytics-workspace-error")).not.toBeInTheDocument());
  });

  it.each([30, 7, 1])("names the what-if DTE horizon in days (%i)", (days) => {
    renderWithProviders(() => (
      <AnalyticsPanel symbol="NIFTY" dteYears={days / 365} />
    ));
    fireEvent.click(screen.getByTestId("analytics-workspace-tab-positioning"));
    const dteLabel = screen.getByTestId("analytics-workspace-dte-label");
    expect(dteLabel).toHaveTextContent(`Prob · what-if DTE ${days}d`);
    // pb-2 separates the DOM title from the canvas legend row under it.
    expect(dteLabel.className).toContain("pb-2");
  });

  it("wires the active tab to a reachable tabpanel", () => {
    renderAnalytics();
    const tab = screen.getByTestId("analytics-workspace-tab-skew");
    const panel = screen.getByTestId("analytics-workspace-content");

    expect(tab).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveAttribute("role", "tabpanel");
    expect(panel).toHaveAttribute("tabindex", "0");
    expect(panel).toHaveAttribute("aria-labelledby", tab.id);
    expect(document.getElementById(tab.getAttribute("aria-controls")!)).toBe(panel);
    expect(document.getElementById(panel.getAttribute("aria-labelledby")!)).toBe(tab);
  });

  it("retargets the tabpanel when the active tab changes", () => {
    renderAnalytics();
    const panel = screen.getByTestId("analytics-workspace-content");
    const skew = screen.getByTestId("analytics-workspace-tab-skew");
    const iv = screen.getByTestId("analytics-workspace-tab-iv");

    fireEvent.click(iv);
    expect(iv).toHaveAttribute("aria-selected", "true");
    expect(iv).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveAttribute("aria-labelledby", iv.id);
    expect(document.getElementById(panel.getAttribute("aria-labelledby")!)).toBe(iv);
    expect(document.getElementById(iv.getAttribute("aria-controls")!)).toBe(panel);
    expect(skew).toHaveAttribute("id", "analytics-tab-skew");
    expect(skew).toHaveAttribute("aria-controls", "analytics-panel-skew");

    fireEvent.keyDown(screen.getByTestId("analytics-workspace-tablist"), { key: "ArrowLeft" });
    expect(panel).toHaveAttribute("aria-labelledby", skew.id);
    expect(document.getElementById(panel.getAttribute("aria-labelledby")!)).toBe(skew);
  });

  it.each([1600, 390])("fills the workspace height at %ipx and keeps the chart floor", (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    renderAnalytics();

    const wrap = screen.getByTestId("analytics-workspace-content-wrap");
    expect(wrap.className).toContain("h-full");
    expect(wrap.className).toContain("flex-1");
    expect(wrap.className).toContain("min-h-0");
    expect(wrap.className).toContain("min-w-0");
    expect(wrap.className).toContain("flex-col");
    expect(wrap.className).not.toContain("overflow-hidden");

    const panel = screen.getByTestId("analytics-workspace-content");
    expect(panel.parentElement).toBe(wrap);

    const chartSlot = screen.getByTestId("smile-chart-slot");
    expect(chartSlot.className).toContain("min-h-[160px]");
    expect(chartSlot.className).not.toContain("overflow-hidden");
    expect(panel.contains(chartSlot)).toBe(true);
  });

  it("keeps the smile footer reachable in the narrow scrollable tabpanel", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    renderAnalytics();

    const panel = screen.getByTestId("analytics-workspace-content");
    expect(panel.className).toContain("overflow-y-auto");
    expect(panel.className).toContain("overflow-x-hidden");
    expect(panel.className).toContain("lg:overflow-hidden");

    const chartSlot = screen.getByTestId("smile-chart-slot");
    expect(chartSlot.className).toContain("min-h-[160px]");

    const footer = screen.getByTestId("smile-footer");
    expect(panel.contains(footer)).toBe(true);
    for (const metric of [
      "smile-metric-atm",
      "smile-metric-rr",
      "smile-metric-wings",
      "smile-metric-max-pain",
    ]) {
      expect(footer.contains(screen.getByTestId(metric))).toBe(true);
    }
    for (const banned of ["w-screen", "min-w-screen", "100vw", "overflow-x-scroll"]) {
      expect(panel.className).not.toContain(banned);
    }
  });

  it.each([1600, 390])("keeps a single scrolling tab strip at %ipx", (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const { container } = renderWithProviders(() => <AnalyticsPanel symbol="NIFTY" />);
    const root = screen.getByTestId("workspace-analytics");
    const strip = screen.getByTestId("analytics-workspace-tablist");

    expect(root.className).toContain("min-h-0");
    expect(root.className).toContain("min-w-0");
    expect(strip.className).toContain("overflow-x-auto");
    for (const node of Array.from(container.querySelectorAll("*"))) {
      const cls = node.getAttribute("class") ?? "";
      for (const banned of ["w-screen", "min-w-screen", "100vw", "overflow-x-scroll"]) {
        expect(cls, `<${node.tagName} class="${cls}">`).not.toContain(banned);
      }
    }
  });
});

const pricedLeg: DockLeg = {
  key: "2026-11-26|CE|24000",
  expiry: "2026-11-26",
  side: "buy",
  type: "CE",
  strike: 24000,
  premium: 120,
  lots: 1,
  lotSize: 75,
};

describe("AnalyticsPanel legs-aware fetch", () => {
  it("forwards the real priced legs into the analytics load", async () => {
    renderWithProviders(() => (
      <AnalyticsPanel symbol="NIFTY" legs={[pricedLeg]} expiry="2026-11-26" />
    ));
    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledWith("NIFTY", [pricedLeg]));
    expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1);
  });

  it("falls back to a leg-free load when any leg has no entry premium", async () => {
    const unpriced: DockLeg = { ...pricedLeg, key: "2026-11-26|PE|23800", type: "PE", strike: 23800, premium: 0 };
    renderWithProviders(() => (
      <AnalyticsPanel symbol="NIFTY" legs={[pricedLeg, unpriced]} expiry="2026-11-26" />
    ));
    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledWith("NIFTY", undefined));
    expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1);
  });

  // D1: backend POP is per-expiry over that expiry's dated subset while the
  // chart prices every leg — a basket dated outside the selected expiry must
  // load leg-free so ProbPanel keeps its labelled local fallback.
  it("loads leg-free when dated legs span multiple expiries", async () => {
    const earlier: DockLeg = {
      ...pricedLeg,
      key: "2026-11-19|PE|23800",
      expiry: "2026-11-19",
      type: "PE",
      strike: 23800,
    };
    renderWithProviders(() => (
      <AnalyticsPanel symbol="NIFTY" legs={[pricedLeg, earlier]} expiry="2026-11-26" />
    ));
    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledWith("NIFTY", undefined));
    expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1);
  });

  it("sends the basket when every dated leg matches the selected expiry", async () => {
    const second: DockLeg = { ...pricedLeg, key: "2026-11-26|PE|23800", type: "PE", strike: 23800 };
    renderWithProviders(() => (
      <AnalyticsPanel symbol="NIFTY" legs={[pricedLeg, second]} expiry="2026-11-26" />
    ));
    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledWith("NIFTY", [pricedLeg, second]));
    expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1);
  });

  it("sends undated legs alongside selected-expiry dated legs", async () => {
    // expiry:"" is dropped by projectAnalyticsLegs on the wire (undated).
    const undated: DockLeg = { ...pricedLeg, key: "|CE|23800", expiry: "", strike: 23800 };
    renderWithProviders(() => (
      <AnalyticsPanel symbol="NIFTY" legs={[undated, pricedLeg]} expiry="2026-11-26" />
    ));
    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledWith("NIFTY", [undated, pricedLeg]));
    expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1);
  });

  it("re-fetches after the debounce when the basket changes", async () => {
    const [basket, setBasket] = createSignal<DockLeg[]>([pricedLeg]);
    renderWithProviders(() => <AnalyticsPanel symbol="NIFTY" legs={basket()} expiry="2026-11-26" />);
    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1));

    setBasket([{ ...pricedLeg, premium: 130 }]);
    // Debounce: the edit alone must not fire a request synchronously.
    expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(2));
    expect(storeMocks.loadAnalytics).toHaveBeenLastCalledWith("NIFTY", [{ ...pricedLeg, premium: 130 }]);
  });

  it("switching expiry mid-session flips a same-expiry basket to leg-free without remount", async () => {
    const [selectedExpiry, setSelectedExpiry] = createSignal("2026-11-26");
    renderWithProviders(() => (
      <AnalyticsPanel symbol="NIFTY" legs={[pricedLeg]} expiry={selectedExpiry()} />
    ));
    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1));
    expect(storeMocks.loadAnalytics).toHaveBeenNthCalledWith(1, "NIFTY", [pricedLeg]);

    setSelectedExpiry("2026-11-19");
    // Debounce: the flip alone must not fire a request synchronously.
    expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(2));
    expect(storeMocks.loadAnalytics).toHaveBeenNthCalledWith(2, "NIFTY", undefined);

    setSelectedExpiry("2026-11-26");
    expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(2);

    await waitFor(() => expect(storeMocks.loadAnalytics).toHaveBeenCalledTimes(3));
    expect(storeMocks.loadAnalytics).toHaveBeenNthCalledWith(3, "NIFTY", [pricedLeg]);
  });

  it("shows the selected expiry's backend probability over the front expiry's", async () => {
    makePayload = () => {
      const base = payload();
      return {
        ...base,
        expiries: base.expiries.map((entry) =>
          entry.date === "2026-11-26"
            ? { ...entry, probability: { ...base.probability, sigma: 640 } }
            : entry,
        ),
      };
    };
    renderWithProviders(() => (
      <AnalyticsPanel
        symbol="NIFTY"
        spot={24000}
        atmIv={12.4}
        expiry="2026-11-26"
        dteYears={7 / 365}
        legs={[pricedLeg]}
      />
    ));
    fireEvent.click(screen.getByTestId("analytics-workspace-tab-positioning"));
    await waitFor(() =>
      expect(screen.getByTestId("prob-metric-sigma-value")).toHaveTextContent(/640/),
    );
  });
});

function withinErrorRetry(): HTMLElement {
  return screen.getByTestId("workspace-state-action");
}
