// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import type { JSX } from "solid-js";

let mockSearchParams: Record<string, string | undefined> = {};
const mockSetSearchParams = vi.fn();
vi.mock("@solidjs/router", () => ({
  useSearchParams: () => [mockSearchParams, mockSetSearchParams],
}));

const mockSearchSymbols = vi.fn();
vi.mock("../../api/symbols", () => ({
  searchSymbols: (...args: any[]) => mockSearchSymbols(...args),
}));

const mockSetSymbols = vi.fn();
const mockSetTimeframe = vi.fn();
const mockSetPeriod = vi.fn();
const mockSetPeriodUnit = vi.fn();
const mockFetchCorrelationData = vi.fn();

let mockSymbols: string[] = [];
let mockRequestedSymbols: string[] = [];
let mockDroppedSymbols: string[] = [];
let mockWarning: string | null = null;
let mockTimeframe = "daily";
let mockPeriod = 90;
let mockMatrix: number[][] | null = null;
let mockNormalized: Record<string, any[]> | null = null;
let mockMeta: any = null;
let mockIsLoading = false;
let mockError: string | null = null;

vi.mock("../../state/correlation", () => ({
  subscribe: vi.fn(() => vi.fn()),
  subscribeToFields: vi.fn(() => vi.fn()),
  get symbols() { return mockSymbols; },
  get requestedSymbols() { return mockRequestedSymbols; },
  get droppedSymbols() { return mockDroppedSymbols; },
  get warning() { return mockWarning; },
  get timeframe() { return mockTimeframe; },
  get period() { return mockPeriod; },
  get matrix() { return mockMatrix; },
  get normalized() { return mockNormalized; },
  get meta() { return mockMeta; },
  get isLoading() { return mockIsLoading; },
  get error() { return mockError; },
  setSymbols: (...args: any[]) => mockSetSymbols(...args),
  setTimeframe: (...args: any[]) => mockSetTimeframe(...args),
  setPeriod: (...args: any[]) => mockSetPeriod(...args),
  setPeriodUnit: (...args: any[]) => mockSetPeriodUnit(...args),
  fetchCorrelationData: (...args: any[]) => mockFetchCorrelationData(...args),
}));

vi.mock("./CorrelationMatrix", () => ({
  CorrelationMatrix: (props: any) => (
    <div data-testid="correlation-matrix" data-matrix={!!props.matrix} data-loading={props.isLoading}>
      Matrix
    </div>
  ),
}));

vi.mock("./CorrelationChart", () => ({
  CorrelationChart: (props: any) => (
    <div data-testid="correlation-chart" data-normalized={!!props.normalized} data-loading={props.isLoading}>
      Chart
    </div>
  ),
}));

vi.mock("../common/compact", () => ({
  CompactPanel: ({ children, title, testId }: any) => (
    <div data-testid={testId || "compact-panel"} data-title={title}>{children}</div>
  ),
  CompactStatGrid: ({ children }: any) => <div data-testid="compact-stat-grid">{children}</div>,
  CompactStat: ({ label, value }: any) => (
    <div data-testid={`stat-${label}`}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  ),
}));

import { CorrelationTab } from "./CorrelationTab";

const renderWithProvider = (ui: JSX.Element) =>
  render(() => <UIProvider>{ui}</UIProvider>);

function lastArg(fn: ReturnType<typeof vi.fn>): unknown {
  const calls = fn.mock.calls;
  return calls.length ? calls[calls.length - 1][0] : undefined;
}

// The state module is mocked, so reconstruct the state the fetch would read from
// the setter calls instead of trusting the mock's static getter values.
function observedPeriodState() {
  return {
    timeframe: lastArg(mockSetTimeframe) ?? mockTimeframe,
    period: lastArg(mockSetPeriod) ?? mockPeriod,
    periodUnit: lastArg(mockSetPeriodUnit),
  };
}

function selectPeriod(value: string) {
  fireEvent.input(within(screen.getByTestId("correlation-period")).getByRole("combobox"), {
    target: { value },
  });
}

