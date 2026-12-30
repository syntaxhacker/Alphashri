// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { AbnormalRadarPage } from "./AbnormalRadarPage";
import type {
  AbnormalItem,
  AbnormalPlaybook,
  AbnormalScanResponse,
  AbnormalSeverity,
} from "@/api/abnormalRadar";

const mocks = vi.hoisted(() => ({
  fetchScan: vi.fn(),
  fetchEvents: vi.fn(),
  fetchPlaybook: vi.fn(),
}));

// Only the network module and the chart wrapper are mocked; the page, table,
// filters and playbook panel are the real composed components.
vi.mock("@/api/abnormalRadar", () => ({
  fetchAbnormalScan: (...args: unknown[]) => mocks.fetchScan(...args),
  fetchAbnormalEvents: (...args: unknown[]) => mocks.fetchEvents(...args),
  fetchAbnormalPlaybook: (...args: unknown[]) => mocks.fetchPlaybook(...args),
}));

vi.mock("@/components/charts/EChartsHost", () => ({
  EChartsHost: (props: { "data-testid"?: string; label?: string }) => (
    <div data-testid={props["data-testid"] ?? "echarts-host"} role="img" aria-label={props.label ?? ""} />
  ),
}));

const AS_OF = "2026-12-30T13:51:42.707+05:30";

function item(overrides: Partial<AbnormalItem> = {}): AbnormalItem {
  return {
    symbol: "CUPID",
    instrument_key: "NSE_EQ|INE509F01029",
    score: 80,
    severity: "critical",
    state: "active",
    tags: ["abnormal_circuit_lock", "abnormal_queue_imbalance"],
    title: "CUPID lower circuit lock at ₹273",
    change_pct: -28.03,
    ltp: 273.0,
    circuit_status: "lower",
    buy_share_ratio: 0.0,
    evidence: {},
    caveats: [],
    source: "upstox_v3_quotes",
    as_of: AS_OF,
    delayed: true,
    ...overrides,
  };
}

function scanResponse(items: AbnormalItem[]): AbnormalScanResponse {
  return {
    status: "ok",
    as_of: AS_OF,
    session_date: "2026-12-30",
    market_state: "open",
    source: "upstox_v3_quotes",
    latency_seconds: 1.2,
    delayed: items.some((row) => row.delayed),
    count: items.length,
    items,
  };
}

function playbookResponse(symbol: string): AbnormalPlaybook {
  return {
    status: "ok",
    symbol,
    as_of: AS_OF,
    session_date: "2026-12-30",
    quote: null,
    timeline: [],
    depth: {},
    derivatives: {},
    catalyst: [],
    linked_names: [],
    levels: {},
    assessment: {
      score: 80,
      severity: "critical" as AbnormalSeverity,
      tags: ["circuit_lock"],
      caveats: [],
    },
    source: "upstox_v3_quotes",
    delayed: true,
  };
}

const renderPage = () => render(() => <UIProvider><AbnormalRadarPage /></UIProvider>);

