import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  type Accessor,
} from "solid-js";
import { ActionIcon, Box, Button, Loader, Text, ToolbarRow } from "@/ui";
import { IconRefresh } from "@/ui/icons";
import { homeMarketDescriptor, normalizeHomeMarket } from "@/config/homeMarket";
import { marketUniverseDescriptor } from "@/config/marketUniverses";
import type { MarketRow, MarketUniverse } from "@/types/marketScreener";
import type { DockPanelContext, DockPanelSpec } from "../../dock/types";
import { useSymbolDock } from "../../common/symbolDockContext";
import { isRecord } from "@/utils/isRecord";
import {
  acquireMarketSnapshot,
  releaseMarketSnapshot,
  type MarketSnapshotEntry,
} from "./marketSnapshotHub";

/* ------------------------------------------------------------------ */
/* Pure scoring — transparent criteria, no opaque total.               */
/* ------------------------------------------------------------------ */

export const SWING_RS1M_PCT_MIN = 70;
export const SWING_RELVOL_MIN = 1.5;
export const SWING_RSI_MIN = 45;
export const SWING_RSI_MAX = 70;
export const SWING_ADX_MIN = 20;
export const SWING_POS52_MIN = 55;
export const SWING_POS52_MAX = 98;
/** A row joins the board when at least this many of the six criteria pass. */
export const SWING_MIN_PASSED_CRITERIA = 4;
export const SWING_NEAR_HIGH_MIN_PCT = -5;
export const SWING_PULLBACK_EXT_MIN_PCT = -2;
export const SWING_PULLBACK_EXT_MAX_PCT = 3;
export const SWING_PULLBACK_MIN_SMA_COUNT = 2;
export const SWING_RS_LEADER_PCT_MIN = 90;
export const SWING_MAX_ROWS = 60;

export type SwingSetupFilter = "all" | "nearHigh" | "pullback" | "rsLeader";
export type SwingCriterionId = "trend" | "rs1m" | "relVol" | "rsi" | "adx" | "pos52";
export type SwingSetupType = Exclude<SwingSetupFilter, "all">;

export interface SwingCriterionResult {
  id: SwingCriterionId;
  passed: boolean;
  /** Chip text with the row's own figure, e.g. `RS 1M 92`. */
  detail: string;
}

export interface SwingSetupCandidate {
  row: MarketRow;
  /** 1M-return percentile (0–100) over the rows carrying a 1M return. */
  perf1mPct: number | null;
  /** Signed distance to the 52W high in percent (≤0 at/below the high). */
  off52wHighPct: number | null;
  /** (close − SMA20) / SMA20 × 100. */
  extensionVsSma20Pct: number | null;
  criteria: SwingCriterionResult[];
  passedCount: number;
  setups: SwingSetupType[];
}

export const SWING_SETUP_FILTERS: readonly { id: SwingSetupFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "nearHigh", label: "Near-high breakout" },
  { id: "pullback", label: "Pullback to SMA20" },
  { id: "rsLeader", label: "RS leaders" },
];

const SWING_FILTER_VALUES = new Set<string>(SWING_SETUP_FILTERS.map((f) => f.id));

/** The panel-owned slice of the window bag: only the setup-type filter persists. */
export interface PersistedSwingSetupSettings {
  filter?: SwingSetupFilter;
}

export function parseSwingSetupSettings(raw: unknown): PersistedSwingSetupSettings {
  if (!isRecord(raw)) return {};
  const filter = raw.filter;
  if (typeof filter === "string" && SWING_FILTER_VALUES.has(filter)) {
    return { filter: filter as SwingSetupFilter };
  }
  return {};
}

export function serializeSwingSetupSettings(input: {
  filter: SwingSetupFilter;
}): Record<string, unknown> {
  return { filter: input.filter };
}

const finiteOrNull = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** Signed distance to the 52W high, as shipped (`to52wHighPct`); never re-derived. */
export function off52wHighPct(row: Pick<MarketRow, "to52wHighPct">): number | null {
  return finiteOrNull(row.to52wHighPct);
}

