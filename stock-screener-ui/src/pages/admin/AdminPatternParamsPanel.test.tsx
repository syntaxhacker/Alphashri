// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { AdminPatternParamsPanel, type AdminPatternParamsPanelProps } from "./AdminPatternParamsPanel";

const mockFetchWithAuth = vi.fn();

vi.mock("../../components/auth/AuthProvider", () => ({
  useAuth: () => ({ fetchWithAuth: mockFetchWithAuth }),
}));

vi.mock("lightweight-charts", () => ({
  createChart: vi.fn(() => ({
    addSeries: vi.fn(() => ({
      setData: vi.fn(),
      priceToCoordinate: vi.fn(() => 100),
    })),
    applyOptions: vi.fn(),
    remove: vi.fn(),
    timeScale: () => ({
      fitContent: vi.fn(),
      applyOptions: vi.fn(),
      getVisibleRange: vi.fn(() => null),
      getVisibleLogicalRange: vi.fn(() => ({ from: 0, to: 1 })),
      setVisibleLogicalRange: vi.fn(),
    }),
  })),
  CandlestickSeries: "candlestick",
  LineSeries: "line",
  LineStyle: { Solid: 0 },
  TickMarkType: { Year: 0, Month: 1, DayOfMonth: 2, Time: 3, TimeWithSeconds: 4 },
}));

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushPreviewResponse(response: Response) {
  await response.json();
  await Promise.resolve();
  await Promise.resolve();
}

const catalog = {
  double_top: {
    label: "Double Top",
    params: {
      lookback: {
        label: "Lookback",
        current: 20,
        type: "integer" as const,
        min: 5,
        max: 100,
        step: 1,
        source_file: "patterns/double_top.py",
      },
      threshold: {
        label: "Threshold",
        current: 0.5,
        type: "float" as const,
        min: 0,
        max: 5,
        step: 0.1,
        source_file: "patterns/double_top.py",
      },
      tight_depth_atr: {
        label: "TIGHT_DEPTH_ATR",
        current: 3.0,
        type: "float" as const,
        min: 0.5,
        max: 10.0,
        step: 0.1,
        source_file: "patterns/double_top.py",
      },
      pre_depth_atr: {
        label: "PRE_DEPTH_ATR",
        current: 0.8,
        type: "float" as const,
        min: 0.1,
        max: 10.0,
        step: 0.05,
        source_file: "patterns/double_top.py",
      },
    },
  },
  head_shoulders: {
    label: "Head & Shoulders",
    params: {
      lookback: {
        label: "Lookback",
        current: 30,
        type: "integer" as const,
        min: 5,
        max: 200,
        step: 1,
        source_file: "patterns/head_shoulders.py",
      },
    },
  },
};

const catalogResponse = { catalog, overrides: {} };

let saveResponse: any = { ok: true, overrides: {} };
let previewResponse: any = { count: 0, hits: [], params_used: {}, source: "backtest" };
const defaultMetaResponse = {
  symbols: ["NIFTY", "SENSEX", "MNQ=F", "MGC=F", "CL=F", "MES=F", "RELIANCE", "TCS", "HDFCBANK", "INFY"],
  timeframes: [
    { id: "1m", label: "1m", minutes: 1, native: true, source_tf: null },
    { id: "3m", label: "3m", minutes: 3, native: false, source_tf: "1m" },
    { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null },
    { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null },
    { id: "30m", label: "30m", minutes: 30, native: true, source_tf: null },
    { id: "1h", label: "1h", minutes: 60, native: true, source_tf: null },
    { id: "4h", label: "4h", minutes: 240, native: false, source_tf: "1h" },
    { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null },
  ],
};
let metaResponse: any = defaultMetaResponse;

function adminFetchImpl(_url: string, opts: any = {}) {
  const method = String(opts.method ?? "GET").toUpperCase();
  const url = String(_url);
  if (url.endsWith("/pattern-params/preview") && method === "POST") {
    return Promise.resolve(jsonResponse(previewResponse));
  }
  if (url.endsWith("/pattern-params") && method === "PUT") {
    return Promise.resolve(jsonResponse(saveResponse));
  }
  if (url.endsWith("/pattern-params/meta") && method === "GET") {
    return Promise.resolve(jsonResponse(metaResponse));
  }
  return Promise.resolve(jsonResponse(catalogResponse));
}

mockFetchWithAuth.mockImplementation(adminFetchImpl);

function renderPanel(props: AdminPatternParamsPanelProps = {}) {
  render(() => <AdminPatternParamsPanel {...props} />);
}

async function waitForLoaded() {
  await screen.findByTestId("admin-params-pattern-label-double_top");
  await screen.findByTestId("admin-params-pattern-label-head_shoulders");
}

function paramInput(patternKey: string, paramKey: string) {
  return within(screen.getByTestId(`admin-params-param-input-${patternKey}-${paramKey}`)).getByRole("spinbutton");
}

function bodyOf(call: unknown) {
  return JSON.parse(Array.isArray(call) ? (call[1] as any)?.body ?? "null" : "null");
}

const CUTOFF_CASES = [
  { name: "until-only", asOf: null, until: "2026-12-15T12:00:00+05:30", effective: "2026-12-15T12:00:00+05:30" },
  { name: "earlier-asOf-later-until", asOf: "2026-12-10T12:00:00+05:30", until: "2026-12-15T12:00:00+05:30", effective: "2026-12-15T12:00:00+05:30" },
  { name: "later-asOf-earlier-until", asOf: "2026-12-20T12:00:00+05:30", until: "2026-12-18T11:00:00+05:30", effective: "2026-12-18T11:00:00+05:30" },
  { name: "equal-cutoff", asOf: "2026-12-15T12:00:00+05:30", until: "2026-12-15T12:00:00+05:30", effective: "2026-12-15T12:00:00+05:30" },
] as const;

async function chooseDataSource(source: "catalog" | "telegram") {
  const select = within(screen.getByTestId("admin-params-source")).getByRole("combobox");
  fireEvent.input(select, { target: { value: source } });
  await waitFor(() => expect(select).toHaveValue(source));
}

beforeEach(() => {
  cleanup();
  saveResponse = { ok: true, overrides: {} };
  previewResponse = { count: 0, hits: [], params_used: {}, source: "backtest" };
  metaResponse = defaultMetaResponse;
  mockFetchWithAuth.mockReset();
  mockFetchWithAuth.mockImplementation(adminFetchImpl);
});

afterEach(() => {
  cleanup();
});

