// @vitest-environment happy-dom
import { describe, expect, test, vi, beforeEach } from "vitest";
import type { SectorCorrelationResponse } from "../types/sector";
import { ApiError } from "../api/apiError";

// Mock the API module
vi.mock("../api/sectorCorrelation", () => ({
  fetchSectorCorrelation: vi.fn(),
}));

// Mock createSubscriber to provide spy-able notify
const mockNotify = vi.fn();
vi.mock("./createSubscriber", () => ({
  createSubscriber: () => ({
    subscribe: vi.fn(),
    notify: mockNotify,
  }),
  createFieldSubscriber: () => ({
    subscribe: vi.fn(),
    subscribeToFields: vi.fn(),
    notify: mockNotify,
  }),
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function correlationData(label: string): SectorCorrelationResponse {
  return {
    sectors: [],
    correlation_matrix: [[1]],
    sector_names: [label],
    last_updated: label,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  // Reset module state to defaults before each test
  const mod = await import("./sectorCorrelation");
  mod.__resetSectorCorrelationStore();
  // Clear notify mock counts that accumulated during reset
  mockNotify.mockClear();
});

describe("sectorCorrelation state", () => {
  describe("initial state", () => {
    test("has correct default values", async () => {
      const { market, lookbackDays, data, isLoading, error } = await import("./sectorCorrelation");
      expect(market).toBe("india");
      expect(lookbackDays).toBe(90);
      expect(data).toBeNull();
      expect(isLoading).toBe(false);
      expect(error).toBeNull();
    });
  });

  describe("setMarket", () => {
    test("sets market and calls notify", async () => {
      const { setMarket } = await import("./sectorCorrelation");
      setMarket("america");
      expect(mockNotify).toHaveBeenCalledTimes(1);
    });
  });

  describe("setLookbackDays", () => {
    test("sets lookbackDays and calls notify", async () => {
      const { setLookbackDays } = await import("./sectorCorrelation");
      setLookbackDays(180);
      expect(mockNotify).toHaveBeenCalledTimes(1);
    });
  });

  describe("setIsLoading", () => {
    test("sets isLoading and calls notify", async () => {
      const { setIsLoading } = await import("./sectorCorrelation");
      setIsLoading(true);
      expect(mockNotify).toHaveBeenCalledTimes(1);
    });
  });

  describe("setError", () => {
    test("sets error and calls notify", async () => {
      const { setError } = await import("./sectorCorrelation");
      setError("Something went wrong");
      expect(mockNotify).toHaveBeenCalledTimes(1);
    });

    test("clears error with null", async () => {
      const { setError } = await import("./sectorCorrelation");
      setError(null);
      expect(mockNotify).toHaveBeenCalledTimes(1);
    });
  });

  describe("setCorrelationData", () => {
    test("sets data and calls notify", async () => {
      const { setCorrelationData } = await import("./sectorCorrelation");
      const mockData: SectorCorrelationResponse = {
        sectors: [],
        correlation_matrix: [],
        sector_names: [],
        last_updated: new Date().toISOString(),
      };
      setCorrelationData(mockData);
      expect(mockNotify).toHaveBeenCalledTimes(1);
    });
  });

  describe("fetchCorrelationData", () => {
    test("fetches data and updates state on success", async () => {
      const { fetchCorrelationData } = await import("./sectorCorrelation");
      const mockResponse = {
        sectors: [],
        correlation_matrix: [[1]],
        sector_names: ["NIFTY 50"],
        last_updated: new Date().toISOString(),
      };
      const mockFetch = vi.fn().mockResolvedValue(mockResponse);

      const apiModule = await import("../api/sectorCorrelation");
      const originalFetch = apiModule.fetchSectorCorrelation;
      apiModule.fetchSectorCorrelation = mockFetch as any;

      mockNotify.mockClear();
      await fetchCorrelationData();

      expect(mockFetch).toHaveBeenCalledWith({ market: "india", lookback_days: 90 });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      // One field-scoped notify for the loading start, one for the settle.
      expect(mockNotify).toHaveBeenCalledTimes(2);

      apiModule.fetchSectorCorrelation = originalFetch;
    });

    test("handles fetch errors", async () => {
      const { fetchCorrelationData } = await import("./sectorCorrelation");
      const mockFetch = vi.fn().mockRejectedValue(new Error("Network error"));

      const apiModule = await import("../api/sectorCorrelation");
      const originalFetch = apiModule.fetchSectorCorrelation;
      apiModule.fetchSectorCorrelation = mockFetch as any;

      await fetchCorrelationData();

      expect(mockFetch).toHaveBeenCalledTimes(1);

      apiModule.fetchSectorCorrelation = originalFetch;
    });

    test("a 401 surfaces a typed error while keeping the string error", async () => {
      const mod = await import("./sectorCorrelation");
      const apiModule = await import("../api/sectorCorrelation");
      const originalFetch = apiModule.fetchSectorCorrelation;
      apiModule.fetchSectorCorrelation = vi
        .fn()
        .mockRejectedValue(new ApiError("Session expired", 401)) as any;

      await mod.fetchCorrelationData();

      expect(mod.apiError).toMatchObject({ status: 401, kind: "unauthorized" });
      expect(mod.error).toBe("Session expired");
      expect(mod.apiError?.message).toBe(mod.error);

      apiModule.fetchSectorCorrelation = originalFetch;
    });

    test("a 429 carries retryAfterMs from the header", async () => {
      const mod = await import("./sectorCorrelation");
      const apiModule = await import("../api/sectorCorrelation");
      const originalFetch = apiModule.fetchSectorCorrelation;
      apiModule.fetchSectorCorrelation = vi
        .fn()
        .mockRejectedValue(new ApiError("Slow down", 429, 6000)) as any;

      await mod.fetchCorrelationData();

      expect(mod.apiError).toMatchObject({
        status: 429,
        kind: "rate_limited",
        retryAfterMs: 6000,
      });

      apiModule.fetchSectorCorrelation = originalFetch;
    });

    test("an abort is a silent no-op", async () => {
      const mod = await import("./sectorCorrelation");
      const apiModule = await import("../api/sectorCorrelation");
      const originalFetch = apiModule.fetchSectorCorrelation;
      apiModule.fetchSectorCorrelation = vi
        .fn()
        .mockRejectedValue(new DOMException("Aborted", "AbortError")) as any;

      await mod.fetchCorrelationData();

      expect(mod.apiError).toBeNull();
      expect(mod.error).toBeNull();

      apiModule.fetchSectorCorrelation = originalFetch;
    });

    test("times out a hanging fetch into error + not loading", async () => {
      vi.useFakeTimers();
      try {
        const mod = await import("./sectorCorrelation");
        const apiModule = await import("../api/sectorCorrelation");
        const originalFetch = apiModule.fetchSectorCorrelation;
        apiModule.fetchSectorCorrelation = vi.fn().mockReturnValue(new Promise(() => {})) as any;

        const promise = mod.fetchCorrelationData();
        await vi.advanceTimersByTimeAsync(15_000);
        await promise;

        expect(mod.isLoading).toBe(false);
        expect(mod.error).toMatch(/timed out/i);
        apiModule.fetchSectorCorrelation = originalFetch;
      } finally {
        vi.useRealTimers();
      }
    });

    test("a slower older response cannot overwrite the newest data", async () => {
      const mod = await import("./sectorCorrelation");
      const apiModule = await import("../api/sectorCorrelation");
      const originalFetch = apiModule.fetchSectorCorrelation;
      const older = deferred<SectorCorrelationResponse>();
      const newer = deferred<SectorCorrelationResponse>();
      apiModule.fetchSectorCorrelation = vi
        .fn()
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise) as any;

      try {
        const oldRequest = mod.fetchCorrelationData();
        const newRequest = mod.fetchCorrelationData();

        newer.resolve(correlationData("NEW"));
        await newRequest;
        expect(mod.data?.sector_names).toEqual(["NEW"]);
        expect(mod.isLoading).toBe(false);

        older.resolve(correlationData("OLD"));
        await oldRequest;

        expect(mod.data?.sector_names).toEqual(["NEW"]);
        expect(mod.isLoading).toBe(false);
      } finally {
        apiModule.fetchSectorCorrelation = originalFetch;
      }
    });

    test("an older rejection cannot publish its error or clear the newest loading flag", async () => {
      const mod = await import("./sectorCorrelation");
      const apiModule = await import("../api/sectorCorrelation");
      const originalFetch = apiModule.fetchSectorCorrelation;
      const older = deferred<SectorCorrelationResponse>();
      const newer = deferred<SectorCorrelationResponse>();
      apiModule.fetchSectorCorrelation = vi
        .fn()
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise) as any;

      try {
        const oldRequest = mod.fetchCorrelationData();
        const newRequest = mod.fetchCorrelationData();

        older.reject(new Error("old failure"));
        await oldRequest;

        expect(mod.error).toBeNull();
        expect(mod.apiError).toBeNull();
        expect(mod.isLoading).toBe(true);

        newer.resolve(correlationData("NEW"));
        await newRequest;

        expect(mod.data?.sector_names).toEqual(["NEW"]);
        expect(mod.isLoading).toBe(false);
      } finally {
        apiModule.fetchSectorCorrelation = originalFetch;
      }
    });

    test("a store reset invalidates an in-flight fetch's late continuation", async () => {
      const mod = await import("./sectorCorrelation");
      const apiModule = await import("../api/sectorCorrelation");
      const originalFetch = apiModule.fetchSectorCorrelation;
      const pending = deferred<SectorCorrelationResponse>();
      apiModule.fetchSectorCorrelation = vi.fn().mockReturnValue(pending.promise) as any;

      try {
        const request = mod.fetchCorrelationData();
        mod.__resetSectorCorrelationStore();
        pending.resolve(correlationData("STALE"));
        await request;

        expect(mod.data).toBeNull();
        expect(mod.isLoading).toBe(false);
        expect(mod.error).toBeNull();
        expect(mod.apiError).toBeNull();
      } finally {
        apiModule.fetchSectorCorrelation = originalFetch;
      }
    });

    test("an older aborted request does not clear the newest loading flag", async () => {
      const mod = await import("./sectorCorrelation");
      const apiModule = await import("../api/sectorCorrelation");
      const originalFetch = apiModule.fetchSectorCorrelation;
      const older = deferred<SectorCorrelationResponse>();
      const newer = deferred<SectorCorrelationResponse>();
      apiModule.fetchSectorCorrelation = vi
        .fn()
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise) as any;

      try {
        const oldRequest = mod.fetchCorrelationData();
        const newRequest = mod.fetchCorrelationData();

        older.reject(new DOMException("Aborted", "AbortError"));
        await oldRequest;

        expect(mod.isLoading).toBe(true);

        newer.resolve(correlationData("NEW"));
        await newRequest;

        expect(mod.isLoading).toBe(false);
      } finally {
        apiModule.fetchSectorCorrelation = originalFetch;
      }
    });
  });
});
