// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { AdminPatternPreview } from "./AdminPatternPreview";
import { API_BASE } from "@/api/config";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";

const { mockFetchWithAuth } = vi.hoisted(() => ({ mockFetchWithAuth: vi.fn() }));

vi.mock("../../components/auth/AuthProvider", () => ({
  useAuth: () => ({ fetchWithAuth: mockFetchWithAuth }),
}));

// The @/ui Box/Flex/... stubs from src/pages/solidTestStubs.tsx render as
// intrinsic elements; page tests exercise page wiring, not the theme runtime.
vi.mock("@/ui", async (importOriginal) => {
  const { uiLayoutStub } = await import("@/pages/solidTestStubs");
  return uiLayoutStub(await importOriginal<Record<string, unknown>>());
});

const renderPreview = () =>
  render(() => (
    <AdminPatternPreview
      symbol="RELIANCE"
      timeframe="15m"
      patternKey="cup_handle"
      overrides={{ depth_min: 2 }}
    />
  ));

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  setupBrowserMocks();
});

afterEach(() => {
  cleanup();
});

describe("AdminPatternPreview", () => {
  it("POSTs the preview request and shows count, source and IST-formatted hit times", async () => {
    mockFetchWithAuth.mockResolvedValue(
      jsonResponse({
        count: 2,
        hits: [
          {
            kind: "cup_handle",
            grade: "A",
            symbol: "RELIANCE",
            tf: "15m",
            t_breakout: "2026-01-05T04:00:00Z",
            neckline: 1500.5,
            depth: 12.25,
            depth_atr: 1.5,
            note: "causal",
          },
          {
            kind: "cup_handle",
            grade: "B",
            symbol: "INFY",
            tf: "15m",
            t_breakout: "2026-01-05T09:15:00Z",
            neckline: 1600,
            depth: 8,
            depth_atr: 0.75,
            note: "causal",
          },
        ],
        params_used: { depth_min: 2 },
        source: "cache",
      }),
    );

    renderPreview();

    const runButton = screen.getByRole("button", { name: "Run causal preview" });
    fireEvent.click(runButton);

    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalledTimes(1));

    const [url, init] = mockFetchWithAuth.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${API_BASE}/api/admin/pattern-params/preview`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({
      symbol: "RELIANCE",
      timeframe: "15m",
      pattern_key: "cup_handle",
      overrides: { depth_min: 2 },
    });

    expect(await screen.findByTestId("admin-pattern-preview-summary")).toHaveTextContent(
      "count: 2 · source: cache",
    );
    expect(await screen.findByTestId("admin-pattern-preview-status")).toHaveTextContent("2 hits");
    expect(screen.getByText("05/01/2026, 09:30:00 IST")).toBeInTheDocument();
    expect(screen.getByText("05/01/2026, 14:45:00 IST")).toBeInTheDocument();
  });

  it("renders a clear no-hits state when the preview returns no hits", async () => {
    mockFetchWithAuth.mockResolvedValue(
      jsonResponse({
        count: 0,
        hits: [],
        params_used: { depth_min: 2 },
        source: "live",
      }),
    );

    renderPreview();
    fireEvent.click(screen.getByRole("button", { name: "Run causal preview" }));

    expect(await screen.findByText("No hits")).toBeInTheDocument();
    expect(screen.getByTestId("admin-pattern-preview-summary")).toHaveTextContent(
      "count: 0 · source: live",
    );
  });

  it("shows an API error inline and always displays the advisory disclaimer", async () => {
    mockFetchWithAuth.mockResolvedValue(
      jsonResponse({ detail: "override rejected" }, 422),
    );

    renderPreview();

    expect(screen.getByTestId("admin-pattern-preview-disclaimer")).toHaveTextContent(
      "advisory · no orders · causal prefix only",
    );

    fireEvent.click(screen.getByRole("button", { name: "Run causal preview" }));

    expect(await screen.findByTestId("admin-pattern-preview-error")).toHaveTextContent(
      "override rejected",
    );
    expect(screen.getByTestId("admin-pattern-preview-disclaimer")).toHaveTextContent(
      "advisory · no orders · causal prefix only",
    );
  });
});
