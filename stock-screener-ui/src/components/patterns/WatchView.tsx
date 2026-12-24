import { For, createEffect, createMemo, createSignal, onCleanup, onMount, Show, untrack, type Accessor } from "solid-js";
import type { TableColumnDef } from "@/components/common/TanStackTable";
import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  CopyButton,
  NumberInput,
  Select,
  Skeleton,
  Switch,
  Text,
  TextInput,
  ToolbarRow,
  Tooltip,
  useDebouncedValue,
  useMediaQuery,
} from "@/ui";
import { TanStackTable } from "@/components/common/TanStackTable";
import { fetchMarketStatus, fetchWatch, fetchWatchSetups, streamWatch } from "@/api/chartPatterns";
import type { MarketStatus, TFSpec, Universe, WatchRow, WatchSetup } from "@/types/chartPatterns";
import type { WatchStreamMeta } from "@/api/chartPatterns";
import { formatNumberIN, formatPercentage, formatTimeOnlyIst } from "@/utils/ui-helpers";
import type { CsvColumn } from "@/utils/copyCsv";
import { isMarketOpenNow } from "@/state/holidays";
import { useCopyFeedback } from "@/hooks/useCopyFeedback";
import { IconTrash } from "@/ui/icons";
import { SymbolLink } from "@/components/common/SymbolLink";
import { IconCheck, IconCopy } from "@/components/common/Icons";
import { displaySymbol } from "@/config/tvSymbols";
import { PatternTags, fullDate, hasTag, rowTags, shortIstDate } from "./rowBadges";
import { StatusBadge } from "./StatusBadge";
import { formatFixed2, formatGroupedFixed2 } from "./patternFormat";
import { PatternScrollRegion } from "./PatternScrollRegion";
import { PATTERNS_NARROW_QUERY } from "./narrowLayout";
import { formatChartPrice } from "./chartFormat";
import { universeLabel } from "./universeLabels";
import type { LiveLoopStatus } from "@/state/chartPatterns";
import { liveLoopPhase, liveSeedReasonLabel } from "@/pages/patterns/page/livePlaceholder";

export { universeLabel };

export const WATCH_POLL_MS = 60000;
export const WATCH_AUTO_REFRESH = false;
export const MARKET_STATUS_POLL_MS = 180000;
/** Re-render cadence for the snapshot-age label. Ticks `Date.now()` only — never fetches. */
export const WATCH_SNAPSHOT_TICK_MS = 30000;
/** Default "Within % of trigger" filter: open focused on actionable rows. */
export const WATCH_DEFAULT_WITHIN_PCT = 5;
export const WATCH_DEFAULT_MIN_REL_VOLUME = 0.7;
/** Keystroke settle before the symbol search re-filters/rebuilds the table. */
export const WATCH_SEARCH_DEBOUNCE_MS = 200;
/** Keystroke settle before a vol-adj gate edit restarts the watch stream + REST fetch. */
export const WATCH_GATE_DEBOUNCE_MS = 300;
/**
 * Empty-stream hint delay: when the stream has delivered no `item` for this
 * long, the loading panel adds a "Computing …" hint. Informational only —
 * the stream is never aborted because of it.
 */
export const WATCH_SLOW_HINT_MS = 8000;
/** Skeleton row count while the first snapshot streams in. */
const WATCH_SKELETON_ROWS = 6;
/** Watch rows are derived from the scan, so removal is a persisted exclusion. */
export const WATCH_DISMISSED_STORAGE_KEY = "alphashri.patternWatchDismissed";

export function watchDismissKey(row: WatchRow, setup: string): string {
  return `${row.setup_id || setup}:${row.symbol}`;
}

function readDismissedWatch(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(WATCH_DISMISSED_STORAGE_KEY) ?? "[]",
    );
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}

function writeDismissedWatch(keys: string[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WATCH_DISMISSED_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // Keep the in-memory exclusion when storage is unavailable.
  }
}

type WatchStreamMetaWithTotal = WatchStreamMeta & { total?: number | null };

type WatchRowExt = WatchRow & {
  trigger_date?: string | null;
  last_touch_date?: string | null;
};

function triggerDateOf(row: WatchRow): string | null | undefined {
  return (row as WatchRowExt).trigger_date;
}

function lastTouchDateOf(row: WatchRow): string | null | undefined {
  return (row as WatchRowExt).last_touch_date;
}

/**
 * Holiday-aware 09:15–15:30 IST gate. Delegates to the single user-facing
 * market gate so the watch list agrees with every other screen on holidays.
 */
export function isWatchLiveNow(now: Date = new Date()): boolean {
  return isMarketOpenNow(now);
}

/**
 * Dimmed `snapshot HH:MM · Ns/m/h ago` label derived from the watch
 * `updated_at`. Returns null when `updated_at` is missing/invalid so the
 * caller omits the label. Pure + deterministic (`nowMs` injectable for tests).
 */
export function formatSnapshotAge(
  updatedAt: string | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (!updatedAt) return null;
  const ts = new Date(updatedAt).getTime();
  if (!Number.isFinite(ts)) return null;
  const hhmm = formatTimeOnlyIst(updatedAt);
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  const age =
    diffSec < 60
      ? `${diffSec}s ago`
      : diffSec < 3600
        ? `${Math.floor(diffSec / 60)}m ago`
        : `${Math.floor(diffSec / 3600)}h ago`;
  return `snapshot ${hhmm} · ${age}`;
}

/**
 * Compact IST `Updated hh:mm` label for the 390px toolbar. The full ISO value
 * stays in the element's `title`, so the short form never loses information.
 */
export function formatUpdatedShort(
  updatedAt: string | null | undefined,
): string | null {
  if (!updatedAt) return null;
  const ts = new Date(updatedAt).getTime();
  if (!Number.isFinite(ts)) return null;
  return `Updated ${formatTimeOnlyIst(updatedAt)}`;
}

export interface WatchViewProps {
  universe: string;
  timeframe: string;
  /** Registry scope options. The matching select renders only with its change handler. */
  universes?: Universe[];
  timeframes?: TFSpec[];
  onUniverseChange?: (value: string) => void;
  onTimeframeChange?: (value: string) => void;
  minBaseDays?: number | null;
  onOpenSymbol?: (symbol: string) => void;
  onChartPrefetch?: (symbol: string) => void;
  /**
   * Live-loop health (`/live/status`), polled by the page shell. When the seed
   * loop is paused the watch toolbar names the reason and its timestamp next
   * to the market pause instead of leaving "paused" unexplained.
   */
  liveStatus?: Accessor<LiveLoopStatus | null>;
}

function stateColor(state: WatchRow["state"]): "success" | "default" | "dimmed" {
  if (state === "triggered") return "success";
  if (state === "invalidated") return "dimmed";
  return "default";
}