/** Extension of close vs SMA20 in percent; null without both operands (or SMA20 ≤ 0). */
export function extensionVsSma20Pct(
  row: Pick<MarketRow, "close" | "sma20">,
): number | null {
  const close = finiteOrNull(row.close);
  const sma20 = finiteOrNull(row.sma20);
  if (close === null || sma20 === null || sma20 <= 0) return null;
  return ((close - sma20) / sma20) * 100;
}

/**
 * Percentile of `value` within `sortedAsc` (1M returns incl. the row itself):
 * `100 × (# values strictly below) / (n − 1)`, so the universe max is 100 and
 * the min 0. A lone value is its own max → 100.
 */
export function perf1mPercentile(
  sortedAsc: readonly number[],
  value: number | null,
): number | null {
  const v = finiteOrNull(value);
  if (v === null || sortedAsc.length === 0) return null;
  if (sortedAsc.length === 1) return 100;
  let lo = 0;
  let hi = sortedAsc.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((sortedAsc[mid] ?? Infinity) < v) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(100, (100 * lo) / (sortedAsc.length - 1));
}

/**
 * Tri-state SMA position: the backend-shipped `aboveSma*` flag when present,
 * else close vs the average from the shipped values; null when neither can
 * say. `smaCount` is deliberately not consulted — its 0 conflates
 * all-below with all-missing.
 */
function aboveSma(
  flag: boolean | null | undefined,
  sma: number | null | undefined,
  close: number | null,
): boolean | null {
  if (typeof flag === "boolean") return flag;
  const avg = finiteOrNull(sma);
  if (close === null || avg === null) return null;
  return close > avg;
}

/** How many of SMA20/50/200 the close is above, from the tri-state flags. */
function trueSmaFlagCount(row: MarketRow): number | null {
  const close = finiteOrNull(row.close);
  const flags = [
    aboveSma(row.aboveSma20, row.sma20, close),
    aboveSma(row.aboveSma50, row.sma50, close),
    aboveSma(row.aboveSma200, row.sma200, close),
  ];
  if (flags.every((flag) => flag === null)) return null;
  return flags.reduce((n, flag) => n + (flag === true ? 1 : 0), 0);
}

/** Near-high breakout: within 5% of (or above) the 52W high. */
export function isNearHighBreakout(row: Pick<MarketRow, "to52wHighPct">): boolean {
  const off = off52wHighPct(row);
  return off !== null && off >= SWING_NEAR_HIGH_MIN_PCT;
}

/**
 * Pullback to SMA20: above SMA50 (tri-state flag), extension vs SMA20 within
 * [−2%, +3%], and close above at least 2 of the three SMAs (flag count).
 * Missing SMA20 → no extension → out.
 */
export function isPullbackToSma20(row: MarketRow): boolean {
  const ext = extensionVsSma20Pct(row);
  if (ext === null || ext < SWING_PULLBACK_EXT_MIN_PCT || ext > SWING_PULLBACK_EXT_MAX_PCT) {
    return false;
  }
  const close = finiteOrNull(row.close);
  if (aboveSma(row.aboveSma50, row.sma50, close) !== true) return false;
  const count = trueSmaFlagCount(row);
  return count !== null && count >= SWING_PULLBACK_MIN_SMA_COUNT;
}

/** RS leader: 1M percentile at or above 90. */
export function isRsLeader(perf1mPct: number | null): boolean {
  const pct = finiteOrNull(perf1mPct);
  return pct !== null && pct >= SWING_RS_LEADER_PCT_MIN;
}

