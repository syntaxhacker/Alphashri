// BacktestEdgePanel — "Edge AI" right-rail panel for the selected symbol.
// Pure rule-based edge breakdown: long/short, time-of-day, weekday, hold
// duration, and exit reason, rendered as compact diverging bars.
import { For, Show, Switch, Match, createMemo } from "solid-js";
import { Text, Box } from "@/ui";
import * as palette from "@/ui/palette";
import type { Trade } from "../../types/backtest";
import { filterTrades, type TradeFilters } from "./tradeFilters";
import {
  backendEdgeBuckets,
  bestBucket,
  bestWorstBySymbol,
  EDGE_ALIASES,
  exitMixFromStats,
  exitReasonEdge,
  holdEdge,
  hourEdge,
  sideEdge,
  weekdayEdge,
  winRate,
  worstBucket,
  type EdgeBucket,
} from "./edgeAnalytics";
import type { BacktestStats, PooledRawTrade } from "../../types/backtest";
import { formatPf } from "./BacktestSummary";

// The rail can be 320px wide; every fixed cell below must be able to shrink to
// its declared width instead of pushing the row past the panel (flex items
// default to min-width:auto = min-content, which a nowrap label would inflate).
const ELLIPSIS = {
  overflow: "hidden",
  "text-overflow": "ellipsis",
  "white-space": "nowrap",
} as const;
const WRAP_ANYWHERE = { "overflow-wrap": "anywhere" } as const;

function Row(props: { b: EdgeBucket; maxAbs: number }) {
  const positive = () => props.b.netPnl >= 0;
  const width = () => (props.maxAbs > 0 ? Math.max(1.5, (Math.abs(props.b.netPnl) / props.maxAbs) * 50) : 0);
  const hasBackendMeta = () => props.b.profitFactor !== undefined || props.b.expectancy !== undefined;
  const metaText = () =>
    [
      props.b.profitFactor !== undefined ? `PF ${formatPf(props.b.profitFactor)}` : null,
      props.b.expectancy !== undefined
        ? `Exp ${props.b.expectancy >= 0 ? "+" : ""}₹${props.b.expectancy.toFixed(0)}/trade`
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <Box
      title={`${props.b.label}: ${props.b.count} trades · ${winRate(props.b).toFixed(0)}% WR · ₹${props.b.netPnl.toFixed(0)}${hasBackendMeta() ? ` · ${metaText()}` : ""}`}
      data-testid={`edge-row-${props.b.key}`}
      style={{ "min-width": 0 }}
    >
      <Box className="flex items-center gap-2" style={{ "min-width": 0 }}>
      <Text size="xs" c="dimmed" style={{ width: "60px", "min-width": 0, flex: "0 0 auto", ...ELLIPSIS }}>{props.b.label}</Text>
      <div class="relative flex-1 h-[14px] rounded-sm overflow-hidden" style={{ "min-width": 0, "background-color": palette.SURFACE_ALT }}>
        <div class="absolute top-0 bottom-0 left-1/2 w-[1px]" style={{ "background-color": palette.BROWN }} />
        <div
          class="absolute top-1 bottom-1 rounded-xs"
          style={{
            "background-color": positive() ? palette.POSITIVE : palette.NEGATIVE,
            ...(positive() ? { left: "50%", width: `${width()}%` } : { right: "50%", width: `${width()}%` }),
          }}
        />
      </div>
      <Text
        size="xs"
        c={positive() ? palette.POSITIVE : palette.NEGATIVE}
        style={{ width: "62px", "min-width": 0, flex: "0 0 auto", "text-align": "right", "font-variant-numeric": "tabular-nums", ...ELLIPSIS }}
      >
        {positive() ? "+" : ""}{props.b.netPnl.toFixed(0)}
      </Text>
      <Text size="xs" c="dimmed" style={{ width: "30px", "min-width": 0, flex: "0 0 auto", "text-align": "right", "font-variant-numeric": "tabular-nums", ...ELLIPSIS }}>{props.b.count}t</Text>
      </Box>
      <Show when={hasBackendMeta()}>
        <Text
          size="xs"
          c="dimmed"
          style={{ display: "block", "margin-left": "68px", "min-width": 0, "text-align": "right", "overflow-wrap": "anywhere", "font-variant-numeric": "tabular-nums" }}
          data-testid={`edge-row-meta-${props.b.key}`}
        >
          {metaText()}
        </Text>
      </Show>
    </Box>
  );
}

