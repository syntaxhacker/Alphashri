import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { ActionIcon, Box, Button, Skeleton, Text, typeSize } from "@/ui";
import { IconArrowLeft, IconRefresh } from "@/components/common/Icons";
import { formatNumberIN } from "@/utils/ui-helpers";
import {
  fetchContractCandles,
  type ContractCandle,
  type ContractCandles,
  type ContractInterval,
} from "@/api/optionsContractChart";
import { TradingViewChart } from "@/components/chart/TradingViewChart";
import type { ReplayCandle } from "@/types/replay";

export interface ContractChartSelection {
  instrumentKey: string;
  symbol: string;
  expiry: string;
  strike: number;
  side: "CE" | "PE";
  ltp: number | null;
  spot: number;
}

/** The chips and the API enum must stay one list. */
const INTERVALS: readonly ContractInterval[] = ["1m", "5m", "15m"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const EMPTY_TEXT = "No recorded prints for this contract yet";

function expiryLabel(expiry: string): string {
  const [year, month, day] = expiry.split("-").map(Number);
  if (!year || !month || !day) return expiry;
  return `${day} ${MONTHS[month - 1] ?? month}`;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/**
 * Contract candles onto `TradingViewChart`'s candle contract (the same shape
 * the replay leg panels feed it). OHLC is kept exact — wicks included — and
 * volume defaults to 0 rather than being invented; timestamps stay ISO, which
 * the chart engine parses itself.
 */
export function toTradingViewCandles(candles: readonly ContractCandle[]): ReplayCandle[] {
  return candles.map((candle) => ({
    time: candle.timestamp,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume ?? 0,
  }));
}

function LoadingSkeleton() {
  return (
    <Box
      className="flex min-h-0 flex-1 flex-col items-stretch justify-center gap-2 px-2"
      data-testid="contract-chart-loading"
    >
      <Skeleton h={12} w="70%" animate />
      <Skeleton h={12} w="50%" animate />
      <Text size="xs" c="dimmed" className="font-mono uppercase" style={{ "font-size": `${typeSize("micro")}px` }}>
        Loading contract chart
      </Text>
    </Box>
  );
}

export function ContractChartPanel(props: {
  selection: ContractChartSelection;
  onBack: () => void;
}) {
  const [interval, setInterval] = createSignal<ContractInterval>("5m");
  const [attempt, setAttempt] = createSignal(0);
  const [data, setData] = createSignal<ContractCandles | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);

  let sequence = 0;
  let loadedKey = "";

  createEffect(() => {
    const instrumentKey = props.selection.instrumentKey;
    const timeframe = interval();
    void attempt();
    const controller = new AbortController();
    const seq = ++sequence;

    // A new contract must not keep the previous contract's premium painted; an
    // interval change may, because it is the same instrument (dimmed while loading).
    if (instrumentKey !== loadedKey) {
      loadedKey = instrumentKey;
      setData(null);
    }

    setLoading(true);
    setError(null);
    onCleanup(() => controller.abort());

    void fetchContractCandles(
      {
        instrumentKey,
        interval: timeframe,
        days: 1,
        underlying: props.selection.symbol,
        expiry: props.selection.expiry,
        strike: props.selection.strike,
        side: props.selection.side,
      },
      { signal: controller.signal },
    )
      .then((next) => {
        if (seq !== sequence) return;
        setData(next);
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (seq !== sequence || isAbortError(failure)) return;
        setError(failure instanceof Error ? failure.message : "Could not load this contract's chart");
        setLoading(false);
      });
  });

  const title = createMemo(
    () =>
      `${props.selection.symbol} ${formatNumberIN(props.selection.strike)} ${props.selection.side} · ` +
      expiryLabel(props.selection.expiry),
  );

  const candles = createMemo(() => data()?.candles ?? []);
  const chartCandles = createMemo(() => toTradingViewCandles(candles()));

  const retry = () => setAttempt((value) => value + 1);
  const ltpText = () => (props.selection.ltp == null ? "—" : `₹${props.selection.ltp.toFixed(2)}`);

  return (
    <Box
      className="flex h-full min-h-0 flex-col"
      data-testid="contract-chart-panel"
      role="region"
      aria-label={`${title()} contract chart`}
      aria-busy={loading() ? "true" : undefined}
    >
      <Box className="flex shrink-0 items-center gap-1.5 border-b border-fin-border px-2 py-1">
        <ActionIcon
          variant="subtle"
          size="xs"
          aria-label="Back to option chain"
          data-testid="contract-chart-back"
          onClick={() => props.onBack()}
        >
          <IconArrowLeft size={14} />
        </ActionIcon>
        <Text
          size="sm"
          fw={600}
          truncate
          className="min-w-0 flex-1 font-mono"
          data-testid="contract-chart-title"
        >
          {title()}
        </Text>
        <ActionIcon
          variant="subtle"
          size="xs"
          aria-label="Refresh contract chart"
          data-testid="contract-chart-refresh"
          disabled={loading()}
          onClick={retry}
        >
          <IconRefresh size={14} />
        </ActionIcon>
      </Box>

      <Box className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1">
        <Box className="flex shrink-0 items-center gap-1">
          <Text size="xs" c="dimmed" className="font-mono uppercase" style={{ "font-size": `${typeSize("micro")}px` }}>
            LTP
          </Text>
          <Text size="xs" className="font-mono tabular-nums" style={{ "font-size": `${typeSize("micro")}px` }} data-testid="contract-chart-ltp">
            {ltpText()}
          </Text>
        </Box>
        <Box className="flex shrink-0 items-center gap-1">
          <Text size="xs" c="dimmed" className="font-mono uppercase" style={{ "font-size": `${typeSize("micro")}px` }}>
            Spot
          </Text>
          <Text size="xs" className="font-mono tabular-nums" style={{ "font-size": `${typeSize("micro")}px` }} data-testid="contract-chart-spot">
            {props.selection.spot.toFixed(2)}
          </Text>
        </Box>
        <Box className="ml-auto flex shrink-0 items-center gap-1">
          <For each={INTERVALS}>
            {(value) => (
              <Button
                size="xs"
                variant={interval() === value ? "light" : "subtle"}
                color="primary"
                aria-pressed={interval() === value}
                data-testid={`contract-chart-interval-${value}`}
                onClick={() => setInterval(value)}
              >
                {value}
              </Button>
            )}
          </For>
        </Box>
      </Box>

      <Show when={error() && data()}>
        <Box
          className="flex h-[26px] shrink-0 items-center gap-2 border-l-[3px] bg-fin-surface-alt px-2"
          style={{ "border-left-color": "var(--color-fin-negative)" }}
          data-testid="contract-chart-error-banner"
        >
          <Text
            size="xs"
            className="min-w-0 flex-1 truncate font-mono"
            style={{ "font-size": `${typeSize("micro")}px`, color: "var(--color-fin-negative)" }}
          >
            {error()}
          </Text>
          <Button size="xs" variant="transparent" color="negative" data-testid="contract-chart-retry" onClick={retry}>
            Retry
          </Button>
        </Box>
      </Show>

      <Switch>
        <Match when={!data() && loading()}>
          <LoadingSkeleton />
        </Match>
        <Match when={!data() && error()}>
          <Box
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-3"
            data-testid="contract-chart-error"
          >
            <Text size="xs" c="dimmed" className="text-center font-mono" style={{ "font-size": `${typeSize("micro")}px` }}>
              {error()}
            </Text>
            <Button size="xs" variant="outline" color="negative" data-testid="contract-chart-retry" onClick={retry}>
              Retry
            </Button>
          </Box>
        </Match>
        <Match when={data()}>
          <Box
            className="relative flex min-h-0 flex-1 flex-col transition-opacity"
            style={{ opacity: loading() ? 0.55 : 1 }}
          >
            <Box className="flex min-h-0 flex-1 flex-col" data-testid="contract-chart">
              <Show
                when={candles().length > 0}
                fallback={
                  <Box
                    className="flex min-h-0 flex-1 items-center justify-center px-3"
                    data-testid="contract-chart-empty"
                  >
                    <Text size="xs" c="dimmed" className="text-center font-mono">
                      {EMPTY_TEXT}
                    </Text>
                  </Box>
                }
              >
                <TradingViewChart
                  chartType="candles"
                  candles={chartCandles()}
                  leftOffsetBars={6}
                  rightOffsetBars={6}
                />
              </Show>
            </Box>
            <Show when={loading()}>
              <Box className="pointer-events-none absolute right-2 top-1">
                <Text size="xs" c="dimmed" className="font-mono uppercase" style={{ "font-size": `${typeSize("micro")}px` }}>
                  Loading {interval()}
                </Text>
              </Box>
            </Show>
          </Box>
        </Match>
      </Switch>
    </Box>
  );
}