/** The six swing criteria, each judged independently; null inputs fail closed. */
export function evaluateSwingCriteria(
  row: MarketRow,
  perf1mPct: number | null,
): SwingCriterionResult[] {
  const close = finiteOrNull(row.close);
  const sma20 = finiteOrNull(row.sma20);
  const sma50 = finiteOrNull(row.sma50);
  const pct = finiteOrNull(perf1mPct);
  const relVol = finiteOrNull(row.relativeVolume);
  const rsi = finiteOrNull(row.rsi);
  const adx = finiteOrNull(row.adx);
  const pos52 = finiteOrNull(row.pos52w);
  const pctLabel = pct === null ? "RS 1M —" : `RS 1M ${Math.round(pct)}`;
  // Trend stack: tri-state flags say close is above both SMA20 and SMA50, and
  // the averages themselves stack (SMA20 > SMA50). Missing averages fail.
  const trendPassed =
    aboveSma(row.aboveSma20, row.sma20, close) === true &&
    aboveSma(row.aboveSma50, row.sma50, close) === true &&
    sma20 !== null &&
    sma50 !== null &&
    sma20 > sma50;
  return [
    {
      id: "trend",
      passed: trendPassed,
      detail: "Trend stack",
    },
    { id: "rs1m", passed: pct !== null && pct >= SWING_RS1M_PCT_MIN, detail: pctLabel },
    {
      id: "relVol",
      passed: relVol !== null && relVol >= SWING_RELVOL_MIN,
      detail: relVol === null ? "RelVol —" : `RelVol ${relVol.toFixed(1)}×`,
    },
    {
      id: "rsi",
      passed: rsi !== null && rsi >= SWING_RSI_MIN && rsi <= SWING_RSI_MAX,
      detail: rsi === null ? "RSI —" : `RSI ${Math.round(rsi)}`,
    },
    {
      id: "adx",
      passed: adx !== null && adx >= SWING_ADX_MIN,
      detail: adx === null ? "ADX —" : `ADX ${Math.round(adx)}`,
    },
    {
      id: "pos52",
      passed: pos52 !== null && pos52 >= SWING_POS52_MIN && pos52 <= SWING_POS52_MAX,
      detail: pos52 === null ? "Pos52 —" : `Pos52 ${Math.round(pos52)}%`,
    },
  ];
}

function setupTypesFor(row: MarketRow, perf1mPct: number | null): SwingSetupType[] {
  const setups: SwingSetupType[] = [];
  if (isNearHighBreakout(row)) setups.push("nearHigh");
  if (isPullbackToSma20(row)) setups.push("pullback");
  if (isRsLeader(perf1mPct)) setups.push("rsLeader");
  return setups;
}

/**
 * The board: rows passing ≥`SWING_MIN_PASSED_CRITERIA` of the six criteria,
 * ranked by 1M percentile desc (ties: 1M return desc, then symbol asc).
 */
export function buildSwingBoard(rows: readonly MarketRow[]): SwingSetupCandidate[] {
  const perfValues = rows
    .map((row) => finiteOrNull(row.perf1m))
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);
  const board: SwingSetupCandidate[] = [];
  for (const row of rows) {
    const pct = perf1mPercentile(perfValues, finiteOrNull(row.perf1m));
    const criteria = evaluateSwingCriteria(row, pct);
    const passedCount = criteria.reduce((n, c) => n + (c.passed ? 1 : 0), 0);
    if (passedCount < SWING_MIN_PASSED_CRITERIA) continue;
    board.push({
      row,
      perf1mPct: pct,
      off52wHighPct: off52wHighPct(row),
      extensionVsSma20Pct: extensionVsSma20Pct(row),
      criteria,
      passedCount,
      setups: setupTypesFor(row, pct),
    });
  }
  board.sort((a, b) => {
    const pctDiff = (b.perf1mPct ?? -Infinity) - (a.perf1mPct ?? -Infinity);
    if (pctDiff !== 0) return pctDiff;
    const perfA = finiteOrNull(a.row.perf1m) ?? -Infinity;
    const perfB = finiteOrNull(b.row.perf1m) ?? -Infinity;
    if (perfB !== perfA) return perfB - perfA;
    return a.row.symbol.localeCompare(b.row.symbol);
  });
  return board;
}

export function filterSwingSetups(
  board: readonly SwingSetupCandidate[],
  filter: SwingSetupFilter,
): SwingSetupCandidate[] {
  if (filter === "all") return [...board];
  return board.filter((candidate) => candidate.setups.includes(filter));
}

export function countSwingSetups(
  board: readonly SwingSetupCandidate[],
): Record<SwingSetupFilter, number> {
  const counts: Record<SwingSetupFilter, number> = {
    all: board.length,
    nearHigh: 0,
    pullback: 0,
    rsLeader: 0,
  };
  for (const candidate of board) {
    for (const setup of candidate.setups) counts[setup] += 1;
  }
  return counts;
}

