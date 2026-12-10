// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { createEffect, createSignal } from "solid-js";
import type { SectorHistoryMarket, SectorHistoryResponse } from "../../../types/sectorHistory";
import { useSectorHistory } from "./useSectorHistory";

interface Params {
  market: SectorHistoryMarket;
  years: number;
  signal?: AbortSignal;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function response(market: SectorHistoryMarket, asOf: string): SectorHistoryResponse {
  return {
    market,
    years: 5,
    cached: false,
    months: ["2026-01", "2026-02"],
    as_of: asOf,
    last_updated: "2026-03-01T00:00:00Z",
    source: "fixture",
    disclaimer: "",
    universe: ["Technology"],
    series: [
      {
        name: "Technology",
        is_benchmark: false,
        monthly_returns: [1, 2],
        compounded_index: [101, 103.02],
        ranks: [1, 1],
      },
      {
        name: "Benchmark",
        is_benchmark: true,
        monthly_returns: [0, 0],
        compounded_index: [100, 100],
        ranks: [null, null],
      },
    ],
    risk: [
      {
        name: "Technology",
        max_drawdown: -5,
        current_drawdown: 0,
        recovery_days: 10,
        sharpe: 1,
        volatility: 12,
      },
    ],
    // hit_rate is a percent (0–100), not a 0–1 fraction.
    seasonality: [{ name: "Technology", month: 1, avg_return: 1, hit_rate: 50, n: 2 }],
    persistence: {
      by_sector: [],
      transition_matrix: [[0.6, 0.4]],
      transition_n: 3,
      bands: [
        { id: "top", label: "Top 3", min_rank: 1, max_rank: 3 },
        { id: "rest", label: "Rest", min_rank: 4, max_rank: 10 },
      ],
      band_transitions: [
        { source_band: "top", target_band: "rest", count: 2 },
        { source_band: "rest", target_band: "top", count: 1 },
      ],
    },
  };
}

/** Old-cache shape: no compounded_index, bands, band_transitions or transition_n. */
function legacyResponse(market: SectorHistoryMarket, asOf: string): SectorHistoryResponse {
  const fresh = response(market, asOf);
  return {
    ...fresh,
    series: fresh.series.map(({ compounded_index: _omitted, ...rest }) => rest),
    persistence: {
      by_sector: [],
      transition_matrix: [[0.6, 0.4]],
    } as SectorHistoryResponse["persistence"],
  };
}

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock("../../../api/sectorHistory", () => ({
  fetchSectorHistory: (...args: unknown[]) => fetchMock(...args),
}));

function Probe(props: { market: () => SectorHistoryMarket; years: () => number }) {
  const { data, loading, error, transitionN, bands, bandTransitions } = useSectorHistory(
    props.market,
    props.years,
  );
  const root = document.createElement("div");
  const market = document.createElement("span");
  const asOf = document.createElement("span");
  const loadingEl = document.createElement("span");
  const errorEl = document.createElement("span");
  const transitionNEl = document.createElement("span");
  const bandsEl = document.createElement("span");
  const bandTransitionsEl = document.createElement("span");
  const compoundedEl = document.createElement("span");
  market.dataset.testid = "market";
  asOf.dataset.testid = "as-of";
  loadingEl.dataset.testid = "loading";
  errorEl.dataset.testid = "error";
  transitionNEl.dataset.testid = "transition-n";
  bandsEl.dataset.testid = "bands";
  bandTransitionsEl.dataset.testid = "band-transitions";
  compoundedEl.dataset.testid = "compounded";
  createEffect(() => {
    market.textContent = data()?.market ?? "none";
    asOf.textContent = data()?.as_of ?? "none";
    loadingEl.textContent = loading() ? "yes" : "no";
    errorEl.textContent = error() ?? "";
    transitionNEl.textContent = String(transitionN());
    bandsEl.textContent = JSON.stringify(bands());
    bandTransitionsEl.textContent = JSON.stringify(bandTransitions());
    compoundedEl.textContent = JSON.stringify(data()?.series?.[0]?.compounded_index ?? null);
  });
  root.append(
    market,
    asOf,
    loadingEl,
    errorEl,
    transitionNEl,
    bandsEl,
    bandTransitionsEl,
    compoundedEl,
  );
  return root;
}

function trackRequests() {
  const requests: Array<{ params: Params; deferred: Deferred<SectorHistoryResponse> }> = [];
  fetchMock.mockImplementation((params: Params) => {
    const pending = deferred<SectorHistoryResponse>();
    requests.push({ params, deferred: pending });
    return pending.promise;
  });
  return requests;
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("useSectorHistory stale responses", () => {
  afterEach(() => {
    cleanup();
    fetchMock.mockReset();
  });

  test("keeps US data when the aborted India request resolves late", async () => {
    const requests = trackRequests();
    const [market, setMarket] = createSignal<SectorHistoryMarket>("india");
    render(() => Probe({ market, years: () => 5 }));

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].params).toMatchObject({ market: "india", years: 5 });
    setMarket("america");
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[0].params.signal?.aborted).toBe(true);

    requests[1].deferred.resolve(response("america", "2026-12-31"));
    await waitFor(() => expect(screen.getByTestId("as-of")).toHaveTextContent("2026-12-31"));

    requests[0].deferred.resolve(response("india", "1999-01-01"));
    await flush();

    expect(screen.getByTestId("as-of")).toHaveTextContent("2026-12-31");
    expect(screen.getByTestId("market")).toHaveTextContent("america");
    expect(screen.getByTestId("error")).toBeEmptyDOMElement();
  });

