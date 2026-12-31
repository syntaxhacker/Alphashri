import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { Box, Loader, Text, typeStyle } from "@/ui";
import {
  alpha,
  BG,
  BORDER,
  NEGATIVE,
  ORDERFLOW_ASK,
  ORDERFLOW_BID,
  POSITIVE,
  SURFACE_ALT,
  TEXT,
  TEXT_MUTED,
  VIZ_GRID,
  WARNING,
} from "@/ui/palette";
import { pickTextColor } from "@/utils/contrast";
import { fetchChartDepth, type ChartDepthResponse } from "@/api/chartDepth";
import { buildBookLadderModel, PlaybookBookLadder } from "@/components/abnormal/PlaybookBookLadder";
import { isIndianChartMarket, isUsMarket } from "@/components/common/symbolDockContext";
import { IconX } from "@/components/common/Icons";
import { isMarketOpenNow } from "@/state/holidays";
import { formatChartTimestamp } from "@/utils/istChartTime";

const POLL_MS = 5000;

export interface OrderBookPanelProps {
  symbol: string;
  exchange?: string;
  onClose?: () => void;
}

type PanelStatus = "loading" | "ready" | "empty" | "error" | "blocked";

interface PanelState {
  status: PanelStatus;
  data?: ChartDepthResponse;
  error?: string;
  refreshing?: boolean;
}