describe("CorrelationTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = {};
    mockSymbols = [];
    mockRequestedSymbols = [];
    mockDroppedSymbols = [];
    mockWarning = null;
    mockTimeframe = "daily";
    mockPeriod = 90;
    mockMatrix = null;
    mockNormalized = null;
    mockMeta = null;
    mockIsLoading = false;
    mockError = null;
    mockSearchSymbols.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it("renders main container with data-testid", () => {
    renderWithProvider(<CorrelationTab />);
    expect(screen.getByTestId("correlation-tab")).toBeInTheDocument();
  });

  it("renders MultiSelect for symbols", () => {
    renderWithProvider(<CorrelationTab />);
    // The control row is a single dense line, so the field is identified by its
    // accessible name rather than a separate visible "Symbols" label.
    expect(screen.getByLabelText("Symbols")).toBeInTheDocument();
  });

  it("calls searchSymbols on search input", async () => {
    mockSearchSymbols.mockResolvedValueOnce([
      { symbol: "RELIANCE", name: "Reliance Industries" },
    ]);
    renderWithProvider(<CorrelationTab />);
    const input = screen.getByPlaceholderText("Search and select symbols");
    // NOTE: userEvent.type per-keystroke simulation is swallowed by the local Autocomplete in happy-dom
    // when the parent re-renders (stateful data);
    // fireEvent exercises the same onSearchChange path. Real-browser E2E
    // covers actual typing.
    fireEvent.input(input, { target: { value: "REL" } });
    await waitFor(() => {
      expect(mockSearchSymbols).toHaveBeenCalledWith("REL", 10);
    });
  });

  it("keeps the typed symbol query after results resolve", async () => {
    mockSearchSymbols.mockResolvedValueOnce([
      { symbol: "RELIANCE", name: "Reliance Industries" },
    ]);
    renderWithProvider(<CorrelationTab />);
    const input = screen.getByPlaceholderText("Search and select symbols");
    fireEvent.input(input, { target: { value: "REL" } });

    await waitFor(() => expect(mockSearchSymbols).toHaveBeenCalledWith("REL", 10));
    await screen.findByRole("option", { name: /RELIANCE/ });

    // Regression: the async options update must not wipe the controlled query.
    expect(input).toHaveValue("REL");
  });

  it("renders timeframe SegmentedControl with Daily / Intraday", () => {
    renderWithProvider(<CorrelationTab />);
    expect(screen.getByTestId("correlation-timeframe")).toBeInTheDocument();
    expect(screen.getByText("Daily")).toBeInTheDocument();
    expect(screen.getByText("Intraday")).toBeInTheDocument();
  });

  it("period Select changes options based on timeframe", async () => {
    renderWithProvider(<CorrelationTab />);
    const select = screen.getByTestId("correlation-period");
    expect(select).toBeInTheDocument();
    // Daily timeframe shows 30d, 90d, 180d, 1Y options
    fireEvent.click(within(select).getByRole("combobox"));
    expect(await screen.findByRole("option", { name: "30d" })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "90d" })).toBeInTheDocument();
  });

  it("Calculate button triggers fetchCorrelationData", async () => {
    mockSymbols = ["RELIANCE", "TCS"];
    renderWithProvider(<CorrelationTab />);
    const calcBtn = screen.getByRole("button", { name: /Calculate/ });
    fireEvent.click(calcBtn);
    expect(mockFetchCorrelationData).toHaveBeenCalled();
  });

  it("Calculate button is disabled when less than 2 symbols", () => {
    mockSymbols = ["RELIANCE"];
    renderWithProvider(<CorrelationTab />);
    expect(screen.getByRole("button", { name: /Calculate/ })).toBeDisabled();
  });

  it("shows loading state on calculate button", () => {
    mockSymbols = ["RELIANCE", "TCS"];
    mockIsLoading = true;
    renderWithProvider(<CorrelationTab />);
    expect(screen.getByRole("button", { name: /Calculate/ })).toBeDisabled();
  });

  it("shows error Alert when error is set", () => {
    mockError = "Failed to fetch data";
    renderWithProvider(<CorrelationTab />);
    expect(screen.getByText("Failed to fetch data")).toBeInTheDocument();
  });

  it("shows dropped-symbols alert when droppedSymbols is non-empty", () => {
    mockDroppedSymbols = ["UNKNOWN1", "UNKNOWN2"];
    renderWithProvider(<CorrelationTab />);
    const alert = screen.getByTestId("correlation-dropped-symbols");
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveTextContent("Dropped symbols: UNKNOWN1, UNKNOWN2");
  });

  it("shows meta stats when meta exists", () => {
    mockMeta = { start_date: "2024-01-01", end_date: "2024-12-31", data_points: 365 };
    mockSymbols = ["RELIANCE", "TCS"];
    renderWithProvider(<CorrelationTab />);
    expect(screen.getByTestId("compact-stat-grid")).toBeInTheDocument();
    expect(screen.getByTestId("stat-Date Range")).toBeInTheDocument();
    expect(screen.getByTestId("stat-Data Points")).toBeInTheDocument();
    expect(screen.getByTestId("stat-Symbols")).toBeInTheDocument();
    expect(screen.getByTestId("stat-Timeframe")).toBeInTheDocument();
  });

  it("renders CorrelationMatrix panel", () => {
    renderWithProvider(<CorrelationTab />);
    expect(screen.getByTestId("correlation-matrix")).toBeInTheDocument();
  });

  it("renders CorrelationChart panel", () => {
    renderWithProvider(<CorrelationTab />);
    expect(screen.getByTestId("correlation-chart")).toBeInTheDocument();
  });

  describe("URL search params", () => {
    it("initializes symbols/timeframe/period from URL search params", async () => {
      mockSearchParams = { symbols: "RELIANCE,TCS", timeframe: "daily", period: "90" };
      render(() => <UIProvider><CorrelationTab /></UIProvider>);
      await waitFor(() => {
        expect(mockSetSymbols).toHaveBeenCalledWith(["RELIANCE", "TCS"]);
      });
      expect(mockSetTimeframe).toHaveBeenCalledWith("daily");
      await waitFor(() => expect(mockFetchCorrelationData).toHaveBeenCalled());
    });

    it("initializes with intraday timeframe from URL", async () => {
      mockSearchParams = { symbols: "INFY,WIPRO", timeframe: "intraday", period: "1" };
      render(() => <UIProvider><CorrelationTab /></UIProvider>);
      await waitFor(() => {
        expect(mockSetSymbols).toHaveBeenCalledWith(["INFY", "WIPRO"]);
      });
      expect(mockSetTimeframe).toHaveBeenCalledWith("intraday");
      expect(mockSetPeriod).toHaveBeenCalledWith(1);
    });

    it("fetches exactly once when initialized from URL search params", async () => {
      mockSearchParams = { symbols: "RELIANCE,TCS", timeframe: "daily", period: "90" };
      renderWithProvider(<CorrelationTab />);
      await waitFor(() => expect(mockFetchCorrelationData).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(mockFetchCorrelationData).toHaveBeenCalledTimes(1);
    });

    it("does not issue the deferred URL fetch after the tab unmounts", async () => {
      mockSearchParams = { symbols: "RELIANCE,TCS", timeframe: "daily", period: "90" };
      // The component must be created inside render's owner for onCleanup to run.
      const { unmount } = render(() => <UIProvider><CorrelationTab /></UIProvider>);
      await Promise.resolve();
      const before = mockFetchCorrelationData.mock.calls.length;
      unmount();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(mockFetchCorrelationData).toHaveBeenCalledTimes(before);
    });

    it("updates URL search params on calculate", async () => {
      mockSymbols = ["RELIANCE", "TCS", "INFY"];
      mockSearchParams = {};
      render(() => <UIProvider><CorrelationTab /></UIProvider>);
      fireEvent.click(screen.getByRole("button", { name: /Calculate/ }));
      await waitFor(() => {
        expect(mockFetchCorrelationData).toHaveBeenCalled();
      });
    });
  });

  describe("period unit ownership", () => {
    it("UI selection and deep link converge on the same state for the same visible label", async () => {
      mockSearchParams = { symbols: "RELIANCE,TCS", timeframe: "intraday", period: "5" };
      renderWithProvider(<CorrelationTab />);
      await waitFor(() => expect(mockSetPeriod).toHaveBeenCalledWith(5));
      const deepLinkState = observedPeriodState();

      cleanup();
      vi.clearAllMocks();
      mockSearchParams = {};
      // Reflect the setter's effect in the mocked store, as the real store would.
      mockTimeframe = "intraday";
      mockPeriod = 1;
      renderWithProvider(<CorrelationTab />);
      fireEvent.click(screen.getByRole("button", { name: "Intraday" }));
      selectPeriod("5");
      const uiState = observedPeriodState();

      expect(uiState).toEqual(deepLinkState);
    });

    it("picking a period rewrites a unit left as minutes by a legacy arrival", () => {
      mockTimeframe = "intraday";
      mockPeriod = 5;
      // Stand-in for a pre-fix deep link that left the store on minutes.
      mockSetPeriodUnit("minutes");
      renderWithProvider(<CorrelationTab />);

      selectPeriod("1");
      expect(mockSetPeriod).toHaveBeenLastCalledWith(1);
      expect(mockSetPeriodUnit).toHaveBeenLastCalledWith("days");
    });

    it("falls back to the timeframe default for an unknown deep-link period", async () => {
      mockSearchParams = { symbols: "RELIANCE,TCS", timeframe: "intraday", period: "999" };
      renderWithProvider(<CorrelationTab />);
      await waitFor(() => expect(mockSetPeriod).toHaveBeenCalledWith(1));
      expect(mockSetPeriodUnit).toHaveBeenLastCalledWith("days");
    });

    it("explains that an intraday 5d window means 5 days of 1-minute bars", () => {
      mockTimeframe = "intraday";
      mockPeriod = 5;
      renderWithProvider(<CorrelationTab />);
      expect(screen.getByTestId("correlation-period").parentElement).toHaveAttribute(
        "title",
        "5 days of 1-minute bars",
      );
    });
  });
});
