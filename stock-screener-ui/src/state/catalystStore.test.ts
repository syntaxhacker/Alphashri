// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemo, createRoot } from "solid-js";

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));

vi.mock("../api/catalysts", () => ({
  CATALYST_DEFAULT_SECTOR: "all",
  fetchCatalystsToday: (...args: unknown[]) => mockFetch(...args),
}));

import type { CatalystApiMarket, CatalystToday } from "../api/catalysts";
import {
  CATALYST_POLL_MS,
  __resetCatalystStore,
  useCatalystToday,
} from "./catalystStore";

const PAYLOAD: CatalystToday = {
  as_of: "2026-11-19T11:13:00+05:30",
  market_id: "india",
  market: null,
  sector: null,
  available_sectors: [],
  rows: [],
  counts: { high: 0, medium: 0, low: 0, total: 0 },
  warnings: [],
};

const OTHER: CatalystToday = { ...PAYLOAD, as_of: "2026-11-19T11:14:00+05:30" };

const AMERICA: CatalystToday = {
  ...PAYLOAD,
  as_of: "2026-11-19T16:43:00-05:00",
  market_id: "america",
};

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function mount(): () => void {
  return createRoot((dispose) => {
    useCatalystToday();
    return dispose;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  __resetCatalystStore();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(PAYLOAD);
});

afterEach(() => {
  __resetCatalystStore();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "hidden");
});

