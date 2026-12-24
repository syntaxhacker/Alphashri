// @vitest-environment happy-dom
/**
 * PERF PROBE (FE-01 follow-up): 20 live ticks that change only one position's
 * price must not wake components that read other slices of the paper-trading
 * snapshot. Counts snapshot reads (= component re-renders of the subscribed
 * slice), not wall time (pattern: src/components/window/perfProbe.test.tsx).
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { JSX } from "solid-js";
import { ActivityFeed } from "./ActivityFeed";
import { PerformanceAnalytics } from "./PerformanceAnalytics";
import { PaperChart } from "./PaperChart";
import { PaperSettings } from "./PaperSettings";
import { initialPaperTradingState } from "../../state/paperTrading";
import type { PaperTradingState } from "../../types/paperTrading";

const probe = vi.hoisted(() => ({
  state: null as PaperTradingState | null,
  snapshotReads: 0,
  globalListeners: new Set<() => void>(),
  fieldListeners: new Map<string, Set<() => void>>(),
}));

vi.mock("../../state/paperTrading", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/paperTrading")>();
  return {
    ...actual,
    getPaperTradingState: () => {
      probe.snapshotReads += 1;
      return probe.state ?? actual.getPaperTradingState();
    },
    subscribe: (callback: () => void) => {
      probe.globalListeners.add(callback);
      return () => probe.globalListeners.delete(callback);
    },
    subscribeToFields: (fields: string[], callback: () => void) => {
      for (const field of fields) {
        let listeners = probe.fieldListeners.get(field);
        if (!listeners) probe.fieldListeners.set(field, (listeners = new Set()));
        listeners.add(callback);
      }
      return () => {
        for (const field of fields) probe.fieldListeners.get(field)?.delete(callback);
      };
    },
  };
});

vi.mock("../../api/paperTrading", () => ({
  fetchActivityFeed: vi.fn(async () => []),
  fetchAnalytics: vi.fn(async () => null),
  fetchPaperChart: vi.fn(async () => undefined),
  fetchStrategyConfig: vi.fn(async () => undefined),
  updateStrategyConfig: vi.fn(async () => undefined),
  resetStrategyConfig: vi.fn(async () => undefined),
}));

vi.mock("../../api/strategies", () => ({
  listStrategies: vi.fn(async () => ({ strategies: [] })),
}));

const position = {
  symbol: "RELIANCE",
  side: "BUY" as const,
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
};

beforeEach(() => {
  probe.snapshotReads = 0;
  probe.globalListeners.clear();
  probe.fieldListeners.clear();
  probe.state = { ...initialPaperTradingState, positions: [position] };
});

afterEach(() => {
  cleanup();
});

/** Mirrors createFieldSubscriber.deliver: globals always, field listeners by field. */
function fanOut(fields: Array<keyof PaperTradingState>) {
  for (const listener of Array.from(probe.globalListeners)) listener();
  const due = new Set<() => void>();
  for (const field of fields) {
    for (const listener of probe.fieldListeners.get(field) ?? []) due.add(listener);
  }
  for (const listener of Array.from(due)) listener();
}

function emitPositionTick(i: number) {
  const state = probe.state!;
  probe.state = {
    ...state,
    positions: state.positions.map((p, index) =>
      index === 0 ? { ...p, current_price: 100 + i, pnl: i * 10 } : p,
    ),
  };
  fanOut(["positions"]);
}

function rendersFor(component: () => JSX.Element): number {
  render(component);
  // The mount read is not a tick-driven re-render.
  probe.snapshotReads = 0;
  for (let i = 1; i <= 20; i += 1) emitPositionTick(i);
  return probe.snapshotReads;
}

describe("PERF PROBE — paper-trading snapshot fan-out", () => {
  const cases: Array<[string, () => JSX.Element]> = [
    ["ActivityFeed", () => <ActivityFeed />],
    ["PerformanceAnalytics", () => <PerformanceAnalytics />],
    ["PaperChart", () => <PaperChart />],
    ["PaperSettings", () => <PaperSettings />],
  ];

  for (const [name, component] of cases) {
    test(`${name}: 20 position-only ticks do not re-render it`, () => {
      const renders = rendersFor(component);
      console.log("[PERF snapshot]", JSON.stringify({ component: name, ticks: 20, renders }));
      expect(renders).toBe(0);
    });
  }
});
