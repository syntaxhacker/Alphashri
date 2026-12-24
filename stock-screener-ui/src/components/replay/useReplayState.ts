// Solid translation of src/hooks/useReplayState.ts (React, not converted yet).
// Same behavior: read replay config from the URL on mount, keep the URL in
// sync, and drive the replay engine via the shared replay store.
import { createEffect, createMemo, onCleanup, onMount } from "solid-js";
import { useStoreSnapshot } from "../paper-trading/storeSnapshot";
import { useStoreSubscription } from "../../hooks/useStoreSubscription";
import * as rs from "../../state/replay";
import { ApiError } from "../../api/apiError";
import { runReplay, fetchReplaySymbols, saveReplayConfig } from "../../api/replay";
import type { ReplayConfig, ReplayEvent, ReplayState, ReplayChartOptions } from "../../types/replay";

function configToParams(config: ReplayConfig): Record<string, string> {
  const p: Record<string, string> = {};
  if (config.date) p.date = config.date;
  if (config.end_date) p.end_date = config.end_date;
  if (config.strategy && config.strategy !== "ALL") p.strategy = config.strategy;
  if (config.symbols && config.symbols.length > 0) p.symbols = config.symbols.join(",");
  if (config.bot_uuid) p.bot = config.bot_uuid;
  return p;
}

function paramsToConfig(searchParams: URLSearchParams): Partial<ReplayConfig> {
  const p: Partial<ReplayConfig> = {};
  const date = searchParams.get("date");
  if (date) p.date = date;
  const end_date = searchParams.get("end_date");
  if (end_date) p.end_date = end_date;
  const strategy = searchParams.get("strategy");
  if (strategy) p.strategy = strategy;
  const symbols = searchParams.get("symbols");
  if (symbols) p.symbols = symbols.split(",").map(s => s.trim()).filter(Boolean);
  const bot = searchParams.get("bot");
  if (bot) p.bot_uuid = bot;
  return p;
}

export interface ReplayStateHandle {
  /** Reactive accessor for the replay store snapshot. */
  state: () => ReplayState;
  setConfig: (config: Partial<ReplayConfig>) => void;
  startReplay: () => void;
  stopReplay: () => void;
  reset: () => void;
  setSelectedSymbol: (symbol: string) => void;
  setStrategyFilter: (filter: string) => void;
  setHighlightedTrade: (tradeId: number | null) => void;
  setChartOptions: (options: Partial<ReplayChartOptions>) => void;
  loadSymbols: () => Promise<string[]>;
}