describe("AdminPatternParamsPanel", () => {
  it("catalog loads and renders symbol input, timeframe select, and exact defaults TIGHT_DEPTH_ATR=3.0 and PRE_DEPTH_ATR=0.8", async () => {
    renderPanel();
    await waitForLoaded();

    // Symbol input defaults to NIFTY
    expect(screen.getByTestId("admin-params-symbol")).toHaveValue("NIFTY");

    // Timeframe select defaults to 15m
    const tfSelect = within(screen.getByTestId("admin-params-timeframe")).getByRole("combobox") as HTMLSelectElement;
    expect(tfSelect.value).toBe("15m");

    // Family select defaults to "all"
    const famSelect = within(screen.getByTestId("admin-params-family")).getByRole("combobox") as HTMLSelectElement;
    expect(famSelect.value).toBe("all");

    // Pattern labels render
    expect(screen.getByTestId("admin-params-pattern-label-double_top")).toHaveTextContent("Double Top");
    expect(screen.getByTestId("admin-params-pattern-label-head_shoulders")).toHaveTextContent("Head & Shoulders");

    // Exact defaults: TIGHT_DEPTH_ATR = 3.0, PRE_DEPTH_ATR = 0.8
    expect(screen.getByTestId("admin-params-param-value-double_top-tight_depth_atr")).toHaveTextContent("3");
    expect(screen.getByTestId("admin-params-param-status-double_top-tight_depth_atr")).toHaveTextContent("Default");
    expect(screen.getByTestId("admin-params-param-value-double_top-pre_depth_atr")).toHaveTextContent("0.80");
    expect(screen.getByTestId("admin-params-param-status-double_top-pre_depth_atr")).toHaveTextContent("Default");

    // Controls show 0 pending edits
    expect(screen.getByTestId("admin-params-controls")).toHaveTextContent(/0 edit\(s\) pending/);
    expect(screen.getByTestId("admin-params-save")).toBeDisabled();
    expect(screen.getByTestId("admin-params-reset")).toBeDisabled();
  });

  it("editing a parameter shows the effective override and pending-edit count", async () => {
    renderPanel();
    await waitForLoaded();

    const input = paramInput("double_top", "lookback");
    (input as HTMLInputElement).value = "50";
    fireEvent.input(input);

    await waitFor(() =>
      expect(screen.getByTestId("admin-params-param-value-double_top-lookback")).toHaveTextContent("50"),
    );
    expect(screen.getByTestId("admin-params-param-status-double_top-lookback")).toHaveTextContent("Override");
    expect(screen.getByTestId("admin-params-controls")).toHaveTextContent(/1 edit\(s\) pending/);
  });

  it("save sends PUT with {overrides} and reset to defaults sends DELETE", async () => {
    saveResponse = { ok: true, overrides: { double_top: { lookback: 50 } } };
    renderPanel();
    await waitForLoaded();

    const input = paramInput("double_top", "lookback");
    (input as HTMLInputElement).value = "50";
    fireEvent.input(input);
    await waitFor(() =>
      expect(screen.getByTestId("admin-params-controls")).toHaveTextContent(/1 edit\(s\) pending/),
    );

    const save = screen.getByTestId("admin-params-save");
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/pattern-params"),
        expect.objectContaining({ method: "PUT" }),
      ),
    );

    const putCall = mockFetchWithAuth.mock.calls.find(
      ([url, opts]) => String(url).endsWith("/pattern-params") && opts.method === "PUT",
    );
    expect(putCall).toBeDefined();
    expect(bodyOf(putCall!)).toEqual({ overrides: { double_top: { lookback: 50 } } });

    await waitFor(() =>
      expect(screen.getByTestId("admin-params-controls")).toHaveTextContent(/0 edit\(s\) pending/),
    );
    expect(screen.getByTestId("admin-params-save")).toBeDisabled();
  });

  it("reset to defaults sends DELETE and clears overrides", async () => {
    saveResponse = { ok: true, overrides: { double_top: { lookback: 50 } } };
    renderPanel();
    await waitForLoaded();

    const input = paramInput("double_top", "lookback");
    (input as HTMLInputElement).value = "50";
    fireEvent.input(input);
    await waitFor(() =>
      expect(screen.getByTestId("admin-params-controls")).toHaveTextContent(/1 edit\(s\) pending/),
    );

    const callsBefore = mockFetchWithAuth.mock.calls.length;
    const reset = screen.getByTestId("admin-params-reset");
    expect(reset).toBeEnabled();
    fireEvent.click(reset);

    await waitFor(() =>
      expect(screen.getByTestId("admin-params-controls")).toHaveTextContent(/0 edit\(s\) pending/),
    );
    await waitFor(() =>
      expect(screen.getByTestId("admin-params-param-value-double_top-lookback")).toHaveTextContent("20"),
    );
    expect(screen.getByTestId("admin-params-param-status-double_top-lookback")).toHaveTextContent("Default");
    expect(mockFetchWithAuth.mock.calls.length).toBeGreaterThan(callsBefore);
  });

  it("preview sends POST with {symbol, timeframe, pattern_key, overrides} and renders hit count + IST timestamps", async () => {
    previewResponse = {
      count: 2,
      hits: [
        { symbol: "NIFTY", time: "2026-01-01T10:00:00Z", price: 18500 },
        { symbol: "NIFTY", time: "2026-01-01T10:05:00Z", price: 18510 },
      ],
      params_used: { lookback: 20 },
      source: "backtest",
    };

    renderPanel();
    await waitForLoaded();

    const preview = screen.getByTestId("admin-params-preview");
    expect(preview).toBeEnabled();
    fireEvent.click(preview);

    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/pattern-params/preview"),
        expect.objectContaining({ method: "POST" }),
      ),
    );

    const postCall = mockFetchWithAuth.mock.calls.find(
      ([url, opts]) => String(url).endsWith("/pattern-params/preview") && opts.method === "POST",
    );
    expect(postCall).toBeDefined();
    expect(bodyOf(postCall!)).toEqual({
      symbol: "NIFTY",
      timeframe: "15m",
      pattern_key: "double_top",
      overrides: {},
    });

    await waitFor(() => expect(screen.getByTestId("admin-params-preview-count")).toHaveTextContent("Hits: 2"));
    expect(screen.getByTestId("admin-params-hit-symbol-0")).toHaveTextContent("NIFTY");
    const hitTime = screen.getByTestId("admin-params-hit-time-0");
    expect(hitTime).toBeInTheDocument();
    expect(hitTime.textContent).not.toBe("—");
  });

  it("inline error renders when preview fails", async () => {
    const failingPreviewImpl = (url: string, opts: any = {}) =>
      String(url).endsWith("/pattern-params/preview") && String(opts.method ?? "").toUpperCase() === "POST"
        ? Promise.reject(new Error("preview failed"))
        : adminFetchImpl(url, opts);
    mockFetchWithAuth.mockImplementation(failingPreviewImpl);
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));
    await screen.findByTestId("admin-params-preview-error");
    expect(screen.getByTestId("admin-params-preview-error")).toHaveTextContent("preview failed");
  });

  it("symbol search selection affects the POST preview body", async () => {
    renderPanel();
    await waitForLoaded();

    // Type SENSEX into SymbolAutocomplete and commit with Enter
    const symbolInput = screen.getByTestId("admin-params-symbol") as HTMLInputElement;
    fireEvent.focus(symbolInput);
    fireEvent.input(symbolInput, { target: { value: "SENSEX" } });
    fireEvent.keyDown(symbolInput, { key: "Enter" });

    await waitFor(() => expect(screen.getByTestId("admin-params-symbol")).toHaveValue("SENSEX"));
    mockFetchWithAuth.mockClear();

    // Click preview - should send SENSEX in the body
    const preview = screen.getByTestId("admin-params-preview");
    expect(preview).toBeEnabled();
    fireEvent.click(preview);

    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/pattern-params/preview"),
        expect.objectContaining({ method: "POST" }),
      ),
    );

    const postCall = mockFetchWithAuth.mock.calls.find(
      ([url, opts]) => String(url).endsWith("/pattern-params/preview") && opts.method === "POST",
    );
    expect(postCall).toBeDefined();
    // The body should include the selected symbol "SENSEX"
    expect(bodyOf(postCall!)).toEqual(
      expect.objectContaining({ symbol: "SENSEX" }),
    );
    // Should also include timeframe "15m" (default)
    expect(bodyOf(postCall!)).toEqual(
      expect.objectContaining({ timeframe: "15m" }),
    );
    expect(bodyOf(postCall!)).toEqual(
      expect.objectContaining({ pattern_key: "double_top" }),
    );
    expect(bodyOf(postCall!)).toEqual(
      expect.objectContaining({ overrides: {} }),
    );
  });

  it("timeframe change affects the POST preview body", async () => {
    renderPanel();
    await waitForLoaded();

    // Change timeframe to "1h"
    const tfSelect = within(screen.getByTestId("admin-params-timeframe")).getByRole("combobox") as HTMLSelectElement;
    tfSelect.value = "1h";
    fireEvent.change(tfSelect);
    fireEvent.input(tfSelect);

    // Wait for the select value to update
    await waitFor(() => expect(tfSelect.value).toBe("1h"));

    // Click preview - should send "1h" in the body
    const preview = screen.getByTestId("admin-params-preview");
    expect(preview).toBeEnabled();
    fireEvent.click(preview);

    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/pattern-params/preview"),
        expect.objectContaining({ method: "POST" }),
      ),
    );

    const postCall = mockFetchWithAuth.mock.calls.find(
      ([url, opts]) => String(url).endsWith("/pattern-params/preview") && opts.method === "POST",
    );
    expect(postCall).toBeDefined();
    // The body should include the selected timeframe "1h"
    expect(bodyOf(postCall!)).toEqual(
      expect.objectContaining({ timeframe: "1h" }),
    );
    // Should also include symbol "NIFTY" (default)
    expect(bodyOf(postCall!)).toEqual(
      expect.objectContaining({ symbol: "NIFTY" }),
    );
  });

  it("meta endpoint failure does not break catalog loading", async () => {
    // /meta fails but /pattern-params succeeds (component's primary data source)
    const failingMetaImpl = function(_url: string, opts: any = {}) {
      const url = String(_url);
      if (url.endsWith("/pattern-params/meta") && String(opts.method ?? "GET") === "GET") {
        return Promise.reject(new Error("meta unavailable"));
      }
      return adminFetchImpl(_url, opts);
    };
    mockFetchWithAuth.mockImplementation(failingMetaImpl);
    renderPanel();
    await waitForLoaded();

    // Catalog should still load - pattern labels should be visible
    expect(screen.getByTestId("admin-params-pattern-label-double_top")).toBeInTheDocument();
    expect(screen.getByTestId("admin-params-pattern-label-head_shoulders")).toBeInTheDocument();

    // Symbol should default to NIFTY (hardcoded fallback)
    const symbolInput = screen.getByTestId("admin-params-symbol") as HTMLInputElement;
    expect(symbolInput).toBeInTheDocument();
    expect(symbolInput.value).toBe("NIFTY");

    // Timeframe should default to 15m (hardcoded fallback)
    const tfSelect = within(screen.getByTestId("admin-params-timeframe")).getByRole("combobox") as HTMLSelectElement;
    expect(tfSelect.value).toBe("15m");
  });

  it("renders inline chart when preview returns candles/shape/levels", async () => {
    // Set up preview response with candles data
    previewResponse = {
      count: 5,
      hits: [
        { symbol: "NIFTY", time: "2026-01-01T10:00:00Z", price: 18500 },
      ],
      params_used: { lookback: 20 },
      source: "backtest",
      candles: [
        { t: "2026-01-01T09:30:00Z", open: 18400, high: 18600, low: 18300, close: 18550 },
        { t: "2026-01-01T09:31:00Z", open: 18550, high: 18650, low: 18500, close: 18575 },
        { t: "2026-01-01T09:32:00Z", open: 18575, high: 18700, low: 18550, close: 18650 },
      ],
      shape: { l: 0, b1: 1, p: 2, b2: 3, r: 4, l_y: 18400, b1_y: 18500, p_y: 18550, b2_y: 18600, r_y: 18650 },
      levels: [
        { label: "Resistance", value: 18650, color: "WARNING" },
        { label: "Support", value: 18400, color: "SCALE_BLUE[5]" },
      ],
    };

    renderPanel();
    await waitForLoaded();

    // Click preview to trigger the chart rendering
    const preview = screen.getByTestId("admin-params-preview");
    expect(preview).toBeEnabled();
    fireEvent.click(preview);

    // The AdminPatternChart renders with data-testid="admin-params-chart"
    await waitFor(() => expect(screen.getByTestId("admin-params-chart")).toBeInTheDocument());

    // Verify chart title contains symbol and timeframe
    const chart = screen.getByTestId("admin-params-chart");
    expect(within(chart).getByText("NIFTY")).toBeInTheDocument();
    expect(within(chart).getByText("15m")).toBeInTheDocument();
  });

  it("normalizes object-shaped /meta timeframes into TF select options with 15m selected", async () => {
    metaResponse = {
      ...metaResponse,
      timeframes: [
        ...metaResponse.timeframes,
        { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null },
        { label: "45m", minutes: 45, native: false, source_tf: "15m" },
      ],
    };
    renderPanel();
    await waitForLoaded();

    const tfSelect = within(screen.getByTestId("admin-params-timeframe")).getByRole("combobox") as HTMLSelectElement;
    await waitFor(() => expect(Array.from(tfSelect.options).map((o) => o.textContent)).toContain("45m"));
    expect(tfSelect.value).toBe("15m");
    const labels = Array.from(tfSelect.options).map((o) => o.textContent);
    expect(labels).toContain("1m");
    expect(labels).toContain("5m");
    expect(labels).toContain("15m");
    expect(labels.filter((l) => l === "15m")).toHaveLength(1);
    expect(labels).not.toContain("[object Object]");
  });

  it("chart title derives kind and setup/grade from the first hit instead of the raw family key", async () => {
    previewResponse = {
      count: 1,
      hits: [
        {
          symbol: "NIFTY",
          time: "2026-01-01T10:00:00Z",
          price: 18500,
          kind: "W",
          pattern_name: "W Structure",
          grade: "A",
        },
      ],
      params_used: { lookback: 20 },
      source: "backtest",
      candles: [
        { t: "2026-01-01T09:30:00Z", open: 18400, high: 18600, low: 18300, close: 18550 },
        { t: "2026-01-01T09:31:00Z", open: 18550, high: 18650, low: 18500, close: 18575 },
      ],
    };
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));

    const chart = await screen.findByTestId("admin-params-chart");
    expect(within(chart).getByText("• W")).toBeInTheDocument();
    expect(within(chart).getByText("Structure · A")).toBeInTheDocument();
    expect(chart.textContent).not.toContain("all all");
  });

  it("empty hits uses the last causal candle as decision time instead of now", async () => {
    previewResponse = {
      count: 0,
      hits: [],
      params_used: {},
      source: "backtest",
      candles: [
        { t: "2026-01-01T09:30:00Z", open: 18400, high: 18600, low: 18300, close: 18550 },
        { t: "2026-01-01T10:32:00Z", open: 18550, high: 18650, low: 18500, close: 18575 },
      ],
    };
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));

    const chart = await screen.findByTestId("admin-params-chart");
    expect(chart.textContent).toContain("16:02:00 IST");
  });

  it("telegram data source select includes source: telegram in the preview POST body", async () => {
    renderPanel();
    await waitForLoaded();

    const sourceSelect = within(screen.getByTestId("admin-params-source")).getByRole("combobox") as HTMLSelectElement;
    expect(sourceSelect.value).toBe("catalog");
    sourceSelect.value = "telegram";
    fireEvent.change(sourceSelect);
    fireEvent.input(sourceSelect);
    await waitFor(() => expect(sourceSelect.value).toBe("telegram"));

    mockFetchWithAuth.mockClear();
    fireEvent.click(screen.getByTestId("admin-params-preview"));

    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/pattern-params/preview"),
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const postCall = mockFetchWithAuth.mock.calls.find(
      ([url, opts]) => String(url).endsWith("/pattern-params/preview") && opts.method === "POST",
    );
    expect(bodyOf(postCall!)).toEqual(
      expect.objectContaining({ symbol: "NIFTY", source: "telegram" }),
    );
  });

  it("telegram data source sends source: telegram for SENSEX", async () => {
    renderPanel();
    await waitForLoaded();

    const symbolInput = screen.getByTestId("admin-params-symbol") as HTMLInputElement;
    fireEvent.focus(symbolInput);
    fireEvent.input(symbolInput, { target: { value: "SENSEX" } });
    fireEvent.keyDown(symbolInput, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("admin-params-symbol")).toHaveValue("SENSEX"));

    const sourceSelect = within(screen.getByTestId("admin-params-source")).getByRole("combobox") as HTMLSelectElement;
    sourceSelect.value = "telegram";
    fireEvent.change(sourceSelect);
    fireEvent.input(sourceSelect);
    mockFetchWithAuth.mockClear();
    fireEvent.click(screen.getByTestId("admin-params-preview"));

    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/pattern-params/preview"),
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const postCall = mockFetchWithAuth.mock.calls.find(
      ([url, opts]) => String(url).endsWith("/pattern-params/preview") && opts.method === "POST",
    );
    expect(bodyOf(postCall!)).toEqual(
      expect.objectContaining({ symbol: "SENSEX", source: "telegram" }),
    );
  });

  it("reset to defaults is enabled for server-only overrides without local edits", async () => {
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) =>
      String(url).endsWith("/pattern-params") && String(opts.method ?? "GET").toUpperCase() === "GET"
        ? Promise.resolve(jsonResponse({ catalog, overrides: { double_top: { lookback: 50 } } }))
        : adminFetchImpl(url, opts),
    );
    renderPanel();
    await waitForLoaded();

    expect(screen.getByTestId("admin-params-controls")).toHaveTextContent(/0 edit\(s\) pending/);
    const reset = screen.getByTestId("admin-params-reset");
    await waitFor(() => expect(reset).toBeEnabled());
    fireEvent.click(reset);
    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/pattern-params"),
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
  });

  it("numeric inputs and range sliders have accessible labels", async () => {
    renderPanel();
    await waitForLoaded();

    const input = within(screen.getByTestId("admin-params-param-input-double_top-lookback")).getByRole("spinbutton");
    expect(input).toHaveAttribute("aria-label", "Lookback value");
    expect(screen.getByTestId("admin-params-param-slider-double_top-lookback"))
      .toHaveAttribute("aria-label", "Lookback slider");

    const scroll = screen.getByTestId("admin-params-scroll");
    expect(scroll).toHaveAttribute("role", "region");
    expect(scroll).toHaveAttribute("aria-label", "Pattern parameters");
    expect(scroll).toHaveAttribute("tabindex", "0");
  });

  it("non-finite hit price renders an em dash instead of NaN", async () => {
    previewResponse = {
      count: 1,
      hits: [{ symbol: "NIFTY", time: "2026-01-01T10:00:00Z", price: Number.NaN }],
      params_used: {},
      source: "backtest",
    };
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));

    await waitFor(() =>
      expect(screen.getByTestId("admin-params-hit-price-0")).toHaveTextContent("—"),
    );
  });

  it("aborts and ignores an in-flight preview after the symbol changes", async () => {
    const pending = deferred<Response>();
    previewResponse = {
      count: 1,
      hits: [{ symbol: "NIFTY", time: "2026-01-01T10:00:00Z", price: 18500 }],
      params_used: {},
      source: "backtest",
    };
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) =>
      String(url).endsWith("/pattern-params/preview")
        ? pending.promise
        : adminFetchImpl(url, opts),
    );
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));
    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/pattern-params/preview"),
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const request = mockFetchWithAuth.mock.calls.find(([url]) =>
      String(url).endsWith("/pattern-params/preview"),
    )![1] as RequestInit;

    const symbolInput = screen.getByTestId("admin-params-symbol") as HTMLInputElement;
    fireEvent.focus(symbolInput);
    fireEvent.input(symbolInput, { target: { value: "SENSEX" } });
    fireEvent.keyDown(symbolInput, { key: "Enter" });
    await waitFor(() => expect(symbolInput).toHaveValue("SENSEX"));
    expect(request.signal?.aborted).toBe(true);

    const response = jsonResponse(previewResponse);
    pending.resolve(response);
    await flushPreviewResponse(response);
    expect(screen.queryByTestId("admin-params-preview-count")).not.toBeInTheDocument();
    expect(screen.getByTestId("admin-params-preview")).toBeEnabled();
  });

  it("clears an already rendered preview when the timeframe changes", async () => {
    previewResponse = {
      count: 1,
      hits: [{ symbol: "NIFTY", time: "2026-01-01T10:00:00Z", price: 18500 }],
      params_used: {},
      source: "backtest",
    };
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));
    await screen.findByTestId("admin-params-preview-count");

    const tfSelect = within(screen.getByTestId("admin-params-timeframe")).getByRole("combobox");
    fireEvent.input(tfSelect, { target: { value: "1h" } });
    await waitFor(() => expect(tfSelect).toHaveValue("1h"));
    expect(screen.queryByTestId("admin-params-preview-count")).not.toBeInTheDocument();
  });

  it("collapses the initial parameter loading region and restores data height when loaded", async () => {
    const pending = deferred<Response>();
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) =>
      String(url).endsWith("/pattern-params") && String(opts.method ?? "GET").toUpperCase() === "GET"
        ? pending.promise
        : adminFetchImpl(url, opts),
    );
    renderPanel();
    const scroll = await screen.findByTestId("admin-params-scroll");
    expect(screen.getByText("Loading pattern parameters…")).toBeInTheDocument();
    expect(scroll).not.toHaveClass("flex-1");
    expect(scroll).not.toHaveClass("min-h-[200px]");

    pending.resolve(jsonResponse(catalogResponse));
    await waitForLoaded();
    expect(scroll).toHaveClass("flex-1");
    expect(scroll).toHaveClass("min-h-[200px]");
  });

  it("collapses a successful empty parameter result instead of reserving data height", async () => {
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) =>
      String(url).endsWith("/pattern-params") && String(opts.method ?? "GET").toUpperCase() === "GET"
        ? Promise.resolve(jsonResponse({ catalog: {}, overrides: {} }))
        : adminFetchImpl(url, opts),
    );
    renderPanel();
    await screen.findByTestId("admin-params-empty");
    const scroll = screen.getByTestId("admin-params-scroll");
    expect(scroll).not.toHaveClass("flex-1");
    expect(scroll).not.toHaveClass("min-h-[200px]");
  });

  it("does not present a failed catalog load as an empty catalog", async () => {
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) =>
      String(url).endsWith("/pattern-params") && String(opts.method ?? "GET") === "GET"
        ? Promise.reject(new Error("catalog unavailable"))
        : adminFetchImpl(url, opts),
    );
    renderPanel();

    expect(await screen.findByTestId("admin-params-load-error")).toHaveTextContent("catalog unavailable");
    expect(screen.queryByTestId("admin-params-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("admin-params-scroll")).not.toBeInTheDocument();
  });

  it("retries a failed catalog load without reloading the page", async () => {
    let failCatalog = true;
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) => {
      if (String(url).endsWith("/pattern-params") && String(opts.method ?? "GET") === "GET" && failCatalog) {
        failCatalog = false;
        return Promise.reject(new Error("catalog unavailable"));
      }
      return adminFetchImpl(url, opts);
    });
    renderPanel();
    await screen.findByTestId("admin-params-load-error");

    fireEvent.click(screen.getByTestId("admin-params-retry"));
    await waitForLoaded();
    expect(screen.queryByTestId("admin-params-load-error")).not.toBeInTheDocument();
  });

  it("forwards as_of and applies until as a causal hit cutoff without sending an unsupported field", async () => {
    previewResponse = {
      count: 2,
      hits: [
        { symbol: "NIFTY", time: "2026-01-01T09:00:00Z", price: 18400 },
        { symbol: "NIFTY", time: "2026-01-01T11:00:00Z", price: 18600 },
      ],
      params_used: {},
      source: "backtest",
    };
    renderPanel({ asOf: "2026-01-01T10:00:00Z", until: "2026-01-01T10:00:00Z" });
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));

    await screen.findByTestId("admin-params-preview-count");
    const postCall = mockFetchWithAuth.mock.calls.find(
      ([url, opts]) => String(url).endsWith("/pattern-params/preview") && opts.method === "POST",
    );
    expect(bodyOf(postCall!)).toEqual(expect.objectContaining({ as_of: "2026-01-01T10:00:00Z" }));
    expect(bodyOf(postCall!)).not.toHaveProperty("until");
    expect(screen.getByTestId("admin-params-preview-count")).toHaveTextContent("Hits: 1 of 2");
    expect(screen.getByTestId("admin-params-hit-symbol-0")).toHaveTextContent("NIFTY");
    expect(screen.getByTestId("admin-params-hit-time-0")).not.toHaveTextContent("—");
    expect(screen.queryByTestId("admin-params-hit-symbol-1")).not.toBeInTheDocument();
  });

  it.each(
    CUTOFF_CASES.flatMap((fixture) =>
      (["catalog", "telegram"] as const).map((source) => ({ ...fixture, source })),
    ),
  )("requests the effective cutoff for $name / $source and renders that causal response", async (fixture) => {
    const candleTimes = [180_000, 120_000, 60_000, 0].map((offset) =>
      new Date(Date.parse(fixture.effective) - offset).toISOString(),
    );
    const makeResponse = (value: number) => ({
      count: 1,
      hits: [{
        symbol: "NIFTY",
        time: fixture.effective,
        kind: "W",
        pattern_name: "W Structure",
        grade: "A",
      }],
      params_used: {},
      source: fixture.source === "telegram" ? "telegram-wm-alerts" : "backtest",
      candles: candleTimes.map((t, index) => ({
        t,
        open: value + index,
        high: value + index + 10,
        low: value + index - 10,
        close: value + index + 1,
      })),
      shape: {
        l: 0, b1: 0, p: 1, b2: 2, r: 3,
        l_y: value, b1_y: value, p_y: value + 1, b2_y: value + 2, r_y: value + 3,
      },
      levels: [
        { label: "ENTRY", value },
        { label: "TGT 1R", value: value + 20 },
      ],
    });
    const causal = makeResponse(111);
    const wrongContext = makeResponse(999);
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) => {
      if (String(url).endsWith("/pattern-params/preview") && String(opts.method ?? "").toUpperCase() === "POST") {
        const request = JSON.parse(opts.body);
        return Promise.resolve(jsonResponse(request.as_of === fixture.effective ? causal : wrongContext));
      }
      return adminFetchImpl(url, opts);
    });
    renderPanel({ asOf: fixture.asOf, until: fixture.until });
    await waitForLoaded();
    if (fixture.source === "telegram") await chooseDataSource("telegram");
    fireEvent.click(screen.getByTestId("admin-params-preview"));

    const chart = await screen.findByTestId("admin-params-chart");
    await waitFor(() => expect(chart).toHaveTextContent("ENTRY 111.00"));
    expect(chart).not.toHaveTextContent("ENTRY 999.00");
    const postCall = mockFetchWithAuth.mock.calls.find(
      ([url, opts]) => String(url).endsWith("/pattern-params/preview") && opts.method === "POST",
    );
    const body = bodyOf(postCall!);
    expect(body).toEqual(expect.objectContaining({ as_of: fixture.effective }));
    expect(body).not.toHaveProperty("until");
    if (fixture.source === "telegram") expect(body).toEqual(expect.objectContaining({ source: "telegram" }));
    else expect(body).not.toHaveProperty("source");
  });

  it("derives one shape decision context and shows cutoff, full IST range, and sample count", async () => {
    previewResponse = {
      count: 3,
      hits: [
        { symbol: "NIFTY", time: "2026-12-17T14:00:00+05:30", kind: "W", pattern_name: "W Structure", grade: "STANDARD" },
        { symbol: "NIFTY", time: "2026-12-18T10:50:00+05:30", kind: "M", pattern_name: "M Structure", grade: "GOLD" },
        { symbol: "NIFTY", time: "2026-12-18T11:15:00+05:30", kind: "W", pattern_name: "W Structure", grade: "APEX" },
      ],
      params_used: {},
      source: "backtest",
      candles: [
        { t: "2026-12-17T12:25:00+05:30", open: 25600, high: 25650, low: 25550, close: 25625 },
        { t: "2026-12-18T10:25:00+05:30", open: 25625, high: 25675, low: 25575, close: 25650 },
        { t: "2026-12-18T10:40:00+05:30", open: 25650, high: 25700, low: 25600, close: 25675 },
        { t: "2026-12-18T10:55:00+05:30", open: 25675, high: 25725, low: 25625, close: 25700 },
      ],
      shape: {
        l: 0, b1: 0, p: 1, b2: 2, r: 3,
        l_y: 25600, b1_y: 25600, p_y: 25627.85, b2_y: 25625, r_y: 25629.35,
      },
      levels: [
        { label: "NECKLINE", value: 25627.85 },
        { label: "ENTRY", value: 25629.35 },
        { label: "STOP", value: 25609.9 },
        { label: "TGT 1R", value: 25668.25 },
      ],
    };
    renderPanel({ asOf: "2026-12-20T12:00:00+05:30", until: "2026-12-18T11:00:00+05:30" });
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));

    const chart = await screen.findByTestId("admin-params-chart");
    expect(chart).toHaveTextContent("• M");
    expect(chart).toHaveTextContent("Structure · GOLD");
    expect(chart).not.toHaveTextContent("• W");
    expect(chart).toHaveTextContent("Cutoff: 18 Dec 2026, 11:00:00 IST");
    expect(chart).toHaveTextContent("Shape decision: 18 Dec 2026, 10:55:00 IST");
    expect(chart).toHaveTextContent("17 Dec 2026, 12:25:00 IST");
    expect(chart).toHaveTextContent("18 Dec 2026, 10:55:00 IST");
    expect(chart).toHaveTextContent("4 samples");
  });

  it("reserves enough numeric input width for multi-digit decimal values", async () => {
    renderPanel();
    await waitForLoaded();

    const wrapper = screen.getByTestId("admin-params-param-input-double_top-threshold");
    const contentWidth = Number.parseFloat(wrapper.style.width) - 74;
    expect(contentWidth).toBeGreaterThanOrEqual(24);
    expect(wrapper).toHaveClass("shrink-0");
  });

  it("renders one visible Symbol label while preserving the accessible name", async () => {
    renderPanel();
    await waitForLoaded();

    expect(screen.getAllByText("Symbol", { selector: "p,label" })).toHaveLength(1);
    expect(screen.getByRole("combobox", { name: "Symbol" })).toBe(screen.getByTestId("admin-params-symbol"));
  });

  it("provides a named keyboard hit scroller, visible cue, and focus-preserving access to every hit", async () => {
    previewResponse = {
      count: 25,
      hits: Array.from({ length: 25 }, (_, index) => ({
        symbol: "NIFTY",
        time: new Date(Date.UTC(2026, 0, 1, 4, index)).toISOString(),
        price: 18500 + index,
      })),
      params_used: {},
      source: "backtest",
    };
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));
    await screen.findByText("Hit list (IST)");

    const region = screen.getByRole("region", { name: "Pattern hit list (IST)" });
    expect(region).toHaveAttribute("tabindex", "0");
    const more = screen.getByTestId("admin-params-show-all-hits");
    expect(region.contains(more)).toBe(false);
    expect(screen.queryByTestId("admin-params-hit-symbol-20")).not.toBeInTheDocument();
    Object.defineProperty(region, "clientHeight", { configurable: true, value: 190 });
    Object.defineProperty(region, "scrollHeight", { configurable: true, value: 414 });
    fireEvent.scroll(region);
    expect(await screen.findByTestId("admin-params-hit-scroll-cue")).toHaveTextContent("Scroll hit list for more");

    more.focus();
    fireEvent.click(more);
    expect(await screen.findByTestId("admin-params-hit-symbol-24")).toBeInTheDocument();
    expect(screen.getByTestId("admin-params-show-all-hits")).toBe(more);
    expect(more).toHaveFocus();
    expect(more).toHaveTextContent("Show fewer hits");
    fireEvent.click(more);
    expect(screen.queryByTestId("admin-params-hit-symbol-20")).not.toBeInTheDocument();
    expect(more).toHaveFocus();
    expect(more).toHaveTextContent("Show all 25 hits (5 more)");
  });

  it("names the outer preview scrollport and exposes its vertical overflow cue", async () => {
    previewResponse = {
      count: 25,
      hits: Array.from({ length: 25 }, (_, index) => ({
        symbol: "NIFTY",
        time: new Date(Date.UTC(2026, 0, 1, 4, index)).toISOString(),
        price: 18500 + index,
      })),
      params_used: {},
      source: "backtest",
    };
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));
    const scroll = await screen.findByTestId("admin-params-preview-scroll");
    expect(scroll).toHaveAttribute("role", "region");
    expect(scroll).toHaveAttribute("aria-label", "Preview results detail");
    expect(scroll).toHaveAttribute("tabindex", "0");
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 190 });
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 520 });
    fireEvent.scroll(scroll);
    expect(await screen.findByTestId("admin-params-preview-scroll-cue")).toHaveTextContent("Scroll preview vertically");
  });

  it("collapses an empty preview and explains that no candle data was returned", async () => {
    previewResponse = { count: 0, hits: [], params_used: {}, source: "live", candles: [] };
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));
    expect(await screen.findByTestId("admin-params-no-candles")).toHaveTextContent("No candle data returned for this preview.");
    const count = screen.getByTestId("admin-params-preview-count");
    expect(count.closest(".border")).not.toHaveClass("flex-1");
    expect(screen.getByTestId("admin-params-preview-scroll")).not.toHaveClass("flex-1");
  });

  it("keeps one outer section border and uses dividers inside parameters, chart, and hits", async () => {
    previewResponse = {
      count: 1,
      hits: [{ symbol: "NIFTY", time: "2026-01-01T10:00:00Z", price: 18500 }],
      params_used: {},
      source: "backtest",
      candles: [
        { t: "2026-01-01T09:30:00Z", open: 18400, high: 18600, low: 18300, close: 18550 },
        { t: "2026-01-01T09:31:00Z", open: 18550, high: 18650, low: 18500, close: 18575 },
      ],
    };
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));
    const chart = await screen.findByTestId("admin-params-chart");

    expect(screen.getByTestId("admin-params-pattern-double_top")).not.toHaveClass("border");
    expect(chart).not.toHaveClass("border");
    expect(chart).not.toHaveClass("rounded-fin");
    const hitScroller = document.querySelector(".max-h-48") as HTMLElement;
    expect(hitScroller).not.toHaveClass("border");
    expect(hitScroller).not.toHaveClass("rounded-[4px]");
    const panel = screen.getByTestId("admin-pattern-params-panel");
    let section: HTMLElement | null = chart.parentElement;
    while (section && section !== panel && !section.classList.contains("border")) {
      section = section.parentElement;
    }
    expect(section).not.toBe(chart);
    expect(section?.classList.contains("border")).toBe(true);
  });

  it("serializes reset with save and parameter edits to prevent conflicting writes", async () => {
    const pendingDelete = deferred<Response>();
    let deleted = false;
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) => {
      const method = String(opts.method ?? "GET").toUpperCase();
      if (String(url).endsWith("/pattern-params") && method === "GET") {
        return Promise.resolve(jsonResponse({
          catalog,
          overrides: deleted ? {} : { double_top: { lookback: 40 } },
        }));
      }
      if (String(url).endsWith("/pattern-params") && method === "DELETE") {
        return pendingDelete.promise;
      }
      return adminFetchImpl(url, opts);
    });
    renderPanel();
    await waitForLoaded();
    const input = paramInput("double_top", "lookback");
    fireEvent.input(input, { target: { value: "50" } });
    await waitFor(() =>
      expect(screen.getByTestId("admin-params-controls")).toHaveTextContent(/1 edit\(s\) pending/),
    );

    fireEvent.click(screen.getByTestId("admin-params-reset"));
    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/pattern-params"),
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
    expect(screen.getByTestId("admin-params-save")).toBeDisabled();
    expect(paramInput("double_top", "lookback")).toBeDisabled();

    deleted = true;
    const response = jsonResponse({ ok: true, overrides: {} });
    pendingDelete.resolve(response);
    await flushPreviewResponse(response);
    await waitFor(() =>
      expect(screen.getByTestId("admin-params-param-value-double_top-lookback")).toHaveTextContent("20"),
    );
    expect(screen.getByTestId("admin-params-save")).toBeDisabled();
  });

  const NAIVE_CUTOFF = "2026-12-15T12:00:00";
  const EXPLICIT_IST_CUTOFF = "2026-12-15T12:00:00+05:30";
  const hasExplicitOffset = (value: unknown): value is string =>
    typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value.trim());
  const cutoffCandle = (t: string, value: number) => ({
    t,
    open: value,
    high: value + 5,
    low: value - 5,
    close: value,
  });
  const cutoffHit = (time: string, price: number, grade: string) => ({
    symbol: "NIFTY",
    time,
    price,
    kind: "W",
    pattern_name: "W Structure",
    grade,
  });

  it.each([
    { name: "naive asOf", cutoff: NAIVE_CUTOFF, prop: "asOf" },
    { name: "naive until", cutoff: NAIVE_CUTOFF, prop: "until" },
    { name: "explicit offset control", cutoff: EXPLICIT_IST_CUTOFF, prop: "asOf" },
  ])("keeps $name cutoff on one aware instant through the composed preview", async (fixture) => {
    let requestBody: any;
    let responseEpoch = Number.NaN;
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) => {
      if (String(url).endsWith("/pattern-params/preview") && String(opts.method ?? "").toUpperCase() === "POST") {
        requestBody = JSON.parse(String(opts.body));
        const asOf = requestBody.as_of;
        const explicit = hasExplicitOffset(asOf);
        // Naive legacy API digits are UTC; explicit values already identify their instant.
        responseEpoch = explicit ? Date.parse(asOf) : Date.parse(`${asOf}Z`);
        const at = (minutes: number) => new Date(responseEpoch + minutes * 60_000).toISOString();
        const causalResponse = {
          count: 1,
          hits: [cutoffHit(at(-5), 101, "GOLD")],
          params_used: {},
          source: "backtest",
          candles: [cutoffCandle(at(-5), 100), cutoffCandle(at(0), 101)],
          shape: {
            l: 0, b1: 0, p: 1, b2: 1, r: 1,
            l_y: 100, b1_y: 100, p_y: 101, b2_y: 101, r_y: 101,
          },
          levels: [{ label: "ENTRY", value: 101 }],
        };
        const futureResponse = {
          count: 2,
          hits: [cutoffHit(at(-5), 101, "GOLD"), cutoffHit(at(25), 999, "APEX")],
          params_used: {},
          source: "backtest",
          candles: [
            cutoffCandle(at(-5), 100),
            cutoffCandle(at(0), 101),
            cutoffCandle(at(25), 999),
          ],
          shape: {
            l: 0, b1: 0, p: 1, b2: 2, r: 2,
            l_y: 100, b1_y: 100, p_y: 101, b2_y: 999, r_y: 999,
          },
          levels: [{ label: "ENTRY", value: 999 }],
        };
        return Promise.resolve(jsonResponse(explicit ? causalResponse : futureResponse));
      }
      return adminFetchImpl(url, opts);
    });

    renderPanel(fixture.prop === "until" ? { until: fixture.cutoff } : { asOf: fixture.cutoff });
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));
    const count = await screen.findByTestId("admin-params-preview-count");
    const chart = await screen.findByTestId("admin-params-chart");

    expect(count.textContent?.replace(/\s+/g, " ").trim()).toMatch(/^Hits: 1(?: of 1)?$/);
    expect(screen.queryByTestId("admin-params-hit-symbol-1")).not.toBeInTheDocument();
    await waitFor(() => expect(chart).toHaveTextContent("ENTRY 101.00"));
    expect(chart).toHaveTextContent("2 samples");
    expect(chart).not.toHaveTextContent("ENTRY 999.00");
    expect(requestBody?.as_of).toEqual(expect.any(String));
    expect(hasExplicitOffset(requestBody?.as_of)).toBe(true);
    expect(Number.isFinite(responseEpoch)).toBe(true);
    expect(Date.parse(requestBody.as_of)).toBe(responseEpoch);
  });

  const wmStructureEntry = {
    label: "W/M Structure",
    params: {
      MIN_GAP_BARS: {
        label: "MIN_GAP_BARS",
        current: 3,
        type: "integer" as const,
        min: 1,
        max: 50,
        step: 1,
        source_file: "chart_patterns/detectors/structure.py",
      },
    },
  };
  const serverOverrideCatalog = { ...catalog, wm_structure: wmStructureEntry };

  function installServerOverrideFetch() {
    let deleted = false;
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) => {
      const method = String(opts.method ?? "GET").toUpperCase();
      if (String(url).endsWith("/pattern-params") && method === "GET") {
        return Promise.resolve(jsonResponse({
          catalog: serverOverrideCatalog,
          overrides: deleted ? {} : { wm_structure: { MIN_GAP_BARS: 4 } },
        }));
      }
      if (String(url).endsWith("/pattern-params") && method === "DELETE") {
        deleted = true;
        return Promise.resolve(jsonResponse({ ok: true, overrides: {} }));
      }
      return adminFetchImpl(url, opts);
    });
    return () => deleted;
  }

  it("rejects or prevents Reversal + Telegram instead of rendering unrelated W/M success", async () => {
    const telegramCatalog = {
      reversal: {
        label: "Reversal Patterns",
        params: {
          LOOKBACK: {
            label: "Lookback",
            current: 30,
            type: "integer" as const,
            min: 5,
            max: 200,
            step: 1,
            source_file: "chart_patterns/detectors/reversal.py",
          },
        },
      },
      wm_structure: wmStructureEntry,
    };
    const telegramResponse = {
      count: 40,
      hits: Array.from({ length: 40 }, (_, index) =>
        cutoffHit("2026-12-15T11:55:00+05:30", 100 + index, "GOLD"),
      ),
      params_used: {},
      source: "telegram-wm-alerts",
      candles: [
        cutoffCandle("2026-12-15T11:55:00+05:30", 100),
        cutoffCandle("2026-12-15T12:00:00+05:30", 101),
      ],
      shape: {
        l: 0, b1: 0, p: 1, b2: 1, r: 1,
        l_y: 100, b1_y: 100, p_y: 101, b2_y: 101, r_y: 101,
      },
      levels: [{ label: "ENTRY", value: 101 }],
    };
    let postBody: any;
    mockFetchWithAuth.mockImplementation((url: string, opts: any = {}) => {
      const method = String(opts.method ?? "GET").toUpperCase();
      if (String(url).endsWith("/pattern-params") && method === "GET") {
        return Promise.resolve(jsonResponse({ catalog: telegramCatalog, overrides: {} }));
      }
      if (String(url).endsWith("/pattern-params/preview") && method === "POST") {
        postBody = JSON.parse(String(opts.body));
        return Promise.resolve(jsonResponse(telegramResponse));
      }
      return adminFetchImpl(url, opts);
    });

    renderPanel();
    await screen.findByTestId("admin-params-pattern-label-reversal");
    const familySelect = within(screen.getByTestId("admin-params-family")).getByRole("combobox") as HTMLSelectElement;
    fireEvent.change(familySelect, { target: { value: "reversal" } });
    fireEvent.input(familySelect, { target: { value: "reversal" } });
    await waitFor(() => expect(familySelect).toHaveValue("reversal"));
    const source = screen.queryByTestId("admin-params-source");
    let telegramOption: HTMLOptionElement | undefined;
    let telegramSelected = false;
    let sourcePrevented = !source;
    if (source) {
      const sourceSelect = within(source).getByRole("combobox") as HTMLSelectElement;
      telegramOption = Array.from(sourceSelect.options).find((option) => option.value === "telegram");
      sourcePrevented = sourceSelect.disabled || !telegramOption || telegramOption.disabled;
      if (telegramOption && !telegramOption.disabled && !sourceSelect.disabled) {
        fireEvent.change(sourceSelect, { target: { value: "telegram" } });
        fireEvent.input(sourceSelect, { target: { value: "telegram" } });
        await waitFor(() => expect(sourceSelect).toHaveValue("telegram"));
        telegramSelected = true;
      }
    }
    const previewButton = screen.getByTestId("admin-params-preview");
    if (telegramSelected) {
      if (!(previewButton as HTMLButtonElement).disabled) fireEvent.click(previewButton);
      await waitFor(() => {
        const prevented = !postBody && (previewButton as HTMLButtonElement).disabled;
        expect(
          screen.queryByTestId("admin-params-preview-result") !== null ||
          screen.queryByTestId("admin-params-preview-error") !== null ||
          screen.queryByTestId("admin-params-action-error") !== null ||
          prevented,
        ).toBe(true);
      });
    }

    const result = screen.queryByTestId("admin-params-preview-result");
    if (result) {
      expect(screen.getByTestId("admin-params-preview-count")).toHaveTextContent("Hits: 40");
      expect(screen.getByTestId("admin-params-chart")).toHaveTextContent("• W");
      expect(familySelect).toHaveValue("wm");
      expect(postBody?.pattern_key).toBe("wm_structure");
      expect(postBody?.source).toBe("telegram");
    } else {
      expect(screen.queryByTestId("admin-params-chart")).not.toBeInTheDocument();
      expect(screen.queryByTestId("admin-params-hit-list")).not.toBeInTheDocument();
      const error = screen.queryByTestId("admin-params-preview-error") ?? screen.queryByTestId("admin-params-action-error");
      if (error) {
        expect(error.textContent).toMatch(/telegram|w\/m|pattern|source/i);
      } else if (telegramSelected) {
        expect(previewButton).toBeDisabled();
      } else {
        expect(sourcePrevented).toBe(true);
      }
    }
  });

  it("makes per-parameter reset honest for a server-saved override", async () => {
    installServerOverrideFetch();
    renderPanel();
    await screen.findByTestId("admin-params-pattern-label-wm_structure");
    const value = screen.getByTestId("admin-params-param-value-wm_structure-MIN_GAP_BARS");
    const status = screen.getByTestId("admin-params-param-status-wm_structure-MIN_GAP_BARS");
    const controls = screen.getByTestId("admin-params-controls");
    expect(value).toHaveTextContent("4");
    expect(status).toHaveTextContent("Override");
    expect(controls).toHaveTextContent(/0 edit\(s\) pending/);

    const reset = screen.queryByTestId("admin-params-param-reset-wm_structure-MIN_GAP_BARS");
    const callsBefore = mockFetchWithAuth.mock.calls.length;
    const mutations = () => mockFetchWithAuth.mock.calls.slice(callsBefore).filter(
      ([, opts]) => String(opts?.method ?? "GET").toUpperCase() !== "GET",
    );
    const targetsParameter = (call: any) => {
      const [url, opts] = call;
      const body = typeof opts?.body === "string" ? opts.body : "";
      return String(url).includes("wm_structure") || String(url).includes("MIN_GAP_BARS") ||
        body.includes("wm_structure") || body.includes("MIN_GAP_BARS");
    };

    if (reset && !(reset as HTMLButtonElement).disabled) {
      fireEvent.click(reset);
      await waitFor(() => {
        const pendingReset = value.textContent?.trim() === "3" &&
          status.textContent?.trim() === "Override" &&
          /1 edit\(s\) pending/.test(controls.textContent ?? "");
        const savedReset = value.textContent?.trim() === "3" &&
          status.textContent?.trim() === "Default" &&
          /0 edit\(s\) pending/.test(controls.textContent ?? "") &&
          mutations().some(targetsParameter);
        expect(pendingReset || savedReset).toBe(true);
      });
      expect(mutations().some(([url, opts]) =>
        String(url).endsWith("/pattern-params") && String(opts?.method ?? "").toUpperCase() === "DELETE",
      )).toBe(false);
      if (value.textContent?.trim() === "3" && status.textContent?.trim() === "Override" && /1 edit\(s\) pending/.test(controls.textContent ?? "")) {
        expect(screen.getByTestId("admin-params-save")).toBeEnabled();
      } else {
        expect(status).toHaveTextContent("Default");
        expect(mutations().some(targetsParameter)).toBe(true);
      }
    } else {
      expect(reset === null || (reset as HTMLButtonElement).disabled).toBe(true);
      expect(value).toHaveTextContent("4");
      expect(status).toHaveTextContent("Override");
      expect(controls).toHaveTextContent(/0 edit\(s\) pending/);
      expect(mutations()).toHaveLength(0);
    }
  });

  it("keeps global DELETE intact for server-saved overrides", async () => {
    const wasDeleted = installServerOverrideFetch();
    renderPanel();
    await screen.findByTestId("admin-params-pattern-label-wm_structure");
    const reset = screen.getByTestId("admin-params-reset");
    expect(reset).toBeEnabled();
    fireEvent.click(reset);

    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalledWith(
      expect.stringContaining("/api/admin/pattern-params"),
      expect.objectContaining({ method: "DELETE" }),
    ));
    await waitFor(() => expect(
      screen.getByTestId("admin-params-param-value-wm_structure-MIN_GAP_BARS"),
    ).toHaveTextContent("3"));
    expect(screen.getByTestId("admin-params-param-status-wm_structure-MIN_GAP_BARS")).toHaveTextContent("Default");
    expect(wasDeleted()).toBe(true);
  });
});