function finite(value: unknown): number | null {
  if (value == null || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function readNumber(rec: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const found = finite(rec[key]);
    if (found != null) return found;
  }
  return null;
}

function readString(rec: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/** Accepts both the wire payload (`bids`/`asks`) and the ladder's (`buy`/`sell`). */
function toLadderDepth(data: ChartDepthResponse): Record<string, unknown> {
  const rec = data as unknown as Record<string, unknown>;
  const totalBuy = readNumber(rec, "total_buy_quantity");
  const totalSell = readNumber(rec, "total_sell_quantity");
  const explicitShare = readNumber(rec, "buy_share_ratio");
  const derivedShare =
    totalBuy != null && totalSell != null && totalBuy + totalSell > 0
      ? totalBuy / (totalBuy + totalSell)
      : null;
  return {
    ...rec,
    buy: rec.buy ?? rec.bids ?? rec.buy_levels,
    sell: rec.sell ?? rec.asks ?? rec.sell_levels,
    buy_share_ratio: explicitShare ?? derivedShare,
  };
}

function formatPrice(value: number): string {
  return value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatQty(value: number): string {
  if (value >= 1e7) return `${(value / 1e7).toFixed(2)} Cr`;
  if (value >= 1e5) return `${(value / 1e5).toFixed(2)} L`;
  return value.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

function formatPct(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function circuitLabel(status: string | null): string | null {
  if (!status) return null;
  const key = status.trim().toLowerCase();
  if (key === "upper" || key === "upper_lock") return "Upper circuit";
  if (key === "lower" || key === "lower_lock") return "Lower circuit";
  if (key === "none" || key === "normal") return "No circuit lock";
  return status;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  return "Order-book depth is unavailable right now.";
}

/** Why a market cannot show NSE cash-equity depth, or null when it can. */
function unsupportedMarket(exchange: string | undefined): string | null {
  if (exchange == null || !String(exchange).trim()) return null;
  if (isUsMarket(exchange)) return "Order book is available for Indian (NSE) equities only.";
  if (!isIndianChartMarket(exchange)) return "No order-book depth for this exchange.";
  if (String(exchange).trim().toLowerCase() === "nsi") {
    return "Order-book depth is not available for indices.";
  }
  return null;
}

export function OrderBookPanel(props: OrderBookPanelProps) {
  const [state, setState] = createSignal<PanelState>({ status: "loading" });
  const unsupported = () => unsupportedMarket(props.exchange);

  const record = createMemo<Record<string, unknown>>(() => {
    const data = state().data;
    return data ? (data as unknown as Record<string, unknown>) : {};
  });
  const depth = createMemo(() => {
    const data = state().data;
    return data ? toLadderDepth(data) : { buy: [], sell: [] };
  });
  const ladder = createMemo(() => buildBookLadderModel(depth()));
  const totalBuy = () => readNumber(record(), "total_buy_quantity");
  const totalSell = () => readNumber(record(), "total_sell_quantity");
  const changePct = () => {
    const explicit = readNumber(record(), "change_pct");
    if (explicit != null) return explicit;
    const ltp = readNumber(record(), "ltp", "last_price");
    const prevClose = readNumber(record(), "prev_close", "prev_close_price");
    if (ltp == null || prevClose == null || prevClose <= 0) return null;
    return ((ltp - prevClose) / prevClose) * 100;
  };
  const vwap = () => readNumber(record(), "vwap");
  const circuit = () => circuitLabel(readString(record(), "circuit_status"));
  const circuitLocked = () => {
    const status = readString(record(), "circuit_status")?.trim().toLowerCase();
    return status != null && status !== "none" && status !== "normal";
  };
  const asOfLabel = () => {
    const ts = readString(record(), "as_of");
    return ts ? `${formatChartTimestamp(ts)} IST` : "—";
  };
  const source = () => readString(record(), "source");
  const delayLabel = () => readString(record(), "delay_label");
  const delayed = () => record().delayed === true;
  const marketOpen = () => isMarketOpenNow();

  let generation = 0;
  let controller: AbortController | null = null;
  let pollTimer: number | null = null;
  let disposed = false;
  let documentVisible = typeof document === "undefined" ? true : document.visibilityState === "visible";

  const clearPoll = () => {
    if (pollTimer != null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
  };
  const abortInflight = () => {
    controller?.abort();
    controller = null;
  };
  const schedulePoll = () => {
    clearPoll();
    if (disposed || !documentVisible || !marketOpen()) return;
    pollTimer = window.setTimeout(() => {
      pollTimer = null;
      void load(false);
    }, POLL_MS);
  };

  const load = async (initial: boolean) => {
    const symbol = props.symbol.trim();
    if (!symbol || unsupported()) return;
    abortInflight();
    const gen = ++generation;
    const ctrl = new AbortController();
    controller = ctrl;
    if (initial) setState({ status: "loading" });
    else setState((prev) => ({ ...prev, refreshing: true }));
    try {
      const data = await fetchChartDepth(symbol, ctrl.signal);
      if (gen !== generation || ctrl.signal.aborted || disposed) return;
      controller = null;
      const model = buildBookLadderModel(toLadderDepth(data));
      setState({ status: model.hasLevels ? "ready" : "empty", data, refreshing: false });
    } catch (err) {
      if (gen !== generation || ctrl.signal.aborted || disposed) return;
      controller = null;
      setState({ status: "error", error: errorMessage(err), refreshing: false });
    } finally {
      if (gen === generation && !disposed) schedulePoll();
    }
  };

  createEffect(() => {
    const symbol = props.symbol;
    const exchange = props.exchange;
    void exchange;
    generation += 1;
    abortInflight();
    clearPoll();
    if (unsupported()) {
      setState({ status: "blocked" });
      return;
    }
    if (symbol.trim()) void load(true);
    onCleanup(() => {
      generation += 1;
      abortInflight();
      clearPoll();
    });
  });

  if (typeof document !== "undefined") {
    const onVisibility = () => {
      documentVisible = document.visibilityState === "visible";
      if (!documentVisible) {
        clearPoll();
        abortInflight();
        return;
      }
      if (state().status !== "blocked" && !disposed) void load(false);
    };
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      document.removeEventListener("visibilitychange", onVisibility);
      disposed = true;
      generation += 1;
      abortInflight();
      clearPoll();
    });
  } else {
    onCleanup(() => {
      disposed = true;
      generation += 1;
      abortInflight();
      clearPoll();
    });
  }

  const stat = (label: string, value: string, testId: string, color?: string) => (
    <Box className="flex items-baseline gap-1" data-testid={testId}>
      <Text size="xs" c="dimmed" className="font-mono uppercase tracking-[0.06em]">
        {label}
      </Text>
      <Text
        size="xs"
        fw={600}
        className="font-mono tabular-nums"
        style={color ? { color } : undefined}
      >
        {value}
      </Text>
    </Box>
  );

  const hasDisplayData = () => state().status === "ready" || state().status === "empty";
  const bidQty = () => totalBuy() ?? 0;
  const askQty = () => totalSell() ?? 0;
  const bidBarPct = () =>
    bidQty() + askQty() > 0 ? Math.min(100, (bidQty() / (bidQty() + askQty())) * 100) : 50;

  return (
    <Box
      data-testid="chart-orderbook-panel"
      className="flex flex-1 min-h-0 w-full flex-col overflow-hidden bg-fin-surface"
    >
      <Box
        className="shrink-0 flex flex-col"
        style={{
          "border-bottom": `1px solid ${alpha(BORDER, 0.9)}`,
          "background-color": alpha(SURFACE_ALT, 0.4),
        }}
      >
        <Box
          className="flex items-center gap-2"
          style={{ "min-height": "32px", padding: "4px 16px" }}
        >
          <Text
            size="xs"
            fw={700}
            tt="uppercase"
            className="tracking-[0.06em]"
            c="dimmed"
          >
            Order Book
          </Text>
          <Text size="xs" fw={700} className="font-mono" data-testid="chart-orderbook-symbol">
            {props.symbol}
          </Text>
          <Show when={!marketOpen()}>
            <Text
              size="xs"
              fw={700}
              className="font-mono uppercase"
              data-testid="chart-orderbook-market-state"
              style={{
                "background-color": WARNING,
                color: pickTextColor(WARNING, TEXT, BG),
                padding: "2px 8px",
                "border-radius": "2px",
              }}
            >
              MARKET CLOSED
            </Text>
          </Show>
          <Show when={state().refreshing}>
            <Text size="xs" c="dimmed" className="font-mono" data-testid="chart-orderbook-refreshing">
              Refreshing…
            </Text>
          </Show>
          <Box className="flex-1 min-w-0" />
          <Show when={props.onClose}>
            <button
              type="button"
              aria-label="Close order book"
              title="Close order book"
              data-testid="chart-orderbook-close"
              onClick={() => props.onClose?.()}
              className="inline-flex h-[22px] w-[22px] flex-shrink-0 cursor-pointer items-center justify-center rounded-[4px] border-0 bg-transparent p-0 text-fin-text-muted hover:text-fin-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fin-primary)]"
            >
              <IconX size={12} />
            </button>
          </Show>
        </Box>

        <Show when={hasDisplayData()}>
          <Box
            data-testid="chart-orderbook-stats"
            className="flex flex-wrap items-center gap-x-4 gap-y-1"
            style={{ padding: "8px 16px" }}
          >
            {stat("LTP", readNumber(record(), "ltp", "last_price") != null
              ? `₹${formatPrice(readNumber(record(), "ltp", "last_price")!)}`
              : "—", "chart-orderbook-ltp")}
            {stat("Chg", changePct() != null ? formatPct(changePct()!) : "—", "chart-orderbook-change",
              changePct() == null || changePct() === 0
                ? TEXT_MUTED
                : changePct()! > 0 ? POSITIVE : NEGATIVE)}
            <Show when={vwap() != null}>
              {stat("VWAP", `₹${formatPrice(vwap()!)}`, "chart-orderbook-vwap")}
            </Show>
            <Show when={circuit()}>
              {stat("Circuit", circuit()!, "chart-orderbook-circuit", circuitLocked() ? WARNING : TEXT_MUTED)}
            </Show>
            {stat("Best bid", ladder().bestBid != null ? `₹${formatPrice(ladder().bestBid!)}` : "—",
              "chart-orderbook-best-bid", ORDERFLOW_BID)}
            {stat("Best ask", ladder().bestAsk != null ? `₹${formatPrice(ladder().bestAsk!)}` : "—",
              "chart-orderbook-best-ask", ORDERFLOW_ASK)}
            {stat("Spread", ladder().spread != null
              ? `₹${formatPrice(ladder().spread!)}${ladder().spreadPct != null ? ` (${ladder().spreadPct!.toFixed(2)}%)` : ""}`
              : "—", "chart-orderbook-spread")}
            {stat("Bid share", ladder().buyShare != null ? `${(ladder().buyShare! * 100).toFixed(1)}%` : "—",
              "chart-orderbook-bid-share")}
          </Box>
        </Show>
      </Box>

      <Box
        className="flex flex-1 min-h-0 flex-col overflow-y-auto"
        style={{ padding: "8px 16px", gap: "8px" }}
      >
        <Show when={unsupported()}>
          {(reason) => (
            <Box data-testid="chart-orderbook-gate" style={{ padding: "8px 0px" }}>
              <Text size="xs" fw={600}>Order book unavailable</Text>
              <Text size="xs" c="dimmed">{reason()}</Text>
            </Box>
          )}
        </Show>

        <Show when={state().status === "loading"}>
          <Box
            data-testid="chart-orderbook-loading"
            className="flex items-center gap-2"
            style={{ padding: "8px 0px" }}
          >
            <Loader size="sm" />
            <Text size="xs" c="dimmed">Loading order book…</Text>
          </Box>
        </Show>

        <Show when={state().status === "error"}>
          <Box data-testid="chart-orderbook-error" className="flex flex-col gap-2" style={{ padding: "8px 0px" }}>
            <Text size="xs" fw={600} style={{ color: NEGATIVE }}>
              Order-book depth unavailable
            </Text>
            <Text size="xs" c="dimmed">{state().error}</Text>
            <button
              type="button"
              data-testid="chart-orderbook-retry"
              onClick={() => void load(true)}
              className="self-start cursor-pointer rounded-[4px] border-0 px-2 py-1 font-mono text-ui-micro"
              style={{
                "background-color": alpha(SURFACE_ALT, 0.8),
                color: TEXT,
                ...typeStyle("micro"),
              }}
            >
              Retry
            </button>
          </Box>
        </Show>

        <Show when={state().status === "empty"}>
          <Box data-testid="chart-orderbook-empty" className="flex flex-col gap-1" style={{ padding: "8px 0px" }}>
            <Text size="xs" fw={600}>No resting orders in this snapshot</Text>
            <Text size="xs" c="dimmed">
              The exchange returned an empty 5-level book for {props.symbol}.
            </Text>
          </Box>
        </Show>

        <Show when={hasDisplayData() && ladder().hasLevels}>
          <Box data-testid="chart-orderbook-ladder" className="flex flex-col" style={{ gap: "8px" }}>
            <Text size="xs" c="dimmed" className="font-mono uppercase tracking-[0.06em]">
              5-level resting queue · A5→A1 above B1→B5
            </Text>
            <PlaybookBookLadder depth={depth()} />
            <Show when={ladder().askRows.length === 0}>
              <Text size="xs" c="dimmed" data-testid="book-no-asks">
                No resting asks in this snapshot
              </Text>
            </Show>
          </Box>

          <Box data-testid="chart-orderbook-imbalance" className="flex flex-col" style={{ gap: "4px" }}>
            <Box className="flex items-center gap-4">
              <Text size="xs" c="dimmed" className="font-mono uppercase tracking-[0.06em]">
                Resting quantity
              </Text>
              <Box className="flex-1 min-w-0" />
              <Text size="xs" className="font-mono tabular-nums" data-testid="chart-orderbook-bid-qty" style={{ color: ORDERFLOW_BID }}>
                Bid {formatQty(bidQty())}
              </Text>
              <Text size="xs" className="font-mono tabular-nums" data-testid="chart-orderbook-ask-qty" style={{ color: ORDERFLOW_ASK }}>
                Ask {formatQty(askQty())}
              </Text>
            </Box>
            <Box
              className="flex overflow-hidden rounded-[2px]"
              style={{ height: "8px", "background-color": alpha(VIZ_GRID, 0.45) }}
            >
              <Box
                data-testid="chart-orderbook-bid-bar"
                style={{
                  width: `${bidBarPct()}%`,
                  "background-color": alpha(ORDERFLOW_BID, 0.28),
                  "border-left": `2px solid ${ORDERFLOW_BID}`,
                }}
              />
              <Box
                className="flex-1 min-w-0"
                style={{
                  "background-color": alpha(ORDERFLOW_ASK, 0.28),
                  "border-right": `2px solid ${ORDERFLOW_ASK}`,
                }}
              />
            </Box>
          </Box>
        </Show>
      </Box>

      <Box
        data-testid="chart-orderbook-footer"
        className="shrink-0 flex flex-wrap items-center gap-x-4 gap-y-1"
        style={{
          "padding": "8px 16px",
          "border-top": `1px solid ${alpha(BORDER, 0.9)}`,
          "background-color": alpha(SURFACE_ALT, 0.4),
          ...typeStyle("micro"),
        }}
      >
        <Text size="xs" c="dimmed" className="font-mono" data-testid="chart-orderbook-source">
          Source {source() ?? "—"}
        </Text>
        <Text size="xs" c="dimmed" className="font-mono" data-testid="chart-orderbook-asof">
          As of {asOfLabel()}
        </Text>
        <Show when={delayed()}>
          <Text
            size="xs"
            fw={700}
            className="font-mono uppercase"
            data-testid="chart-orderbook-delayed"
            style={{
              "background-color": WARNING,
              color: pickTextColor(WARNING, TEXT, BG),
              padding: "2px 8px",
              "border-radius": "2px",
            }}
          >
            Delayed
          </Text>
        </Show>
        <Show when={delayLabel()}>
          <Text size="xs" c="dimmed" className="font-mono" data-testid="chart-orderbook-delay-label">
            Feed {delayLabel()!}
          </Text>
        </Show>
        <Text size="xs" c="dimmed" className="font-mono" data-testid="chart-orderbook-poll">
          {marketOpen() ? "5s poll · market open" : "Polling paused · market closed"}
        </Text>
      </Box>
    </Box>
  );
}
