import { For, Show } from "solid-js";
import { Alert, Box, Loader, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { CompactPanel } from "../common/compact";
import { EmptyState } from "../common/states";
import { formatCurrencyCompact } from "../../utils/ui-helpers";
import type { MonteCarloSummary } from "../../types/monteCarlo";

export interface MonteCarloPanelProps {
  summary: MonteCarloSummary | null;
  loading?: boolean;
  error?: string | null;
}

const METHOD_LABELS: Record<MonteCarloSummary["method"], string> = {
  bootstrap: "Bootstrap",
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

interface MetricProps {
  label: string;
  value: string;
  hint?: string;
  tone?: string;
  testId: string;
}

function Metric(props: MetricProps) {
  return (
    <Box
      className="flex min-w-0 flex-col gap-0.5 rounded-fin border border-fin-border px-2 py-1.5"
      style={{ "background-color": palette.SURFACE_ALT }}
    >
      <Text
        size="xs"
        c="dimmed"
        tt="uppercase"
        style={{ "letter-spacing": "0.06em", "line-height": 1.2 }}
      >
        {props.label}
      </Text>
      <Text
        size="md"
        fw={700}
        c={props.tone}
        title={props.value}
        data-testid={props.testId}
        className="truncate font-mono"
        style={{ "font-variant-numeric": "tabular-nums", "line-height": 1.15 }}
      >
        {props.value}
      </Text>
      <Show when={props.hint}>
        <Text
          size="xs"
          c="dimmed"
          className="truncate"
          title={props.hint}
          style={{ "line-height": 1.2 }}
        >
          {props.hint}
        </Text>
      </Show>
    </Box>
  );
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

function Histogram(props: { summary: MonteCarloSummary }) {
  const counts = () => props.summary.histogram.counts ?? [];
  const bins = () => props.summary.histogram.bins ?? [];
  const maxCount = () => Math.max(1, ...counts());
  const total = () => counts().reduce((sum, count) => sum + count, 0);
  const edge = (index: number) =>
    index === 0
      ? (bins()[0] ?? 0)
      : index >= bins().length
        ? binBounds(bins(), counts().length - 1).high
        : bins()[index];
  const barHeight = (count: number) => (count / maxCount()) * 100;

  return (
    <Box className="flex min-w-0 flex-col gap-1">
      <Box className="flex items-center justify-between gap-2">
        <Text
          size="xs"
          fw={700}
          c="dimmed"
          tt="uppercase"
          style={{ "letter-spacing": "0.06em" }}
        >
          Final P&amp;L distribution
        </Text>
        <Text size="xs" c="dimmed" className="font-mono">
          {counts().length} bins · {total().toLocaleString("en-IN")} paths
        </Text>
      </Box>
      <Show
        when={counts().length > 0}
        fallback={
          <Text size="xs" c="dimmed" data-testid="mc-histogram-empty">
            No distribution data.
          </Text>
        }
      >
        <div
          role="group"
          aria-label="Final P&L histogram"
          data-testid="mc-histogram"
          class="flex h-16 items-end gap-px rounded-fin border border-fin-border p-1"
          style={{ "background-color": palette.SURFACE }}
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
                  class="min-w-0 flex-1 rounded-sm"
                  style={{
                    height: count > 0 ? `${Math.max(2, barHeight(count))}%` : "0",
                    "min-height": count > 0 ? "2px" : "0",
                    "background-color": barColor(bounds().low, bounds().high),
                  }}
                />
              );
            }}
          </For>
        </div>
        <div class="flex justify-between gap-2">
          <Text size="xs" c="dimmed" className="font-mono">
            {formatMoney(edge(0))}
          </Text>
          <Text size="xs" c="dimmed" className="font-mono">
            {formatMoney(edge(bins().length > 1 ? bins().length - 1 : 1))}
          </Text>
        </div>
      </Show>
    </Box>
  );
}

function SummaryBody(props: { summary: MonteCarloSummary }) {
  return (
    <Box className="flex flex-col gap-2" data-testid="mc-summary">
      <Box className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
        <Metric
          label="Prob. of profit"
          value={formatProbability(props.summary.prob_profit)}
          tone="success"
          testId="mc-prob-profit"
        />
        <Metric
          label="Risk of ruin"
          value={formatProbability(props.summary.risk_of_ruin)}
          tone={props.summary.risk_of_ruin > 0 ? "error" : "success"}
          testId="mc-risk-ruin"
        />
        <Metric
          label="Expectancy"
          value={formatMoney(props.summary.expectancy.mean)}
          tone={toneFor(props.summary.expectancy.mean)}
          hint={`p5 ${formatMoney(props.summary.expectancy.p5)} · p95 ${formatMoney(props.summary.expectancy.p95)}`}
          testId="mc-expectancy"
        />
        <Metric
          label="Median final P&L"
          value={formatMoney(props.summary.final_pnl.p50)}
          tone={toneFor(props.summary.final_pnl.p50)}
          hint={`p5 ${formatMoney(props.summary.final_pnl.p5)} · p95 ${formatMoney(props.summary.final_pnl.p95)}`}
          testId="mc-final-pnl"
        />
        <Metric
          label="Max drawdown (median)"
          value={formatPercent(props.summary.max_drawdown_pct.p50)}
          hint={`p95 ${formatPercent(props.summary.max_drawdown_pct.p95)}`}
          testId="mc-max-dd"
        />
        <Metric
          label="Losing streak (median)"
          value={String(props.summary.longest_losing_streak.median)}
          hint={`p95 ${props.summary.longest_losing_streak.p95}`}
          testId="mc-losing-streak"
        />
        <Metric
          label="Worst final P&L"
          value={formatMoney(props.summary.worst_final_pnl)}
          tone="error"
          testId="mc-worst-final"
        />
        <Metric
          label="Best final P&L"
          value={formatMoney(props.summary.best_final_pnl)}
          tone="success"
          testId="mc-best-final"
        />
      </Box>
      <Histogram summary={props.summary} />
    </Box>
  );
}

export function MonteCarloPanel(props: MonteCarloPanelProps) {
  const headerMeta = () => {
    const summary = props.summary;
    if (!summary) return undefined;
    const seed = summary.seed == null ? "random seed" : `seed ${summary.seed}`;
    return `${methodLabel(summary.method)} · ${summary.n_sims.toLocaleString("en-IN")} sims · ${seed}`;
  };

  return (
    <CompactPanel title="Monte Carlo" testId="mc-panel" description={headerMeta()}>
      <Show when={props.error}>
        {(error) => (
          <Alert
            color="error"
            variant="filled"
            title="Monte Carlo failed"
            data-testid="mc-error"
          >
            {error()}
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
            <EmptyState
              kind="no-data"
              title="No Monte Carlo results"
              description="Run a backtest, then simulate it to see the distribution of outcomes."
              data-testid="mc-empty"
            />
          }
        >
          {(summary) => <SummaryBody summary={summary} />}
        </Show>
      </Show>
    </CompactPanel>
  );
}
