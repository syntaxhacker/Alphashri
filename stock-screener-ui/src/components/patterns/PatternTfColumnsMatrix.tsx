import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { createStore } from "solid-js/store";
import { badgeTone, componentTokenVar } from "@/ui/componentTokens";
import { Box, Button, Text } from "@/ui";
import { tokenVar } from "@/ui/tokens";
import type {
  PatternDirection,
  PatternMatrixCell,
  PatternMatrixHitDTO,
  PatternMatrixRow,
  PatternStatus,
} from "@/types/chartPatterns";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import { formatTfLabel } from "./symbolMatrix";
import { displayStatusForHit } from "./patternDisplayStatus";
import { directionGlyph, displayToneToBadgeTone } from "./patternTone";
import { DirectionGlyph } from "./rowBadges";
import { formatNumberIN } from "@/utils/ui-helpers";
import { compositeOver } from "@/utils/contrast";
import { DegradedNotice, degradedCodeCopy } from "@/components/common/DegradedNotice";
import type { ApiError } from "@/api/apiError";
import { PatternsErrorCopy } from "./PatternsErrorCopy";
import { PATTERNS_EMPTY_COPY, patternFreshnessBucket } from "./patternFormat";
import { PatternFreshnessDot } from "./PatternFreshnessDot";
import {
  formatLiveHitTime,
  liveCellKey,
  liveHitCells,
  type LiveHitCell,
  type LiveHitEntry,
} from "@/pages/patterns/patternMatrix";

/** One timeframe's matrix payload (the derived section shape from usePatternsPage). */
export interface PatternTfColumnsSection {
  timeframe: string;
  label?: string;
  rows: PatternMatrixRow[];
  count?: number;
  loading?: boolean;
  error?: string | null;
  apiError?: ApiError | null;
}

export interface PatternTfColumnsMatrixProps {
  /** Per-timeframe sections in registry order; displayed reversed (higher timeframes first), each becomes one column. */
  sections: PatternTfColumnsSection[];
  /** Chip click opens that hit (its timeframe is the column's timeframe). */
  onSelect: (hit: PatternMatrixHitDTO) => void;
  onRetrySection?: (timeframe: string) => void;
  /** Bulk retry for every errored section; falls back to per-section retries. */
  onRetryFailedSections?: () => void;
  /** Restrictive filters are active: the empty union is filter-caused, so the empty state offers recovery. */
  restrictiveEmpty?: boolean;
  /** Clear-all handler for the restrictive empty state (toolbar/AppliedFilters reset); absent = no recovery row. */
  onClearAllFilters?: () => void;
  activeSymbol?: string | null;
  /**
   * Fresh live detections (one per symbol × timeframe, from
   * `useLiveMatrixHits`). They badge their cell over the batch value; stale
   * entries are ignored. Absent = batch-only matrix.
   */
  liveHits?: readonly LiveHitEntry[];
  /** Clock for expiring `liveHits`; defaults to `Date.now()` (the hook already ticks). */
  liveNow?: number;
}

/**
 * Mounted-row budget floor for the window. The window slides with the scroll
 * container, so this is how many rows mount at once (plus the viewport-driven
 * overscan), not a cap on how far the list can be browsed; Show more grows it.
 * Mirrors PatternSymbolMatrix's rowWindowSize.
 */
export const TF_COLUMNS_ROW_CAP = 80;
const ROW_WINDOW_STEP = 80;
/** Extra rows mounted on each side of the visible range while windowing. */
const ROW_WINDOW_OVERSCAN = 8;
/** Height assumed for a row that has never been measured (calibrated on mount). */
const DEFAULT_ROW_HEIGHT = 36;
const MAX_CHIPS_PER_CELL = 4;

interface UnionRow {
  symbol: string;
  name: string | null;
  rowByTf: Map<string, PatternMatrixRow>;
}

/** Union symbols across sections in first-appearance order (sections as passed, then rows). */
export function buildTfColumnsUnion(sections: PatternTfColumnsSection[]): UnionRow[] {
  const bySymbol = new Map<string, UnionRow>();
  const order: string[] = [];
  for (const section of sections) {
    for (const row of section.rows ?? []) {
      let entry = bySymbol.get(row.symbol);
      if (!entry) {
        entry = { symbol: row.symbol, name: row.name ?? null, rowByTf: new Map() };
        bySymbol.set(row.symbol, entry);
        order.push(row.symbol);
      } else if (!entry.name && row.name) {
        entry.name = row.name;
      }
      if (!entry.rowByTf.has(section.timeframe)) entry.rowByTf.set(section.timeframe, row);
    }
  }
  return order.map((symbol) => bySymbol.get(symbol)!);
}

function asDirection(value: unknown, fallback: PatternDirection): PatternDirection {
  return value === "bullish" || value === "bearish" || value === "neutral" ? value : fallback;
}

function asStatus(value: unknown, fallback: PatternStatus): PatternStatus {
  return value === "forming" || value === "confirmed" || value === "failed" || value === "marginal"
    ? value
    : fallback;
}

/**
 * One TF cell's hits. `row.hits` is the slim latest-per-TF list, but the
 * backend's `row.timeframes` map is the authoritative cell (it survives the
 * slim cap and hit-level filtering). When no hit matches the column, fall
 * back to the cell: resolve its `best_id` against the row's hits/best, else
 * synthesize a display hit from direction/status/count so the cell is never
 * silently blank.
 */
function cellHits(row: PatternMatrixRow | undefined, tf: string): PatternMatrixHitDTO[] {
  if (!row) return [];
  const hits = row.hits ?? [];
  const matched = hits.filter((hit) => hit.timeframe === tf || !hit.timeframe);
  if (matched.length > 0) return matched;
  const cell = row.timeframes?.[tf];
  if (!cell) return [];
  const resolvedById =
    cell.best_id != null
      ? hits.find((hit) => hit.id === cell.best_id) ??
        (row.best?.id === cell.best_id ? row.best : undefined)
      : undefined;
  if (resolvedById) return [resolvedById];
  const base: PatternMatrixHitDTO =
    row.best ??
    hits[0] ?? {
      id: cell.best_id ?? -1,
      symbol: row.symbol,
      name: row.name,
      timeframe: tf,
      pattern_id: "",
      pattern_name: "",
      family: "",
      direction: "neutral",
      status: "forming",
      quality: null,
      confidence: null,
      start_date: null,
      end_date: null,
      start_price: null,
      end_price: null,
      bars_ago: null,
      volume_confirmed: false,
      range_pos: null,
      to_52w_high: null,
      trigger_upper: null,
      trigger_lower: null,
      pct_to_trigger: null,
      display_status: null,
    };
  return [
    {
      ...base,
      timeframe: tf,
      pattern_name: cell.patterns?.[0] ?? base.pattern_name,
      direction: asDirection(cell.direction, base.direction),
      status: asStatus(cell.status, base.status),
      confidence: cell.confidence ?? base.confidence,
    },
  ];
}