function Section(props: { title: string; buckets: EdgeBucket[] }) {
  const maxAbs = () => Math.max(1, ...props.buckets.map((b) => Math.abs(b.netPnl)));
  return (
    <Show when={props.buckets.length > 0}>
      <Box className="mb-2" data-testid={`edge-section-${props.title.toLowerCase().replace(/\s+/g, "-")}`} style={{ "min-width": 0 }}>
        <Text size="xs" fw={600} c="dimmed" style={{ display: "block", "margin-bottom": "4px", "text-transform": "uppercase", "letter-spacing": "0.4px", "line-height": 1.2 }}>
          {props.title}
        </Text>
        <For each={props.buckets}>{(b) => <Row b={b} maxAbs={maxAbs()} />}</For>
      </Box>
    </Show>
  );
}

export function BacktestEdgePanel(props: {
  symbol?: string;
  trades: Trade[];
  filters?: TradeFilters;
  /** Backend canonical edge buckets (`stats.edge`); used only on the unfiltered payload. */
  stats?: BacktestStats | null;
  /** Pooled raw trades across symbols (R51 best/worst by symbol); absent → lines omitted. */
  pooledTrades?: readonly PooledRawTrade[];
}) {
  const active = createMemo(
    () => (props.filters ? filterTrades(props.trades ?? [], props.filters) : (props.trades ?? [])),
  );
  const unfiltered = createMemo(() => {
    const f = props.filters;
    return !f || (f.side === "ALL" && f.result === "ALL" && f.reason === "ALL");
  });
  const backend = (aliases: readonly string[]) =>
    unfiltered() ? backendEdgeBuckets(props.stats ?? undefined, aliases) : null;
  const hours = createMemo(() => backend(EDGE_ALIASES.hour) ?? hourEdge(active()));
  const sides = createMemo(() => backend(EDGE_ALIASES.side) ?? sideEdge(active()));
  const weekdays = createMemo(() => backend(EDGE_ALIASES.weekday) ?? weekdayEdge(active()));
  const holds = createMemo(() => backend(EDGE_ALIASES.hold) ?? holdEdge(active()));
  const reasons = createMemo(() => backend(EDGE_ALIASES.exitReason) ?? exitReasonEdge(active()));
  // U09 scope honesty: backend buckets come from per-symbol stats when present,
  // else the pooled run stats (BacktestPage edgeStats fallback). When the bucket
  // counts don't sum to the displayed symbol's trades, the buckets describe the
  // pooled run — label that instead of implying single-symbol scope. Backend
  // bucket profit_factor/expectancy are preserved by the normaliser and shown
  // per row (PF via formatPf: null = ∞).
  const pooledScope = createMemo(() => {
    if (!unfiltered()) return false;
    const buckets = backend(EDGE_ALIASES.side) ?? backend(EDGE_ALIASES.hour);
    if (!buckets || buckets.length === 0) return false;
    const bucketCount = buckets.reduce((s, b) => s + b.count, 0);
    return bucketCount > 0 && bucketCount !== active().length;
  });
  const total = createMemo(() => active().reduce((s, t) => s + t.net_pnl, 0));
  const best = createMemo(() => bestBucket(hours()));
  const worst = createMemo(() => worstBucket(hours()));
  // R51: best/worst contributor by symbol from pooled trades (approver: BUILD).
  const symbolBestWorst = createMemo(() => bestWorstBySymbol(props.pooledTrades ?? []));
  // R54: cross-family exit mix from canonical stats.exits (pooled run scope).
  const exitMix = createMemo(() => exitMixFromStats((props.stats ?? undefined) as { exits?: unknown } | undefined));
  // R52: pooled Long/Short line from backend stats by_side only (no client fallback).
  const pooledSideLine = createMemo(() => {
    const buckets = backend(EDGE_ALIASES.side);
    if (!buckets || buckets.length === 0) return null;
    const find = (re: RegExp) => buckets.find((b) => re.test(`${b.key} ${b.label}`));
    const long = find(/long/i);
    const short = find(/short/i);
    const seg = (label: string, b: EdgeBucket | undefined) =>
      b ? `${label} ${b.netPnl >= 0 ? "+" : ""}₹${b.netPnl.toFixed(0)} (${b.count} trades)` : null;
    const parts = [seg("Long", long), seg("Short", short)].filter(Boolean);
    return parts.length ? parts.join(" · ") : null;
  });

  const fmtBucket = (b: EdgeBucket | null) =>
    b ? `${b.label} (${b.netPnl >= 0 ? "+" : ""}₹${b.netPnl.toFixed(0)}, ${winRate(b).toFixed(0)}% WR)` : "—";

  return (
    <Switch>
      <Match when={!props.trades || props.trades.length === 0}>
        <Box className="p-2 min-w-0" data-testid="edge-empty">
          <Text size="xs" c="dimmed" style={WRAP_ANYWHERE}>Select a symbol with trades to see its edge profile.</Text>
        </Box>
      </Match>
      <Match when={active().length === 0}>
        <Box className="p-2 min-w-0" data-testid="edge-filtered-empty">
          <Text size="xs" c="dimmed" style={WRAP_ANYWHERE}>No trades match the current filters.</Text>
        </Box>
      </Match>
      <Match when={true}>
        <Box className="p-2 min-w-0 w-full" data-testid="edge-panel">
          <Box className="mb-1 min-w-0">
            <Text size="xs" c="dimmed" style={WRAP_ANYWHERE}>
              {props.symbol ?? "—"} · {active().length} trades · net{" "}
              <Text span size="xs" c={total() >= 0 ? palette.POSITIVE : palette.NEGATIVE} fw={700}>
                {total() >= 0 ? "+" : ""}₹{total().toFixed(0)}
              </Text>
            </Text>
            <Show when={pooledScope()}>
              <Text size="xs" c="dimmed" style={{ display: "block", "margin-top": "2px", ...WRAP_ANYWHERE }} data-testid="edge-scope-pooled">
                Buckets pooled across symbols; header above counts {props.symbol ?? "the selected symbol"} only.
              </Text>
            </Show>
            <Text size="xs" c="dimmed" style={{ display: "block", "margin-top": "2px", ...WRAP_ANYWHERE }} data-testid="edge-insight-best">
              Best window: {fmtBucket(best())}
            </Text>
            <Text size="xs" c="dimmed" style={{ display: "block", ...WRAP_ANYWHERE }} data-testid="edge-insight-worst">
              Worst window: {fmtBucket(worst())}
            </Text>
            <Show when={symbolBestWorst().best}>
              {(b) => (
                <Text size="xs" c="dimmed" style={{ display: "block", ...WRAP_ANYWHERE }} data-testid="edge-insight-best-symbol">
                  Best by symbol: {b().symbol} ({b().netPnl >= 0 ? "+" : ""}₹{b().netPnl.toFixed(0)}, {b().count} trades)
                </Text>
              )}
            </Show>
            <Show when={symbolBestWorst().worst}>
              {(w) => (
                <Text size="xs" c="dimmed" style={{ display: "block", ...WRAP_ANYWHERE }} data-testid="edge-insight-worst-symbol">
                  Worst by symbol: {w().symbol} ({w().netPnl >= 0 ? "+" : ""}₹{w().netPnl.toFixed(0)}, {w().count} trades)
                </Text>
              )}
            </Show>
            <Show when={pooledSideLine()}>
              <Text size="xs" c="dimmed" style={{ display: "block", ...WRAP_ANYWHERE }} data-testid="edge-pooled-side-line">
                {pooledSideLine()}
              </Text>
            </Show>
            <Show when={exitMix()}>
              {(mix) => (
                <Text size="xs" c="dimmed" style={{ display: "block", ...WRAP_ANYWHERE }} data-testid="edge-exits-mix">
                  Exits (run): {mix().map((m) => `${m.label} ${m.count}`).join(" · ")}
                </Text>
              )}
            </Show>
          </Box>

          <Section title="Side" buckets={sides()} />
          <Section title="Time of day" buckets={hours()} />
          <Section title="Weekday" buckets={weekdays()} />
          <Section title="Hold duration" buckets={holds()} />
          <Section title="Exit reason" buckets={reasons()} />
        </Box>
      </Match>
    </Switch>
  );
}