describe("useCatalystToday", () => {
  it("hands every consumer the same store and starts one request", () => {
    const dispose = createRoot((root) => {
      const first = useCatalystToday();
      const second = useCatalystToday();
      expect(first).toBe(second);
      return root;
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("changing sector refetches the selected sector", async () => {
    let catalyst!: ReturnType<typeof useCatalystToday>;
    const dispose = createRoot((root) => {
      catalyst = useCatalystToday();
      return root;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(catalyst.sector()).toBe("all");

    mockFetch.mockClear();
    catalyst.setSector("it");
    await vi.advanceTimersByTimeAsync(0);

    expect(catalyst.sector()).toBe("it");
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][1]).toBe("it");
    dispose();
  });

  it("switching market clears data and refetches for the new market", async () => {
    let catalyst!: ReturnType<typeof useCatalystToday>;
    const dispose = createRoot((root) => {
      catalyst = useCatalystToday();
      return root;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(catalyst.market()).toBe("india");
    expect(catalyst.data()).toBe(PAYLOAD);
    expect(mockFetch.mock.calls[0][2]).toBe("india");

    catalyst.setSector("it");
    await vi.advanceTimersByTimeAsync(0);
    expect(catalyst.data()).toBe(PAYLOAD);

    mockFetch.mockClear();
    catalyst.setMarket("america");
    // The stale india payload must not render under the new market.
    expect(catalyst.data()).toBeNull();
    expect(catalyst.market()).toBe("america");
    expect(catalyst.sector()).toBe("all");
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][1]).toBe("all");
    expect(mockFetch.mock.calls[0][2]).toBe("america");

    await vi.advanceTimersByTimeAsync(0);
    expect(catalyst.data()).toBe(PAYLOAD);

    // Re-selecting the current market is a no-op.
    mockFetch.mockClear();
    catalyst.setMarket("america");
    await vi.advanceTimersByTimeAsync(0);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(catalyst.data()).toBe(PAYLOAD);
    dispose();
  });

  it("normalizes market aliases and unknowns back to india", async () => {
    const store = useCatalystToday();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.market()).toBe("india");

    store.setMarket("usa" as unknown as CatalystApiMarket);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.market()).toBe("america");
    expect(mockFetch.mock.calls.at(-1)?.[2]).toBe("america");

    store.setMarket("europe" as unknown as CatalystApiMarket);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.market()).toBe("india");
    expect(mockFetch.mock.calls.at(-1)?.[2]).toBe("india");

    store.setMarket(" US " as unknown as CatalystApiMarket);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.market()).toBe("america");
    expect(mockFetch.mock.calls.at(-1)?.[2]).toBe("america");
  });

  it("does not re-run data subscribers when the poll returns the same payload", async () => {
    // Fresh equal objects, not the same reference: the poll parses a new JSON body.
    mockFetch.mockImplementation(async () => structuredClone(PAYLOAD));
    let runs = 0;
    let read!: () => unknown;
    const dispose = createRoot((root) => {
      const store = useCatalystToday();
      const seen = createMemo(() => {
        runs += 1;
        return store.data();
      });
      read = seen;
      return root;
    });
    try {
      read();
      await vi.advanceTimersByTimeAsync(0);
      read();
      expect(runs).toBe(2);

      await vi.advanceTimersByTimeAsync(CATALYST_POLL_MS);
      read();
      // The 30s poll re-delivered identical content: no second recompute.
      expect(runs).toBe(2);
    } finally {
      dispose();
    }
  });

  it("does not let a late india response overwrite a switched america payload", async () => {
    let resolveIndia!: (value: CatalystToday) => void;
    let resolveAmerica!: (value: CatalystToday) => void;
    mockFetch.mockReset();
    mockFetch.mockImplementation(
      (_signal?: AbortSignal, _sector?: string, marketArg?: string) =>
        new Promise<CatalystToday>((done) => {
          if (marketArg === "america") {
            resolveAmerica = done;
          } else {
            resolveIndia = done;
          }
        }),
    );

    const store = useCatalystToday();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][2]).toBe("india");

    store.setMarket("america");
    expect(store.market()).toBe("america");
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1][2]).toBe("america");

    // The aborted india request resolves late; it must be ignored.
    resolveIndia(PAYLOAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data()).toBeNull();

    // The america response is the one that lands.
    resolveAmerica(AMERICA);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data()).toBe(AMERICA);
    expect(store.data()?.market_id).toBe("america");
    expect(store.loading()).toBe(false);
  });

  it("polls at the 30s floor, not faster", async () => {
    const dispose = mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(CATALYST_POLL_MS - 1);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    dispose();
  });

  it("stops polling while the tab is hidden", async () => {
    const dispose = mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    setHidden(true);
    await vi.advanceTimersByTimeAsync(CATALYST_POLL_MS * 3);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("refreshes on visibility return only when the payload is stale", async () => {
    const dispose = mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // A quick glance away does not spend a request.
    setHidden(true);
    setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    setHidden(true);
    await vi.advanceTimersByTimeAsync(CATALYST_POLL_MS);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    dispose();
  });

  it("keeps a single request in flight", async () => {
    let resolve!: (value: CatalystToday) => void;
    mockFetch.mockReset();
    mockFetch.mockReturnValue(
      new Promise<CatalystToday>((done) => {
        resolve = done;
      }),
    );

    const store = useCatalystToday();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    store.refresh();
    store.refresh();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    resolve(PAYLOAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data()).toBe(PAYLOAD);
  });

  it("exposes no data and loading until the first payload lands", async () => {
    let resolve!: (value: CatalystToday) => void;
    mockFetch.mockReset();
    mockFetch.mockReturnValue(
      new Promise<CatalystToday>((done) => {
        resolve = done;
      }),
    );

    const store = useCatalystToday();
    expect(store.data()).toBeNull();
    expect(store.loading()).toBe(true);
    expect(store.error()).toBeNull();

    resolve(PAYLOAD);
    await vi.advanceTimersByTimeAsync(0);

    expect(store.data()).toBe(PAYLOAD);
    expect(store.loading()).toBe(false);
  });

  it("retains the last good payload and surfaces the refresh error", async () => {
    const store = useCatalystToday();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data()).toBe(PAYLOAD);

    mockFetch.mockRejectedValue(new Error("catalysts service down"));
    store.refresh();
    await vi.advanceTimersByTimeAsync(0);

    expect(store.data()).toBe(PAYLOAD);
    expect(store.error()).toBe("catalysts service down");
    expect(store.loading()).toBe(false);
  });

  it("clears the error on the next success and replaces the payload", async () => {
    const store = useCatalystToday();
    await vi.advanceTimersByTimeAsync(0);

    mockFetch.mockRejectedValueOnce(new Error("temporary failure"));
    store.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.error()).toBe("temporary failure");

    mockFetch.mockResolvedValue(OTHER);
    store.refresh();
    await vi.advanceTimersByTimeAsync(0);

    expect(store.error()).toBeNull();
    expect(store.data()).toBe(OTHER);
  });

  it("aborts the in-flight request when the last consumer unmounts", () => {
    let signal: AbortSignal | undefined;
    mockFetch.mockReset();
    mockFetch.mockImplementation((passed?: AbortSignal) => {
      signal = passed;
      return new Promise<CatalystToday>(() => {});
    });

    const dispose = mount();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(false);

    dispose();
    expect(signal?.aborted).toBe(true);
  });

  it("leaves no timer behind after the last consumer unmounts", async () => {
    const dispose = mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    dispose();
    await vi.advanceTimersByTimeAsync(CATALYST_POLL_MS * 2);

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
