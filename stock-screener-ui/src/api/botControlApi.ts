import type { PortfolioStatus } from "../types/paperTrading";
import {
  setBotStatus,
  setBotSnapshot,
  setLoading,
  setError,
  setupAutoRefresh,
  stopAutoRefresh,
  setPortfolio,
  setPositions,
  beginPaperTradingBatch,
  endPaperTradingBatch,
} from "../state/paperTrading";
import { apiFetch } from "../state/auth";
import { refreshLiveData } from "./paperTrading";
import { computeLivePositionPnl } from "../components/paper-trading/LivePriceUpdater";

let _abortController: AbortController | null = null;

import { API_BASE } from "@/api/config";


type PaperBotStatus = {
  running: boolean;
  pid: number | null;
  log_file: string | null;
};

export type { PaperBotStatus };

export async function fetchPaperBotStatus(): Promise<PaperBotStatus | null> {
  try {
    const data = await apiFetch(`${API_BASE}/api/paper/bot/status`);
    setBotStatus(!!data.running, data.pid ?? null, data.log_file ?? null);
    return data;
  } catch (error) {
    console.error("Failed to fetch paper bot status:", error);
    setBotStatus(false, null, null);
    return null;
  }
}

export async function startPaperBot(): Promise<boolean> {
  try {
    const data = await apiFetch(`${API_BASE}/api/paper/bot/start`, { method: "POST" });
    setBotStatus(!!data.running, data.pid ?? null, data.log_file ?? null);
    return !!data.running;
  } catch (error) {
    console.error("Failed to start paper bot:", error);
    return false;
  }
}

export async function stopPaperBot(): Promise<boolean> {
  try {
    const data = await apiFetch(`${API_BASE}/api/paper/bot/stop`, { method: "POST" });
    setBotStatus(!!data.running, data.pid ?? null, data.log_file ?? null);
    return !data.running;
  } catch (error) {
    console.error("Failed to stop paper bot:", error);
    return false;
  }
}

export function initLiveAutoRefresh() {
  setupAutoRefresh(refreshLiveData, 20000); // 20 seconds
}

export function initBotAutoRefresh(botId: string) {
  setupAutoRefresh(() => refreshBotLiveData(botId), 20000); // 20 seconds
}

export function stopLiveAutoRefresh() {
  stopAutoRefresh();
}

export async function fetchBotSummaries(): Promise<any[]> {
  try {
    const data = await apiFetch(`${API_BASE}/api/bots/summary`);
    return data || [];
  } catch (error) {
    console.error("Failed to fetch bot summaries:", error);
    return [];
  }
}

export async function listBots(): Promise<any[]> {
  try {
    const data = await apiFetch(`${API_BASE}/api/bots`);
    return data || [];
  } catch (error) {
    console.error("Failed to list bots:", error);
    return [];
  }
}

export async function getBot(botId: string, signal?: AbortSignal): Promise<any | null> {
  try {
    const data = await apiFetch(`${API_BASE}/api/bots/${botId}`, { signal });
    return data;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    console.error("Failed to get bot:", error);
    return null;
  }
}

export async function startBot(
  botId: string,
): Promise<{ success: boolean; pid?: number; log_file?: string | null; message?: string }> {
  try {
    const data = await apiFetch(`${API_BASE}/api/bots/${botId}/start`, {
      method: "POST",
    });
    const started = !!data.pid;

    // The start endpoint does not return `running`, but the UI state depends on it.
    if (started) {
      setBotStatus(true, data.pid ?? null, data.log_file ?? null);
    }

    return {
      success: started,
      pid: data.pid,
      log_file: data.log_file ?? null,
      message: data.message,
    };
  } catch (error) {
    console.error("Failed to start bot:", error);
    return {
      success: false,
      message: error instanceof Error ? error.message : "Failed to start bot",
    };
  }
}

export async function stopBot(botId: string): Promise<{ success: boolean; message?: string }> {
  try {
    const data = await apiFetch(`${API_BASE}/api/bots/${botId}/stop`, {
      method: "POST",
    });

    setBotStatus(false, null, null);

    return { success: true, message: data.message };
  } catch (error) {
    console.error("Failed to stop bot:", error);
    return {
      success: false,
      message: error instanceof Error ? error.message : "Failed to stop bot",
    };
  }
}

