// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import type { CorrelationDataPoint } from "../api/correlation";

vi.mock("../api/correlation", () => ({
  fetchCorrelation: vi.fn(),
}));

vi.mock("./createSubscriber", () => ({
  createSubscriber: () => ({
    subscribe: vi.fn(),
    notify: vi.fn(),
  }),
  createFieldSubscriber: () => ({
    subscribe: vi.fn(),
    subscribeToFields: vi.fn(),
    notify: vi.fn(),
  }),
}));

beforeEach(async () => {
  vi.resetModules();
});

afterEach(() => {
  vi.clearAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("correlation state", () => {
  describe("setSymbols", () => {
    test("sets symbols and calls notify", async () => {
      const { setSymbols, symbols: _symbols, notify } = await import("./correlation");
      setSymbols(["RELIANCE", "TCS"]);
      expect(notify).toHaveBeenCalled();
    });
  });

  describe("addSymbol", () => {
    test("adds a new symbol and calls notify", async () => {
      const { addSymbol, symbols: _symbols, notify } = await import("./correlation");
      const _initialLength = _symbols.length;
      addSymbol("NEW");
      expect(notify).toHaveBeenCalled();
    });

    test("does not add duplicate symbols", async () => {
      const {
        addSymbol,
        symbols: _symbols2,
        notify: _notify,
        setSymbols,
      } = await import("./correlation");
      setSymbols(["RELIANCE"]);
      const _initialLength2 = _symbols2.length;
      addSymbol("RELIANCE");
      expect(_symbols2.length).toBe(_initialLength2);
    });

    test("does not call notify when adding duplicate", async () => {
      const { addSymbol, setSymbols, notify } = await import("./correlation");
      setSymbols(["RELIANCE"]);
      vi.clearAllMocks();
      addSymbol("RELIANCE");
      expect(notify).not.toHaveBeenCalled();
    });
  });

  describe("removeSymbol", () => {
    test("removes a symbol and calls notify", async () => {
      const {
        removeSymbol,
        setSymbols,
        symbols: _symbols3,
        notify,
      } = await import("./correlation");
      setSymbols(["RELIANCE", "TCS"]);
      vi.clearAllMocks();
      removeSymbol("RELIANCE");
      expect(notify).toHaveBeenCalled();
    });

    test("removing non-existent symbol still calls notify", async () => {
      const { removeSymbol, setSymbols, notify } = await import("./correlation");
      setSymbols(["RELIANCE"]);
      vi.clearAllMocks();
      removeSymbol("NONEXISTENT");
      expect(notify).toHaveBeenCalled();
    });
  });

  describe("setTimeframe", () => {
    test("sets timeframe to intraday and calls notify", async () => {
      const { setTimeframe, notify } = await import("./correlation");
      setTimeframe("intraday");
      expect(notify).toHaveBeenCalled();
    });

    test("sets timeframe to daily and calls notify", async () => {
      const { setTimeframe, notify } = await import("./correlation");
      setTimeframe("daily");
      expect(notify).toHaveBeenCalled();
    });
  });

  describe("setPeriod", () => {
    test("sets period and calls notify", async () => {
      const { setPeriod, notify } = await import("./correlation");
      setPeriod(30);
      expect(notify).toHaveBeenCalled();
    });
  });

  describe("setPeriodUnit", () => {
    test("sets period unit to minutes and calls notify", async () => {
      const { setPeriodUnit, notify } = await import("./correlation");
      setPeriodUnit("minutes");
      expect(notify).toHaveBeenCalled();
    });

    test("sets period unit to days and calls notify", async () => {
      const { setPeriodUnit, notify } = await import("./correlation");
      setPeriodUnit("days");
      expect(notify).toHaveBeenCalled();
    });
  });

  describe("setCorrelationData", () => {
    test("sets matrix, normalized, meta and calls notify", async () => {
      const { setCorrelationData, notify } = await import("./correlation");
      const data = {
        matrix: [
          [1, 0.5],
          [0.5, 1],
        ],
        normalized: {
          RELIANCE: [{ timestamp: "2024-01-01", value: 100 }],
          TCS: [{ timestamp: "2024-01-01", value: 100 }],
        } as Record<string, CorrelationDataPoint[]>,
        meta: { start_date: "2024-01-01", end_date: "2024-01-31", data_points: 20, timeframe: "daily" },
      };
      setCorrelationData(data);
      expect(notify).toHaveBeenCalled();
    });

    test("stores the response axis and dropped/warning/pair-count fields, null cells included", async () => {
      const mod = await import("./correlation");
      mod.setSymbols(["A", "B", "C"]);
      mod.setCorrelationData({
        matrix: [
          [1, null],
          [null, 1],
        ],
        symbols: ["A", "C"],
        dropped_symbols: ["B"],
        pair_counts: [
          [10, null],
          [null, 10],
        ],
        method: "log-returns",
        cached: false,
        warning: "B dropped: insufficient overlap",
        normalized: { A: [], C: [] },
        meta: { start_date: null, end_date: null, data_points: 0, timeframe: "daily" },
      });
      expect(mod.symbols).toEqual(["A", "C"]);
      expect(mod.matrix).toEqual([
        [1, null],
        [null, 1],
      ]);
      expect(mod.requestedSymbols).toEqual(["A", "B", "C"]);
      expect(mod.droppedSymbols).toEqual(["B"]);
      expect(mod.pairCounts).toEqual([
        [10, null],
        [null, 10],
      ]);
      expect(mod.warning).toBe("B dropped: insufficient overlap");
      expect(mod.method).toBe("log-returns");
      expect(mod.cached).toBe(false);
      expect(mod.meta).toEqual({ start_date: null, end_date: null, data_points: 0, timeframe: "daily" });
    });
  });

  describe("fetchCorrelationData", () => {
    test("calls fetchCorrelation and sets data on success", async () => {
      const { fetchCorrelation } = await import("../api/correlation");
      vi.mocked(fetchCorrelation).mockResolvedValue({
        matrix: [
          [1, 0.5],
          [0.5, 1],
        ],
        symbols: ["RELIANCE", "TCS"],
        dropped_symbols: [],
        pair_counts: [
          [20, 20],
          [20, 20],
        ],
        method: "log-returns",
        cached: false,
        warning: null,
        normalized: {
          RELIANCE: [{ timestamp: "2024-01-01", value: 100 }],
          TCS: [{ timestamp: "2024-01-01", value: 100 }],
        },
        meta: { start_date: "2024-01-01", end_date: "2024-01-31", data_points: 20, timeframe: "daily" },
      });

      const {
        fetchCorrelationData,
        setSymbols,
        setTimeframe,
        setPeriod,
        setPeriodUnit,
        notify,
      } = await import("./correlation");

      setSymbols(["RELIANCE", "TCS"]);
      setTimeframe("daily");
      setPeriod(30);
      setPeriodUnit("days");
      vi.clearAllMocks();

      await fetchCorrelationData();

      expect(fetchCorrelation).toHaveBeenCalledWith({
        symbols: ["RELIANCE", "TCS"],
        timeframe: "daily",
        period: 30,
        period_unit: "days",
      });
      expect(notify).toHaveBeenCalledTimes(2);
    });

    // FAIL-LOUD: a dropped middle symbol must not shift the remaining labels.
    test("dropped symbol does not shift axis labels (requested [A,B,C], response [A,C] 2x2)", async () => {
      const { fetchCorrelation } = await import("../api/correlation");
      const response = {
        matrix: [
          [1, null],
          [null, 1],
        ] as (number | null)[][],
        symbols: ["A", "C"],
        dropped_symbols: ["B"],
        pair_counts: [
          [5, null],
          [null, 5],
        ] as (number | null)[][],
        method: "log-returns",
        cached: false,
        warning: "B dropped: insufficient overlapping data",
        normalized: {
          A: [{ timestamp: "2024-01-01", value: 100 }],
          C: [{ timestamp: "2024-01-01", value: 100 }],
        },
        meta: { start_date: null, end_date: null, data_points: 0, timeframe: "daily" },
      };
      vi.mocked(fetchCorrelation).mockResolvedValue(response as never);

      const mod = await import("./correlation");
      mod.setSymbols(["A", "B", "C"]);
      await mod.fetchCorrelationData();

      expect(fetchCorrelation).toHaveBeenCalledWith(
        expect.objectContaining({ symbols: ["A", "B", "C"] }),
      );
      expect(mod.symbols).toEqual(["A", "C"]);
      expect(mod.matrix).toHaveLength(2);
      expect(mod.matrix?.[0]).toHaveLength(2);
      expect(mod.matrix?.[1]).toHaveLength(2);
      expect(mod.requestedSymbols).toEqual(["A", "B", "C"]);
      expect(mod.droppedSymbols).toEqual(["B"]);
      expect(mod.warning).toBe("B dropped: insufficient overlapping data");
      expect(mod.pairCounts).toEqual([
        [5, null],
        [null, 5],
      ]);

      // A retry re-sends the requested list, not the trimmed axis.
      vi.mocked(fetchCorrelation).mockResolvedValue(response as never);
      await mod.fetchCorrelationData();
      expect(fetchCorrelation).toHaveBeenLastCalledWith(
        expect.objectContaining({ symbols: ["A", "B", "C"] }),
      );
      expect(mod.symbols).toEqual(["A", "C"]);
    });

    // Every off-diagonal cell is distinct and asymmetric, so any row/col clinging to request order shows up.
    test("reorder-only response keeps response axis order (requested [A,B,C], response [C,A,B])", async () => {
      const { fetchCorrelation } = await import("../api/correlation");
      const response = {
        matrix: [
          [1, 0.11, 0.12],
          [0.21, 1, 0.22],
          [0.31, 0.32, 1],
        ] as (number | null)[][],
        symbols: ["C", "A", "B"],
        dropped_symbols: [] as string[],
        pair_counts: [
          [33, 31, 32],
          [41, 11, 42],
          [51, 52, 22],
        ] as (number | null)[][],
        method: "log-returns",
        cached: false,
        warning: null,
        normalized: {
          A: [{ timestamp: "2024-01-01", value: 100 }],
          B: [{ timestamp: "2024-01-01", value: 200 }],
          C: [{ timestamp: "2024-01-01", value: 300 }],
        },
        meta: { start_date: "2024-01-01", end_date: "2024-01-31", data_points: 20, timeframe: "daily" },
      };
      vi.mocked(fetchCorrelation).mockResolvedValue(response as never);

      const mod = await import("./correlation");
      mod.setSymbols(["A", "B", "C"]);
      await mod.fetchCorrelationData();

      expect(fetchCorrelation).toHaveBeenCalledWith(
        expect.objectContaining({ symbols: ["A", "B", "C"] }),
      );
      expect(mod.symbols).toEqual(["C", "A", "B"]);
      expect(mod.requestedSymbols).toEqual(["A", "B", "C"]);
      expect(mod.matrix).toEqual(response.matrix);
      expect(mod.matrix?.[0]).toEqual([1, 0.11, 0.12]);
      expect(mod.pairCounts).toEqual(response.pair_counts);
      expect(mod.pairCounts[0]).toEqual([33, 31, 32]);
      expect(mod.droppedSymbols).toEqual([]);

      // A retry re-sends the requested list, not the reordered response axis.
      mod.setTimeframe("daily");
      mod.setPeriod(30);
      mod.setPeriodUnit("days");
      vi.mocked(fetchCorrelation).mockResolvedValue(response as never);
      await mod.fetchCorrelationData();
      expect(fetchCorrelation).toHaveBeenLastCalledWith({
        symbols: ["A", "B", "C"],
        timeframe: "daily",
        period: 30,
        period_unit: "days",
      });
      expect(mod.symbols).toEqual(["C", "A", "B"]);
      expect(mod.matrix?.[0]).toEqual([1, 0.11, 0.12]);
    });

    test("stores response meta timeframe verbatim when it differs from requested timeframe (daily vs intraday)", async () => {
      const { fetchCorrelation } = await import("../api/correlation");
      const responseMeta = {
        start_date: "2024-01-01",
        end_date: "2024-01-31",
        data_points: 20,
        timeframe: "intraday",
      };
      vi.mocked(fetchCorrelation).mockResolvedValue({
        matrix: [
          [1, 0.5],
          [0.5, 1],
        ],
        symbols: ["A", "B"],
        dropped_symbols: [],
        pair_counts: [
          [20, 20],
          [20, 20],
        ],
        method: "log-returns",
        cached: false,
        warning: null,
        normalized: { A: [], B: [] },
        meta: responseMeta,
      } as never);

      const mod = await import("./correlation");
      mod.setSymbols(["A", "B"]);
      mod.setTimeframe("daily");
      await mod.fetchCorrelationData();

      expect(fetchCorrelation).toHaveBeenCalledWith(
        expect.objectContaining({ symbols: ["A", "B"], timeframe: "daily" }),
      );
      expect(mod.meta).toEqual(responseMeta);
      expect(mod.meta).toBe(responseMeta);
      expect(mod.meta?.timeframe).toBe("intraday");
      expect(mod.timeframe).toBe("daily");
    });

    test("sets error on failure", async () => {
      const { fetchCorrelation } = await import("../api/correlation");
      vi.mocked(fetchCorrelation).mockRejectedValue(new Error("Network error"));

      const {
        fetchCorrelationData,
        setSymbols,
        setTimeframe,
        setPeriod,
        setPeriodUnit,
        notify: _notify2,
      } = await import("./correlation");

      setSymbols(["RELIANCE"]);
      setTimeframe("daily");
      setPeriod(30);
      setPeriodUnit("days");
      vi.clearAllMocks();

      await fetchCorrelationData();

      expect(_notify2).toHaveBeenCalled();
    });

    test("sets loading state during fetch", async () => {
      const { fetchCorrelation } = await import("../api/correlation");
      let resolvePromise: (value: unknown) => void;
      const promise = new Promise((resolve) => {
        resolvePromise = resolve;
      });
      vi.mocked(fetchCorrelation).mockReturnValue(promise as any);

      const {
        fetchCorrelationData,
        setSymbols,
        setTimeframe,
        setPeriod,
        setPeriodUnit,
        notify: _notify3,
      } = await import("./correlation");

      setSymbols(["RELIANCE"]);
      setTimeframe("daily");
      setPeriod(30);
      setPeriodUnit("days");
      vi.clearAllMocks();

      const fetchPromise = fetchCorrelationData();

      expect(_notify3).toHaveBeenCalled();

      resolvePromise!({
        matrix: [[1]],
        symbols: ["RELIANCE"],
        normalized: { RELIANCE: [] },
        meta: { start_date: "2024-01-01", end_date: "2024-01-31", data_points: 1, timeframe: "daily" },
      });
      await fetchPromise;
    });

    test("a newer request's data cannot be overwritten by a stale response", async () => {
      const { fetchCorrelation } = await import("../api/correlation");
      const older = deferred<any>();
      const newer = deferred<any>();
      vi.mocked(fetchCorrelation)
        .mockReturnValueOnce(older.promise as any)
        .mockReturnValueOnce(newer.promise as any);

      const mod = await import("./correlation");
      const first = mod.fetchCorrelationData();
      const second = mod.fetchCorrelationData();

      newer.resolve({
        matrix: [[2]],
        symbols: ["NEWER"],
        normalized: { NEWER: [] },
        meta: { start_date: "2024-02-01", end_date: "2024-02-28", data_points: 2, timeframe: "daily" },
      });
      await second;
      older.resolve({
        matrix: [[1]],
        symbols: ["OLDER"],
        normalized: { OLDER: [] },
        meta: { start_date: "2024-01-01", end_date: "2024-01-31", data_points: 1, timeframe: "daily" },
      });
      await first;

      expect(mod.matrix).toEqual([[2]]);
    });

    test("a stale response cannot clear the loading state of a newer request", async () => {
      const { fetchCorrelation } = await import("../api/correlation");
      const older = deferred<any>();
      const newer = deferred<any>();
      vi.mocked(fetchCorrelation)
        .mockReturnValueOnce(older.promise as any)
        .mockReturnValueOnce(newer.promise as any);

      const mod = await import("./correlation");
      const first = mod.fetchCorrelationData();
      const second = mod.fetchCorrelationData();

      older.resolve({
        matrix: [[1]],
        symbols: ["OLDER"],
        normalized: { OLDER: [] },
        meta: { start_date: "2024-01-01", end_date: "2024-01-31", data_points: 1, timeframe: "daily" },
      });
      await first;
      expect(mod.isLoading).toBe(true);

      newer.resolve({
        matrix: [[2]],
        symbols: ["NEWER"],
        normalized: { NEWER: [] },
        meta: { start_date: "2024-02-01", end_date: "2024-02-28", data_points: 2, timeframe: "daily" },
      });
      await second;
      expect(mod.isLoading).toBe(false);
    });

    test("a stale error cannot overwrite the newer request's result", async () => {
      const { fetchCorrelation } = await import("../api/correlation");
      const older = deferred<any>();
      const newer = deferred<any>();
      vi.mocked(fetchCorrelation)
        .mockReturnValueOnce(older.promise as any)
        .mockReturnValueOnce(newer.promise as any);

      const mod = await import("./correlation");
      const first = mod.fetchCorrelationData();
      const second = mod.fetchCorrelationData();

      newer.resolve({
        matrix: [[2]],
        symbols: ["NEWER"],
        normalized: { NEWER: [] },
        meta: { start_date: "2024-02-01", end_date: "2024-02-28", data_points: 2, timeframe: "daily" },
      });
      await second;
      older.reject(new Error("stale network error"));
      await first;

      expect(mod.error).toBeNull();
      expect(mod.matrix).toEqual([[2]]);
    });
  });
});
