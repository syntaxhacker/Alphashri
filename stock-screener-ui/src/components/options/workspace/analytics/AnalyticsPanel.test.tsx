// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { __resetAnalytics } from "@/state/optionsAnalytics";
import type { OptionsAnalytics } from "@/api/optionsAnalytics";
import { AnalyticsPanel } from "./AnalyticsPanel";

const fetchAnalytics = vi.fn();
vi.mock("@/api/optionsAnalytics", async () => {
  const actual = await vi.importActual<typeof import("@/api/optionsAnalytics")>(
    "@/api/optionsAnalytics",
  );
  return { ...actual, fetchAnalytics: (...args: unknown[]) => fetchAnalytics(...args) };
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

beforeEach(() => {
  vi.clearAllMocks();
  __resetAnalytics();
  fetchAnalytics.mockImplementation(async () => payload());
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
    await waitFor(() => expect(fetchAnalytics).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("analytics-workspace-tab-iv"));
    fireEvent.click(screen.getByTestId("analytics-workspace-tab-skew"));
    expect(fetchAnalytics).toHaveBeenCalledTimes(1);
  });

  it("shows one loading line while the IV panels wait for data", () => {
    fetchAnalytics.mockImplementation(() => new Promise(() => undefined));
    renderAnalytics();
    fireEvent.click(screen.getByTestId("analytics-workspace-tab-iv"));
    expect(screen.getByTestId("analytics-workspace-loading")).toHaveTextContent("Loading analytics");
    expect(screen.queryByTestId("analytics-term")).not.toBeInTheDocument();
  });

  it("shows one error line with a retry", async () => {
    fetchAnalytics.mockRejectedValueOnce(new Error("Analytics unavailable"));
    renderAnalytics();
    await waitFor(() =>
      expect(screen.getByTestId("analytics-workspace-error")).toHaveTextContent("Analytics unavailable"),
    );
    fireEvent.click(withinErrorRetry());
    await waitFor(() => expect(fetchAnalytics).toHaveBeenCalledTimes(2));
  });

  it.each([30, 7, 1])("names the what-if DTE horizon in days (%i)", (days) => {
    renderWithProviders(() => (
      <AnalyticsPanel symbol="NIFTY" dteYears={days / 365} />
    ));
    fireEvent.click(screen.getByTestId("analytics-workspace-tab-positioning"));
    expect(screen.getByTestId("analytics-workspace-dte-label")).toHaveTextContent(
      `Prob · what-if DTE ${days}d`,
    );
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
    expect(chartSlot.className).toContain("min-h-[220px]");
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
    expect(chartSlot.className).toContain("min-h-[220px]");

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

function withinErrorRetry(): HTMLElement {
  return screen.getByTestId("workspace-state-action");
}