export async function fetchBotPortfolio(botId: string, signal?: AbortSignal): Promise<any | null> {
  try {
    const data = await apiFetch(`${API_BASE}/api/bots/${botId}/portfolio`, { signal });
    return data;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    console.error("Failed to fetch bot portfolio:", error);
    return null;
  }
}

export async function fetchBotPositions(
  botId: string,
  strategyId?: string,
  signal?: AbortSignal,
): Promise<any[]> {
  try {
    const params = new URLSearchParams();
    if (strategyId) params.set("strategy_id", strategyId);
    const url = `${API_BASE}/api/bots/${botId}/positions${params.toString() ? "?" + params : ""}`;
    const data = await apiFetch(url, { signal });
    return data.positions || [];
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    console.error("Failed to fetch bot positions:", error);
    return [];
  }
}

export interface ScanItemsResponse {
  items: any[];
  timestamp: string | null;
}

export async function fetchBotScanItems(
  botId: string,
  strategyId?: string,
  signal?: AbortSignal,
): Promise<ScanItemsResponse> {
  try {
    const params = new URLSearchParams();
    if (strategyId) params.set("strategy_id", strategyId);
    const url = `${API_BASE}/api/bots/${botId}/scan${params.toString() ? "?" + params : ""}`;
    const data = await apiFetch(url, { signal });
    return { items: data.scan_items || [], timestamp: data.timestamp || null };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    console.error("Failed to fetch bot scan items:", error);
    return { items: [], timestamp: null };
  }
}

export async function fetchBotStrategyPerformance(
  botId: string,
  includeTest: boolean = true,
): Promise<any | null> {
  try {
    const params = new URLSearchParams();
    if (!includeTest) params.set("include_test", "false");
    const url = `${API_BASE}/api/bots/${botId}/strategy-performance${params.toString() ? "?" + params : ""}`;
    const data = await apiFetch(url);
    return data;
  } catch (error) {
    console.error("Failed to fetch bot strategy performance:", error);
    return null;
  }
}

export function normalizeBotPortfolio(portfolio: any, positions: any[]): PortfolioStatus {
  const totalPositions = Number(portfolio?.total_positions ?? positions.length ?? 0);

  return {
    initial_capital: Number(portfolio?.initial_capital ?? 0),
    cash: Number(portfolio?.cash ?? 0),
    margin_used: Number(portfolio?.margin_used ?? portfolio?.capital_used ?? 0),
    position_value: Number(portfolio?.position_value ?? 0),
    unrealized_pnl: Number(portfolio?.unrealized_pnl ?? 0),
    unrealized_pnl_net: Number(portfolio?.unrealized_pnl_net ?? 0),
    realized_pnl: Number(portfolio?.realized_pnl ?? 0),
    realized_pnl_today_net: Number(portfolio?.realized_pnl_today_net ?? 0),
    total_value: Number(portfolio?.total_value ?? 0),
    total_pnl: Number(portfolio?.total_pnl ?? 0),
    total_pnl_pct: Number(portfolio?.total_pnl_pct ?? 0),
    positions: totalPositions,
    trades: Number(portfolio?.trades ?? portfolio?.total_trades ?? 0),
    // Backend-owned daily fields verbatim: no trades aggregation, no pct derivation.
    daily_pnl: Number(portfolio?.daily_pnl ?? 0),
    daily_pnl_pct: Number(portfolio?.daily_pnl_pct ?? 0),
    day_start_total_value: Number(portfolio?.day_start_total_value ?? 0),
    daily_trades: Number(portfolio?.daily_trades ?? 0),
    open_positions: Number(portfolio?.open_positions ?? totalPositions),
    max_daily_loss_pct: Number(portfolio?.max_daily_loss_pct ?? 0),
    daily_loss_limit_exceeded: Boolean(portfolio?.daily_loss_limit_exceeded ?? false),
  };
}

let _botDataReqId = 0;

