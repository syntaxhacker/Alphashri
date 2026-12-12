// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { renderSolidHook } from "@/test-utils/solidRenderHook";
import type { LevelBookPayload } from "@/types/levels";
import { useLevelBook } from "./useLevelBook";

vi.mock("@/api/levels", () => ({ fetchLevelBook: vi.fn() }));

import { fetchLevelBook } from "@/api/levels";

const mockFetchLevelBook = vi.mocked(fetchLevelBook);

function book(symbol: string, asOf = "2026-12-05"): LevelBookPayload {
  return {
    schema_version: 1,
    symbol,
    timeframe: "1D",
    as_of: asOf,
    spot: 100,
    sources: ["session"],
    levels: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sourceOf(call: unknown): unknown {
  return (call as [string, string, { source?: unknown }])[2]?.source;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("useLevelBook", () => {
  test("fetches the precomputed book with source=auto", async () => {
    const auto = book("IRCON");
    mockFetchLevelBook.mockResolvedValue(auto);

    const { result } = renderSolidHook(() => useLevelBook(() => "IRCON", () => true));

    await vi.waitFor(() => expect(mockFetchLevelBook).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(result.current()).toEqual(auto));

    expect(mockFetchLevelBook).toHaveBeenCalledWith(
      "IRCON",
      "1D",
      expect.objectContaining({ source: "auto", signal: expect.any(AbortSignal) }),
    );
  });

  test("a missing book (fetch layer resolves null on 404) stays empty without console.error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mockFetchLevelBook.mockResolvedValue(null);

      const { result } = renderSolidHook(() => useLevelBook(() => "ROCKPPE1", () => true));

      await vi.waitFor(() => expect(mockFetchLevelBook).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current()).toBeNull();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("refreshLive fetches source=live once; a later symbol fetch is auto again", async () => {
    const auto = book("IRCON");
    const live = book("IRCON", "2026-12-07");
    mockFetchLevelBook.mockResolvedValueOnce(auto).mockResolvedValueOnce(live);
    const [symbol, setSymbol] = createSignal<string | null>("IRCON");

    const { result } = renderSolidHook(() => useLevelBook(symbol, () => true));

    await vi.waitFor(() => expect(result.current()).toEqual(auto));

    result.current.refreshLive();

    await vi.waitFor(() => expect(mockFetchLevelBook).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(result.current()).toEqual(live));
    expect(sourceOf(mockFetchLevelBook.mock.calls[1])).toBe("live");

    mockFetchLevelBook.mockResolvedValueOnce(book("TCS"));
    setSymbol("TCS");

    await vi.waitFor(() => expect(mockFetchLevelBook).toHaveBeenCalledTimes(3));
    expect(mockFetchLevelBook.mock.calls[2]?.[0]).toBe("TCS");
    expect(sourceOf(mockFetchLevelBook.mock.calls[2])).toBe("auto");
  });

  test("a failed live refresh keeps the previously painted book", async () => {
    const auto = book("IRCON");
    mockFetchLevelBook.mockResolvedValueOnce(auto).mockRejectedValueOnce(new Error("compute failed"));

    const { result } = renderSolidHook(() => useLevelBook(() => "IRCON", () => true));

    await vi.waitFor(() => expect(result.current()).toEqual(auto));

    result.current.refreshLive();

    await vi.waitFor(() => expect(mockFetchLevelBook).toHaveBeenCalledTimes(2));
    // Let the rejected promise settle through the resource.
    await vi.waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current()).toEqual(auto);
  });

  test("a live refresh aborts the in-flight auto fetch", async () => {
    const pendingAuto = deferred<LevelBookPayload>();
    const live = book("IRCON", "2026-12-07");
    mockFetchLevelBook.mockReturnValueOnce(pendingAuto.promise).mockResolvedValueOnce(live);

    const { result } = renderSolidHook(() => useLevelBook(() => "IRCON", () => true));

    await vi.waitFor(() => expect(mockFetchLevelBook).toHaveBeenCalledTimes(1));
    const autoSignal = mockFetchLevelBook.mock.calls[0]?.[2]?.signal as AbortSignal;

    result.current.refreshLive();

    await vi.waitFor(() => expect(autoSignal.aborted).toBe(true));
    await vi.waitFor(() => expect(result.current()).toEqual(live));
    expect(sourceOf(mockFetchLevelBook.mock.calls[1])).toBe("live");
  });

  test("a symbol change aborts the in-flight live fetch", async () => {
    const auto = book("IRCON");
    const pendingLive = deferred<LevelBookPayload>();
    mockFetchLevelBook
      .mockResolvedValueOnce(auto)
      .mockReturnValueOnce(pendingLive.promise)
      .mockResolvedValueOnce(book("TCS"));

    const [symbol, setSymbol] = createSignal<string | null>("IRCON");
    const { result } = renderSolidHook(() => useLevelBook(symbol, () => true));

    await vi.waitFor(() => expect(result.current()).toEqual(auto));

    result.current.refreshLive();
    await vi.waitFor(() => expect(mockFetchLevelBook).toHaveBeenCalledTimes(2));
    const liveSignal = mockFetchLevelBook.mock.calls[1]?.[2]?.signal as AbortSignal;

    setSymbol("TCS");

    await vi.waitFor(() => expect(liveSignal.aborted).toBe(true));
    await vi.waitFor(() => expect(result.current()).toEqual(book("TCS")));
    expect(sourceOf(mockFetchLevelBook.mock.calls[2])).toBe("auto");
  });
});