function stateCell(ctx: { column?: { accessorKey?: unknown }; row: { original: WatchRow } }) {
  const state = ctxGet(ctx) as WatchRow["state"];
  const row = ctx.row.original as WatchRow;
  const lastTouch = lastTouchDateOf(row);
  // The two badges are different axes: watch state (armed/triggered/invalidated)
  // vs pattern status (forming/confirmed/failed). Say so when they diverge.
  const stateTitle =
    row.status === "failed" && state !== "invalidated"
      ? `Watch state: ${state} · pattern failed (see Pattern status)`
      : `Watch state: ${state}`;
  return (
    <Box className="inline-flex items-center gap-1">
      <Badge
        color={stateColor(state)}
        size="xs"
        data-testid={`watch-state-${state}`}
        title={stateTitle}
      >
        {state}
      </Badge>
      {row.fresh ? (
        <Badge color="success" size="xs" data-testid={`watch-fresh-${row.symbol}`}>
          fresh
        </Badge>
      ) : null}
      {row.touched ? (
        <Badge color="info" size="xs" data-testid={`watch-touched-${row.symbol}`}>
          touched
        </Badge>
      ) : lastTouch ? (
        <Badge
          color="info"
          size="xs"
          data-testid={`watch-last-touch-${row.symbol}`}
          title={`52W high touched ${fullDate(lastTouch) ?? lastTouch}`}
        >
          touched {shortIstDate(lastTouch)}
        </Badge>
      ) : null}
    </Box>
  );
}

type WatchCellContext = {
  column?: { accessorKey?: unknown };
  row: { original: WatchRow };
};

const ctxGet = (ctx: WatchCellContext): unknown => {
  const key = ctx.column?.accessorKey;
  return typeof key === "string"
    ? (ctx.row.original as unknown as Record<string, unknown>)[key]
    : undefined;
};

const ctxKey = (ctx: WatchCellContext): string => {
  const key = ctx.column?.accessorKey;
  return typeof key === "string" ? key : "cell";
};

/**
 * Missing and non-finite values are not zeroes. A NaN from an upstream feed
 * must read as "no reading", never as ₹0.00 or a green +0.00%.
 */