export async function refreshBotLiveData(botId: string): Promise<void> {
  _abortController?.abort();
  _abortController = new AbortController();
  const signal = _abortController.signal;
  const reqId = ++_botDataReqId;
  setLoading(true);
  beginPaperTradingBatch();
  try {
    const [botInfo, portfolioData, positions, scanRes] = await Promise.all([
      getBot(botId, signal),
      fetchBotPortfolio(botId, signal),
      fetchBotPositions(botId, undefined, signal),
      fetchBotScanItems(botId, undefined, signal),
    ]);
    if (reqId !== _botDataReqId) return;
    const scanItems = scanRes?.items ?? [];
    const scanTimestamp = scanRes?.timestamp ?? null;

    if (botInfo) {
      setBotStatus(!!botInfo.running, botInfo.pid ?? null, null);
    }

    if (reqId !== _botDataReqId) return;

    const watchlist =
      portfolioData && Array.isArray(portfolioData.watchlist)
        ? portfolioData.watchlist
        : Array.from(new Set(scanItems.map((item: any) => item?.symbol).filter(Boolean)));

    const paperPositions = positions.map((p: any) => {
      const cp = p.current_price ?? p.entry_price;
      // Null-check only: a legit backend 0 must never trigger recomputation.
      // Backend `unrealized_*`/`pnl` are gross; `pnl_net_unrealized` is net of entry costs.
      let pnl: number | null = p.unrealized_pnl ?? p.pnl ?? null;
      let pnlPct: number | null = p.unrealized_pnl_pct ?? p.pnl_pct ?? null;
      let pnlGross: number | null = p.pnl_gross ?? p.unrealized_pnl ?? p.pnl ?? null;
      let pnlNet: number | null = p.pnl_net_unrealized ?? null;
      if (
        (pnl == null || pnlPct == null || pnlNet == null) &&
        p.current_price != null &&
        p.entry_price != null &&
        p.quantity != null
      ) {
        const computed = computeLivePositionPnl({
          side: p.side,
          entry_price: p.entry_price,
          quantity: p.quantity,
          current_price: cp,
          costs_est_entry: p.costs_est_entry,
        });
        pnl ??= computed.pnl;
        pnlPct ??= computed.pnl_pct;
        pnlGross ??= computed.pnl_gross;
        pnlNet ??= computed.pnl_net_unrealized;
      }
      return {
        symbol: p.symbol,
        side: p.side,
        quantity: p.quantity,
        entry_price: p.entry_price,
        current_price: cp,
        entry_time: p.entry_time,
        stop_loss: p.stop_loss || 0,
        take_profit: p.take_profit || 0,
        pnl: pnl ?? 0,
        pnl_pct: pnlPct ?? 0,
        pnl_net_unrealized: pnlNet ?? undefined,
        pnl_gross: pnlGross ?? undefined,
        costs_est_entry: p.costs_est_entry,
        lot_size: p.lot_size ?? null,
        qty_units: p.qty_units ?? null,
        margin_used: p.margin_used || 0,
        strategy_id: p.strategy_id,
        strategy_name: p.strategy_name,
        entry_reason: p.entry_reason || p.reason || "",
        // Open positions have no exit yet — `PaperPosition.exit_reason` is optional,
        // so leave the key off rather than writing null.
        peak_price: p.peak_price || 0,
        low_price: p.low_price || 0,
        notes: p.notes || "",
        id: p.id || "",
        order_id: p.order_id || "",
      };
    });

    // Scan/watchlist state updates independently of the portfolio fetch so a
    // transient portfolio failure never freezes the watchlist scan card.
    setPositions(paperPositions);
    setBotSnapshot({
      timestamp: scanTimestamp ?? new Date().toISOString(),
      watchlist,
      strategy_watchlists: portfolioData?.strategy_watchlists ?? {},
      open_positions: positions.map((p: any) => p.symbol),
      scan_items: scanItems,
      signals: [],
    });

    if (portfolioData) {
      setPortfolio(normalizeBotPortfolio(portfolioData.portfolio, positions));
    }
  } catch (error) {
    if (reqId === _botDataReqId) {
      setError(error instanceof Error ? error.message : "Unknown error");
    }
  } finally {
    if (reqId === _botDataReqId) {
      setLoading(false);
    }
    endPaperTradingBatch();
  }
}
