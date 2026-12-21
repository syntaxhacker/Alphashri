import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/auth", () => ({
  fetchJsonWithAuth: vi.fn(),
}));

import { fetchJsonWithAuth } from "../state/auth";
import { API_BASE } from "./config";
import {
  MONTE_CARLO_ENDPOINT,
  createMonteCarloSeed,
  runMonteCarlo,
  toMonteCarloWireRequest,
} from "./monteCarlo";
import type { MonteCarloRequest, MonteCarloSummary } from "../types/monteCarlo";

const MAX_SEED = 0xffff_ffff;

const PAYLOAD: MonteCarloRequest = {
  trade_pnl: [120, -80, 45, -20],
  n_sims: 500,
  method: "shuffle",
  seed: null,
  initial_equity: 100_000,
  ruin_threshold_fraction: 0.5,
  horizon: 100,
};

function makeSummary(): MonteCarloSummary {
  return {
    method: "permutation",
    n_sims: 500,
    seed: 42,
    horizon: 100,
    initial_equity: 100_000,
    ruin_threshold: 0.5,
    percentiles: {
      final_pnl: { p5: -1000, p25: -200, p50: 150, p75: 600, p95: 1200 },
      max_drawdown_pct: { p5: 1.5, p25: 3, p50: 5, p75: 8, p95: 12 },
    },
    prob_profit: 0.58,
    risk_of_ruin: 0.04,
    expectancy_mean: 16.25,
    expectancy_p5: -30,
    expectancy_p95: 55,
    longest_loss_streak_median: 4,
    longest_loss_streak_p95: 9,
    worst_final_pnl: -1500,
    best_final_pnl: 2100,
    histogram: { bins: [-1500, 0, 1500], counts: [120, 380] },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("toMonteCarloWireRequest", () => {
  it("maps the UI's shuffle method to the backend's permutation", () => {
    const wire = toMonteCarloWireRequest(PAYLOAD);

    expect(wire.method).toBe("permutation");
  });

  it("keeps bootstrap as-is", () => {
    const wire = toMonteCarloWireRequest({ ...PAYLOAD, method: "bootstrap", seed: 7 });

    expect(wire.method).toBe("bootstrap");
    expect(wire.seed).toBe(7);
  });

  it("maps ruin_threshold_fraction to ruin_threshold and drops the fraction key", () => {
    const wire = toMonteCarloWireRequest({ ...PAYLOAD, ruin_threshold_fraction: 0.35 });

    expect(wire.ruin_threshold).toBe(0.35);
    expect(wire).not.toHaveProperty("ruin_threshold_fraction");
  });

  it("keeps an explicit seed of 0 (nullish, not falsy, fallback)", () => {
    expect(toMonteCarloWireRequest({ ...PAYLOAD, seed: 0 }).seed).toBe(0);
  });

  it("generates a seed when null or omitted", () => {
    for (const seed of [null, undefined]) {
      const wire = toMonteCarloWireRequest({ ...PAYLOAD, seed });
      expect(Number.isInteger(wire.seed)).toBe(true);
      expect(wire.seed).toBeGreaterThanOrEqual(0);
      expect(wire.seed).toBeLessThanOrEqual(MAX_SEED);
    }
  });

  it("passes the remaining fields through unchanged", () => {
    const wire = toMonteCarloWireRequest(PAYLOAD);

    expect(wire.trade_pnl).toEqual(PAYLOAD.trade_pnl);
    expect(wire.n_sims).toBe(PAYLOAD.n_sims);
    expect(wire.initial_equity).toBe(PAYLOAD.initial_equity);
    expect(wire.horizon).toBe(PAYLOAD.horizon);
  });
});

describe("createMonteCarloSeed", () => {
  it("stays a non-negative 32-bit integer", () => {
    for (let i = 0; i < 50; i += 1) {
      const seed = createMonteCarloSeed();
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThanOrEqual(MAX_SEED);
    }
  });

  it("uses the platform CSPRNG when available", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (buffer: Uint32Array) => {
        buffer[0] = 123456;
        return buffer;
      },
    });

    expect(createMonteCarloSeed()).toBe(123456);
  });

  it("falls back to Math.random when the CSPRNG is unavailable", () => {
    vi.stubGlobal("crypto", undefined);
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      expect(createMonteCarloSeed()).toBe(Math.floor(0.5 * (MAX_SEED + 1)));
    } finally {
      random.mockRestore();
    }
  });
});

describe("runMonteCarlo", () => {
  it("POSTs the wire request to the Monte Carlo endpoint with the signal", async () => {
    const mockedFetchJson = vi.mocked(fetchJsonWithAuth);
    const summary = makeSummary();
    mockedFetchJson.mockResolvedValue(summary);
    const controller = new AbortController();

    const result = await runMonteCarlo(PAYLOAD, { signal: controller.signal });

    expect(result).toBe(summary);
    const [url, init, fallback] = mockedFetchJson.mock.calls[0];
    expect(url).toBe(`${API_BASE}${MONTE_CARLO_ENDPOINT}`);
    expect(init).toMatchObject({ method: "POST", signal: controller.signal });
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.method).toBe("permutation");
    expect(body.ruin_threshold).toBe(PAYLOAD.ruin_threshold_fraction);
    expect(body).not.toHaveProperty("ruin_threshold_fraction");
    expect(fallback).toBe("Monte Carlo request failed");
  });

  it("passes no signal when the caller gives none", async () => {
    const mockedFetchJson = vi.mocked(fetchJsonWithAuth);
    mockedFetchJson.mockResolvedValue(makeSummary());

    await runMonteCarlo(PAYLOAD);

    expect(mockedFetchJson.mock.calls[0][1]).toMatchObject({ signal: undefined });
  });

  it("propagates the typed backend error", async () => {
    const mockedFetchJson = vi.mocked(fetchJsonWithAuth);
    mockedFetchJson.mockRejectedValue(new Error("trade_pnl must not be empty"));

    await expect(runMonteCarlo(PAYLOAD)).rejects.toThrow("trade_pnl must not be empty");
  });
});
