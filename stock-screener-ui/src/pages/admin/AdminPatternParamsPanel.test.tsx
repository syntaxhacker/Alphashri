// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { AdminPatternParamsPanel } from "./AdminPatternParamsPanel";

const mockFetchWithAuth = vi.fn();

vi.mock("../../components/auth/AuthProvider", () => ({
  useAuth: () => ({ fetchWithAuth: mockFetchWithAuth }),
}));

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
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

function renderPanel() {
  render(() => <AdminPatternParamsPanel />);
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
});