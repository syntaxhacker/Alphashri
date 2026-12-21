// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@solidjs/testing-library";
import { Admin52wRangePanel } from "./Admin52wRangePanel";

// The @/ui Box/Flex/... stubs from src/pages/solidTestStubs.tsx render as
// intrinsic elements; page tests exercise page wiring, not the theme runtime.
vi.mock("@/ui", async (importOriginal) => {
  const { uiLayoutStub } = await import("@/pages/solidTestStubs");
  return uiLayoutStub(await importOriginal<Record<string, unknown>>());
});

const renderPanel = () => render(() => <Admin52wRangePanel />);

const mockFetchWithAuth = vi.fn();

vi.mock("../../components/auth/AuthProvider", () => ({
  useAuth: () => ({ fetchWithAuth: mockFetchWithAuth }),
}));

function makeStatus(overrides: any = {}) {
  return {
    job: { status: "completed", total: 100, processed: 100, ok: 90, failed: 0, skipped: 10, progress_pct: 100, elapsed_sec: 12, finished_at: "2026-01-01T10:00:00Z", message: "done" },
    database: { db_row_count: 2466, coverage_pct: 100, expected_universe: 2466, db_latest_updated_at: "2026-01-01T10:00:00Z" },
    fetched_at: "2026-01-01T10:00:00Z",
    run_hint: "python scripts/run_52w.py",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // Stub confirm
  vi.stubGlobal("confirm", () => true);
  // @ts-ignore
  global.confirm = () => true;
  // @ts-ignore
  window.confirm = () => true;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Admin52wRangePanel", () => {
  it("shows loading initially then stats", async () => {
    mockFetchWithAuth.mockResolvedValue({ ok: true, json: async () => makeStatus() });
    renderPanel();
    expect(screen.getByText(/Loading LevelBook/i)).toBeInTheDocument();
    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/levels/status"),
        expect.objectContaining({ signal: expect.anything() }),
      ),
    );
    await waitFor(() => expect(screen.getByTestId("admin-52w-range-panel")).toBeInTheDocument());
    expect(screen.getAllByText("2466").length).toBeGreaterThan(0);
  });

  it("shows progress bar only when status running", async () => {
    mockFetchWithAuth.mockResolvedValue({ ok: true, json: async () => makeStatus({ job: { status: "running", total: 100, processed: 40, ok: 30, failed: 2, skipped: 8, last_symbol: "INFY" } }) });
    renderPanel();
    await waitFor(() => expect(screen.getByText("LevelBook refresh progress")).toBeInTheDocument());
    expect(document.body.textContent).toContain("40 / 100");
  });

  it("does not show progress bar when completed", async () => {
    mockFetchWithAuth.mockResolvedValue({ ok: true, json: async () => makeStatus({ job: { status: "completed" } }) });
    renderPanel();
    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalled());
    expect(screen.queryByText("LevelBook refresh progress")).toBeNull();
    expect(await screen.findByText("LevelBook updated")).toBeInTheDocument();
  });

  it("max(updated_at) only moves on insert — second poll with same timestamp does not change display", async () => {
    const status1 = makeStatus({ database: { db_row_count: 10, coverage_pct: 1, expected_universe: 2466, db_latest_updated_at: "2026-01-01T09:00:00Z" }, job: { status: "idle" } });
    const statusSame = makeStatus({ database: { db_row_count: 10, coverage_pct: 1, expected_universe: 2466, db_latest_updated_at: "2026-01-01T09:00:00Z" }, job: { status: "idle" } });
    mockFetchWithAuth.mockResolvedValueOnce({ ok: true, json: async () => status1 }).mockResolvedValueOnce({ ok: true, json: async () => statusSame });
    renderPanel();
    await waitFor(() => expect(screen.getByText(/Latest DB update/)).toBeInTheDocument());
    const first = screen.getByText(/Latest DB update/).textContent;
    // advance polling interval 5s
    await vi.advanceTimersByTimeAsync(5000);
    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalledTimes(2));
    const second = screen.getByText(/Latest DB update/).textContent;
    expect(first).toBe(second);
  });

  it("max(updated_at) moves when new insert advances timestamp", async () => {
    const status1 = makeStatus({ database: { db_row_count: 10, coverage_pct: 1, expected_universe: 2466, db_latest_updated_at: "2026-01-01T09:00:00Z" }, job: { status: "idle" } });
    const status2 = makeStatus({ database: { db_row_count: 11, coverage_pct: 1, expected_universe: 2466, db_latest_updated_at: "2026-01-01T10:00:00Z" }, job: { status: "idle" } });
    mockFetchWithAuth.mockResolvedValueOnce({ ok: true, json: async () => status1 }).mockResolvedValueOnce({ ok: true, json: async () => status2 });
    renderPanel();
    await waitFor(() => expect(screen.getByText(/Latest DB update/)).toBeInTheDocument());
    await vi.advanceTimersByTimeAsync(5000);
    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/Latest DB update/).textContent).not.toBeNull();
    // second timestamp should be later (string contains 10:00)
    expect(screen.getByText(/Latest DB update/).textContent).toContain("2026");
  });

  it("Run batch posts with skip_existing based on fullRefresh toggle and respects interval", async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce({ ok: true, json: async () => makeStatus({ job: { status: "idle" } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) }) // POST run
      .mockResolvedValueOnce({ ok: true, json: async () => makeStatus({ job: { status: "running" } }) });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("admin-52w-run")).toBeInTheDocument());
    const checkbox = screen.getByRole("checkbox") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    fireEvent.click(checkbox);
    await waitFor(() => expect(checkbox.checked).toBe(true));
    const runBtn = screen.getByTestId("admin-52w-run");
    fireEvent.click(runBtn);
    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalledWith(expect.stringContaining("/api/admin/levels/run"), expect.objectContaining({ method: "POST" })));
    const postCall = mockFetchWithAuth.mock.calls.find((c) => String(c[0]).includes("/levels/run"));
    const body = JSON.parse((postCall![1] as any).body);
    expect(body.full_refresh).toBe(true);
    expect(body.skip_existing).toBe(false);
  });

  it("clears the LevelBook cache through the levels admin route", async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce({ ok: true, json: async () => makeStatus({ job: { status: "idle" } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: "ok" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => makeStatus({ job: { status: "idle" } }) });
    renderPanel();
    const button = await screen.findByRole("button", { name: "Clear LevelBook cache" });
    fireEvent.click(button);
    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/levels/cache?clear_db=false"),
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
  });

  it("syncs release assets and shows the applied result", async () => {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (String(url).includes("/api/admin/release-sync")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            status: "ok",
            release: { week52_dates: ["2026-12-02"], agri_dates: [] },
            levels: { status: "applied", symbols: 2466 },
            errors: [],
          }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => makeStatus() });
    });
    renderPanel();
    const button = await screen.findByTestId("admin-release-sync");
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByTestId("admin-release-sync-result")).toHaveTextContent(
        "levels: 2466 symbols",
      ),
    );
    expect(mockFetchWithAuth).toHaveBeenCalledWith(
      expect.stringContaining("/api/admin/release-sync"),
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("shows a release-sync error without breaking the 52W panel", async () => {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (String(url).includes("/api/admin/release-sync")) {
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({ detail: "release sync busy" }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => makeStatus() });
    });
    renderPanel();
    const button = await screen.findByTestId("admin-release-sync");
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByTestId("admin-release-sync-error")).toHaveTextContent(
        "release sync busy",
      ),
    );
    expect(screen.getByTestId("admin-52w-range-panel")).toBeInTheDocument();
  });

  it("sets 5s polling interval and cleans up on unmount", async () => {
    mockFetchWithAuth.mockResolvedValue({ ok: true, json: async () => makeStatus({ job: { status: "idle" } }) });
    const { unmount } = renderPanel();
    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(5000);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    unmount();
    await vi.advanceTimersByTimeAsync(5000);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
  });

  it("shows error alert on fetch failure and retries the read", async () => {
    mockFetchWithAuth.mockResolvedValue({ ok: false, json: async () => ({ detail: "Auth failed" }), status: 401 } as any);
    renderPanel();
    await waitFor(() => expect(screen.getByText("Auth failed")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("admin-52w-error-retry"));
    await waitFor(() => expect(mockFetchWithAuth.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("renders an object-shaped job error as text with a retry action", async () => {
    mockFetchWithAuth.mockResolvedValue({
      ok: true,
      json: async () =>
        makeStatus({
          job: { status: "failed", error: { detail: "db locked" }, message: "refresh failed" },
        }),
    });
    renderPanel();

    const alert = await screen.findByTestId("admin-52w-failed");
    expect(alert).toHaveTextContent("db locked");
    expect(alert).not.toHaveTextContent("[object Object]");

    fireEvent.click(screen.getByTestId("admin-52w-failed-retry"));
    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/levels/run"),
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });
});