function finiteCellValue(raw: unknown): number | null {
  if (raw == null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function missingCell(testId: string) {
  return (
    <Text size="xs" c="dimmed">
      <span data-testid={testId}>—</span>
    </Text>
  );
}

/**
 * Parse a numeric gate edit. `""` clears the gate, a finite non-negative
 * number sets it, and anything else (e.g. a half-typed "1e-") is `null` —
 * callers ignore it so a malformed keystroke never fetches NaN.
 */
function parseGate(v: number | string): number | "" | null {
  if (v === "") return "";
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const symbolCell = (ctx: WatchCellContext) => {
  const row = ctx.row.original as WatchRow;
  const label = () => displaySymbol(String(ctxGet(ctx) ?? ""));
  return (
    <Box className="inline-flex min-w-0 items-center gap-1">
      <Text size="sm" fw={600}>
        {label()}
      </Text>
      <CopyButton value={label()}>
        {({ copied, copy }) => (
          <ActionIcon
            variant="subtle"
            color={copied ? "info" : "secondary"}
            size="xs"
            style={{ width: "16px", height: "16px", "min-height": "16px", padding: "0px" }}
            onClick={(event: MouseEvent) => {
              event.stopPropagation();
              copy();
            }}
            aria-label={`Copy ${label()}`}
            data-testid={`copy-symbol-${label()}`}
          >
            {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
          </ActionIcon>
        )}
      </CopyButton>
      <PatternTags tags={rowTags(row)} symbol={row.symbol} testIdPrefix="watch" compact />
    </Box>
  );
};

const priceCell = (ctx: WatchCellContext) => {
  const row = ctx.row.original as WatchRow;
  const value = finiteCellValue(ctxGet(ctx));
  return (
    <span data-testid={`watch-cell-${ctxKey(ctx)}-${row.symbol}`}>
      {value == null ? <Text size="xs" c="dimmed">—</Text> : formatChartPrice(value)}
    </span>
  );
};

const high52wCell = (ctx: WatchCellContext) => {
  const row = ctx.row.original as WatchRow;
  const value = finiteCellValue(ctxGet(ctx));
  const price = formatChartPrice(value);
  const triggerDate = triggerDateOf(row);
  const triggerDateLabel = triggerDate ? (fullDate(triggerDate) ?? triggerDate) : null;
  const priceNode = (
    <span
      data-testid={`watch-cell-high_52w-${row.symbol}`}
      title={triggerDateLabel ? `52W high ${price} · ${triggerDateLabel}` : undefined}
    >
      {value == null ? <Text size="xs" c="dimmed">—</Text> : price}
    </span>
  );
  if (!triggerDateLabel) return priceNode;
  return (
    <Box className="inline-flex items-baseline gap-1">
      {priceNode}
      <Text size="xs" c="dimmed" data-testid={`watch-trigger-date-${row.symbol}`}>
        {triggerDateLabel}
      </Text>
    </Box>
  );
};

const plainNumberCell = (ctx: WatchCellContext) => {
  const row = ctx.row.original as WatchRow;
  const value = finiteCellValue(ctxGet(ctx));
  const testId = `watch-cell-${ctxKey(ctx)}-${row.symbol}`;
  if (value == null) return missingCell(testId);
  return <span data-testid={testId}>{formatGroupedFixed2(value)}</span>;
};

const ratioCell = (ctx: WatchCellContext) => {
  const row = ctx.row.original as WatchRow;
  const value = finiteCellValue(ctxGet(ctx));
  const testId = `watch-cell-${ctxKey(ctx)}-${row.symbol}`;
  if (value == null) return missingCell(testId);
  return <span data-testid={testId}>{`${formatFixed2(value)}x`}</span>;
};

const volAdjCell = (ctx: WatchCellContext) => {
  const row = ctx.row.original as WatchRow;
  const value = finiteCellValue(ctxGet(ctx));
  if (value == null) return missingCell(`watch-vol-adj-${row.symbol}`);
  return (
    <Text size="xs" c={value >= 1 ? "success" : undefined}>
      <span data-testid={`watch-vol-adj-${row.symbol}`}>{`${formatFixed2(value)}x`}</span>
    </Text>
  );
};

const SYMBOL_COLUMN: TableColumnDef<WatchRow> = {
  id: "symbol",
  header: "Symbol",
  accessorKey: "symbol",
  meta: { align: "left" },
  cell: (ctx) => symbolCell(ctx),
};

const STATE_COLUMN: TableColumnDef<WatchRow> = {
  id: "state",
  header: "Watch state",
  accessorKey: "state",
  meta: { align: "center" },
  cell: (ctx) => stateCell({ column: ctx.column, row: { original: ctx.row.original as WatchRow } }),
};

const BREAKOUT_COLUMNS: TableColumnDef<WatchRow>[] = [
  SYMBOL_COLUMN,
  STATE_COLUMN,
  {
    id: "ltp",
    header: "LTP",
    accessorKey: "ltp",
    meta: { align: "right" },
    cell: (ctx) => priceCell(ctx),
  },
  {
    id: "trigger",
    header: "Trigger",
    accessorKey: "trigger_level",
    meta: { align: "right" },
    cell: (ctx) => priceCell(ctx),
  },
  {
    id: "pct_to_trigger",
    header: "% to trigger",
    accessorKey: "pct_to_trigger",
    meta: { align: "right" },
    cell: (ctx) => {
      const row = ctx.row.original as WatchRow;
      const value = finiteCellValue(ctxGet(ctx));
      const testId = `watch-cell-pct_to_trigger-${row.symbol}`;
      if (value == null) return missingCell(testId);
      return (
        <Text size="xs" c={value >= 0 ? "success" : "error"}>
          <span data-testid={testId}>{formatPercentage(value)}</span>
        </Text>
      );
    },
  },
  {
    id: "rel_volume",
    header: "Rel vol",
    accessorKey: "rel_volume",
    meta: { align: "right" },
    cell: (ctx) => ratioCell(ctx),
  },
  {
    id: "vol_adj",
    header: "Vol (adj)",
    accessorKey: "vol_adj",
    meta: { align: "right" },
    cell: (ctx) => volAdjCell(ctx),
  },
  {
    id: "base_days",
    header: "Base (d)",
    accessorKey: "base_days",
    meta: { align: "right" },
    cell: (ctx) => {
      const row = ctx.row.original as WatchRow;
      const value = finiteCellValue(ctxGet(ctx));
      const testId = `watch-cell-base_days-${row.symbol}`;
      if (value == null) return missingCell(testId);
      return <span data-testid={testId}>{formatNumberIN(value)}</span>;
    },
  },
  {
    id: "status",
    header: "Pattern status",
    accessorKey: "status",
    meta: { align: "center" },
    cell: (ctx) => {
      const status = String(ctxGet(ctx) ?? "");
      // A missing status stays an honest dash (missing-value contract); a
      // reported one renders through the canonical StatusBadge.
      if (!status) {
        return (
          <Badge color="default" size="xs" data-testid="watch-status-unknown">
            —
          </Badge>
        );
      }
      return (
        <StatusBadge
          status={status}
          size="xs"
          data-testid={`watch-status-${status}`}
          tooltip={`Pattern status: ${status} · independent of watch state`}
        />
      );
    },
  },
];

const NEAR_52W_COLUMNS: TableColumnDef<WatchRow>[] = [
  SYMBOL_COLUMN,
  STATE_COLUMN,
  {
    id: "ltp",
    header: "LTP",
    accessorKey: "ltp",
    meta: { align: "right" },
    cell: (ctx) => priceCell(ctx),
  },
  {
    id: "high_52w",
    header: "52W high",
    accessorKey: "trigger_level",
    meta: { align: "right" },
    cell: (ctx) => high52wCell(ctx),
  },
  {
    id: "high_gap",
    header: "Hi gap %",
    accessorKey: "high_gap",
    meta: { align: "right" },
    cell: (ctx) => {
      const row = ctx.row.original as WatchRow;
      const value = finiteCellValue(ctxGet(ctx));
      const testId = `watch-cell-high_gap-${row.symbol}`;
      if (value == null) return missingCell(testId);
      return (
        <Text size="xs" c={value <= 0 ? "success" : undefined}>
          <span data-testid={testId}>{formatPercentage(value)}</span>
        </Text>
      );
    },
  },
  {
    id: "close_gap",
    header: "Close gap %",
    accessorKey: "close_gap",
    meta: { align: "right" },
    cell: (ctx) => {
      const row = ctx.row.original as WatchRow;
      const value = finiteCellValue(ctxGet(ctx));
      const testId = `watch-cell-close_gap-${row.symbol}`;
      if (value == null) return missingCell(testId);
      return <span data-testid={testId}>{formatPercentage(value)}</span>;
    },
  },
  {
    id: "obv_slope",
    header: "OBV",
    accessorKey: "obv_slope",
    meta: { align: "right" },
    cell: (ctx) => plainNumberCell(ctx),
  },
  {
    id: "updown",
    header: "Up/Dn",
    accessorKey: "updown",
    meta: { align: "right" },
    cell: (ctx) => plainNumberCell(ctx),
  },
  {
    id: "vol_ratio",
    header: "VolR",
    accessorKey: "vol_ratio",
    meta: { align: "right" },
    cell: (ctx) => ratioCell(ctx),
  },
  {
    id: "rising_lows",
    header: "Lows",
    accessorKey: "rising_lows",
    meta: { align: "center" },
    cell: (ctx) => {
      const row = ctx.row.original as WatchRow;
      return row.rising_lows ? (
        <Badge color="success" size="xs" data-testid={`watch-lows-${row.symbol}`}>
          ↑↑
        </Badge>
      ) : (
        <span data-testid={`watch-lows-${row.symbol}`}>—</span>
      );
    },
  },
  {
    id: "rel_volume",
    header: "Rel vol",
    accessorKey: "rel_volume",
    meta: { align: "right" },
    cell: (ctx) => ratioCell(ctx),
  },
  {
    id: "vol_adj",
    header: "Vol (adj)",
    accessorKey: "vol_adj",
    meta: { align: "right" },
    cell: (ctx) => volAdjCell(ctx),
  },
];

export const COLUMNS_BY_SETUP: Record<string, TableColumnDef<WatchRow>[]> = {
  breakout: BREAKOUT_COLUMNS,
  near_52w: NEAR_52W_COLUMNS,
};

export const SORT_BY_SETUP: Record<string, Array<{ id: string; desc: boolean }>> = {
  breakout: [{ id: "pct_to_trigger", desc: true }],
  near_52w: [{ id: "close_gap", desc: false }],
};

export function columnsFor(setup: string): TableColumnDef<WatchRow>[] {
  return COLUMNS_BY_SETUP[setup] ?? BREAKOUT_COLUMNS;
}

export function watchCsvColumns(setup: string): CsvColumn[] {
  return columnsFor(setup).map((col) => {
    const accessorKey = (col as { accessorKey?: unknown }).accessorKey;
    const key = typeof accessorKey === "string" ? accessorKey : (col.id ?? "");
    const header = typeof col.header === "string" ? col.header : (col.id ?? key);
    return { key, header };
  });
}

export function sortFor(setup: string): Array<{ id: string; desc: boolean }> {
  return SORT_BY_SETUP[setup] ?? SORT_BY_SETUP.breakout;
}

/**
 * Breakout Watch tab body: setup picker + rel-vol filter + live watch table.
 * Polls `/watch` every 20s while the market is open. Liveness is gated on the
 * holiday-aware `/market-status` probe (`open === true`); the holiday-aware
 * `isMarketOpenNow()` gate is only a fallback when that probe fails.
 */
export function WatchView(props: WatchViewProps) {
  const universe = () => props.universe;
  const timeframe = () => props.timeframe;
  const universes = () => props.universes ?? [];
  const timeframes = () => props.timeframes ?? [];
  const minBaseDays = () => props.minBaseDays ?? null;
  // The 390px toolbar stacks controls instead of shrinking them below a usable
  // width. Cue suppression follows the wider patterns cutoff: the table owns
  // the single horizontal-scroll affordance on every narrow pattern layout.
  const compactToolbar = useMediaQuery("(max-width: 639px)");
  const narrowPatterns = useMediaQuery(PATTERNS_NARROW_QUERY);

  const [setups, setSetups] = createSignal<WatchSetup[]>([]);
  const [setupsError, setSetupsError] = createSignal<string | null>(null);
  const [setupsResolved, setSetupsResolved] = createSignal(false);
  const [setupsLoading, setSetupsLoading] = createSignal(false);
  const [setup, setSetup] = createSignal("breakout");
  const [relVol, setRelVol] = createSignal<number | string>(WATCH_DEFAULT_MIN_REL_VOLUME);
  const [relVolDefaulted, setRelVolDefaulted] = createSignal(false);
  const [items, setItems] = createSignal<WatchRow[]>([]);
  const [updatedAt, setUpdatedAt] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [refreshing, setRefreshing] = createSignal(false);
  const [streaming, setStreaming] = createSignal(false);
  const [streamMeta, setStreamMeta] = createSignal<WatchStreamMetaWithTotal | null>(null);
  const [showSlowHint, setShowSlowHint] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [live, setLive] = createSignal(isWatchLiveNow());
  const [marketStatus, setMarketStatus] = createSignal<MarketStatus | null>(null);
  let marketStatusRef: MarketStatus | null = null;
  const [search, setSearch] = createSignal("");
  // The input stays immediate; only the table rebuild waits for the typing to
  // settle. Enter commits the exact current text at once.
  const [debouncedSearch] = useDebouncedValue(search, WATCH_SEARCH_DEBOUNCE_MS);
  const [committedSearch, setCommittedSearch] = createSignal<string | null>(null);
  // Keep the committed text applied while the user keeps extending it, until
  // the settle catches up. Falling back to `debouncedSearch()` on the next
  // keystroke would regress the filter to an older settled value ("abc" →
  // "ab") for a debounce window.
  const appliedSearch = () => {
    const current = search();
    const settled = debouncedSearch();
    const committed = committedSearch();
    if (committed === null || !current.startsWith(committed)) return settled;
    return committed.length > settled.length ? committed : settled;
  };
  const [stateFilter, setStateFilter] = createSignal<WatchRow["state"] | "all">("all");
  const [withinPct, setWithinPct] = createSignal<number | string>(WATCH_DEFAULT_WITHIN_PCT);
  const [hideInvalidated, setHideInvalidated] = createSignal(true);
  const [hideEtfs, setHideEtfs] = createSignal(true);
  const [dismissed, setDismissed] = createSignal<string[]>(readDismissedWatch());
  const removeFromWatch = (row: WatchRow) => {
    const key = watchDismissKey(row, setup());
    const next = untrack(dismissed);
    if (next.includes(key)) return;
    const updated = [...next, key];
    setDismissed(updated);
    writeDismissedWatch(updated);
  };
  const renderRemoveButton = (row: WatchRow) => (
    <ActionIcon
      variant="subtle"
      size="xs"
      aria-label={`Remove ${row.symbol} from watch`}
      data-testid={`watch-remove-${row.symbol}`}
      className="shrink-0 text-fin-text-muted hover:text-fin-negative"
      onClick={(event: MouseEvent) => {
        event.stopPropagation();
        removeFromWatch(row);
      }}
    >
      <IconTrash size={12} />
    </ActionIcon>
  );
  let requestRef = 0;
  let streamControllerRef: AbortController | null = null;
  let setupSelectWrap: HTMLDivElement | undefined;

  const focusSetupSelect = () => {
    setupSelectWrap?.querySelector<HTMLSelectElement>("select")?.focus();
  };

  // Abort any in-flight stream when the view unmounts.
  onCleanup(() => {
    streamControllerRef?.abort();
  });

  const [nowMs, setNowMs] = createSignal(Date.now());
  onMount(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), WATCH_SNAPSHOT_TICK_MS);
    onCleanup(() => window.clearInterval(timer));
  });
  // Empty-stream hint: while `streaming` with no `item` yet, surface the
  // "Computing …" hint after WATCH_SLOW_HINT_MS. Informational only — the
  // stream keeps running and is never aborted because of the timer.
  createEffect(() => {
    if (!streaming() || items().length !== 0) {
      setShowSlowHint(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSlowHint(true), WATCH_SLOW_HINT_MS);
    onCleanup(() => window.clearTimeout(timer));
  });
  let setupsRequestRef = 0;
  const loadSetups = (force = false) => {
    const token = ++setupsRequestRef;
    setSetupsLoading(true);
    setSetupsError(null);
    fetchWatchSetups(force)
      .then((list) => {
        if (token !== setupsRequestRef) return;
        setSetupsError(null);
        setSetupsResolved(true);
        setSetups(list);
        const current = list.find((s) => s.id === "breakout") ?? list[0] ?? null;
        if (current) {
          setSetup((prev) => (list.some((s) => s.id === prev) ? prev : current.id));
          if (!relVolDefaulted()) {
            setRelVol(current.default_min_rel_volume ?? WATCH_DEFAULT_MIN_REL_VOLUME);
            setRelVolDefaulted(true);
          }
        }
      })
      .catch((err) => {
        if (token !== setupsRequestRef) return;
        setSetups([]);
        setSetupsResolved(true);
        setSetupsError(
          err instanceof Error && err.message
            ? err.message
            : "Failed to load watch setups",
        );
      })
      .finally(() => {
        if (token === setupsRequestRef) setSetupsLoading(false);
      });
  };
  onMount(() => {
    loadSetups();
    onCleanup(() => {
      setupsRequestRef += 1;
    });
  });

  const minRelVolume = () => {
    const v = relVol();
    if (v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  // Every keystroke in the gate would otherwise abort the running stream and
  // start a fresh stream + REST fetch. Settle first; discrete scope changes
  // (setup/universe/timeframe) are not debounced.
  const [debouncedMinRelVolume] = useDebouncedValue(minRelVolume, WATCH_GATE_DEBOUNCE_MS);

  const load = async (background: boolean) => {
    const token = requestRef + 1;
    requestRef = token;
    streamControllerRef?.abort();
    const controller = new AbortController();
    streamControllerRef = controller;
    // A background refresh must keep painting the previous snapshot until the
    // new stream completes; a failure restores exactly that snapshot.
    const previousItems = untrack(items);
    if (background) setRefreshing(true);
    else {
      setLoading(true);
      setItems([]);
      // A background refresh keeps painting the previous snapshot, so its
      // timestamp must stay too: clearing it here lost the label even when the
      // refresh failed and the snapshot was restored.
      setUpdatedAt(null);
    }
    setError(null);
    setStreaming(false);
    setStreamMeta(null);
    const query = {
      setup: setup(),
      universe: universe(),
      timeframe: timeframe(),
      minBaseDays: minBaseDays(),
      minRelVolume: debouncedMinRelVolume(),
    };

    {
      const streamed: WatchRow[] = [];
      let streamOk = false;
      let streamFailed = false;
      let streamUpdatedAt: string | null = null;
      setStreaming(true);
      try {
        await streamWatch(query, {
          signal: controller.signal,
          onMeta: (meta) => {
            if (requestRef !== token) return;
            setStreamMeta(meta);
            streamUpdatedAt = meta.updated_at ?? null;
          },
          onItem: (row) => {
            if (requestRef !== token) return;
            streamed.push(row);
            // The initial foreground load may fill in progressively; a
            // background refresh commits its buffer atomically on `done`.
            if (!background) {
              setItems([...streamed]);
              setLoading(false);
            }
          },
          onDone: () => {
            if (requestRef !== token) return;
            streamOk = true;
            // Commit the whole buffer at once. A background refresh swaps its
            // snapshot here; the foreground load already painted these rows.
            setItems([...streamed]);
            setUpdatedAt(streamUpdatedAt);
          },
          onError: () => {
            streamFailed = true;
          },
        });
      } catch {
        streamFailed = true;
      }
      if (requestRef !== token) return;
      if (controller.signal.aborted) {
        if (background) {
          setRefreshing(false);
          setItems(previousItems);
        } else setLoading(false);
        setStreaming(false);
        return;
      }
      if (streamOk && !streamFailed) {
        setStreaming(false);
        setRefreshing(false);
        setLoading(false);
        setError(null);
        return;
      }
    }

    // The stream did not complete, so its `total` no longer describes what
    // will be painted: the REST snapshot below is authoritative and carries
    // no total. Without this the count kept reading "N / old-stream-total".
    setStreamMeta(null);
    try {
      const payload = await fetchWatch(query, controller.signal);
      if (requestRef !== token) return;
      setItems(payload.items ?? []);
      setUpdatedAt(payload.updated_at ?? null);
      setError(null);
    } catch (err) {
      if (requestRef !== token) return;
      if (controller.signal.aborted) return;
      // A foreground load that never produced a readable snapshot must not
      // leave a half-streamed prefix on screen; a background load keeps the
      // last good snapshot it was refreshing.
      if (!background) setItems([]);
      else setItems(previousItems);
      setError(err instanceof Error && err.message ? err.message : "Failed to load watch list");
    } finally {
      if (requestRef === token) {
        setStreaming(false);
        if (background) setRefreshing(false);
        else setLoading(false);
      }
    }
  };

  createEffect(() => {
    void load(false);
  });

  // Holiday-aware market status: fetched once on mount, refreshed every
  // MARKET_STATUS_POLL_MS (3 min). While available it gates the live badge + the
  // live poll; when the probe fails we fall back to the client-side IST clock.
  onMount(() => {
    let active = true;
    const refreshStatus = (): Promise<void> =>
      fetchMarketStatus()
        .then((status) => {
          if (!active) return;
          marketStatusRef = status;
          setMarketStatus(status);
          setLive(status.open);
        })
        .catch(() => {
          if (!active) return;
          marketStatusRef = null;
          setMarketStatus(null);
          setLive(isWatchLiveNow());
        });
    void refreshStatus();
    const timer = window.setInterval(() => void refreshStatus(), MARKET_STATUS_POLL_MS);
    onCleanup(() => {
      active = false;
      window.clearInterval(timer);
    });
  });

  onMount(() => {
    const tickLive = (): boolean => {
      const server = marketStatusRef;
      const open = server ? server.open : isWatchLiveNow();
      setLive(open);
      return open;
    };
    setLive(tickLive());
    if (!WATCH_AUTO_REFRESH) return;
    const timer = window.setInterval(() => {
      if (tickLive()) void load(true);
    }, WATCH_POLL_MS);
    onCleanup(() => window.clearInterval(timer));
  });

  const setupOptions = createMemo(() => {
    // Preserve the default breakout entry first, then sort the rest so a
    // shuffled registry never reorders the picker between polls.
    const sorted = [...setups()].sort((a, b) => {
      const rank = (id: string) => (id === "breakout" ? 0 : 1);
      return rank(a.id) - rank(b.id) || a.label.localeCompare(b.label);
    });
    return sorted.map((s) => {
      const kind = (s as WatchSetup & { kind?: string | null }).kind;
      const group =
        kind === "pattern"
          ? "Pattern setups"
          : kind === "computed"
            ? "Computed screens"
            : kind ?? undefined;
      return { value: s.id, label: s.label, group };
    });
  });
  const timeframeLabel = createMemo(() => {
    const match = timeframes().find((tf) => tf.id === timeframe());
    return match?.label || timeframe();
  });
  const noSetups = () => setupsResolved() && !setupsError() && setups().length === 0;
  const universeOptions = createMemo(() => {
    const list = universes();
    const options =
      list.length > 0
        ? list.map((u) => ({ value: u.id, label: u.label }))
        : [{ value: universe(), label: universeLabel(universe()) }];
    // A stale URL scope missing from the registry must still render as itself,
    // never as the first unrelated option.
    return options.some((o) => o.value === universe())
      ? options
      : [{ value: universe(), label: universeLabel(universe()) }, ...options];
  });
  const timeframeOptions = createMemo(() => {
    const list = timeframes();
    const options =
      list.length > 0
        ? list.map((tf) => ({ value: tf.id, label: tf.label || tf.id }))
        : [{ value: timeframe(), label: timeframe() }];
    return options.some((o) => o.value === timeframe())
      ? options
      : [{ value: timeframe(), label: timeframe() }, ...options];
  });
  const activeSetup = () => setups().find((s) => s.id === setup()) ?? null;

  const filtered = createMemo(() => {
    const q = appliedSearch().trim().toUpperCase();
    const maxAbs = typeof withinPct() === "number" ? (withinPct() as number) : null;
    const distanceOf = (row: WatchRow): number | null | undefined =>
      setup() === "near_52w" ? row.close_gap : row.pct_to_trigger;
    const dismissedKeys = dismissed();
    return items().filter((row) => {
      if (dismissedKeys.includes(watchDismissKey(row, setup()))) return false;
      if (hideEtfs() && hasTag(row, "ETF")) return false;
      if (
        q &&
        !String(row.symbol || "")
          .toUpperCase()
          .includes(q)
      )
        return false;
      if (hideInvalidated() && (row.state === "invalidated" || row.status === "failed"))
        return false;
      if (stateFilter() !== "all" && row.state !== stateFilter()) return false;
      if (maxAbs != null) {
        const pct = distanceOf(row);
        if (pct == null || Math.abs(pct) > maxAbs) return false;
      }
      return true;
    });
  });

  const columns = createMemo(() => {
    const base = columnsFor(setup());
    return base.map((col) =>
      col.id === "symbol"
        ? {
            ...col,
            cell: (ctx: { column?: { accessorKey?: unknown }; row: { original: WatchRow } }) => {
              const symbol = String(ctxGet(ctx) ?? "");
              const row = ctx.row.original;
              if (!props.onOpenSymbol) {
                return (
                  <Box className="inline-flex min-w-0 items-center gap-1">
                    {symbolCell(ctx)}
                    {renderRemoveButton(row)}
                  </Box>
                );
              }
              return (
                <Box className="inline-flex min-w-0 items-center gap-1">
                  <SymbolLink
                    symbol={symbol}
                    testId={`watch-tv-${symbol}`}
                    chartTestId={`watch-chart-${symbol}`}
                    showOptions={hasTag(row, "F&O")}
                    onOpen={props.onOpenSymbol}
                    onChartPrefetch={props.onChartPrefetch}
                    showCopy
                  />
                  <PatternTags tags={rowTags(row)} symbol={row.symbol} testIdPrefix="watch" compact />
                  {renderRemoveButton(row)}
                </Box>
              );
            },
          }
        : col,
    );
  });
  const initialSorting = createMemo(() => sortFor(setup()));
  const csvColumns = createMemo(() => watchCsvColumns(setup()));
  const snapshotAge = createMemo(() => formatSnapshotAge(updatedAt(), nowMs()));
  const updatedShort = createMemo(() => formatUpdatedShort(updatedAt()));
  const ageShort = createMemo(() => {
    const age = snapshotAge();
    return age ? (age.split(" · ").pop() ?? age) : null;
  });
  const streamTotal = () => {
    const meta = streamMeta();
    return typeof meta?.total === "number" && Number.isFinite(meta.total) ? meta.total : null;
  };
  const countLabel = () =>
    streamTotal() != null
      ? `${formatNumberIN(filtered().length)} / ${formatNumberIN(streamTotal()!)}`
      : `${formatNumberIN(filtered().length)} / ${formatNumberIN(items().length)}`;
  // Seed-loop pause comes from the live-loop snapshot, not the market clock:
  // the market can be open while seeding is throttled by the API budget. Both
  // the reason and the snapshot time ride the badge so "paused" is never bare.
  const seedPause = createMemo(() => {
    const status = props.liveStatus?.() ?? null;
    if (!status || liveLoopPhase(status) !== "paused") return null;
    const reason = liveSeedReasonLabel(status.seed_pause_reason) ?? "seeding paused";
    const at = status.updated_at ?? status.seed_last_pass_at ?? null;
    const time = at ? formatTimeOnlyIst(at) : null;
    return { reason, time, title: `${reason}${time ? ` · status ${time} IST` : ""}` };
  });

  const emptyReason = createMemo(() => {
    const pause = seedPause();
    if (pause) return `Live seeding paused: ${pause.title}.`;
    const status = props.liveStatus?.() ?? null;
    if (status && liveLoopPhase(status) === "disabled") {
      return "Live seeding is off on this server — watch rows still refresh on demand.";
    }
    return null;
  });
  const emptyTitle = () =>
    noSetups()
      ? "No watch setups are configured on this server."
      : `No ${activeSetup()?.label ?? setup()} candidates right now.`;
  const scopeLabel = () =>
    noSetups()
      ? `${universeLabel(universe())} · ${timeframeLabel()}`
      : `${universeLabel(universe())} · ${timeframeLabel()} · ${activeSetup()?.label ?? setup()}`;
  const setupCountLabel = () =>
    `${formatNumberIN(setups().length)} ${setups().length === 1 ? "setup" : "setups"}`;

  const { copyMsg, copyFailed, copyRows, copySymbols } = useCopyFeedback();
  const handleCopyCsv = () => {
    void copyRows(filtered(), csvColumns());
  };
  const handleCopySymbols = () => {
    void copySymbols(filtered());
  };

  return (
    <Box
      data-testid="watch-view"
      className="flex h-full min-h-0 min-w-0 flex-col gap-1 overflow-hidden"
    >
      <ToolbarRow
        justify="space-between"
        data-testid="watch-toolbar"
        gap={8}
        wrap
        className={compactToolbar() ? "gap-2 py-1" : "h-9"}
      >
        <ToolbarRow
          gap={8}
          wrap={compactToolbar()}
          className={compactToolbar() ? "w-full shrink-0" : undefined}
        >
          <Show when={props.onUniverseChange}>
            <Select
              value={universe()}
              onChange={(v) => {
                if (v != null) props.onUniverseChange?.(String(v));
              }}
              data={universeOptions()}
              placeholder="Universe"
              aria-label="Watch universe"
              w={compactToolbar() ? 130 : 160}
              size="sm"
              className="shrink-0"
              data-testid="watch-universe-select"
            />
          </Show>
          <Show when={props.onTimeframeChange}>
            <Select
              value={timeframe()}
              onChange={(v) => {
                if (v != null) props.onTimeframeChange?.(String(v));
              }}
              data={timeframeOptions()}
              placeholder="Timeframe"
              aria-label="Watch timeframe"
              w={compactToolbar() ? 90 : 100}
              size="sm"
              className="shrink-0"
              data-testid="watch-timeframe-select"
            />
          </Show>
          <div ref={(el) => (setupSelectWrap = el)} className="shrink-0">
            <Select
              value={setup()}
              onChange={(v) => setSetup(String(v ?? "breakout"))}
              data={
                setupOptions().length > 0
                  ? setupOptions()
                  : [{ value: "breakout", label: "Breakout" }]
              }
              placeholder="Setup"
              aria-label="Watch setup"
              w={compactToolbar() ? 150 : 200}
              size="sm"
              className="shrink-0"
              data-testid="watch-setup-select"
            />
          </div>
          <Tooltip
            label="Gate on time-adjusted intraday volume (vol_adj). Triggered = price + vol_adj ≥ gate."
            className="shrink-0"
          >
            <Box data-testid="watch-vol-adj-input" className="inline-flex shrink-0">
              <NumberInput
                placeholder="Vol (adj) ≥"
                aria-label="Vol (adj) gate"
                value={relVol()}
                onChange={(v: number | string) => {
                  const parsed = parseGate(v);
                  if (parsed === null) return;
                  setRelVol(parsed);
                  // A manual edit owns the gate: a late setups response must
                  // not overwrite what the user typed.
                  setRelVolDefaulted(true);
                }}
                min={0}
                step={0.1}
                w={compactToolbar() ? 130 : 120}
                size="sm"
                data-testid="watch-relvol-input"
              />
            </Box>
          </Tooltip>
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading() || refreshing() || streaming()}
            data-testid="watch-refresh"
            className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-fin border border-fin-border px-2 text-xs text-fin-text transition-colors hover:bg-fin-surface-alt disabled:cursor-not-allowed disabled:opacity-50"
          >
            Refresh
          </button>
        </ToolbarRow>
        <ToolbarRow
          gap={8}
          wrap={compactToolbar()}
          className={compactToolbar() ? "w-full shrink-0" : undefined}
        >
          <Show when={updatedAt()}>
            <Text
              size="xs"
              c="dimmed"
              className="shrink-0 whitespace-nowrap"
              title={updatedAt() ?? undefined}
              data-testid="watch-updated-at"
            >
              {compactToolbar()
                ? (updatedShort() ?? `Updated ${updatedAt()}`)
                : `Updated ${updatedAt()}`}
            </Text>
          </Show>
          <Show
            when={live()}
            fallback={
              <Tooltip
                label={
                  marketStatus()?.holiday
                    ? "NSE holiday — polling paused"
                    : "Market closed — polling paused"
                }
              >
                <Badge
                  color="default"
                  size="xs"
                  className="shrink-0 whitespace-nowrap"
                  data-testid="watch-live-indicator"
                >
                  paused
                </Badge>
              </Tooltip>
            }
          >
            <Tooltip
              label={
                WATCH_AUTO_REFRESH
                  ? "Market open"
                  : "Market open · rows update on Refresh"
              }
            >
              <Badge
                color="success"
                size="xs"
                className="shrink-0 whitespace-nowrap"
                data-testid="watch-live-indicator"
              >
                {WATCH_AUTO_REFRESH ? "live" : "market open"}
              </Badge>
            </Tooltip>
          </Show>
          <Show when={seedPause()}>
            {(pause) => (
              <Tooltip label={pause().title}>
                <Badge
                  color="warning"
                  size="xs"
                  className="shrink-0 whitespace-nowrap"
                  data-testid="watch-seed-paused"
                >
                  {`seeding paused${pause().time ? ` · ${pause().time}` : ""}`}
                </Badge>
              </Tooltip>
            )}
          </Show>
        </ToolbarRow>
      </ToolbarRow>

      <ToolbarRow gap={2} wrap={false} clip className="h-6" data-testid="watch-summary">
        <Show when={activeSetup()?.description}>
          <Text
            size="xs"
            c="dimmed"
            truncate
            className="min-w-0"
            data-testid="watch-setup-description"
          >
            {activeSetup()!.description}
          </Text>
        </Show>
        <Show when={activeSetup()?.description}>
          <Text size="xs" c="dimmed" className="shrink-0 px-1" aria-hidden="true">
            ·
          </Text>
        </Show>
        <Text
          size="xs"
          c="dimmed"
          className="shrink-0 whitespace-nowrap"
          data-testid="watch-timeframe-label"
        >
          {`TF ${timeframeLabel()}`}
        </Text>
        <Show when={setups().length > 0}>
          <Text
            size="xs"
            c="dimmed"
            className="shrink-0 whitespace-nowrap"
            data-testid="watch-setup-count"
          >
            {setupCountLabel()}
          </Text>
        </Show>
        <Text
          size="xs"
          c="dimmed"
          className="shrink-0 whitespace-nowrap"
          title={`${formatNumberIN(filtered().length)} of ${formatNumberIN(items().length)} rows visible`}
          data-testid="watch-count"
        >
          {countLabel()}
        </Text>
        <Show when={snapshotAge()}>
          <Text
            size="xs"
            c="dimmed"
            truncate
            className="min-w-0"
            title={updatedAt() ?? undefined}
            data-testid="watch-snapshot-age"
          >
            {compactToolbar() ? (ageShort() ?? snapshotAge()) : snapshotAge()}
          </Text>
        </Show>
      </ToolbarRow>

      <ToolbarRow
        gap={8}
        data-testid="watch-filters"
        wrap={compactToolbar()}
        className={compactToolbar() ? "gap-2 py-1" : "h-8"}
      >
        <TextInput
          placeholder="Search symbol…"
          aria-label="Search watch symbols"
          value={search()}
          onChange={(v) => setSearch(v ? String(v) : "")}
          onKeyDown={(event: KeyboardEvent) => {
            // Enter = apply now. Blur deliberately does not flush: it fires
            // before a click on a row/action, and re-filtering there could
            // remove the very row the user is clicking.
            if (event.key === "Enter") setCommittedSearch(search());
          }}
          size="sm"
          w={200}
          className="shrink-0"
          data-testid="watch-search"
        />
        <Select
          value={stateFilter()}
          onChange={(v) => setStateFilter((v ?? "all") as WatchRow["state"] | "all")}
          data={[
            { value: "all", label: "All states" },
            { value: "triggered", label: "Triggered" },
            { value: "armed", label: "Armed" },
            { value: "invalidated", label: "Invalidated" },
          ]}
          size="sm"
          w={160}
          className="shrink-0"
          aria-label="Watch state filter"
          data-testid="watch-state-filter"
        />
        <NumberInput
          placeholder="≤ % of trigger"
          aria-label="Within % of trigger"
          value={withinPct()}
          onChange={(v: number | string) => {
            const parsed = parseGate(v);
            if (parsed !== null) setWithinPct(parsed);
          }}
          min={0}
          step={1}
          size="sm"
          w={compactToolbar() ? 140 : 110}
          className="shrink-0"
          data-testid="watch-within-pct"
        />
        <Switch
          label="Hide inval."
          size="sm"
          checked={hideInvalidated()}
          onChange={(checked) => setHideInvalidated(checked)}
          className="shrink-0 whitespace-nowrap"
          data-testid="watch-hide-invalidated"
        />
        <Switch
          label="Hide ETFs"
          size="sm"
          checked={hideEtfs()}
          onChange={(checked) => setHideEtfs(checked)}
          className="shrink-0 whitespace-nowrap"
          data-testid="watch-hide-etfs"
        />
        {/* One loader at a time: a background refresh already says
            "Refreshing…" and buffers its rows, so "loading more…" (which
            implies appends) must not also paint. */}
        <Show when={streaming() && !refreshing() && items().length > 0}>
          <Text size="xs" c="dimmed" className="shrink-0" data-testid="watch-streaming">
            {`loading more… ${formatNumberIN(items().length)} ${items().length === 1 ? "row" : "rows"}`}
          </Text>
        </Show>
        <button
          type="button"
          onClick={() => void handleCopyCsv()}
          disabled={filtered().length === 0}
          data-testid="watch-copy-csv"
          className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-fin border border-fin-border px-2 text-xs text-fin-text transition-colors hover:bg-fin-surface-alt disabled:cursor-not-allowed disabled:opacity-50"
        >
          CSV
        </button>
        <button
          type="button"
          onClick={() => void handleCopySymbols()}
          disabled={filtered().length === 0}
          data-testid="watch-copy-symbols"
          className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-fin border border-fin-border px-2 text-xs text-fin-text transition-colors hover:bg-fin-surface-alt disabled:cursor-not-allowed disabled:opacity-50"
        >
          Symbols
        </button>
        <Show when={copyMsg()}>
          <Text
            size="xs"
            c={copyFailed() ? "error" : "success"}
            className="shrink-0 whitespace-nowrap"
            data-testid="watch-copy-toast"
          >
            {copyMsg()}
          </Text>
        </Show>
      </ToolbarRow>

      <Show when={refreshing()}>
        <Text size="xs" c="dimmed" data-testid="watch-refreshing">
          Refreshing…
        </Text>
      </Show>

      <Show when={setupsError() || error()}>
        {/* One alert: two Alerts (setups + watch load) both carry role=alert
            and interrupt each other when they fail together. The inner spans
            keep the historical test ids. A failed load is retryable in place:
            without this the alert was a dead end and Refresh (far in the
            toolbar) was the only recovery. */}
        <Alert
          color="error"
          data-testid="watch-error"
          action={
            error() || setupsError() ? (
              <ToolbarRow gap={4} wrap={false}>
                <Show when={error()}>
                  <button
                    type="button"
                    onClick={() => void load(items().length > 0)}
                    disabled={loading() || refreshing() || streaming()}
                    data-testid="watch-error-retry"
                    className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-fin border border-fin-border px-2 text-xs text-fin-text transition-colors hover:bg-fin-surface-alt disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Retry
                  </button>
                </Show>
                <Show when={setupsError()}>
                  <button
                    type="button"
                    onClick={() => loadSetups(true)}
                    disabled={setupsLoading()}
                    data-testid="watch-setups-retry"
                    className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-fin border border-fin-border px-2 text-xs text-fin-text transition-colors hover:bg-fin-surface-alt disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Retry setups
                  </button>
                </Show>
              </ToolbarRow>
            ) : undefined
          }
        >
          <Show when={setupsError()}>
            <span data-testid="watch-setups-error">{setupsError()}</span>
          </Show>
          <Show when={error()}>
            <span data-testid="watch-error-message">{error()}</span>
          </Show>
        </Alert>
      </Show>

      <Show
        when={loading() && items().length === 0}
        fallback={
          // A load failure with no rows owns the panel: never pair it with the
          // "No breakout candidates" copy, which claims an empty result.
          <Show when={items().length > 0 || !error()}>
            <Show
              when={items().length === 0}
              fallback={
                // Keyed on the setup so switching setups remounts the table: the
                // header sort and scroll position belong to the previous setup.
                <Show when={setup()} keyed>
                  {(_setup) => (
                    <PatternScrollRegion
                      testId="watch-table-scroll-region"
                      cueTestId="watch-table-scroll-cue"
                      ariaLabel="Watch list, scroll sideways for more columns"
                      stickyFirstColumn
                      showCue={!narrowPatterns()}
                    >
                      <TanStackTable<WatchRow>
                        data={filtered()}
                        columns={columns()}
                        dataTestId="watch-table"
                        dense
                        loading={loading()}
                        emptyMessage={
                          items().length > 0
                            ? "No rows match the filters."
                            : "No breakout candidates right now."
                        }
                        initialState={{ sorting: initialSorting() }}
                        fillContainer
                        stickyHeader
                        onRowClick={
                          props.onOpenSymbol
                            ? (row) => props.onOpenSymbol?.(row.symbol)
                            : undefined
                        }
                        getRowTestId={(row) => `watch-row-${row.symbol}`}
                      />
                    </PatternScrollRegion>
                  )}
                </Show>
              }
            >
              <Box
                data-testid="watch-empty"
                className="flex flex-col items-center gap-2 rounded-fin border border-dashed border-fin-border bg-fin-surface px-4 py-12 text-center"
              >
                <Text size="sm" c="dimmed" data-testid="watch-empty-title">
                  {emptyTitle()}
                </Text>
                <Text size="xs" c="dimmed" data-testid="watch-empty-what">
                  Watch screens the selected universe for pattern setups and lists stocks
                  approaching their trigger level.
                </Text>
                <Show when={emptyReason()}>
                  {(reason) => (
                    <Text size="xs" c="warning" data-testid="watch-empty-reason">
                      {reason()}
                    </Text>
                  )}
                </Show>
                <Text size="xs" c="dimmed">
                  {scopeLabel()}
                </Text>
                <ToolbarRow gap={8} justify="center" wrap={false}>
                  <button
                    type="button"
                    onClick={() => void load(true)}
                    disabled={loading() || refreshing() || streaming()}
                    data-testid="watch-empty-refresh"
                    className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-fin border border-fin-border px-2 text-xs text-fin-text transition-colors hover:bg-fin-surface-alt disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Refresh
                  </button>
                  <Show
                    when={!noSetups()}
                    fallback={
                      <button
                        type="button"
                        onClick={() => loadSetups(true)}
                        disabled={setupsLoading()}
                        data-testid="watch-empty-reload-setups"
                        className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-fin border border-fin-border px-2 text-xs text-fin-text transition-colors hover:bg-fin-surface-alt disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Reload setups
                      </button>
                    }
                  >
                    <button
                      type="button"
                      onClick={focusSetupSelect}
                      data-testid="watch-empty-change-setup"
                      className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-fin border border-fin-border px-2 text-xs text-fin-text transition-colors hover:bg-fin-surface-alt"
                    >
                      Change setup
                    </button>
                  </Show>
                </ToolbarRow>
              </Box>
            </Show>
          </Show>
        }
      >
        <Box
          data-testid="watch-loading"
          role="status"
          aria-live="polite"
          aria-busy="true"
          className="flex min-h-0 flex-1 flex-col gap-2 py-2"
        >
          <Text size="sm" c="dimmed">
            Loading watch list…
          </Text>
          <div
            data-testid="watch-loading-skeleton"
            aria-hidden="true"
            className="flex min-h-0 flex-1 flex-col gap-1.5"
          >
            <div className="flex items-center gap-2">
              <Skeleton h={20} w="18%" />
              <Skeleton h={20} w="14%" />
              <Skeleton h={20} w="14%" />
              <Skeleton h={20} w="16%" />
              <Skeleton h={20} w="12%" />
            </div>
            <For each={Array.from({ length: WATCH_SKELETON_ROWS }, (_, i) => i)}>
              {(index) => (
                <div
                  data-testid={`watch-skeleton-row-${index}`}
                  className="flex items-center gap-2"
                >
                  <Skeleton h={14} w="20%" />
                  <Skeleton h={14} w="12%" />
                  <Skeleton h={14} w="12%" />
                  <Skeleton h={14} w="14%" />
                  <Skeleton h={14} w="10%" />
                  <Skeleton h={14} w="16%" />
                </div>
              )}
            </For>
          </div>
          <Show when={showSlowHint() && streaming()}>
            <Text size="xs" c="dimmed" data-testid="watch-loading-hint">
              {`Computing the ${universeLabel(universe())} screen — this can take a few seconds.`}
            </Text>
          </Show>
        </Box>
      </Show>
    </Box>
  );
}