  test("ignores a stale rejection without surfacing an error", async () => {
    const requests = trackRequests();
    const [market, setMarket] = createSignal<SectorHistoryMarket>("india");
    render(() => Probe({ market, years: () => 5 }));

    await waitFor(() => expect(requests).toHaveLength(1));
    setMarket("america");
    await waitFor(() => expect(requests).toHaveLength(2));
    requests[1].deferred.resolve(response("america", "2026-12-31"));
    await waitFor(() => expect(screen.getByTestId("as-of")).toHaveTextContent("2026-12-31"));

    requests[0].deferred.reject(new Error("sector_history_unavailable"));
    await flush();

    expect(screen.getByTestId("error")).toBeEmptyDOMElement();
    expect(screen.getByTestId("as-of")).toHaveTextContent("2026-12-31");
  });

  test("aborts the in-flight request on unmount", async () => {
    const requests = trackRequests();
    const { unmount } = render(() => Probe({ market: () => "india", years: () => 5 }));
    await waitFor(() => expect(requests).toHaveLength(1));

    const signal = requests[0].params.signal;
    unmount();
    expect(signal?.aborted).toBe(true);

    requests[0].deferred.resolve(response("india", "1999-01-01"));
    await flush();
  });

  test("passes bands, band transitions, transition_n and compounded_index through unchanged", async () => {
    const requests = trackRequests();
    render(() => Probe({ market: () => "india", years: () => 5 }));
    await waitFor(() => expect(requests).toHaveLength(1));

    requests[0].deferred.resolve(response("india", "2026-03-31"));

    await waitFor(() => expect(screen.getByTestId("as-of")).toHaveTextContent("2026-03-31"));
    expect(screen.getByTestId("transition-n")).toHaveTextContent("3");
    expect(JSON.parse(screen.getByTestId("bands").textContent ?? "")).toEqual([
      { id: "top", label: "Top 3", min_rank: 1, max_rank: 3 },
      { id: "rest", label: "Rest", min_rank: 4, max_rank: 10 },
    ]);
    expect(JSON.parse(screen.getByTestId("band-transitions").textContent ?? "")).toEqual([
      { source_band: "top", target_band: "rest", count: 2 },
      { source_band: "rest", target_band: "top", count: 1 },
    ]);
    // No client-side compounding: the backend array arrives exactly as sent.
    expect(JSON.parse(screen.getByTestId("compounded").textContent ?? "")).toEqual([101, 103.02]);
  });

  test("returns empty bands/transitions and no transition_n for an old-cache payload", async () => {
    const requests = trackRequests();
    render(() => Probe({ market: () => "india", years: () => 5 }));
    await waitFor(() => expect(requests).toHaveLength(1));

    requests[0].deferred.resolve(legacyResponse("india", "2026-03-31"));

    await waitFor(() => expect(screen.getByTestId("as-of")).toHaveTextContent("2026-03-31"));
    expect(screen.getByTestId("transition-n")).toHaveTextContent("undefined");
    expect(screen.getByTestId("bands")).toHaveTextContent("[]");
    expect(screen.getByTestId("band-transitions")).toHaveTextContent("[]");
    expect(screen.getByTestId("compounded")).toHaveTextContent("null");
    expect(screen.getByTestId("error")).toBeEmptyDOMElement();
  });
});
