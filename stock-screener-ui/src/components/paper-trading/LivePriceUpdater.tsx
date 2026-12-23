import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { getAccessToken } from "../../state/auth";
import { isMarketOpenNow } from "../../state/holidays";
import { readSseStream } from "../../api/sse";
import { ApiError, apiErrorFromCode, apiErrorFromResponse, parseErrorBody } from "../../api/apiError";
import { API_BASE } from "@/api/config";
import { getPaperTradingState, setPositions } from "../../state/paperTrading";
import { DegradedNotice } from "../common/DegradedNotice";
import type { PaperPosition } from "../../types/paperTrading";

export interface LivePriceEvent {
  instrument_key: string;
  symbol: string;
  ltp: number;
  ltq?: string | number;
  ts?: string;
  /** Forward-compatible: absent on today's frames, present if the stream scopes a tick to one strategy. */
  strategy_id?: number | null;
  /** Previous close; omitted by the backend when the upstream tick carries no cp. Ignored by the price updater. */
  prev_close?: number | null;
  /** (ltp − prev_close)/prev_close ×100; omitted alongside `prev_close`. Ignored by the price updater. */
  day_change_pct?: number | null;
}

/** Capped exponential backoff for reopening the live-price SSE stream. */
export const SSE_RECONNECT_BASE_MS = 1_000;
export const SSE_RECONNECT_MAX_MS = 30_000;

export interface LivePositionPnlInput {
  side: string;
  entry_price: number;
  quantity: number;
  current_price: number;
  costs_est_entry?: number | null;
}

export interface LivePositionPnl {
  /** Backend `pnl` alias: gross unrealized PnL. */
  pnl: number;
  /** Gross minus estimated entry costs when present. */
  pnl_net_unrealized: number;
  pnl_gross: number;
  /** Price-move pct (backend `unrealized_pnl_pct` convention); 0 when entry is 0, never Infinity. */
  pnl_pct: number;
}

/**
 * Single PnL formula shared by SSE ticks and the botControlApi fallback.
 * Tick mirror is a documented exception: the backend SSE stream carries price
 * only (no per-position PnL), so ticks must recompute locally — as the one
 * mirror of the backend formula (gross = side*(current-entry)*qty,
 * net = gross - costs_est_entry), parity-tested against backend fixture values.
 */
export function computeLivePositionPnl(input: LivePositionPnlInput): LivePositionPnl {
  const side = input.side === "SELL" ? -1 : 1;
  const pnl_gross = side * (input.current_price - input.entry_price) * input.quantity;
  const costs =
    input.costs_est_entry != null && Number.isFinite(input.costs_est_entry)
      ? input.costs_est_entry
      : 0;
  const pnl_net_unrealized = pnl_gross - costs;
  const pnl_pct = input.entry_price
    ? side * ((input.current_price - input.entry_price) / input.entry_price) * 100
    : 0;
  return { pnl: pnl_gross, pnl_net_unrealized, pnl_gross, pnl_pct };
}

