// @vitest-environment happy-dom
/**
 * PERF PROBE (FE-01): N live price ticks must not fan out N notifications to
 * every paper-trading subscriber. Counts callbacks on the real store, not wall
 * time (pattern: src/components/window/perfProbe.test.tsx).
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LivePriceUpdater } from "./LivePriceUpdater";
import { getPaperTradingState, resetPaperTradingState, setPositions, subscribe } from "../../state/paperTrading";
import type { PaperPosition } from "../../types/paperTrading";

type SseFrame = { event: string; data: string };

const frameHandlers: Array<(frame: SseFrame) => void> = [];

vi.mock("../../api/sse", () => ({
  readSseStream: vi.fn(async (_response: unknown, handler: (frame: SseFrame) => void) => {
    frameHandlers.push(handler);
  }),
}));

vi.mock("../../state/holidays", () => ({
  isMarketOpenNow: () => true,
}));

vi.mock("../../state/auth", () => ({
  getAccessToken: vi.fn(() => "tok"),
}));

vi.mock("@/api/config", () => ({
  API_BASE: "http://test.local",
}));

vi.mock("../../api/paperTrading", () => ({
  deleteTrade: vi.fn(),
  updateTradeNotes: vi.fn(),
  updatePositionNotes: vi.fn(),
}));

const position = (overrides: Partial<PaperPosition> = {}): PaperPosition => ({
  symbol: "RELIANCE",
  side: "BUY",
  quantity: 10,
  entry_price: 100,
  current_price: 100,
  entry_time: "2026-11-16T09:15:00",
  stop_loss: 90,
  take_profit: 120,
  pnl: 0,
  pnl_pct: 0,
  margin_used: 1000,
  order_id: "ord-1",
  strategy_id: 1,
  strategy_name: "ORB",
  ...overrides,
});

function tick(symbol: string, ltp: number) {
  for (const handler of frameHandlers) {
    handler({ event: "price", data: JSON.stringify({ symbol, ltp }) });
  }
}

beforeEach(() => {
  frameHandlers.length = 0;
  resetPaperTradingState();
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true }) as Response));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetPaperTradingState();
});

describe("PERF PROBE — live price tick fan-out", () => {
  test("N ticks in one frame fan out to < N subscriber notifications", async () => {
    setPositions([position()]);
    let notifications = 0;
    const unsubscribe = subscribe(() => {
      notifications += 1;
    });

    render(() => <LivePriceUpdater />);
    await vi.waitFor(() => expect(frameHandlers.length).toBeGreaterThan(0));

    const N = 40;
    for (let i = 1; i <= N; i += 1) tick("RELIANCE", 100 + i);

    await vi.waitFor(() => {
      expect(getPaperTradingState().positions[0].current_price).toBe(100 + N);
    });
    // Drain any frame still scheduled after the last write.
    await new Promise((resolve) => setTimeout(resolve, 50));

    const rows = {
      ticks: N,
      notifications,
      finalPrice: getPaperTradingState().positions[0].current_price,
    };
    console.log("[PERF live-tick]", JSON.stringify(rows));

    expect(rows.notifications).toBeLessThan(N);
    expect(rows.finalPrice).toBe(100 + N);
    unsubscribe();
  });

  test("ticks that match no held position never notify", async () => {
    setPositions([position()]);
    let notifications = 0;
    const unsubscribe = subscribe(() => {
      notifications += 1;
    });

    render(() => <LivePriceUpdater />);
    await vi.waitFor(() => expect(frameHandlers.length).toBeGreaterThan(0));

    for (let i = 0; i < 20; i += 1) tick("UNHELD", 500 + i);
    await new Promise((resolve) => setTimeout(resolve, 50));

    console.log("[PERF live-tick unheld]", JSON.stringify({ ticks: 20, notifications }));
    expect(notifications).toBe(0);
    unsubscribe();
  });
});