export function capSwingSetups(
  candidates: readonly SwingSetupCandidate[],
  limit: number = SWING_MAX_ROWS,
): SwingSetupCandidate[] {
  return candidates.slice(0, Math.max(0, limit));
}

/* ------------------------------------------------------------------ */
/* Presentational view (stories mount this with frozen rows).          */
/* ------------------------------------------------------------------ */

const fmtSignedPct = (value: number | null): string => {
  if (value === null || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
};

const pctClass = (value: number | null): string =>
  value === null || !Number.isFinite(value)
    ? "text-fin-text-muted"
    : value >= 0
      ? "text-fin-positive"
      : "text-fin-negative";

export function SwingSetupBoardView(props: {
  candidates: SwingSetupCandidate[];
  boardCount: number;
  counts: Record<SwingSetupFilter, number>;
  filter: SwingSetupFilter;
  onFilterChange: (filter: SwingSetupFilter) => void;
  scannedCount: number;
  universeLabel: string;
  loading: boolean;
  error: Error | null;
  stale: boolean;
  onRefresh: () => void;
  onOpen: (row: MarketRow) => void;
}) {
  const activeFilterLabel = () =>
    SWING_SETUP_FILTERS.find((f) => f.id === props.filter)?.label ?? "All";
  const activeCount = () => props.counts[props.filter];
  return (
    <Box data-testid="swing-setup-panel" className="flex h-full min-h-0 min-w-0 flex-col">
      <Box className="shrink-0 border-b border-fin-border" data-testid="swing-setup-toolbar">
        <ToolbarRow gap={8} className="min-h-8 px-2 py-1" data-testid="swing-setup-filter-row">
          <For each={SWING_SETUP_FILTERS}>
            {(option) => (
              <button
                type="button"
                data-testid={`swing-setup-filter-${option.id}`}
                aria-pressed={props.filter === option.id}
                onClick={() => props.onFilterChange(option.id)}
                class={
                  props.filter === option.id
                    ? "rounded-sm border border-fin-border bg-fin-surface-alt px-1.5 py-0.5 text-ui-micro font-bold text-fin-text"
                    : "rounded-sm border border-fin-border px-1.5 py-0.5 text-ui-micro text-fin-text-muted hover:bg-fin-surface-alt hover:text-fin-text"
                }
              >
                {option.label} ({props.counts[option.id]})
              </button>
            )}
          </For>
          <Box className="ml-auto flex items-center gap-2">
            <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="swing-setup-count">
              {activeCount()} {activeCount() === 1 ? "setup" : "setups"}
            </Text>
            <Show when={props.stale}>
              <Text size="xs" c="warning" fw={600} className="whitespace-nowrap" data-testid="swing-setup-stale">
                Stale data
              </Text>
            </Show>
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label="Refresh market snapshot"
              title="Refresh market snapshot"
              data-testid="swing-setup-refresh"
              onClick={() => props.onRefresh()}
            >
              <IconRefresh size={14} aria-hidden="true" />
            </ActionIcon>
          </Box>
        </ToolbarRow>
        <Box className="px-2 pb-1">
          <Text size="xs" c="dimmed" className="truncate" data-testid="swing-setup-subtitle">
            {props.universeLabel} · Ranked by 1M percentile desc · ≥{SWING_MIN_PASSED_CRITERIA} of 6
            criteria pass · {props.scannedCount.toLocaleString()} rows scanned
          </Text>
        </Box>
      </Box>

      <Box className="flex min-h-0 flex-1 flex-col">
        <Show
          when={props.error}
          fallback={
            <Show
              when={props.loading}
              fallback={
                <Show
                  when={props.boardCount > 0}
                  fallback={
                    <Box
                      data-testid="swing-setup-empty"
                      className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-2 text-center"
                    >
                      <Text size="xs" c="dimmed">
                        No setups pass current criteria in this universe
                      </Text>
                      <Button
                        size="xs"
                        variant="subtle"
                        data-testid="swing-setup-empty-refresh"
                        onClick={() => props.onRefresh()}
                      >
                        Refresh snapshot
                      </Button>
                    </Box>
                  }
                >
                  <Show
                    when={props.candidates.length > 0}
                    fallback={
                      <Box
                        data-testid="swing-setup-filter-empty"
                        className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-2 text-center"
                      >
                        <Text size="xs" c="dimmed">
                          No {activeFilterLabel()} setups right now.
                        </Text>
                      </Box>
                    }
                  >
                    <Box
                      data-testid="swing-setup-list"
                      role="list"
                      aria-label="Swing setups"
                      className="min-h-0 flex-1 overflow-y-auto pb-2"
                    >
                      <For each={props.candidates}>
                        {(candidate) => (
                          <button
                            type="button"
                            role="listitem"
                            data-testid={`swing-setup-row-${candidate.row.symbol}`}
                            aria-label={`Open ${candidate.row.symbol} chart`}
                            className="flex w-full flex-col gap-1 border-b border-fin-border px-2 py-1.5 text-left hover:bg-fin-surface-alt"
                            onClick={() => props.onOpen(candidate.row)}
                          >
                            <span className="flex min-w-0 items-baseline gap-2">
                              <span className="shrink-0 text-ui-micro font-bold text-fin-text">
                                {candidate.row.symbol}
                              </span>
                              <span className="min-w-0 flex-1 truncate text-ui-micro text-fin-text-muted">
                                {candidate.row.name}
                              </span>
                              <span
                                className={`shrink-0 text-ui-micro font-semibold font-mono tabular-nums ${pctClass(finiteOrNull(candidate.row.perf1m))}`}
                                data-testid={`swing-setup-perf1m-${candidate.row.symbol}`}
                              >
                                1M {fmtSignedPct(finiteOrNull(candidate.row.perf1m))}
                              </span>
                              <span
                                className="shrink-0 text-ui-micro font-mono tabular-nums text-fin-text"
                                data-testid={`swing-setup-rs-${candidate.row.symbol}`}
                              >
                                RS {candidate.perf1mPct === null ? "—" : Math.round(candidate.perf1mPct)}
                              </span>
                            </span>
                            <span className="flex flex-wrap items-center gap-1">
                              <For each={candidate.criteria.filter((c) => c.passed)}>
                                {(criterion) => (
                                  <span
                                    data-testid={`swing-setup-chip-${candidate.row.symbol}-${criterion.id}`}
                                    className="rounded-sm border border-fin-border bg-fin-surface-alt px-1 text-ui-micro text-fin-text"
                                  >
                                    ✓ {criterion.detail}
                                  </span>
                                )}
                              </For>
                              <span
                                className="text-ui-micro font-mono tabular-nums text-fin-text-muted"
                                data-testid={`swing-setup-passed-${candidate.row.symbol}`}
                              >
                                {candidate.passedCount}/6
                              </span>
                              <span className="ml-auto flex shrink-0 items-center gap-2 text-ui-micro font-mono tabular-nums text-fin-text-muted">
                                <span data-testid={`swing-setup-off52-${candidate.row.symbol}`}>
                                  Off52H {fmtSignedPct(candidate.off52wHighPct)}
                                </span>
                                <span data-testid={`swing-setup-ext-${candidate.row.symbol}`}>
                                  ExtSMA20 {fmtSignedPct(candidate.extensionVsSma20Pct)}
                                </span>
                              </span>
                            </span>
                          </button>
                        )}
                      </For>
                    </Box>
                    <Show when={props.candidates.length < props.counts[props.filter]}>
                      <Box className="shrink-0 border-t border-fin-border px-2 py-1">
                        <Text size="xs" c="dimmed" data-testid="swing-setup-showing-more">
                          Showing {props.candidates.length} of {props.counts[props.filter]} ·
                          ranked by 1M percentile desc
                        </Text>
                      </Box>
                    </Show>
                  </Show>
                </Show>
              }
            >
              <Box
                data-testid="swing-setup-loading"
                className="flex h-full min-h-0 items-center justify-center gap-2 p-2"
              >
                <Loader size="sm" />
                <Text size="xs" c="dimmed">Loading swing setups…</Text>
              </Box>
            </Show>
          }
        >
          {(error) => (
            <Box
              data-testid="swing-setup-error"
              role="alert"
              className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-2 text-center"
            >
              <Text size="xs" fw={600}>Market snapshot unavailable</Text>
              <Text size="xs" c="dimmed">{error().message}</Text>
              <Button
                size="xs"
                variant="light"
                color="error"
                data-testid="swing-setup-error-retry"
                onClick={() => props.onRefresh()}
              >
                Retry
              </Button>
            </Box>
          )}
        </Show>
      </Box>
    </Box>
  );
}

/* ------------------------------------------------------------------ */
/* Window panel wrapper — current home market via the shared hub.      */
/* ------------------------------------------------------------------ */

function SwingSetupBoardPanel(props: {
  context?: Accessor<DockPanelContext>;
  data?: Accessor<Record<string, unknown> | undefined>;
  settings?: Accessor<Record<string, unknown>>;
  onSettingsChange?: (patch: Record<string, unknown>) => void;
}) {
  const dock = useSymbolDock();
  const descriptor = createMemo(() =>
    homeMarketDescriptor(normalizeHomeMarket(props.context?.().market)),
  );
  const universe = createMemo<MarketUniverse>(() => {
    if (props.context?.().market !== undefined) return descriptor().universe;
    const fromData = props.data?.()?.universe;
    return typeof fromData === "string" ? (fromData as MarketUniverse) : "all_equity";
  });

  // Shared hub entry per universe (same poller as the market heatmap window).
  const [revision, setRevision] = createSignal(0);
  let entry: MarketSnapshotEntry | null = null;
  const attach = () => {
    const next = acquireMarketSnapshot(universe(), { deferCacheUntilEnabled: true });
    if (next === entry) {
      releaseMarketSnapshot(next);
      return;
    }
    releaseMarketSnapshot(entry);
    entry = next;
    setRevision((n) => n + 1);
  };
  onMount(attach);
  createEffect(on(universe, () => attach()));
  onCleanup(() => {
    releaseMarketSnapshot(entry);
    entry = null;
  });
  const hook = () => {
    revision();
    return entry?.hook ?? null;
  };

  // Filter is the only persisted setting; seed stored ?? default, report only
  // on a user change, and let a late hydration re-seed without reporting.
  const stored = createMemo(() => parseSwingSetupSettings(props.settings?.()));
  const [filter, setFilter] = createSignal<SwingSetupFilter>(stored().filter ?? "all");
  createEffect(
    on(stored, (value) => {
      if (value.filter !== undefined && value.filter !== filter()) setFilter(value.filter);
    }),
  );
  const chooseFilter = (next: SwingSetupFilter) => {
    setFilter(next);
    props.onSettingsChange?.(serializeSwingSetupSettings({ filter: next }));
  };
  const rows = createMemo(() => hook()?.rows() ?? []);
  const board = createMemo(() => buildSwingBoard(rows()));
  const counts = createMemo(() => countSwingSetups(board()));
  const visible = createMemo(() => capSwingSetups(filterSwingSetups(board(), filter())));

  return (
    <SwingSetupBoardView
      candidates={visible()}
      boardCount={board().length}
      counts={counts()}
      filter={filter()}
      onFilterChange={chooseFilter}
      scannedCount={rows().length}
      universeLabel={marketUniverseDescriptor(universe()).label}
      loading={hook()?.isLoading() ?? false}
      error={hook()?.error() ?? null}
      stale={hook()?.stale() ?? false}
      onRefresh={() => hook()?.refresh(true)}
      onOpen={(row) => dock.open(row.symbol, "chart", row.exchange ?? descriptor().chartMarket)}
    />
  );
}

/** A real panel spec: no page-local signals, only the dock data accessor + own hook. */
export const SWING_SETUP_PANEL: DockPanelSpec = {
  id: "screener.setupboard",
  page: "screener",
  title: "SWING SETUP BOARD",
  size: 1.2,
  minWidth: 380,
  singleton: true,
  requires: [],
  data: (ctx) => {
    const descriptor = homeMarketDescriptor(normalizeHomeMarket(ctx().market));
    return { universe: descriptor.universe, currency: descriptor.currency };
  },
  mount: (ctx, api) => (
    <SwingSetupBoardPanel
      context={ctx}
      data={api.data}
      settings={api.settings}
      onSettingsChange={api.onSettingsChange}
    />
  ),
};