/** Daily-and-above timeframes; every other rung is intraday. */
const DAILY_TIMEFRAMES = new Set(["1D", "1W", "1M", "6M", "1Y"]);

export function isDailyTimeframe(tf: string): boolean {
  const normalized = tf.trim();
  // "1m"/"6m" are intraday minutes; "1M"/"6M" are daily months — case decides.
  if (normalized.endsWith("m")) return false;
  return DAILY_TIMEFRAMES.has(normalized.toUpperCase());
}

/** Symbols with at least one hit in this section (the header count + emptiness rule). */
export function sectionHitSymbolCount(section: PatternTfColumnsSection): number {
  let count = 0;
  for (const row of section.rows ?? []) {
    if (cellHits(row, section.timeframe).length > 0) count += 1;
  }
  return count;
}

/**
 * A section is "empty" only when it loaded cleanly with zero hits: errored
 * columns stay visible (their failure is the dash cells + error strip) and
 * loading columns stay visible (their hits have not arrived yet), so neither
 * flickers in or out of the matrix.
 */
export function isEmptyTfSection(section: PatternTfColumnsSection): boolean {
  return !section.error && !section.loading && sectionHitSymbolCount(section) === 0;
}

function HitChip(props: { hit: PatternMatrixHitDTO; onSelect: (hit: PatternMatrixHitDTO) => void }) {
  const hit = () => props.hit;
  const status = () => displayStatusForHit(hit());
  // Chip wash/border follow STATUS (confirmed/forming/…); the direction glyph
  // keeps its own direction tone so one colour never means two things.
  const badge = () => badgeTone(displayToneToBadgeTone(status().tone));
  const isFailed = () => patternFreshnessBucket(hit()) === "failed";
  return (
    <button
      type="button"
      data-tf-chip="true"
      data-failed={isFailed() ? "true" : undefined}
      data-status={String(hit().status ?? "").toLowerCase() || undefined}
      aria-label={`${hit().symbol} ${formatTfLabel(hit().timeframe || props.hit.timeframe)} ${hit().pattern_name} — ${status().label}`}
      onClick={(event) => {
        event.stopPropagation();
        // A synthesized cell hit (no id to open) is display-only.
        if ((hit().id ?? -1) >= 0) props.onSelect(hit());
      }}
      title={`${hit().pattern_name} — ${status().label}`}
      className="inline-flex h-4 max-w-full cursor-pointer select-none items-center gap-1 overflow-hidden whitespace-nowrap rounded-[3px] border px-1 text-ui-micro leading-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
      style={{
        "border-color": isFailed()
          ? componentTokenVar("ui-badge-negative-main")
          : componentTokenVar(`ui-badge-${badge()}-main`),
        "border-style": isFailed() ? "dashed" : "solid",
        background: componentTokenVar(`ui-badge-${badge()}-wash`),
        color: componentTokenVar(`ui-badge-${badge()}-text`),
      }}
    >
      <PatternFreshnessDot hit={hit()} />
      <DirectionGlyph
        direction={hit().direction}
        glyphClassName="shrink-0 font-bold leading-none"
      />
      <span className="truncate">{hit().pattern_name}</span>
      <span class="sr-only">{status().label}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Fine-grained matrix state
//
// The matrix used to rebuild its union (and every row/cell/chip) whenever any
// section changed: one TF update cost O(rows x TFs) component renders. The
// state below is a Solid store updated per changed leaf, so a cell subscribes
// only to its own (symbol, timeframe) slot and one TF's update only touches
// that column. Plain Maps (never reactive) keep the previous values the sync
// pass diffs against.
// ---------------------------------------------------------------------------

interface TfColumnMeta {
  label: string;
  error: string | null;
  loading: boolean;
  count: number;
}

interface TfColumnsState {
  order: string[];
  name: Record<string, string | null>;
  meta: Record<string, TfColumnMeta>;
}

/**
 * One (symbol, timeframe) cell value. Signals (not store leaves) because a
 * Solid store setter merges object values into the previous leaf instead of
 * replacing it, which never notifies the column's subscribers.
 */
type CellSignal = [
  get: () => PatternMatrixRow | undefined,
  set: (row: PatternMatrixRow | undefined) => void,
];

type CellSignals = Map<string, Map<string, CellSignal>>;

function cellSignal(cells: CellSignals, symbol: string, timeframe: string): CellSignal {
  let byTimeframe = cells.get(symbol);
  if (!byTimeframe) cells.set(symbol, (byTimeframe = new Map()));
  let signal = byTimeframe.get(timeframe);
  if (!signal) byTimeframe.set(timeframe, (signal = createSignal<PatternMatrixRow | undefined>()));
  return signal;
}

interface CachedTfColumn {
  rowsRef: PatternMatrixRow[];
  rowsBySymbol: Map<string, PatternMatrixRow>;
  symbolOrder: string[];
  hitCount: number;
}

function sameStringList(previous: string[], next: string[]): boolean {
  if (previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i += 1) {
    if (previous[i] !== next[i]) return false;
  }
  return true;
}

/**
 * Structural equality for DTO values: identity is the fast path, primitives
 * compare by value, arrays/objects by JSON (DTOs are plain serializable data).
 */
function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a == null || b == null || typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Content equality for two hits. The page re-creates every DTO on a poll, so
 * object identity cannot gate a cell: compare the fields instead (generic over
 * the record, so a new display field is covered without a hand-kept list).
 */
function sameHitContent<T extends object>(a: T | null | undefined, b: T | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  for (const key of bKeys) {
    if (!sameContent(aRecord[key], bRecord[key])) return false;
  }
  return true;
}

/** One TF summary cell, compared by the fields `cellHits` reads from it. */
function sameCellEntry(
  previous: PatternMatrixCell | undefined,
  next: PatternMatrixCell | undefined,
): boolean {
  if (previous === next) return true;
  if (!previous || !next) return false;
  if (
    previous.best_id !== next.best_id ||
    previous.direction !== next.direction ||
    previous.status !== next.status ||
    previous.confidence !== next.confidence ||
    previous.count !== next.count
  ) {
    return false;
  }
  const previousPatterns = previous.patterns ?? [];
  const nextPatterns = next.patterns ?? [];
  if (previousPatterns.length !== nextPatterns.length) return false;
  for (let i = 0; i < previousPatterns.length; i += 1) {
    if (previousPatterns[i] !== nextPatterns[i]) return false;
  }
  return true;
}

/**
 * Whether one TF cell's output is unchanged. Compares exactly what cellHits
 * reads for this column: the slim hits, the row best and this TF's cell map
 * entry (other TFs' cells cannot change this cell) — by content, because the
 * page memo re-creates every row wrapper and DTO array on an unrelated
 * dependency.
 */
function sameCellRow(
  previous: PatternMatrixRow | undefined,
  next: PatternMatrixRow,
  timeframe: string,
): boolean {
  if (previous === next) return true;
  if (!previous) return false;
  if (previous.name !== next.name) return false;
  if (!sameHitContent(previous.best, next.best)) return false;
  if (!sameCellEntry(previous.timeframes?.[timeframe], next.timeframes?.[timeframe])) {
    return false;
  }
  const previousHits = previous.hits ?? [];
  const nextHits = next.hits ?? [];
  if (previousHits.length !== nextHits.length) return false;
  for (let i = 0; i < previousHits.length; i += 1) {
    if (!sameHitContent(previousHits[i], nextHits[i])) return false;
  }
  return true;
}

/** Live overlay entries are re-spread every tick (`ageMs` moves); content is what renders. */
function sameLiveCells(
  previous: Map<string, LiveHitCell>,
  next: Map<string, LiveHitCell>,
): boolean {
  if (previous === next) return true;
  if (previous.size !== next.size) return false;
  for (const [key, cell] of next) {
    const before = previous.get(key);
    if (!before || before.at !== cell.at || !sameHitContent(before.hit, cell.hit)) return false;
  }
  return true;
}

function MatrixCell(props: {
  symbol: string;
  timeframe: string;
  state: TfColumnsState;
  cells: CellSignals;
  liveCells: () => Map<string, LiveHitCell>;
  onSelect: (hit: PatternMatrixHitDTO) => void;
  isDivider: () => boolean;
}) {
  const row = () => cellSignal(props.cells, props.symbol, props.timeframe)[0]();
  const meta = () => props.state.meta[props.timeframe];
  // Content-equal ticks keep the previous overlay object, so only the cells
  // whose badge text/time actually changed re-run their `data-live` binding and
  // badge. The map is rebuilt on every clock tick, so identity alone would
  // wake every cell.
  const live = createMemo(
    () => props.liveCells().get(liveCellKey(props.symbol, props.timeframe)),
    undefined,
    {
      equals: (previous, next) =>
        previous === next ||
        (previous != null &&
          next != null &&
          previous.at === next.at &&
          sameHitContent(previous.hit, next.hit)),
    },
  );
  // One computation per cell, not one per JSX read: the old cell called
  // cellHits ~5x per render and re-filtered row.hits each time.
  const hits = createMemo(() => cellHits(row(), props.timeframe));
  const overflowLabel = createMemo(() => {
    const all = hits();
    if (all.length <= MAX_CHIPS_PER_CELL) return undefined;
    return `+${all.length - MAX_CHIPS_PER_CELL} more: ${all
      .slice(MAX_CHIPS_PER_CELL)
      .map((hit) => hit.pattern_name)
      .join(", ")}`;
  });
  return (
    <td
      data-testid={`patterns-tfcell-${props.symbol}-${props.timeframe}`}
      data-tf-group-start={props.isDivider() ? "true" : undefined}
      data-live={live() ? "true" : undefined}
      className={`relative min-w-40 max-w-40 border-b ${props.isDivider() ? "border-l-2" : "border-l"} border-fin-border px-1 py-1 text-center align-top`}
    >
      {/* Absolute so a live badge never reflows the matrix; opacity-only
          pulse and motion-reduce opt-out keep it calm. */}
      <Show when={live()}>
        {(cell) => (
          <span
            data-testid={`patterns-tflive-${props.symbol}-${props.timeframe}`}
            data-live-at={cell().at}
            class="pointer-events-none absolute right-0.5 top-0.5 inline-flex items-center gap-1 rounded-[3px] border border-fin-positive bg-fin-surface px-1 text-ui-micro leading-none text-fin-positive"
            title={`Live: ${cell().hit.pattern_name} · ${formatTfLabel(props.timeframe)} · detected ${formatLiveHitTime(cell().at)} IST`}
          >
            <span
              aria-hidden="true"
              class="size-1.5 shrink-0 animate-pulse rounded-full bg-fin-positive motion-reduce:animate-none"
            />
            <span aria-hidden="true" class="tabular-nums">{`LIVE ${formatLiveHitTime(cell().at)}`}</span>
            <span class="sr-only">{`Live ${cell().hit.pattern_name} on ${formatTfLabel(props.timeframe)} at ${formatLiveHitTime(cell().at)} IST`}</span>
          </span>
        )}
      </Show>
      <Show
        when={!meta()?.error}
        fallback={
          <span aria-hidden="true" className="text-ui-micro text-fin-text-muted">
            —
          </span>
        }
      >
        <Show
          when={hits().length > 0}
          fallback={
            meta()?.loading ? (
              // Purely visual placeholder: the column header owns the
              // loading announcement, so a loading column does not repeat it
              // per row.
              <span aria-hidden="true" className="text-ui-micro text-fin-text-muted">
                …
              </span>
            ) : (
              <span>
                <span aria-hidden="true" className="text-ui-micro text-fin-text-muted">
                  ·
                </span>
                <span class="sr-only">no pattern on this timeframe</span>
              </span>
            )
          }
        >
          <span className="flex w-full max-w-40 flex-col items-center gap-1">
            <For each={hits().slice(0, MAX_CHIPS_PER_CELL)}>
              {(hit) => <HitChip hit={hit} onSelect={props.onSelect} />}
            </For>
            <Show when={hits().length > MAX_CHIPS_PER_CELL}>
              <span
                className="text-ui-micro leading-none text-fin-text-muted"
                title={overflowLabel()}
                aria-label={overflowLabel()}
              >
                {`+${hits().length - MAX_CHIPS_PER_CELL}`}
              </span>
            </Show>
          </span>
        </Show>
      </Show>
    </td>
  );
}

function MatrixHeader(props: {
  timeframe: string;
  state: TfColumnsState;
  isDivider: () => boolean;
}) {
  const meta = () => props.state.meta[props.timeframe];
  const label = () => meta()?.label ?? formatTfLabel(props.timeframe);
  const headerTitle = () =>
    [
      meta()?.error ? `${label()} failed` : null,
      props.isDivider() ? "Intraday timeframes follow" : null,
    ]
      .filter(Boolean)
      .join(" · ") || undefined;
  return (
    <th
      scope="col"
      data-testid={`patterns-tfcol-${props.timeframe}`}
      data-tf-group-start={props.isDivider() ? "true" : undefined}
      title={headerTitle()}
      className={`sticky top-0 z-10 min-w-40 max-w-40 ${props.isDivider() ? "border-l-2" : "border-l"} border-fin-border bg-fin-surface px-1 py-1 text-center font-semibold text-fin-text [box-shadow:inset_0_-1px_0_0_var(--color-fin-border)]`}
    >
      <Show when={!meta()?.error} fallback={label()}>
        <Show
          when={!meta()?.loading}
          fallback={
            // One loading statement per column, announced once here,
            // instead of repeating it in every empty cell.
            <>
              <span aria-hidden="true">{`${label()} · …`}</span>
              <span class="sr-only">{`${label()} loading`}</span>
            </>
          }
        >
          {`${label()} · ${formatNumberIN(meta()?.count ?? 0)}`}
        </Show>
      </Show>
    </th>
  );
}

function MatrixRow(props: {
  symbol: string;
  state: TfColumnsState;
  cells: CellSignals;
  liveCells: () => Map<string, LiveHitCell>;
  timeframes: string[];
  dividerTimeframe: string | undefined;
  activeSymbol?: string | null;
  onSelect: (hit: PatternMatrixHitDTO) => void;
  /** 1-based index in the full matrix; the window offset makes it screen-reader honest. */
  rowIndex: number;
}) {
  const name = () => props.state.name[props.symbol] ?? null;
  const isActive = () => !!props.activeSymbol && props.activeSymbol === props.symbol;
  return (
    <tr
      data-window-row="true"
      data-symbol={props.symbol}
      aria-rowindex={props.rowIndex}
      data-testid={`patterns-tfcol-row-${props.symbol}`}
      data-active={isActive() ? "true" : undefined}
      style={isActive() ? { background: "var(--color-fin-state-selected-subtle)" } : undefined}
    >
      <td
        className="sticky left-0 z-10 border-b border-fin-border bg-fin-surface px-2 py-1 align-top [box-shadow:1px_0_0_0_var(--color-fin-border)]"
        style={
          isActive()
            ? // Opaque equivalent of the row's themed PRIMARY@8% wash so the
              // pinned cell keeps that tint (and stays opaque over scrolled columns).
              {
                "background-color": "var(--color-fin-bg)",
                "background-image":
                  "linear-gradient(var(--color-fin-state-selected-subtle), var(--color-fin-state-selected-subtle))",
              }
            : undefined
        }
      >
        <Box className="flex min-w-0 items-center gap-[2px]">
          <SymbolAvatar
            symbol={props.symbol}
            name={name() ?? undefined}
            logo={symbolLogoUrl(props.symbol)}
            size={14}
          />
          <span className="shrink-0 font-bold text-fin-text">{props.symbol}</span>
        </Box>
        <Show when={name()}>
          <span
            className="block truncate text-ui-micro leading-[1.1] text-fin-text-muted"
            title={name() ?? undefined}
          >
            {name()}
          </span>
        </Show>
      </td>
      <For each={props.timeframes}>
        {(timeframe) => (
          <MatrixCell
            symbol={props.symbol}
            timeframe={timeframe}
            state={props.state}
            cells={props.cells}
            liveCells={props.liveCells}
            onSelect={props.onSelect}
            isDivider={() => props.dividerTimeframe === timeframe}
          />
        )}
      </For>
      {/* Mirrors the header spacer so row rules span the table. */}
      <td aria-hidden="true" className="w-full border-b border-fin-border" />
    </tr>
  );
}

/**
 * Matrix-shaped loading placeholder. The chart skeleton (one plot area, axes)
 * describes a single chart, not a symbol × timeframe grid, so the first load
 * paints header and row bars in the matrix's own column shape instead.
 */
function MatrixLoadingSkeleton(props: { timeframes: string[] }) {
  const columnCount = () => Math.max(1, props.timeframes.length);
  return (
    <div
      className="flex flex-col gap-1"
      data-testid="patterns-matrix-loading-skeleton"
      aria-hidden="true"
    >
      <div className="flex gap-1">
        <div className="h-4 w-28 shrink-0 animate-pulse rounded-fin bg-fin-surface-alt" />
        <For each={Array.from({ length: columnCount() })}>
          {() => <div className="h-4 min-w-16 flex-1 animate-pulse rounded-fin bg-fin-surface-alt" />}
        </For>
      </div>
      <For each={[0, 1, 2, 3, 4]}>
        {() => (
          <div className="flex gap-1">
            <div className="h-3 w-28 shrink-0 animate-pulse rounded-fin bg-fin-surface-alt" />
            <For each={Array.from({ length: columnCount() })}>
              {() => <div className="h-3 min-w-16 flex-1 animate-pulse rounded-fin bg-fin-surface-alt" />}
            </For>
          </div>
        )}
      </For>
    </div>
  );
}

function SectionErrorRow(props: {
  section: PatternTfColumnsSection;
  onRetrySection?: (timeframe: string) => void;
}) {
  const degraded = () =>
    props.section.apiError && degradedCodeCopy(props.section.apiError.code)
      ? props.section.apiError
      : null;
  return (
    <Show
      when={degraded()}
      fallback={
        <Box className="flex items-center gap-2">
          <PatternsErrorCopy
            detail={props.section.error}
            label={props.section.label ?? formatTfLabel(props.section.timeframe)}
            data-testid={`patterns-matrix-all-error-${props.section.timeframe}`}
          />
          <Show when={props.onRetrySection}>
            <Button
              size="xs"
              variant="outline"
              onClick={() => props.onRetrySection?.(props.section.timeframe)}
              disabled={props.section.loading}
              data-testid={`patterns-matrix-all-retry-${props.section.timeframe}`}
            >
              Retry
            </Button>
          </Show>
        </Box>
      }
    >
      {(error) => (
        <DegradedNotice
          layout="band"
          class="flex-1"
          error={error()}
          onRetry={
            props.onRetrySection
              ? () => props.onRetrySection?.(props.section.timeframe)
              : undefined
          }
          data-testid={`patterns-matrix-all-error-${props.section.timeframe}`}
          retryTestId={
            props.onRetrySection
              ? `patterns-matrix-all-retry-${props.section.timeframe}`
              : undefined
          }
        />
      )}
    </Show>
  );
}

/**
 * Matrix-All as ONE matrix: rows are the union of symbols across every
 * timeframe section, columns are the timeframes in reverse registry order
 * (higher timeframes first: 1M … 1m), and each cell stacks that symbol's
 * pattern chips on that timeframe. Reversal is display-only here — the data
 * layer keeps registry order — so union rows and the error strip follow the
 * reversed columns too.
 */
export function PatternTfColumnsMatrix(props: PatternTfColumnsMatrixProps) {
  const [state, setState] = createStore<TfColumnsState>({
    order: [],
    name: {},
    meta: {},
  });
  // Session-only (like the Show-more row window): which empty TFs are shown
  // is a viewing preference for this mount, never persisted.
  const [showEmptyTfs, setShowEmptyTfs] = createSignal(false);
  const [windowSize, setWindowSize] = createSignal(TF_COLUMNS_ROW_CAP);

  // Row window. The matrix scrolls inside its own container, so the mounted
  // range follows scrollTop + the container height. Rows are not fixed height
  // (a cell stacks up to four chips), so mounted rows are measured once and
  // cached by symbol; rows never measured fall back to the calibrated average.
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);
  const [heightsVersion, setHeightsVersion] = createSignal(0);
  const rowHeights = new Map<string, number>();
  let averageRowHeight = DEFAULT_ROW_HEIGHT;
  let scrollEl: HTMLDivElement | undefined;
  let tableEl: HTMLTableElement | undefined;
  let scrollFrame = 0;
  let pendingScrollTop = 0;
  let measureFrame = 0;
  let measureForce = false;

  // Plain caches the sync pass diffs against; never read back through the store.
  let columns = new Map<string, CachedTfColumn>();
  const cellSignals: CellSignals = new Map();
  const lastName = new Map<string, string | null>();
  const lastMeta = new Map<string, TfColumnMeta>();
  let lastOrder: string[] = [];
  let lastDisplay: string[] = [];
  let lastVisible: string[] = [];
  let lastEmpty: string[] = [];

  const displaySections = createMemo(() => [...props.sections].reverse());
  // One overlay entry per symbol × TF; entries past the 5-minute window are
  // dropped here so a stale badge can never paint over the batch value. The
  // map keeps its identity when the tick changed only `ageMs` (not rendered),
  // so a no-op tick never wakes the cells.
  const liveCells = createMemo(
    (previous: Map<string, LiveHitCell>) => {
      const next = liveHitCells(props.liveHits ?? [], props.liveNow ?? Date.now());
      return sameLiveCells(previous, next) ? previous : next;
    },
    new Map<string, LiveHitCell>(),
  );
  const displayTimeframes = createMemo(() => {
    const next = displaySections().map((section) => section.timeframe);
    if (sameStringList(lastDisplay, next)) return lastDisplay;
    lastDisplay = next;
    return next;
  });

  const setCell = (symbol: string, timeframe: string, row: PatternMatrixRow | undefined) => {
    cellSignal(cellSignals, symbol, timeframe)[1](row);
  };

  /**
   * One pass over the sections that actually changed. Unchanged sections are
   * skipped by rows-array identity; changed ones diff per (symbol, TF) and
   * write only the cells whose display output changed, so the store (and the
   * DOM) is never rebuilt wholesale on one TF's update.
   */
  const syncColumns = (sections: PatternTfColumnsSection[]) => {
    const order: string[] = [];
    const seen = new Set<string>();
    const nextColumns = new Map<string, CachedTfColumn>();
    batch(() => {
      for (const section of sections) {
        const timeframe = section.timeframe;
        const rows = section.rows ?? [];
        let column = columns.get(timeframe);
        if (!column || column.rowsRef !== rows) {
          const rowsBySymbol = new Map<string, PatternMatrixRow>();
          const symbolOrder: string[] = [];
          let hitCount = 0;
          for (const row of rows) {
            if (rowsBySymbol.has(row.symbol)) continue;
            rowsBySymbol.set(row.symbol, row);
            symbolOrder.push(row.symbol);
            if (cellHits(row, timeframe).length > 0) hitCount += 1;
          }
          const previous = column?.rowsBySymbol;
          if (previous) {
            for (const symbol of previous.keys()) {
              if (!rowsBySymbol.has(symbol)) setCell(symbol, timeframe, undefined);
            }
          }
          for (const [symbol, row] of rowsBySymbol) {
            if (!sameCellRow(previous?.get(symbol), row, timeframe)) {
              setCell(symbol, timeframe, row);
            }
            const name = row.name ?? null;
            if (lastName.get(symbol) !== name) {
              lastName.set(symbol, name);
              setState("name", symbol, name);
            }
          }
          column = { rowsRef: rows, rowsBySymbol, symbolOrder, hitCount };
        }
        nextColumns.set(timeframe, column);
        for (const symbol of column.symbolOrder) {
          if (!seen.has(symbol)) {
            seen.add(symbol);
            order.push(symbol);
          }
        }
        const meta: TfColumnMeta = {
          label: section.label ?? formatTfLabel(timeframe),
          error: section.error ?? null,
          loading: Boolean(section.loading),
          count: column.hitCount,
        };
        const previousMeta = lastMeta.get(timeframe);
        if (!previousMeta) {
          setState("meta", timeframe, meta);
        } else {
          if (previousMeta.label !== meta.label) setState("meta", timeframe, "label", meta.label);
          if (previousMeta.error !== meta.error) setState("meta", timeframe, "error", meta.error);
          if (previousMeta.loading !== meta.loading) {
            setState("meta", timeframe, "loading", meta.loading);
          }
          if (previousMeta.count !== meta.count) setState("meta", timeframe, "count", meta.count);
        }
        lastMeta.set(timeframe, meta);
      }
      if (!sameStringList(lastOrder, order)) {
        lastOrder = order;
        setState("order", order);
      }
    });
    columns = nextColumns;
  };

  // createComputed (not a memo): the sync is a side effect that must land
  // before render, synchronously, on the initial paint and every update.
  createComputed(() => syncColumns(displaySections()));

  // A column is empty only when it loaded cleanly with zero hit symbols:
  // errored and loading columns always stay visible (matching
  // isEmptyTfSection), and the toggle keeps counting empty columns even while
  // they are shown.
  const emptyTimeframes = createMemo(() => {
    const next = displayTimeframes().filter((timeframe) => {
      const meta = state.meta[timeframe];
      return meta !== undefined && meta.error === null && !meta.loading && meta.count === 0;
    });
    if (sameStringList(lastEmpty, next)) return lastEmpty;
    lastEmpty = next;
    return next;
  });
  const visibleTimeframes = createMemo(() => {
    const hidden = showEmptyTfs() ? null : new Set(emptyTimeframes());
    const next = hidden
      ? displayTimeframes().filter((timeframe) => !hidden.has(timeframe))
      : displayTimeframes();
    if (sameStringList(lastVisible, next)) return lastVisible;
    lastVisible = next;
    return next;
  });
  // Daily/intraday divider sits on the first intraday column of the *visible*
  // sequence, so it stays correct whether or not the daily columns are hidden.
  // With no daily section at all there is no boundary to mark.
  const dividerTimeframe = createMemo(() => {
    if (!displayTimeframes().some((timeframe) => isDailyTimeframe(timeframe))) return undefined;
    return visibleTimeframes().find((timeframe) => !isDailyTimeframe(timeframe));
  });
  /** Prefix pixel offsets over the union rows: measured heights win, the average fills the rest. */
  const rowOffsets = createMemo(() => {
    heightsVersion();
    const order = state.order;
    const offsets = new Float64Array(order.length + 1);
    let y = 0;
    for (let i = 0; i < order.length; i += 1) {
      offsets[i] = y;
      y += rowHeights.get(order[i]) ?? averageRowHeight;
    }
    offsets[order.length] = y;
    return offsets;
  });

  /** First row whose bottom edge is past `target` (binary search on the offsets). */
  function rowAtOffset(offsets: Float64Array, target: number): number {
    let lo = 0;
    let hi = offsets.length - 2;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid + 1] <= target) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo);
  }

  // The visible range plus overscan, never fewer than the mounted budget (so
  // the first paint and a hidden container still mount a page). The window
  // slides row-by-row with scrollTop; the spacers keep the scrollbar honest.
  const rowWindow = createMemo(() => {
    const offsets = rowOffsets();
    const total = offsets.length - 1;
    if (total === 0) return { start: 0, end: 0, top: 0, bottom: 0 };
    const budget = Math.min(Math.max(windowSize(), 1), total);
    const scroll = scrollTop();
    const viewport = viewportHeight();
    const first = rowAtOffset(offsets, scroll);
    const last = viewport > 0 ? rowAtOffset(offsets, scroll + viewport) + 1 : first + 1;
    const start = Math.max(0, Math.min(first - ROW_WINDOW_OVERSCAN, total - budget));
    const end = Math.min(total, Math.max(last + ROW_WINDOW_OVERSCAN, start + budget));
    return { start, end, top: offsets[start], bottom: offsets[total] - offsets[end] };
  });
  const visibleRows = createMemo(() => state.order.slice(rowWindow().start, rowWindow().end));
  const remaining = createMemo(
    () => state.order.length - Math.min(windowSize(), state.order.length),
  );
  const errorSections = createMemo(() => displaySections().filter((section) => section.error));
  const anyLoading = createMemo(() => props.sections.some((section) => section.loading));
  const allFailed = createMemo(
    () => props.sections.length > 0 && props.sections.every((section) => section.error),
  );

  // --- scroll + row measurement plumbing -----------------------------------
  // The scroll handler only records the offset; geometry is read once per
  // animation frame so a fast scroll never interleaves reads and DOM writes.
  const flushScroll = () => {
    scrollFrame = 0;
    setScrollTop(pendingScrollTop);
    setViewportHeight(scrollEl?.clientHeight ?? 0);
  };
  const onMatrixScroll = (event: Event & { currentTarget: HTMLDivElement }) => {
    pendingScrollTop = event.currentTarget.scrollTop;
    if (scrollFrame !== 0) return;
    if (typeof requestAnimationFrame !== "function") {
      flushScroll();
      return;
    }
    scrollFrame = requestAnimationFrame(flushScroll);
  };

  // One batched read pass over mounted rows, then a single signal write. Only
  // rows without a cached height are read on scroll; a data update forces a
  // re-measure because chips can change a mounted row's height.
  const measureMountedRows = (force: boolean) => {
    const table = tableEl;
    if (!table) return;
    let changed = false;
    let sum = 0;
    let count = 0;
    for (const element of table.querySelectorAll<HTMLElement>("tbody tr[data-window-row]")) {
      const symbol = element.dataset.symbol;
      if (!symbol) continue;
      if (!force && rowHeights.has(symbol)) continue;
      const height = element.getBoundingClientRect().height;
      if (!(height > 0)) continue;
      sum += height;
      count += 1;
      const previous = rowHeights.get(symbol);
      if (previous === undefined || Math.abs(previous - height) >= 0.5) {
        rowHeights.set(symbol, height);
        changed = true;
      }
    }
    if (count > 0) averageRowHeight = sum / count;
    if (changed) setHeightsVersion((version) => version + 1);
  };

  const scheduleMeasure = (force = false) => {
    measureForce = measureForce || force;
    if (measureFrame !== 0) return;
    const run = () => {
      measureFrame = 0;
      const forced = measureForce;
      measureForce = false;
      measureMountedRows(forced);
    };
    if (typeof requestAnimationFrame !== "function") {
      run();
      return;
    }
    measureFrame = requestAnimationFrame(run);
  };

  createEffect(on(visibleRows, () => scheduleMeasure(), { defer: true }));
  createEffect(on(() => props.sections, () => scheduleMeasure(true), { defer: true }));

  onMount(() => {
    const el = scrollEl;
    if (!el) return;
    setViewportHeight(el.clientHeight);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setViewportHeight(el.clientHeight));
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });

  onCleanup(() => {
    if (typeof cancelAnimationFrame !== "function") return;
    if (scrollFrame !== 0) cancelAnimationFrame(scrollFrame);
    if (measureFrame !== 0) cancelAnimationFrame(measureFrame);
    scrollFrame = 0;
    measureFrame = 0;
  });

  const hasRetrySurface = () => Boolean(props.onRetrySection || props.onRetryFailedSections);
  const retryFailedSections = () => {
    if (props.onRetryFailedSections) {
      props.onRetryFailedSections();
      return;
    }
    for (const section of errorSections()) props.onRetrySection?.(section.timeframe);
  };

  const errorStrip = () => (
    <Show when={errorSections().length > 0}>
      <Box className="flex shrink-0 flex-col gap-1 px-1 py-1">
        <For each={errorSections()}>
          {(section) => <SectionErrorRow section={section} onRetrySection={props.onRetrySection} />}
        </For>
        <Show when={hasRetrySurface()}>
          <Box className="flex items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              onClick={retryFailedSections}
              data-testid="patterns-tfcolumns-retry-failed"
            >
              {`Retry failed timeframes (${formatNumberIN(errorSections().length)})`}
            </Button>
          </Box>
        </Show>
      </Box>
    </Show>
  );

  const toolbarRow = () => (
    <Box className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-1 py-1">
      <Text size="xs" c="dimmed" data-testid="patterns-tfcolumns-legend">
        {`${directionGlyph("bullish").glyph} Bullish · ${directionGlyph("bearish").glyph} Bearish · ${directionGlyph("neutral").glyph} Neutral · · no pattern on that timeframe · N = symbols with a hit on that TF · │ Daily | Intraday · `}
        <span style={{ color: `var(${tokenVar("positive")})` }}>●</span> fresh{" "}
        <span style={{ color: `var(${tokenVar("warning")})` }}>●</span> recent{" "}
        <span style={{ color: `var(${tokenVar("text-muted")})` }}>●</span> stale
        <Show when={liveCells().size > 0}>{` · LIVE = live hit (<5m)`}</Show>
      </Text>
      <Show when={emptyTimeframes().length > 0}>
        <Button
          size="xs"
          variant="outline"
          data-testid="patterns-tfcolumns-toggle-empty"
          aria-pressed={showEmptyTfs()}
          aria-expanded={showEmptyTfs()}
          onClick={() => setShowEmptyTfs((value) => !value)}
        >
          {showEmptyTfs() ? "Hide empty TFs" : `Show empty TFs (${formatNumberIN(emptyTimeframes().length)})`}
        </Button>
      </Show>
    </Box>
  );

  // Arrow-key grid navigation between chips (Tab order is unchanged): Left/
  // Right move by column within the row, Up/Down by row within the column,
  // each scanning past empty cells, which have no chip to land on. Up/Down
  // first walk the stacked chips inside the current cell, then cross to the
  // nearest populated cell in that column (first chip going down, last chip
  // coming up — the spatially nearest one). Home/End jump to the row's
  // first/last chip. Only acts when focus is on a chip; no wrap-around.
  const onChipGridKeyDown = (event: KeyboardEvent) => {
    const key = event.key;
    if (
      key !== "ArrowRight" &&
      key !== "ArrowLeft" &&
      key !== "ArrowDown" &&
      key !== "ArrowUp" &&
      key !== "Home" &&
      key !== "End"
    ) {
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const chip = (event.target as Element | null)?.closest?.<HTMLButtonElement>(
      "button[data-tf-chip]",
    );
    const cell = chip?.closest("td");
    const table = chip?.closest("table");
    if (!chip || !cell || !table) return;
    // Spacer rows carry no cells; only data rows take part in grid navigation.
    const rows = Array.from(table.querySelectorAll("tbody > tr[data-window-row]"));
    const rowEl = cell.parentElement;
    const rowIndex = rowEl ? rows.indexOf(rowEl) : -1;
    if (rowIndex < 0) return;
    const cellsOf = (row: Element) =>
      Array.from(row.children).filter((el) => el.tagName === "TD");
    const chipsIn = (td: Element) =>
      Array.from(td.querySelectorAll<HTMLButtonElement>("button[data-tf-chip]"));
    const rowCells = cellsOf(rows[rowIndex]);
    const colIndex = rowCells.indexOf(cell);
    if (colIndex < 0) return;
    const currentChips = chipsIn(cell);
    const chipIndex = currentChips.indexOf(chip);
    if (chipIndex < 0) return;
    const cellAt = (r: number, c: number) => cellsOf(rows[r])?.[c];

    let target: HTMLButtonElement | null = null;
    if (key === "Home" || key === "End") {
      const ordered = key === "Home" ? rowCells : [...rowCells].reverse();
      for (const td of ordered) {
        const chips = chipsIn(td);
        if (chips.length > 0) {
          target = key === "Home" ? chips[0] : chips[chips.length - 1];
          break;
        }
      }
    } else if (key === "ArrowRight" || key === "ArrowLeft") {
      const step = key === "ArrowRight" ? 1 : -1;
      for (let c = colIndex + step; c >= 0 && c < rowCells.length; c += step) {
        const chips = chipsIn(rowCells[c]);
        if (chips.length > 0) {
          target = chips[Math.min(chipIndex, chips.length - 1)];
          break;
        }
      }
    } else if (key === "ArrowDown") {
      if (chipIndex + 1 < currentChips.length) {
        target = currentChips[chipIndex + 1];
      } else {
        for (let r = rowIndex + 1; r < rows.length; r += 1) {
          const td = cellAt(r, colIndex);
          const chips = td ? chipsIn(td) : [];
          if (chips.length > 0) {
            target = chips[0];
            break;
          }
        }
      }
    } else {
      if (chipIndex > 0) {
        target = currentChips[chipIndex - 1];
      } else {
        for (let r = rowIndex - 1; r >= 0; r -= 1) {
          const td = cellAt(r, colIndex);
          const chips = td ? chipsIn(td) : [];
          if (chips.length > 0) {
            target = chips[chips.length - 1];
            break;
          }
        }
      }
    }
    if (target) {
      event.preventDefault();
      target.focus();
    }
  };

  const matrix = () => (
    <Box className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {errorStrip()}
      {toolbarRow()}
      <div
        ref={(el) => (scrollEl = el)}
        data-testid="patterns-tfcolumns-scroll"
        role="region"
        aria-label="All timeframes pattern matrix, scroll for more rows and columns; arrow keys move between pattern chips"
        tabIndex={0}
        onKeyDown={onChipGridKeyDown}
        onScroll={onMatrixScroll}
        className="min-h-0 min-w-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
      >
        <table
          ref={(el) => (tableEl = el)}
          aria-rowcount={state.order.length + 1}
          className="min-w-full border-collapse text-ui-xs"
        >
          <thead>
            <tr>
              <th
                scope="col"
                className="sticky left-0 top-0 z-20 min-w-32 border-fin-border bg-fin-surface px-2 py-1 text-left font-semibold text-fin-text [box-shadow:1px_0_0_0_var(--color-fin-border),inset_0_-1px_0_0_var(--color-fin-border)]"
              >
                Symbol
              </th>
              <For each={visibleTimeframes()}>
                {(timeframe) => (
                  <MatrixHeader
                    timeframe={timeframe}
                    state={state}
                    isDivider={() => dividerTimeframe() === timeframe}
                  />
                )}
              </For>
              {/* Full-width spacer: leftover table width lands here instead
                  of stretching the TF columns (one populated TF otherwise
                  takes the whole remaining width). */}
              <th aria-hidden="true" className="w-full border-b border-fin-border" />
            </tr>
          </thead>
          <tbody>
            <Show when={rowWindow().top > 0}>
              <tr aria-hidden="true" data-testid="patterns-tfwindow-spacer-top">
                <td
                  colSpan={visibleTimeframes().length + 2}
                  style={{ height: `${rowWindow().top}px`, padding: "0", border: "none" }}
                />
              </tr>
            </Show>
            <For each={visibleRows()}>
              {(symbol, index) => (
                <MatrixRow
                  symbol={symbol}
                  state={state}
                  cells={cellSignals}
                  liveCells={() => liveCells()}
                  timeframes={visibleTimeframes()}
                  dividerTimeframe={dividerTimeframe()}
                  activeSymbol={props.activeSymbol}
                  onSelect={props.onSelect}
                  rowIndex={rowWindow().start + index() + 2}
                />
              )}
            </For>
            <Show when={rowWindow().bottom > 0}>
              <tr aria-hidden="true" data-testid="patterns-tfwindow-spacer-bottom">
                <td
                  colSpan={visibleTimeframes().length + 2}
                  style={{ height: `${rowWindow().bottom}px`, padding: "0", border: "none" }}
                />
              </tr>
            </Show>
          </tbody>
        </table>
      </div>
      <Show when={remaining() > 0}>
        <Box className="flex shrink-0 items-center gap-2 px-1 py-1">
          <Button
            size="xs"
            variant="outline"
            onClick={() => setWindowSize((n) => n + ROW_WINDOW_STEP)}
            data-testid="patterns-tfcol-show-more"
          >
            {`Show more rows (${remaining()} more)`}
          </Button>
          <Text size="xs" c="dimmed">
            {rowWindow().start > 0
              ? `${rowWindow().start + 1}–${rowWindow().end} of ${state.order.length} symbols`
              : `${Math.min(windowSize(), state.order.length)} of ${state.order.length} symbols`}
          </Text>
        </Box>
      </Show>
    </Box>
  );

  // Each branch is its own Show: a data refresh no longer re-runs the whole
  // body (the old `body()` read the union length and rebuilt every branch's
  // JSX on each update).
  return (
    <Box className="flex min-h-0 min-w-0 flex-1 flex-col">
      <Show
        when={allFailed()}
        fallback={
          <Show
            when={state.order.length > 0}
            fallback={
              <Show
                when={anyLoading()}
                fallback={
                  <Show
                    when={props.restrictiveEmpty && props.onClearAllFilters}
                    fallback={
                      <Text
                        size="xs"
                        c="dimmed"
                        data-testid="patterns-matrix-all-empty"
                        className="rounded-fin border border-dashed border-fin-border px-2 py-3"
                      >
                        {PATTERNS_EMPTY_COPY}
                      </Text>
                    }
                  >
                    <Box
                      data-testid="patterns-matrix-all-empty"
                      className="flex flex-col items-center justify-center gap-2 rounded-fin border border-dashed border-fin-border px-2 py-3 text-center"
                    >
                      <Text size="xs" c="dimmed">
                        {PATTERNS_EMPTY_COPY}
                      </Text>
                      <Text size="xs" c="dimmed">
                        Filters are hiding every timeframe.
                      </Text>
                      <Button
                        size="xs"
                        variant="subtle"
                        onClick={() => props.onClearAllFilters?.()}
                        data-testid="patterns-matrix-all-empty-clear-all"
                      >
                        Clear all
                      </Button>
                    </Box>
                  </Show>
                }
              >
                <Box
                  data-testid="patterns-matrix-all-loading"
                  role="status"
                  aria-busy="true"
                  aria-label="Loading pattern matrix"
                  className="flex min-h-60 flex-col gap-2 rounded-fin border border-fin-border bg-fin-surface px-2 py-3"
                >
                  <MatrixLoadingSkeleton timeframes={displayTimeframes()} />
                </Box>
              </Show>
            }
          >
            {matrix()}
          </Show>
        }
      >
        {/* No column can render: the per-section errors (with Retry) own the
            surface instead of a blank matrix. */}
        <Box
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1"
          data-testid="patterns-matrix-all-errors"
        >
          {toolbarRow()}
          {errorStrip()}
        </Box>
      </Show>
    </Box>
  );
}