export function LivePriceUpdater() {
  // Why the live feed is not delivering (missing Upstox credential, upstream
  // failure, …). Null while healthy. Shown to the user instead of a silent
  // reconnect loop whose only trace was a console warning.
  const [streamError, setStreamError] = createSignal<ApiError | null>(null);
  // Manual Retry: bumping this re-runs the effect, which aborts the current
  // connection/backoff wait and dials again immediately.
  const [reconnectNonce, setReconnectNonce] = createSignal(0);

  createEffect(() => {
    reconnectNonce();
    if (!isMarketOpenNow()) {
      // Outside the session the feed is not expected to run: no stale notice.
      setStreamError(null);
      return;
    }

    const controller = new AbortController();
    const token = getAccessToken();
    const headers: Record<string, string> = { Accept: "text/event-stream" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const sameNumber = (a: number, b: number) => a === b || (Number.isNaN(a) && Number.isNaN(b));

    // Coalesce SSE frames into one write per animation frame: a burst of ticks
    // (several symbols, or one symbol moving fast) must fan out to subscribers
    // once, not once per frame. The last tick per symbol+strategy wins; every
    // tick is still folded in order against the positions in state at flush.
    const pendingTicks = new Map<string, { symbol: string; price: LivePriceEvent }>();
    let frameHandle: ReturnType<typeof setTimeout> | number | null = null;
    const hasRaf = typeof requestAnimationFrame === "function";
    const scheduleFrame = (flush: () => void) =>
      hasRaf ? requestAnimationFrame(flush) : setTimeout(flush, 0);
    const cancelFrame = (handle: ReturnType<typeof setTimeout> | number) => {
      if (hasRaf) cancelAnimationFrame(handle as number);
      else clearTimeout(handle as ReturnType<typeof setTimeout>);
    };

    const flushPendingPrices = () => {
      frameHandle = null;
      if (pendingTicks.size === 0) return;
      const ticks = Array.from(pendingTicks.values());
      pendingTicks.clear();

      let changed = false;
      let positions: PaperPosition[] = getPaperTradingState().positions;
      for (const { symbol, price } of ticks) {
        // Strategy-aware: if the price event carries strategy_id, only update matching strategies.
        const priceStrategyId = price.strategy_id;
        positions = positions.map((pos: PaperPosition) => {
          if (pos.symbol !== symbol) return pos;
          if (priceStrategyId != null && pos.strategy_id !== priceStrategyId) return pos;
          const { pnl, pnl_pct: pnlPct, pnl_gross, pnl_net_unrealized } = computeLivePositionPnl({
            side: pos.side,
            entry_price: pos.entry_price,
            quantity: pos.quantity,
            current_price: price.ltp,
            costs_est_entry: pos.costs_est_entry,
          });
          if (
            sameNumber(pos.current_price, price.ltp) &&
            sameNumber(pos.pnl, pnl) &&
            sameNumber(pos.pnl_pct, pnlPct)
          ) {
            return pos;
          }
          changed = true;
          return {
            ...pos,
            current_price: price.ltp,
            pnl,
            pnl_pct: pnlPct,
            pnl_gross,
            pnl_net_unrealized,
          };
        });
      }
      // Dedupe against the positions actually in state, never a symbol-keyed
      // cache: two strategies can hold the same symbol, and a position added by
      // the REST poll still needs the current price when the ltp is unchanged.
      // An unheld-symbol tick must not re-emit the snapshot — every notify
      // rebuilds table rows and the chart even when no value moved.
      if (!changed) return;
      setPositions(positions);
    };

    const applyPrice = (symbol: string, price: LivePriceEvent) => {
      if (!Number.isFinite(price?.ltp) || price.ltp <= 0) return;
      pendingTicks.set(`${symbol}|${price.strategy_id ?? ""}`, { symbol, price });
      if (frameHandle == null) frameHandle = scheduleFrame(flushPendingPrices);
    };

    const signal = controller.signal;
    // Abortable delay so a pending reconnect never outlives the component.
    const waitBeforeReconnect = (ms: number) =>
      new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        let timer: ReturnType<typeof setTimeout>;
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        signal.addEventListener("abort", onAbort, { once: true });
      });

    void (async () => {
      let backoff = SSE_RECONNECT_BASE_MS;
      while (!signal.aborted) {
        try {
          const response = await fetch(`${API_BASE}/api/paper/live/stream`, {
            headers,
            signal,
          });
          if (signal.aborted) break;
          if (!response.ok) {
            setStreamError(
              await apiErrorFromResponse(
                response,
                `Live prices unavailable (HTTP ${response.status})`,
              ),
            );
          } else {
            await readSseStream(
              response,
              (frame) => {
                if (frame.event === "error") {
                  try {
                    const parsed: unknown = frame.data ? JSON.parse(frame.data) : null;
                    const { code, detail } = parseErrorBody(parsed);
                    setStreamError(apiErrorFromCode(code, detail, "Live prices unavailable"));
                  } catch {
                    setStreamError(
                      new ApiError("Live prices unavailable", null, null, "server"),
                    );
                  }
                  return;
                }
                if (frame.event === "connected" || frame.event === "nosymbols") {
                  setStreamError(null);
                  return;
                }
                if (frame.event !== "price" || !frame.data) return;
                try {
                  const data = JSON.parse(frame.data) as LivePriceEvent & { type: string };
                  if (data.symbol && data.ltp != null) applyPrice(data.symbol, data);
                } catch {
                  // skip malformed frame
                }
              },
              { signal },
            );
            if (signal.aborted) break;
            console.warn("[LivePrices] SSE stream ended; reconnecting");
          }
        } catch (err: unknown) {
          if (signal.aborted) break;
          if ((err as { name?: string })?.name !== "AbortError") {
            console.warn("[LivePrices] Connection error:", err);
          }
        }
        await waitBeforeReconnect(backoff);
        backoff = Math.min(backoff * 2, SSE_RECONNECT_MAX_MS);
      }
    })();

    onCleanup(() => {
      controller.abort();
      // A frame scheduled after the last tick must not write into the store
      // once the updater is gone.
      if (frameHandle != null) {
        cancelFrame(frameHandle);
        frameHandle = null;
      }
      pendingTicks.clear();
    });
  });

  return (
    <>
      <div data-testid="live-price-updater" style={{ display: "none" }} />
      <Show when={streamError()}>
        {(error) => (
          <DegradedNotice
            layout="band"
            class="mb-1 shrink-0"
            error={error()}
            onRetry={() => setReconnectNonce((n) => n + 1)}
            retryLabel="Reconnect"
            data-testid="paper-live-degraded"
            retryTestId="paper-live-retry"
          />
        )}
      </Show>
    </>
  );
}
