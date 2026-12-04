// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderSolidHook } from "@/test-utils/solidRenderHook";
import { useOrderFlowFeedHealth } from "./useOrderFlowFeedHealth";

const { mockAddNotification } = vi.hoisted(() => ({
  mockAddNotification: vi.fn(),
}));

vi.mock("@/state/store/notificationsSlice", () => ({
  addNotification: (...args: any[]) => mockAddNotification(...args),
}));

const fetchMock = vi.fn();

const okJson = (body: unknown) => ({ ok: true, json: async () => body });

const FRIENDLY_TOKEN_MESSAGE =
  "Fyers token expired or missing. Reconnect Fyers in Settings → Brokers, then start the recorder.";

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  mockAddNotification.mockClear();
  fetchMock.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("useOrderFlowFeedHealth", () => {
  test("notifies once per distinct error and does not repeat on the next poll", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(
      okJson({ running: true, last_error: "feed socket died" }),
    );
    const { unmount } = renderSolidHook(() => useOrderFlowFeedHealth());

    await vi.advanceTimersByTimeAsync(0);
    expect(mockAddNotification).toHaveBeenCalledTimes(1);
    expect(mockAddNotification).toHaveBeenCalledWith({
      type: "error",
      message: "Order Flow feed failed: feed socket died",
      duration: 15000,
    });

    // Same error on the next two polls: deduped, no repeat toast.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockAddNotification).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockAddNotification).toHaveBeenCalledTimes(1);

    unmount();
  });

  test("clears the marker when healthy and re-notifies after recovery", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(okJson({ running: true, last_error: "socket dead" }))
      .mockResolvedValueOnce(okJson({ running: true, last_error: null }))
      .mockResolvedValueOnce(okJson({ running: true, last_error: "socket dead" }));
    const { unmount } = renderSolidHook(() => useOrderFlowFeedHealth());

    await vi.advanceTimersByTimeAsync(0);
    expect(mockAddNotification).toHaveBeenCalledTimes(1);

    // Healthy poll clears the marker.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockAddNotification).toHaveBeenCalledTimes(1);

    // Same error again after recovery: notifies again.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockAddNotification).toHaveBeenCalledTimes(2);
    expect(mockAddNotification).toHaveBeenCalledWith({
      type: "error",
      message: "Order Flow feed failed: socket dead",
      duration: 15000,
    });

    unmount();
  });

  test("does not toast when the feed is stopped or error-free", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(okJson({ running: false, last_error: "stale error" }))
      .mockResolvedValueOnce(okJson({ running: true, last_error: null }));
    const { unmount } = renderSolidHook(() => useOrderFlowFeedHealth());

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockAddNotification).toHaveBeenCalledTimes(0);

    unmount();
  });

  test("maps token errors to the friendly reconnect message", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(
      okJson({ running: true, last_error: "401: token expired" }),
    );
    const { unmount } = renderSolidHook(() => useOrderFlowFeedHealth());

    await vi.advanceTimersByTimeAsync(0);
    expect(mockAddNotification).toHaveBeenCalledTimes(1);
    expect(mockAddNotification).toHaveBeenCalledWith({
      type: "error",
      message: FRIENDLY_TOKEN_MESSAGE,
      duration: 15000,
    });

    unmount();
  });

  test("a failed poll is silent and does not unhandled-reject", async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { unmount } = renderSolidHook(() => useOrderFlowFeedHealth());

    await vi.advanceTimersByTimeAsync(0);
    expect(mockAddNotification).toHaveBeenCalledTimes(0);

    unmount();
  });
});