/** A promise whose resolution the test controls, for loading/abort checks. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  (window as unknown as { __E2E_MOCK_MARKET_OPEN__?: boolean }).__E2E_MOCK_MARKET_OPEN__ = true;
  mocks.fetchScan.mockReset();
  mocks.fetchEvents.mockReset();
  mocks.fetchPlaybook.mockReset();
  mocks.fetchScan.mockImplementation(async () => scanResponse([item()]));
  mocks.fetchPlaybook.mockImplementation(async (symbol: string) => playbookResponse(symbol));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (window as unknown as { __E2E_MOCK_MARKET_OPEN__?: boolean }).__E2E_MOCK_MARKET_OPEN__;
});

describe("AbnormalRadarPage (composed)", () => {
  test("renders the loaded scan in the shared table with IST source/delay footer", async () => {
    renderPage();
    expect(await screen.findByTestId("abnormal-radar-table")).toBeInTheDocument();
    expect(screen.getByTestId("abnormal-radar-panel")).toBeInTheDocument();
    expect(screen.getByTestId("abnormal-row-CUPID")).toBeInTheDocument();
    expect(screen.getByTestId("abnormal-severity-critical")).toHaveTextContent("Critical");
    expect(screen.getByTestId("abnormal-symbol-CUPID")).toHaveTextContent("CUPID");
    expect(screen.getByTestId("abnormal-tags-CUPID")).toHaveTextContent("Circuit lock");
    expect(screen.getByTestId("abnormal-tags-CUPID")).toHaveTextContent("Queue imbalance");
    expect(screen.getByTestId("abnormal-circuit-CUPID")).toHaveTextContent("Lower circuit");
    expect(screen.getByTestId("abnormal-footer-source")).toHaveTextContent("Source: upstox_v3_quotes");
    expect(screen.getByTestId("abnormal-footer-delay")).toHaveTextContent("delayed: yes");
    expect(screen.getByTestId("abnormal-footer-as-of")).toHaveTextContent("Wed 13:51 IST");
    expect(screen.getByTestId("abnormal-stat-flagged")).toHaveTextContent("1");
    expect(screen.getByTestId("abnormal-source-footer")).toBeInTheDocument();
    expect(screen.getByTestId("abnormal-toolbar")).toBeInTheDocument();
    expect(screen.getByTestId("abnormal-active-filters-empty")).toBeInTheDocument();
  });

  test("shows the loading state before the first scan resolves", async () => {
    const pending = deferred<AbnormalScanResponse>();
    mocks.fetchScan.mockReturnValueOnce(pending.promise);
    renderPage();
    expect(await screen.findByTestId("abnormal-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("abnormal-radar-table")).not.toBeInTheDocument();
    pending.resolve(scanResponse([item()]));
    await waitFor(() => expect(screen.queryByTestId("abnormal-loading")).not.toBeInTheDocument());
    expect(await screen.findByTestId("abnormal-row-CUPID")).toBeInTheDocument();
  });

  test("shows an error with retry when the scan fails", async () => {
    mocks.fetchScan.mockRejectedValueOnce(new Error("Upstream quote feed unavailable"));
    renderPage();
    expect(await screen.findByTestId("abnormal-error")).toHaveTextContent("Upstream quote feed unavailable");
    mocks.fetchScan.mockImplementationOnce(async () => scanResponse([item()]));
    fireEvent.click(screen.getByTestId("abnormal-error-retry"));
    await waitFor(() => expect(mocks.fetchScan).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("abnormal-row-CUPID")).toBeInTheDocument();
  });

  test("shows the empty state when the scan has no items", async () => {
    mocks.fetchScan.mockResolvedValueOnce(scanResponse([]));
    renderPage();
    expect(await screen.findByTestId("abnormal-empty")).toHaveTextContent("No abnormal activity");
    expect(screen.queryByTestId("abnormal-row-CUPID")).not.toBeInTheDocument();
  });

  test("changes severity through the selector and clears the active chip", async () => {
    renderPage();
    expect(await screen.findByTestId("abnormal-row-CUPID")).toBeInTheDocument();
    const select = within(screen.getByTestId("abnormal-severity-select")).getByRole("combobox");
    fireEvent.input(select, { target: { value: "critical" } });
    await waitFor(() =>
      expect(mocks.fetchScan).toHaveBeenLastCalledWith(
        expect.objectContaining({ severity: "critical", signal: expect.any(AbortSignal) }),
      ),
    );
    expect(await screen.findByTestId("abnormal-severity-chip")).toHaveTextContent("Severity: Critical");
    fireEvent.click(screen.getByTestId("abnormal-clear-filters"));
    await waitFor(() =>
      expect(mocks.fetchScan.mock.calls.at(-1)?.[0]).not.toHaveProperty("severity"),
    );
    await waitFor(() => expect(screen.queryByTestId("abnormal-severity-chip")).not.toBeInTheDocument());
  });

  test("row click opens the real playbook panel and Close dismisses it", async () => {
    renderPage();
    const row = await screen.findByTestId("abnormal-row-CUPID");
    fireEvent.click(row);
    expect(await screen.findByTestId("abnormal-playbook-host")).toBeInTheDocument();
    expect(await screen.findByTestId("abnormal-playbook-panel")).toHaveTextContent("CUPID");
    expect(mocks.fetchPlaybook).toHaveBeenCalledWith("CUPID", expect.any(AbortSignal));
    fireEvent.click(screen.getByRole("button", { name: "Close playbook" }));
    await waitFor(() => expect(screen.queryByTestId("abnormal-playbook-host")).not.toBeInTheDocument());
    expect(screen.queryByTestId("abnormal-playbook-panel")).not.toBeInTheDocument();
  });

  test("aborts the in-flight scan on unmount", async () => {
    const pending = deferred<AbnormalScanResponse>();
    mocks.fetchScan.mockReturnValueOnce(pending.promise);
    const { unmount } = renderPage();
    await waitFor(() => expect(mocks.fetchScan).toHaveBeenCalledTimes(1));
    const signal = mocks.fetchScan.mock.calls[0][0].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
    // A late response after unmount must not throw or paint anything.
    pending.resolve(scanResponse([item()]));
    await Promise.resolve();
  });

  test("polls every 30s while the market is open and stops after close", async () => {
    vi.useFakeTimers();
    renderPage();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.fetchScan).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mocks.fetchScan).toHaveBeenCalledTimes(2);
    // 17:30 IST is past the 15:30 close, so the real holiday/session gate closes.
    delete (window as unknown as { __E2E_MOCK_MARKET_OPEN__?: boolean }).__E2E_MOCK_MARKET_OPEN__;
    vi.setSystemTime(new Date("2026-12-30T12:00:00Z"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.fetchScan).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("abnormal-market-status")).toHaveTextContent("Market closed · snapshot only");
  });
});
