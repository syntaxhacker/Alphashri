import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { Alert, Box, Loader, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { CompactPanel } from "../common/compact";
import { formatCurrencyCompact } from "../../utils/ui-helpers";
import type { MonteCarloSummary } from "../../types/monteCarlo";

export interface MonteCarloPanelProps {
  summary: MonteCarloSummary | null;
  loading?: boolean;
  error?: string | null;
  /**
   * Pooled trades the simulation sampled. Defaults to `summary.horizon`,
   * which the backtest section sets to the pooled trade count.
   */
  tradeCount?: number;
  /** Symbols those trades came from, when the caller knows it. */
  symbolCount?: number;
}

const MICRO = typeSize("micro");
const BODY = typeSize("body");

const METHOD_LABELS: Record<MonteCarloSummary["method"], string> = {
  bootstrap: "Bootstrap",
  permutation: "Permutation",
  shuffle: "Shuffle",
};

function methodLabel(method: MonteCarloSummary["method"]): string {
  return METHOD_LABELS[method] ?? method;
}

/**
 * Signed compact account-currency value ("+₹1.5K", "-₹1.2K", "₹0").
 * Reuses the shared compact formatter for the magnitude and only owns the
 * sign placement (ahead of the symbol, unlike `formatSignedPnl`'s "₹-1.2K").
 */
function formatMoney(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}${formatCurrencyCompact(Math.abs(value))}`;
}

/** Backend probabilities are fractions in [0, 1]. */
function formatProbability(fraction: number): string {
  if (!Number.isFinite(fraction)) return "—";
  return `${(fraction * 100).toFixed(1)}%`;
}

/** Drawdown percentiles are already percent units. */
function formatPercent(percent: number): string {
  if (!Number.isFinite(percent)) return "—";
  return `${percent.toFixed(1)}%`;
}

function toneFor(value: number): "success" | "error" | undefined {
  if (!Number.isFinite(value) || value === 0) return undefined;
  return value > 0 ? "success" : "error";
}

/**
 * Bin bounds for index `i`. The documented payload is edges
 * (`bins.length === counts.length + 1`), but a centers-only payload still
 * resolves: the last bin reuses the previous bin's width instead of collapsing.
 */
function binBounds(bins: number[], index: number): { low: number; high: number } {
  const low = bins[index] ?? 0;
  const next = bins[index + 1];
  if (next != null) return { low, high: next };
  const previous = bins[index - 1];
  const width = previous != null ? low - previous : 0;
  return { low, high: low + width };
}

function barColor(low: number, high: number): string {
  if (low >= 0) return palette.POSITIVE;
  if (high <= 0) return palette.NEGATIVE;
  return palette.WARNING;
}

/**
 * POSITIVE and NEGATIVE are near-isoluminant (1.06:1), so gain and loss bins
 * would be told apart by hue alone. Loss bins get a diagonal hatch instead:
 * the BG stripes are 6.21:1 on NEGATIVE, so the sign survives greyscale and
 * every colour-vision deficiency while the fill keeps its loss hue.
 */
export const MC_LOSS_HATCH = `repeating-linear-gradient(135deg, ${palette.BG} 0 2px, transparent 2px 5px)`;

/** Fill + non-hue pattern for one histogram bin. */
export function monteCarloBarStyle(low: number, high: number) {
  return {
    "background-color": barColor(low, high),
    "background-image": high <= 0 ? MC_LOSS_HATCH : undefined,
  };
}

/**
 * One stat cell: micro label over a mono value, no hint line.
 *
 * The cell has a floor, not a fixed height: a label that cannot fit wraps
 * (the alternative, an ellipsis, hides which stat it is) and the row grows.
 */
function StatCell(props: {
  label: string;
  shortLabel: string;
  value: string;
  testId: string;
  tone?: "success" | "error" | "warning";
  /** Optional unit rendered after the value, e.g. "/trade". */
  unit?: string;
}) {
  return (
    <Box
      data-testid={props.testId}
      className="flex min-w-0 flex-col justify-center"
      style={{
        "min-height": "32px",
        padding: "2px 8px",
        "background-color": "var(--color-fin-surface)",
      }}
    >
      <Text
        fw={700}
        c="dimmed"
        style={{
          "font-size": `${MICRO}px`,
          "line-height": "12px",
          "text-transform": "uppercase",
          "letter-spacing": "0.06em",
          "overflow-wrap": "anywhere",
        }}
      >
        <span class="hidden @[400px]:inline" data-testid={`${props.testId}-label-full`}>
          {props.label}
        </span>
        <span class="@[400px]:hidden" data-testid={`${props.testId}-label-short`}>
          {props.shortLabel}
        </span>
      </Text>
      <Text
        fw={700}
        c={props.tone}
        className="font-mono truncate"
        style={{
          "font-size": `${BODY}px`,
          "line-height": "14px",
          "font-variant-numeric": "tabular-nums",
          "white-space": "nowrap",
        }}
      >
        {props.value}
        <Show when={props.unit}>
          <span
            data-testid={`${props.testId}-unit`}
            style={{
              "font-size": `${MICRO}px`,
              "margin-left": "2px",
              color: "var(--color-fin-text-muted)",
            }}
          >
            {props.unit}
          </span>
        </Show>
      </Text>
    </Box>
  );
}

function Histogram(props: { summary: MonteCarloSummary }) {
  const counts = () => props.summary.histogram.counts ?? [];
  const bins = () => props.summary.histogram.bins ?? [];
  const finalPnl = () => props.summary.percentiles.final_pnl;
  const [chartWidth, setChartWidth] = createSignal(0);
  let chartEl: HTMLDivElement | undefined;

  interface DisplayBin {
    count: number;
    low: number;
    high: number;
  }

  /**
   * All backend bins when they fit; otherwise merge neighbouring bins so each
   * bar keeps at least 4px (+1px gap). Width 0 (SSR / happy-dom) keeps them all.
   */
  const displayBins = (): DisplayBin[] => {
    const all = counts().map((count, index) => ({ count, ...binBounds(bins(), index) }));
    const width = chartWidth();
    if (width <= 0 || all.length <= 1) return all;
    const maxBars = Math.max(1, Math.floor((width - 8) / 5));
    if (all.length <= maxBars) return all;
    const merged: DisplayBin[] = [];
    for (let group = 0; group < maxBars; group += 1) {
      const start = Math.floor((group * all.length) / maxBars);
      const end = Math.max(start + 1, Math.floor(((group + 1) * all.length) / maxBars));
      const slice = all.slice(start, end);
      merged.push({
        count: slice.reduce((sum, bin) => sum + bin.count, 0),
        low: slice[0].low,
        high: slice[slice.length - 1].high,
      });
    }
    return merged;
  };

  const maxCount = () => Math.max(1, ...displayBins().map((bin) => bin.count));
  const barHeight = (count: number) => (count / maxCount()) * 100;

  onMount(() => {
    const measure = () => setChartWidth(chartEl?.clientWidth ?? 0);
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (observer && chartEl) observer.observe(chartEl);
    window.addEventListener("resize", measure);
    onCleanup(() => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    });
  });

  const domain = () => ({
    low: bins()[0] ?? 0,
    high: binBounds(bins(), counts().length - 1).high,
  });

  /** Percent position of a value inside the histogram's bin domain, clamped. */
  const position = (value: number): number => {
    const { low, high } = domain();
    if (!(high > low)) return 50;
    const percent = ((value - low) / (high - low)) * 100;
    return Math.round(Math.min(100, Math.max(0, percent)) * 100) / 100;
  };

  return (
    <Show
      when={counts().length > 0}
      fallback={
        <Text size="xs" c="dimmed" data-testid="mc-histogram-empty">
          No distribution data.
        </Text>
      }
    >
      <Box className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          ref={(node) => {
            chartEl = node;
          }}
          role="group"
          aria-label="Final P&L histogram"
          data-testid="mc-histogram"
          class="relative flex items-end gap-px rounded-xs border border-fin-border p-1"
          style={{
            flex: "1 1 auto",
            "min-height": "72px",
            "background-color": palette.SURFACE,
            overflow: "hidden",
          }}
        >
          <For each={displayBins()}>
            {(bin) => (
              // The wrapper stretches to the chart's full height, giving the
              // bar a definite containing block: a % height inside the
              // align-items:flex-end row would otherwise resolve to auto and
              // collapse every bar to its 2px min-height.
              <div
                data-testid="mc-histogram-bin"
                class="min-w-0 flex-1 self-stretch"
                style={{ position: "relative", "min-width": "4px" }}
              >
                <div
                  role="img"
                  aria-label={`${formatMoney(bin.low)} to ${formatMoney(bin.high)}: ${bin.count} simulations`}
                  title={`${formatMoney(bin.low)} – ${formatMoney(bin.high)}: ${bin.count}`}
                  data-testid="mc-histogram-bar"
                  class="rounded-xs"
                  style={{
                    position: "absolute",
                    left: "0",
                    right: "0",
                    bottom: "0",
                    height: bin.count > 0 ? `${Math.max(2, barHeight(bin.count))}%` : "0",
                    "min-height": bin.count > 0 ? "2px" : "0",
                    "min-width": "4px",
                    ...monteCarloBarStyle(bin.low, bin.high),
                  }}
                />
              </div>
            )}
          </For>
          {/* Distribution markers: a median line with short p5/p95 ticks. */}
          <div
            aria-hidden="true"
            data-testid="mc-histogram-p5"
            style={{
              position: "absolute",
              bottom: 0,
              left: `${position(finalPnl().p5)}%`,
              height: "6px",
              width: "1px",
              "background-color": palette.TEXT_MUTED,
            }}
          />
          <div
            aria-hidden="true"
            data-testid="mc-histogram-median"
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: `${position(finalPnl().p50)}%`,
              width: "1px",
              "background-color": palette.TEXT,
            }}
          />
          <div
            aria-hidden="true"
            data-testid="mc-histogram-p95"
            style={{
              position: "absolute",
              bottom: 0,
              left: `${position(finalPnl().p95)}%`,
              height: "6px",
              width: "1px",
              "background-color": palette.TEXT_MUTED,
            }}
          />
        </div>
        <Box
          data-testid="mc-axis"
          className="flex h-8 min-w-0 flex-wrap items-center justify-between gap-x-2 font-mono @[560px]:h-4 @[560px]:flex-nowrap"
          style={{ "line-height": "16px" }}
        >
          <Text
            size="xs"
            c="dimmed"
            data-testid="mc-worst-final"
            className="order-2 shrink-0 @[560px]:order-1"
            style={{ "white-space": "nowrap" }}
          >
            min {formatMoney(props.summary.worst_final_pnl)}
          </Text>
          <Box
            data-testid="mc-axis-summary"
            role="group"
            aria-label={`Final P&L percentiles: p5 ${formatMoney(finalPnl().p5)}, p50 ${formatMoney(finalPnl().p50)}, p95 ${formatMoney(finalPnl().p95)}`}
            tabIndex={0}
            className="order-1 w-full min-w-0 focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-primary @[560px]:order-2 @[560px]:w-auto @[560px]:flex-1"
          >
            <Text
              size="xs"
              c="dimmed"
              className="block truncate text-center"
            >
              p5 {formatMoney(finalPnl().p5)} · p50{" "}
              <span data-testid="mc-final-pnl">{formatMoney(finalPnl().p50)}</span> · p95{" "}
              {formatMoney(finalPnl().p95)}
            </Text>
          </Box>
          <Text
            size="xs"
            c="dimmed"
            data-testid="mc-best-final"
            className="order-3 shrink-0"
            style={{ "white-space": "nowrap" }}
          >
            max {formatMoney(props.summary.best_final_pnl)}
          </Text>
        </Box>
      </Box>
    </Show>
  );
}

function SummaryBody(props: {
  summary: MonteCarloSummary;
  tradeCount?: number;
  symbolCount?: number;
}) {
  const framing = () =>
    `${props.summary.n_sims.toLocaleString("en-IN")} ${methodLabel(props.summary.method).toLowerCase()} paths · ${
      props.summary.seed == null ? "random seed" : `seed ${props.summary.seed}`
    } · p5-p95 = middle 90%`;

  /**
   * The simulation samples trades pooled across the run's symbols, not one
   * symbol's ledger. `horizon` is the effective trades per path, which the
   * backtest section sets to the pooled trade count, so it is an honest
   * fallback for N; M is only known when the caller passes it.
   */
  const sampleScope = (): string | null => {
    const trades = props.tradeCount ?? props.summary.horizon;
    if (trades == null || !Number.isFinite(trades)) return null;
    const count = Math.round(trades).toLocaleString("en-IN");
    return props.symbolCount == null
      ? `pooled ${count} trades across symbols`
      : `pooled ${count} trades across ${props.symbolCount} ${props.symbolCount === 1 ? "symbol" : "symbols"}`;
  };

  const assumptions = () => {
    const parts: string[] = [];
    if (props.summary.initial_equity != null) {
      parts.push(`${formatCurrencyCompact(props.summary.initial_equity)} initial capital`);
    }
    if (props.summary.ruin_threshold != null) {
      parts.push(`${formatPercent(props.summary.ruin_threshold * 100)} ruin floor`);
    }
    parts.push(`${props.summary.n_sims.toLocaleString("en-IN")} simulations`);
    return `Assumes ${parts.join(" · ")}`;
  };

  const copyTarget = () =>
    `seed ${props.summary.seed ?? "random"} · ${props.summary.n_sims.toLocaleString("en-IN")} sims`;

  const copyRunMeta = () => {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (!clipboard) return;
    void clipboard.writeText(copyTarget()).catch(() => {});
  };

  return (
    <Box
      className="@container flex h-full min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-primary"
      data-testid="mc-summary"
      role="region"
      aria-label="Monte Carlo simulation"
      tabIndex={0}
    >
      <Box
        data-testid="mc-stats"
        className="grid grid-cols-2 gap-px @[560px]:grid-cols-4"
        style={{ "background-color": "var(--color-fin-border)" }}
      >
        <StatCell
          label="Prob profit"
          shortLabel="Win %"
          value={formatProbability(props.summary.prob_profit)}
          testId="mc-prob-profit"
        />
        <StatCell
          label="Risk of ruin"
          shortLabel="Ruin"
          value={formatProbability(props.summary.risk_of_ruin)}
          tone={props.summary.risk_of_ruin > 0 ? "warning" : undefined}
          testId="mc-risk-ruin"
        />
        <StatCell
          label="Expectancy"
          shortLabel="Expect"
          value={formatMoney(props.summary.expectancy_mean)}
          unit="/trade"
          tone={toneFor(props.summary.expectancy_mean)}
          testId="mc-expectancy"
        />
        <StatCell
          label="Max DD (p50)"
          shortLabel="DD p50"
          value={formatPercent(props.summary.percentiles.max_drawdown_pct.p50)}
          testId="mc-max-dd"
        />
      </Box>
      <Show when={sampleScope()}>
        {(scope) => (
          <Text
            size="xs"
            c="dimmed"
            data-testid="mc-scope"
            style={{ "line-height": "16px" }}
          >
            {scope()} · expectancy is per trade
          </Text>
        )}
      </Show>
      <Box className="flex min-w-0 items-center gap-1" style={{ height: "16px" }}>
        <Text
          size="xs"
          c="dimmed"
          data-testid="mc-framing"
          className="min-w-0 flex-1 truncate"
          style={{ "line-height": "16px" }}
        >
          {framing()}
        </Text>
        <button
          type="button"
          data-testid="mc-copy"
          aria-label="Copy seed and simulation count"
          title="Copy seed and simulation count"
          onClick={copyRunMeta}
          className="shrink-0 cursor-pointer border-0 bg-transparent p-0 font-mono text-ui-micro text-fin-text-muted hover:text-fin-text focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-primary"
        >
          copy
        </button>
      </Box>
      <Text
        size="xs"
        c="dimmed"
        data-testid="mc-assumptions"
        className="truncate"
        style={{ height: "16px", "line-height": "16px" }}
      >
        {assumptions()}
      </Text>
      <Histogram summary={props.summary} />
    </Box>
  );
}

export function MonteCarloPanel(props: MonteCarloPanelProps) {
  return (
    // height:100% keeps a definite height for the histogram's flex:1 when the
    // stage gives the panel one (the stage body owns the other half of that
    // chain); min-height alone would leave % bar heights unresolved.
    <CompactPanel testId="mc-panel" scrollable style={{ height: "100%" }}>
      <Show when={props.error}>
        {(error) => (
          <Alert
            color="error"
            variant="filled"
            title="Monte Carlo failed"
            data-testid="mc-error"
          >
            <Box className="flex flex-col gap-0.5">
              <Text size="xs">{error()}</Text>
              {/* Inherit the filled alert's picked ink (BG on the error fill):
                  the old muted hint measured 1.22:1 on red. */}
              <Text size="xs" data-testid="mc-error-hint">
                Check the trade list and simulation settings, then run again.
              </Text>
            </Box>
          </Alert>
        )}
      </Show>
      <Show when={!props.error && props.loading}>
        <Box
          className="flex items-center gap-2 px-1 py-3"
          role="status"
          aria-live="polite"
          data-testid="mc-loading"
        >
          <Loader size="sm" />
          <Text size="xs" c="dimmed">
            Running Monte Carlo simulation…
          </Text>
        </Box>
      </Show>
      <Show when={!props.error && !props.loading}>
        <Show
          when={props.summary}
          keyed
          fallback={
            <Text size="xs" c="dimmed" data-testid="mc-empty">
              No Monte Carlo results
            </Text>
          }
        >
          {(summary) => (
            <SummaryBody
              summary={summary}
              tradeCount={props.tradeCount}
              symbolCount={props.symbolCount}
            />
          )}
        </Show>
      </Show>
    </CompactPanel>
  );
}
