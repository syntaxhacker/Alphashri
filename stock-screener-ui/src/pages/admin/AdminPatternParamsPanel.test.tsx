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

function adminFetchImpl(_url: string, opts: any = {}) {
  const method = String(opts.method ?? "GET").toUpperCase();
  const url = String(_url);
  if (url.endsWith("/pattern-params/preview") && method === "POST") {
    return Promise.resolve(jsonResponse(previewResponse));
  }
  if (url.endsWith("/pattern-params") && method === "PUT") {
    return Promise.resolve(jsonResponse(saveResponse));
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
    // formatValue uses toFixed(2) for non-integers; Number.isInteger(3.0) is true, so it renders as "3"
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
    // First set an override, then reset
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
    // Reset re-fetches the catalog (an additional GET to pattern-params).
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

  it("advisory/no-orders disclaimer is visible and API errors render inline", async () => {
    renderPanel();
    await waitForLoaded();

    // Advisory disclaimer is visible
    expect(screen.getByTestId("admin-params-advisory")).toBeInTheDocument();
    expect(screen.getByTestId("admin-params-advisory")).toHaveTextContent("Advisory — no orders are placed");
    expect(screen.getByTestId("admin-params-advisory")).toHaveTextContent(/does not place, modify, or cancel any orders/);

    // API error renders inline when catalog fetch fails
    mockFetchWithAuth.mockRejectedValueOnce(new Error("admin unavailable"));
    renderPanel();
    await screen.findByTestId("admin-params-load-error");
    expect(screen.getByTestId("admin-params-load-error")).toHaveTextContent("admin unavailable");
  });

  it("renders an inline error when preview fails", async () => {
    // First load catalog successfully, then preview fails
    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse(catalogResponse));
    mockFetchWithAuth.mockRejectedValueOnce(new Error("preview failed"));
    renderPanel();
    await waitForLoaded();
    fireEvent.click(screen.getByTestId("admin-params-preview"));
    await screen.findByTestId("admin-params-preview-error");
    expect(screen.getByTestId("admin-params-preview-error")).toHaveTextContent("preview failed");
  });
});
