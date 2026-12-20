import { For, Show } from "solid-js";
import { Alert, Box, Loader, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { CompactPanel } from "../common/compact";
import { formatCurrencyCompact } from "../../utils/ui-helpers";
import type { MonteCarloSummary } from "../../types/monteCarlo";

export interface MonteCarloPanelProps {
  summary: MonteCarloSummary | null;
  loading?: boolean;
  error?: string | null;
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

/** One 32px stat cell: micro label over a mono value, no hint line. */
function StatCell(props: {
  label: string;
  value: string;
  testId: string;
  tone?: "success" | "error" | "warning";
  first?: boolean;
}) {
  return (
    <Box
      data-testid={props.testId}
      className="flex min-w-0 flex-col justify-center"
      style={{
        height: "32px",
        padding: "0 8px",
        "border-left": props.first ? undefined : "1px solid var(--color-fin-border)",
        overflow: "hidden",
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
          "white-space": "nowrap",
          overflow: "hidden",
          "text-overflow": "ellipsis",
        }}
      >
        {props.label}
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
      </Text>
    </Box>
  );
}

function Histogram(props: { summary: MonteCarloSummary }) {
  const counts = () => props.summary.histogram.counts ?? [];
  const bins = () => props.summary.histogram.bins ?? [];
  const maxCount = () => Math.max(1, ...counts());
  const barHeight = (count: number) => (count / maxCount()) * 100;
  const finalPnl = () => props.summary.percentiles.final_pnl;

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
      <Box className="flex min-w-0 flex-col">
        <div
          role="group"
          aria-label="Final P&L histogram"
          data-testid="mc-histogram"
          class="relative flex items-end gap-px rounded-xs border border-fin-border p-1"
          style={{
            height: "72px",
            "background-color": palette.SURFACE,
            overflow: "hidden",
          }}
        >
          <For each={counts()}>
            {(count, index) => {
              const bounds = () => binBounds(bins(), index());
              return (
                <div
                  role="img"
                  aria-label={`${formatMoney(bounds().low)} to ${formatMoney(bounds().high)}: ${count} simulations`}
                  title={`${formatMoney(bounds().low)} – ${formatMoney(bounds().high)}: ${count}`}
                  data-testid="mc-histogram-bar"
                  class="min-w-0 flex-1 rounded-xs"
                  style={{
                    height: count > 0 ? `${Math.max(2, barHeight(count))}%` : "0",
                    "min-height": count > 0 ? "2px" : "0",
                    ...monteCarloBarStyle(bounds().low, bounds().high),
                  }}
                />
              );
            }}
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
          className="flex min-w-0 items-center justify-between gap-2 font-mono"
          style={{ height: "16px", "line-height": "16px" }}
        >
          <Text
            size="xs"
            c="dimmed"
            data-testid="mc-worst-final"
            className="shrink-0"
            style={{ "white-space": "nowrap" }}
          >
            {formatMoney(props.summary.worst_final_pnl)}
          </Text>
          <Text
            size="xs"
            c="dimmed"
            className="min-w-0 flex-1 truncate text-center"
          >
            p5 {formatMoney(finalPnl().p5)} · p50{" "}
            <span data-testid="mc-final-pnl">{formatMoney(finalPnl().p50)}</span> · p95{" "}
            {formatMoney(finalPnl().p95)}
          </Text>
          <Text
            size="xs"
            c="dimmed"
            data-testid="mc-best-final"
            className="shrink-0"
            style={{ "white-space": "nowrap" }}
          >
            {formatMoney(props.summary.best_final_pnl)}
          </Text>
        </Box>
      </Box>
    </Show>
  );
}

function SummaryBody(props: { summary: MonteCarloSummary }) {
  const framing = () =>
    `${props.summary.n_sims.toLocaleString("en-IN")} ${methodLabel(props.summary.method).toLowerCase()} paths · ${
      props.summary.seed == null ? "random seed" : `seed ${props.summary.seed}`
    } · p5-p95 = middle 90%`;

  return (
    <Box className="flex flex-col gap-2" data-testid="mc-summary">
      <Box
        data-testid="mc-stats"
        className="grid grid-cols-4"
        style={{ height: "32px" }}
      >
        <StatCell
          first
          label="Prob profit"
          value={formatProbability(props.summary.prob_profit)}
          testId="mc-prob-profit"
        />
        <StatCell
          label="Risk of ruin"
          value={formatProbability(props.summary.risk_of_ruin)}
          tone={props.summary.risk_of_ruin > 0 ? "warning" : undefined}
          testId="mc-risk-ruin"
        />
        <StatCell
          label="Expectancy"
          value={formatMoney(props.summary.expectancy_mean)}
          tone={toneFor(props.summary.expectancy_mean)}
          testId="mc-expectancy"
        />
        <StatCell
          label="Max DD"
          value={formatPercent(props.summary.percentiles.max_drawdown_pct.p50)}
          testId="mc-max-dd"
        />
      </Box>
      <Text
        size="xs"
        c="dimmed"
        data-testid="mc-framing"
        className="truncate"
        style={{ height: "16px", "line-height": "16px" }}
      >
        {framing()}
      </Text>
      <Histogram summary={props.summary} />
    </Box>
  );
}

export function MonteCarloPanel(props: MonteCarloPanelProps) {
  return (
    <CompactPanel testId="mc-panel">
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
          {(summary) => <SummaryBody summary={summary} />}
        </Show>
      </Show>
    </CompactPanel>
  );
}