export function useReplayState(): ReplayStateHandle {
  const state = useStoreSnapshot(rs.subscribeToReplay, rs.getReplayState);
  // The URL effect only cares about config, not every replay tick.
  const configVersion = useStoreSubscription((cb) =>
    rs.subscribeToReplayFields(["config"], cb),
  );
  const config = createMemo(() => {
    configVersion();
    return rs.getReplayState().config;
  });

  // Seed the config from the URL on mount.
  onMount(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = paramsToConfig(params);
    if (Object.keys(fromUrl).length > 0) {
      rs.setConfig(fromUrl);
    }
  });

  // Keep the URL in sync with the config (history.replaceState, no navigation).
  createEffect(() => {
    const currentConfig = config();
    const params = configToParams(currentConfig);
    const qs = new URLSearchParams(params).toString();
    const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    if (window.location.href !== `${window.location.origin}${newUrl}`) {
      window.history.replaceState(null, "", newUrl);
    }
  });

  // Coalesce SSE apply passes: a frame usually arrives per candle/trade, while
  // the UI only needs one reactive update per ~50ms. Terminal events flush
  // synchronously so done/error state is visible immediately.
  let pendingEvents: ReplayEvent[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const applyEvent = (event: ReplayEvent) => {
    switch (event.type) {
      case "loaded":
        rs.setTotals(event.symbols, event.candles);
        break;
      case "progress":
        rs.setProgress(event);
        break;
      case "or_levels":
        rs.addORLevels(event);
        if (!rs.getReplayState().selectedSymbol) {
          rs.setSelectedSymbol(event.symbol);
        }
        break;
      case "pivot_levels": {
        const normalized = {
          ...event,
          pp: (event as any).PP ?? (event as any).pp,
          r1: (event as any).R1 ?? (event as any).r1,
          r2: (event as any).R2 ?? (event as any).r2,
          s1: (event as any).S1 ?? (event as any).s1,
          s2: (event as any).S2 ?? (event as any).s2,
        };
        rs.addPivotLevels(normalized);
        break;
      }
      case "52w_high":
        rs.add52WLevel(event);
        break;
      case "ema_series":
        rs.setEMAData(event);
        break;
      case "candles":
        rs.addCandles(event.symbol, event.candles);
        if (!rs.getReplayState().selectedSymbol) {
          rs.setSelectedSymbol(event.symbol);
        }
        break;
      case "trade_open":
        if (!rs.getReplayState().selectedSymbol) {
          rs.setSelectedSymbol(event.symbol);
        }
        rs.addOpenPosition({
          strategy: event.strategy,
          symbol: event.symbol,
          side: event.side,
          entry_price: event.price,
          sl: event.sl,
          tp: event.tp,
          entry_time: event.time,
          quantity: event.quantity,
        });
        break;
      case "trade_close":
        rs.closeOpenPosition(event.symbol, event.strategy);
        rs.addTrade({ ...event, exit_reason: event.reason });
        rs.setSelectedSymbol(event.symbol);
        break;
      case "summary":
        rs.setSummary(event);
        break;
      case "error":
        rs.setError(event.message);
        break;
      case "done":
        rs.stopRunning();
        break;
    }
  };

  const flushPendingEvents = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingEvents.length === 0) return;
    const events = pendingEvents;
    pendingEvents = [];
    rs.batchReplayUpdates(() => {
      for (const event of events) applyEvent(event);
    });
  };

  const onReplayEvent = (event: ReplayEvent) => {
    pendingEvents.push(event);
    if (event.type === "done" || event.type === "error") {
      flushPendingEvents();
      return;
    }
    if (flushTimer === null) {
      flushTimer = setTimeout(flushPendingEvents, 50);
    }
  };

  onCleanup(() => {
    flushPendingEvents();
  });

  const startReplay = () => {
    const currentConfig = rs.getReplayState().config;
    const autoName = `${currentConfig.date}${currentConfig.end_date ? '→' + currentConfig.end_date : ''}_${currentConfig.symbols.length || 'all'}sym`;
    saveReplayConfig(autoName, currentConfig, `Auto-saved ${new Date().toISOString()}`).catch(() => {});
    rs.startRunning();

    runReplay(
      currentConfig,
      onReplayEvent,
      (error: Error) => {
        flushPendingEvents();
        rs.setError(
          error.message,
          error instanceof ApiError ? error.retryAfterMs : null,
        );
      },
      () => {
        flushPendingEvents();
        if (rs.getReplayState().isRunning) rs.stopRunning();
      },
    );
  };

  const stopReplay = () => {
    rs.stopRunning();
  };

  const reset = () => {
    rs.reset();
  };

  const loadSymbols = async (): Promise<string[]> => {
    return fetchReplaySymbols();
  };

  return {
    state,
    setConfig: rs.setConfig,
    startReplay,
    stopReplay,
    reset,
    setSelectedSymbol: rs.setSelectedSymbol,
    setStrategyFilter: rs.setStrategyFilter,
    // ReplayPage calls this on both chart and row trade clicks; the store has
    // always exported it, the handle just never surfaced it, so any trade click
    // threw "replay.setHighlightedTrade is not a function" and blanked the page.
    setHighlightedTrade: rs.setHighlightedTrade,
    setChartOptions: rs.setChartOptions,
    loadSymbols,
  };
}
