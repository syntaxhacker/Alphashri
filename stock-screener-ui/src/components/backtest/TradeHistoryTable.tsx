import { createSignal, createMemo, For, onMount, Show } from "solid-js";
import { Text, ActionIcon, Button, Select, SegmentedControl, Stack } from "@/ui";
import { IconX, IconDownload, IconFilterOff, IconChartCandle } from "@/components/common/Icons";
import { BadgeCell, NumCell, TextCell } from "@/components/common/tableCells";
import type { TableColumnDef } from "../common/TanStackTable";
import type { Trade } from "../../types/backtest";
import { formatCurrencyIN, formatDateTimeHuman, formatDuration, getPnLTextColor } from "../../utils/ui-helpers";
import { TINT_LOSS_ROW } from "../../config/colors";
import * as palette from "@/ui/palette";
import { TanStackTable } from "../common/TanStackTable";
import {
  canonicalSide,
  DEFAULT_TRADE_FILTERS,
  filterTrades,
  hasActiveTradeFilters,
  tradeExitReason,
  type TradeFilters,
} from "./tradeFilters";
import { formatPf } from "./BacktestSummary";
import { tradePatternLabel } from "./tradePattern";

/** Backend `net_pnl_pct` only; `null` when absent (renders "—", sorts last). */
export function tradePnlPct(t: Trade): number | null {
  return Number.isFinite(t.net_pnl_pct) ? t.net_pnl_pct : null;
}

/**
 * P&L % on the same basis as the displayed ₹: the stored net percentage when
 * costs are included, the stored gross percentage when they are excluded.
 * Payloads without a gross percentage fall back to the net one; the cell title
 * says which basis is shown instead of silently pairing gross ₹ with net %.
 */
export function tradePnlPctFor(t: Trade, costsIncluded: boolean): number | null {
  if (!costsIncluded && Number.isFinite(t.gross_pnl_pct)) return t.gross_pnl_pct;
  return tradePnlPct(t);
}

/** NSE/BSE index tick size in points (additive index display contract). */
export const INDEX_TICK_SIZE = 0.05;

const INDEX_SYMBOL_RE =
  /^(?:BANKNIFTY|MIDCPNIFTY|FINNIFTY|NIFTY50|NIFTYIT|NIFTYBANK|NIFTYMIDCAP|NIFTY|SENSEX)(?:\d{2}[A-Z]{3}(?:FUT)?|I|FUT|IDX)?$/;

export function isIndexSymbol(symbol: string): boolean {
  const cleaned = String(symbol ?? "")
    .toUpperCase()
    .replace(/^(?:NSE|BSE|NFO|BFO|NSE_FO|BSE_FO)[:_]/, "")
    .replace(/[^A-Z0-9]/g, "");
  return INDEX_SYMBOL_RE.test(cleaned);
}

/** `instrument_kind` wins when present; symbol whitelist is the legacy fallback. */
export function isIndexTrade(t: Trade, symbol = ""): boolean {
  const kind = typeof t.instrument_kind === "string" ? t.instrument_kind.toLowerCase() : "";
  if (kind === "index" || kind === "indices") return true;
  if (kind === "equity" || kind === "stock" || kind === "cash") return false;
  return isIndexSymbol(t.symbol || symbol);
}

const finiteNumberOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

export function tickSizeOf(t: Trade): number {
  const size = finiteNumberOrNull(t.tick_size);
  return size != null && size > 0 ? size : INDEX_TICK_SIZE;
}

function sideSign(t: Trade): 1 | -1 {
  return canonicalSide(t.side) === "SHORT" ? -1 : 1;
}

/** Snap to the instrument's tick grid without binary-float dust (82 × 0.05 → 4.1). */
function quantizePoints(t: Trade, raw: number): number {
  const tick = tickSizeOf(t);
  return Number((Math.round(raw / tick) * tick).toFixed(4));
}

/** Signed index move in the trade's direction, derived from entry→exit when absent. */
export function movePoints(t: Trade): number | null {
  const entry = finiteNumberOrNull(t.entry_price);
  const exit = finiteNumberOrNull(t.exit_price);
  if (entry != null && exit != null) return quantizePoints(t, (exit - entry) * sideSign(t));
  return finiteNumberOrNull(t.points);
}

/** Magnitude of the move in ticks (rounded at the instrument's tick resolution). */
export function moveTicks(t: Trade, points = movePoints(t)): number | null {
  const explicit = finiteNumberOrNull(t.ticks);
  if (explicit != null) return Math.round(Math.abs(explicit));
  if (points == null) return null;
  return Math.round(Math.abs(points) / tickSizeOf(t));
}

/** Signed point distance from entry to a price level (negative = risk for LONG). */
export function levelPoints(t: Trade, price: number | null | undefined): number | null {
  const entry = finiteNumberOrNull(t.entry_price);
  const level = finiteNumberOrNull(price);
  if (entry == null || level == null) return null;
  return quantizePoints(t, (level - entry) * sideSign(t));
}

/** Fixed two-decimal points, ungrouped like prices but without the ₹ sign. */
const formatPoints = (v: number) => {
  const fixed = v.toFixed(2);
  return fixed === "-0.00" ? "0.00" : fixed;
};
const formatSignedPoints = (v: number) => {
  const fixed = formatPoints(v);
  return fixed === "0.00" ? "0.00" : `${v > 0 ? "+" : ""}${fixed}`;
};
const formatTickCount = (v: number) => `${v} ${v === 1 ? "tick" : "ticks"}`;

/**
 * Column-width budget (fixed layout, px). Outcome-first order: #, P&L, P&L %,
 * Side, Pattern and Entry Time sum to 414px, inside the table scrollport at
 * the default 440px rail, so the outcome columns and both identifying columns
 * are visible without horizontal scrolling. Entry/Exit time follows
 * immediately. The full 18–19-column table cannot fit any rail width (max
 * 760px), so the TanStackTable horizontal scroll hint affords the rest.
 */
export const TRADE_HISTORY_MIN_WIDTH = 1354;
export const TRADE_HISTORY_MIN_WIDTH_WITH_LEVEL_LO = 1430;

/**
 * Usable table scrollport at the default 440px rail, measured in the running
 * app: 440 − 1 rail border − 10 rail scrollbar gutter − 2 table border −
 * 10 table scrollbar gutter. Both scroll areas reserve their gutter even
 * without a scrollbar (`scrollbar-gutter: stable`), so this is the width the
 * first-screen column budget must fit.
 */
export const TRADE_HISTORY_VIEWPORT_AT_DEFAULT_RAIL = 417;
export const TRADE_HISTORY_COLUMN_IDS = [
  "#", "net_pnl", "net_pnl_pct", "side", "pattern", "entry_time", "exit_time",
  "exit_reason", "quantity", "entry_price", "level_high", "level_low",
  "exit_price", "gross_pnl", "trading_costs", "cumulative_pnl", "sl_price",
  "tp_price", "hold_duration_minutes",
] as const;

/** Finite hold time in minutes, or null when missing/non-finite (never "0m"). */
export function holdMinutes(t: Trade): number | null {
  const v = t.hold_duration_minutes;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export interface TradeLevel {
  value: number;
  label: string;
}

function firstLevel(candidates: [number | undefined, string][]): TradeLevel | null {
  for (const [value, label] of candidates) {
    if (typeof value === "number" && Number.isFinite(value)) return { value, label };
  }
  return null;
}

/**
 * Level Hi source for one row: ORB high → S/R R1 → 52W high → legacy 52W entry
 * high. The label travels with the value so each cell explains its own number;
 * the header stays neutral because rows may use different sources.
 */
export function levelHigh(t: Trade): TradeLevel | null {
  return firstLevel([
    [t.or_high, "Opening range high"],
    [t.r1, "S/R resistance 1 (R1)"],
    [t["52w_high"], "52-week high"],
    [(t as any)["52w_high_entry"], "52-week entry high"],
  ]);
}

/** Level Lo source for one row: ORB low → S/R S1. */
export function levelLow(t: Trade): TradeLevel | null {
  return firstLevel([
    [t.or_low, "Opening range low"],
    [t.s1, "S/R support 1 (S1)"],
  ]);
}

/** Canonical net for one trade: the ledger passes its cost-aware netOf. */
type TradeNetOf = (t: Trade) => number | null | undefined;

/**
 * Cumulative P&L at each trade's exit, over the FULL trade set in exit order
 * (benchmark P0-4): values stay stable under sort/filter because they are
 * keyed by trade identity, unlike a running sum over displayed rows. `netOf`
 * must be the same canonical net the rows display so Cum never mixes bases.
 */
export function cumulativeByTrade(
  trades: Trade[],
  netOf: TradeNetOf = (t) => t.net_pnl,
): Map<Trade, number> {
  // Decorate once: the exit key is read per trade, not twice per comparison,
  // and no second array of trade references is allocated. The index tie-break
  // keeps the sort stable (same exit time → original order).
  const byExit = trades.map((trade, index) => ({
    trade,
    index,
    at: trade.exit_time || trade.entry_time || "",
  }));
  byExit.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.index - b.index));
  const out = new Map<Trade, number>();
  let running = 0;
  for (const { trade } of byExit) {
    const v = netOf(trade);
    running += Number.isFinite(v) ? (v as number) : 0;
    out.set(trade, running);
  }
  return out;
}

type SortableTradeValue = number | string | null | undefined;

function tradeSortValue(
  trade: Trade,
  column: string,
  netOf: TradeNetOf = (t) => t.net_pnl,
): SortableTradeValue {
  switch (column) {
    case "entry_time": return trade.entry_time || "";
    case "exit_time": return trade.exit_time || "";
    case "side": return canonicalSide(trade.side);
    case "quantity": return trade.quantity;
    case "entry_price": return trade.entry_price;
    case "exit_price": return trade.exit_price;
    case "level_high": return levelHigh(trade)?.value ?? null;
    case "level_low": return levelLow(trade)?.value ?? null;
    case "net_pnl": return netOf(trade) ?? null;
    case "net_pnl_pct": return tradePnlPct(trade);
    case "gross_pnl": return trade.gross_pnl;
    case "trading_costs": return trade.trading_costs;
    case "sl_price": return trade.sl_price ?? null;
    case "tp_price": return trade.tp_price ?? null;
    case "hold_duration_minutes": return holdMinutes(trade);
    case "exit_reason": return tradeExitReason(trade);
    case "pattern": return tradePatternLabel(trade);
    default: return 0; // unknown column → all values equal → stable original order
  }
}

function compareTradeValues(aVal: SortableTradeValue, bVal: SortableTradeValue, direction: "asc" | "desc"): number {
  const desc = direction === "desc";

  if (typeof aVal !== "string" && typeof bVal !== "string") {
    // Numeric metrics: missing/NaN trail in both directions so a null never reads
    // as zero (worst for signed P&L, mid-pack for prices) — matches the shared tables.
    const aMissing = aVal === null || aVal === undefined || (typeof aVal === "number" && Number.isNaN(aVal));
    const bMissing = bVal === null || bVal === undefined || (typeof bVal === "number" && Number.isNaN(bVal));
    if (aMissing || bMissing) {
      if (aMissing && bMissing) return 0;
      return aMissing ? 1 : -1;
    }
    return desc ? (bVal as number) - (aVal as number) : (aVal as number) - (bVal as number);
  }

  // Text columns keep the original localeCompare order, including empty-string placement.
  const aStr = typeof aVal === "string" ? aVal : String(aVal ?? "");
  const bStr = typeof bVal === "string" ? bVal : String(bVal ?? "");
  return desc ? bStr.localeCompare(aStr) : aStr.localeCompare(bStr);
}

/**
 * The single sort used by both the external helper and the table-header path.
 * `cum` lets the table sort by the FULL-set cumulative map it displays, so
 * ordering stays consistent with the on-screen Cum. P&L values under filters;
 * omitted, cumulative is computed over `rows` themselves.
 */
export function sortTradeRows(
  rows: Trade[],
  column: string,
  direction: "asc" | "desc",
  cum?: Map<Trade, number>,
  netOf?: TradeNetOf,
): Trade[] {
  if (column === "cumulative_pnl") {
    const cumMap = cum ?? cumulativeByTrade(rows, netOf);
    return [...rows].sort((a, b) =>
      compareTradeValues(cumMap.get(a) ?? null, cumMap.get(b) ?? null, direction),
    );
  }
  return [...rows].sort((a, b) =>
    compareTradeValues(tradeSortValue(a, column, netOf), tradeSortValue(b, column, netOf), direction),
  );
}

export function sortTrades(trades: Trade[], column: string, direction: "asc" | "desc"): Trade[] {
  return sortTradeRows(trades, column, direction);
}

/**
 * One ₹ formatter for summary values (P&L, expectancy, avg win/loss, Cum):
 * the shared Indian-grouped number formatter with up to two decimals, so
 * ₹3,988 keeps its separators and ₹-4.2 is never rounded to ₹-4. A value that
 * rounds to zero never renders its minus sign.
 */
const formatInr = (value: number) => {
  const grouped = formatCurrencyIN(value);
  return `₹${grouped === "-0" ? "0" : grouped}`;
};

/** Prices keep a fixed two decimals (legacy INR spec output, ungrouped). */
const formatPrice = (value: number) => {
  const fixed = value.toFixed(2);
  return `₹${fixed === "-0.00" ? "0.00" : fixed}`;
};

/** Signed percentage: the sign carries the P&L direction. */
const formatPct = (value: number) => {
  const fixed = value.toFixed(2);
  if (fixed === "0.00" || fixed === "-0.00") return "0.00%";
  return `${value > 0 ? "+" : ""}${fixed}%`;
};

/** Exit reason stays semantic; unknown reasons fall back to the neutral tone. */
const EXIT_REASON_TONE: Record<string, string> = {
  TP: "success",
  SL: "error",
  TRAILING_STOP: "warning",
};
const exitReasonTone = (reason: string) => EXIT_REASON_TONE[reason] ?? "secondary";

type HeaderAlign = "start" | "center" | "end";

// Full class strings so Tailwind sees them: the th already sets text-align
// from `meta.align`, this keeps the label on the same edge as its values and
// the sort arrow on the other side.
const HEADER_JUSTIFY: Record<HeaderAlign, string> = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
};

function header(label: string, align: HeaderAlign, title?: string) {
  return () => (
    <div class={`flex min-w-0 items-center ${HEADER_JUSTIFY[align]}`}>
      {/* The th owns a fixed width; without this clip a long label paints over
          its neighbours ("QTY" + "ENTRY PRICE"). The full text stays in the
          title, so an ellipsized header is never ambiguous. */}
      <span class="min-w-0 truncate" title={title ?? label}>{label}</span>
    </div>
  );
}

const SECTION_STYLE = {
  flex: "0 0 auto",
  "border-bottom": `1px solid ${palette.BORDER_COLOR}`,
} as const;

/** One label/value pair in the filtered summary strip. */
function Stat(props: { label: string; value: string; testId: string; title?: string; tone?: string }) {
  return (
    <div class="flex items-baseline gap-1 whitespace-nowrap">
      <Text size="xs" c="dimmed" class="whitespace-nowrap" title={props.title}>
        {props.label}
      </Text>
      <Text size="sm" fw={700} c={props.tone} data-testid={props.testId} class="font-mono tabular-nums whitespace-nowrap">
        {props.value}
      </Text>
    </div>
  );
}

/** Display string for an arbitrary extra trade field; objects are not dumped. */
function detailValue(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (Array.isArray(value)) {
    const parts = value.map(detailValue).filter((v): v is string => v !== null);
    return parts.length ? parts.join(", ") : null;
  }
  return null;
}

// Keys rendered by the explicit detail fields below; everything else the trade
// carries (strategy extras, backend additions) follows generically.
const DETAIL_CONSUMED_KEYS = new Set([
  "side", "entry_time", "exit_time", "date", "quantity", "entry_price", "exit_price",
  "net_pnl", "net_pnl_pct", "gross_pnl", "gross_pnl_pct", "trading_costs",
  "sl_price", "tp_price", "hold_duration_minutes", "exit_reason",
  "pattern_id", "pattern_name", "matched_patterns", "matched_pattern_names", "match_mode",
  "or_high", "or_low", "r1", "s1", "52w_high", "52w_high_entry", "notes",
  "capital", "instrument_kind", "symbol", "tick_size", "points", "ticks", "lots",
  "lot_size", "sl_points", "tp_points",
]);

/**
 * The expanded trade: every field the compact columns cannot fit (full
 * timestamps, SL/TP, costs, reason, notes, level sources) plus whatever else
 * the payload carries. The chart zoom stays reachable from here, one action
 * away from the row it belongs to.
 */
function TradeDetail(props: {
  trade: Trade;
  number: number;
  net: number | null;
  cum: number;
  index: boolean;
  capital?: number | null;
  onZoom: () => void;
}) {
  const fields = createMemo(() => {
    const t = props.trade as Trade & Record<string, unknown>;
    const isIdx = props.index;
    const tickSize = tickSizeOf(t);
    const rows: { field: string; label: string; value: string }[] = [];
    const add = (field: string, label: string, value: string | null | undefined) => {
      if (value === null || value === undefined || value === "") return;
      rows.push({ field, label, value });
    };
    const money = (v: unknown, format: (n: number) => string = formatPrice) =>
      typeof v === "number" && Number.isFinite(v) ? format(v) : null;
    const ptsFormat = isIdx ? formatPoints : formatPrice;
    const levelTickText = (points: number | null) =>
      points == null ? "" : ` (${formatTickCount(Math.round(Math.abs(points) / tickSize))})`;
    add("number", "#", String(props.number));
    add("side", "Side", canonicalSide(t.side));
    add("pattern", "Pattern", tradePatternLabel(t));
    add("entry_time", "Entry", formatDateTimeHuman(t.entry_time));
    add("exit_time", "Exit", formatDateTimeHuman(t.exit_time));
    add("date", "Date", detailValue(t.date));
    if (isIdx) {
      const lots = finiteNumberOrNull(t.lots);
      add("quantity", lots != null ? "Units" : "Index units", detailValue(t.quantity));
      add("lots", "Lots", detailValue(lots));
      add("lot_size", "Lot size", finiteNumberOrNull(t.lot_size) != null ? `${t.lot_size} units/lot` : null);
    } else {
      add("quantity", "Shares", detailValue(t.quantity));
    }
    add("capital", "Capital", money(t.capital ?? props.capital, formatInr));
    add("entry_price", isIdx ? "Entry pts" : "Entry ₹", money(t.entry_price, ptsFormat));
    add("exit_price", isIdx ? "Exit pts" : "Exit ₹", money(t.exit_price, ptsFormat));
    add("net_pnl", "P&L", props.net != null ? formatInr(props.net) : null);
    add("net_pnl_pct", "P&L %", money(tradePnlPct(t), formatPct));
    add("gross_pnl", "Gross", money(t.gross_pnl, formatInr));
    add("gross_pnl_pct", "Gross %", money(t.gross_pnl_pct, formatPct));
    add("trading_costs", "Costs", money(t.trading_costs));
    add("cumulative_pnl", "Cum.", formatInr(props.cum));
    add("sl_price", isIdx ? "SL pts" : "SL ₹", money(t.sl_price, ptsFormat));
    add("tp_price", isIdx ? "TP pts" : "TP ₹", money(t.tp_price, ptsFormat));
    if (isIdx) {
      const pts = movePoints(t);
      const ticks = moveTicks(t, pts);
      const entry = finiteNumberOrNull(t.entry_price);
      const exit = finiteNumberOrNull(t.exit_price);
      add(
        "points",
        "Points",
        pts != null
          ? `${formatSignedPoints(pts)} pts${entry != null && exit != null ? ` (${formatPoints(entry)} → ${formatPoints(exit)})` : ""}`
          : null,
      );
      add("ticks", "Ticks", ticks != null ? `${formatTickCount(ticks)} @ ${tickSize} pts/tick` : null);
      add("tick_size", "Tick size", finiteNumberOrNull(t.tick_size) != null ? `${tickSize} pts` : null);
      const risk = finiteNumberOrNull(t.sl_points) ?? levelPoints(t, finiteNumberOrNull(t.sl_price));
      const reward = finiteNumberOrNull(t.tp_points) ?? levelPoints(t, finiteNumberOrNull(t.tp_price));
      add("sl_points", "Risk pts", risk != null ? `${formatSignedPoints(risk)} pts${levelTickText(risk)}` : null);
      add("tp_points", "Reward pts", reward != null ? `${formatSignedPoints(reward)} pts${levelTickText(reward)}` : null);
    }
    add("hold_duration_minutes", "Hold", (() => {
      const hold = holdMinutes(t);
      return hold != null ? `${formatDuration(hold)} (${hold}m)` : null;
    })());
    add("exit_reason", "Reason", tradeExitReason(t));
    const hi = levelHigh(t);
    add("level_high", "Level Hi", hi ? `${formatPrice(hi.value)} (${hi.label})` : null);
    const lo = levelLow(t);
    add("level_low", "Level Lo", lo ? `${formatPrice(lo.value)} (${lo.label})` : null);
    add("notes", "Notes", detailValue(t.notes));
    for (const key of Object.keys(t)) {
      if (DETAIL_CONSUMED_KEYS.has(key)) continue;
      add(key, key, detailValue(t[key]));
    }
    return rows;
  });

  return (
    <div
      class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-2 py-1"
      data-testid={`trade-detail-${props.number}`}
    >
      <For each={fields()}>
        {(f) => (
          <span class="inline-flex items-baseline gap-1 whitespace-nowrap" data-field={f.field}>
            <Text size="xs" c="dimmed">{f.label}</Text>
            <Text size="xs" class="font-mono tabular-nums">{f.value}</Text>
          </span>
        )}
      </For>
      <Button
        size="xs"
        variant="subtle"
        color="secondary"
        className="shrink-0"
        onClick={props.onZoom}
        leftSection={<IconChartCandle size={12} />}
        data-testid={`trade-detail-zoom-${props.number}`}
        title="Show this trade on the chart"
      >
        Chart
      </Button>
    </div>
  );
}

/**
 * Empty ledger body for the stage layout. A stage mounts its body only when it
 * activates, so mounting IS activation: the message container takes focus
 * (tabIndex -1) and the next Tab reaches the optional symbol action instead of
 * leaving the stage for the rail.
 */
function TradeHistoryEmpty(props: { symbol: string; onPickSymbol?: () => void }) {
  let container: HTMLDivElement | undefined;
  onMount(() => container?.focus());
  return (
    <div
      ref={(el: HTMLDivElement | undefined) => {
        container = el;
      }}
      tabIndex={-1}
      class="flex flex-col items-start gap-2 p-4 outline-none"
      data-testid="trade-history-empty"
    >
      <Text size="xs" c="dimmed">No trades for {props.symbol}.</Text>
      <Show when={props.onPickSymbol}>
        <Button
          size="xs"
          variant="subtle"
          color="secondary"
          onClick={() => props.onPickSymbol?.()}
          data-testid="trade-history-pick-symbol"
        >
          Pick another symbol
        </Button>
      </Show>
    </div>
  );
}

interface TradeHistoryTableProps {
  symbol: string;
  trades: Trade[];
  sortColumn: string;
  sortDirection: "asc" | "desc";
  onSort: (column: string) => void;
  /** Called with the 1-based trade number (stable across sorting). */
  onRowClick: (tradeNumber: number) => void;
  onClose: () => void;
  /**
   * Optional next action for the empty body (no trades): a symbol picker is
   * only reachable when the host can navigate to it, so the action renders
   * only when this is provided.
   */
  onPickSymbol?: () => void;
  /** Optional controlled filter state — when omitted the table manages its own. */
  filters?: TradeFilters;
  onFiltersChange?: (filters: TradeFilters) => void;
  /**
   * Whether costs are part of the displayed P&L (the BacktestPage cost
   * toggle). Defaults to true so legacy callers keep the stored, cost-inclusive
   * net. When false every P&L surface uses gross instead.
   */
  includeCosts?: boolean;
  /** Optional run capital in ₹ when the trades themselves do not carry `capital`. */
  capital?: number | null;
}

export function TradeHistoryTable(props: TradeHistoryTableProps) {
  const [internalFilters, setInternalFilters] = createSignal<TradeFilters>(DEFAULT_TRADE_FILTERS);
  const isControlled = () => props.filters !== undefined;
  const active = () => (isControlled() ? props.filters! : internalFilters());
  const setFilters = (next: TradeFilters) => {
    if (!isControlled()) setInternalFilters(next);
    props.onFiltersChange?.(next);
  };
  const sideFilter = () => active().side;
  const resultFilter = () => active().result;
  const reasonFilter = () => active().reason;

  const safeTrades = () => props.trades ?? [];
  const costsIncluded = () => props.includeCosts !== false;
  const indexTrade = (t: Trade) => isIndexTrade(t, props.symbol);
  const isIndexView = createMemo(() => {
    const trades = safeTrades();
    return trades.length > 0 && trades.every(indexTrade);
  });
  const hasLots = createMemo(() => safeTrades().some((t) => finiteNumberOrNull(t.lots) != null));
  const capitalOf = (t: Trade): number | null =>
    finiteNumberOrNull(t.capital) ?? finiteNumberOrNull(props.capital);

  /**
   * One canonical per-trade net for rows, strip, filters, Cum and CSV:
   * gross − costs when costs are included, gross when they are excluded.
   * Legacy payloads without a gross fall back to the stored net.
   */
  const netOf = (t: Trade): number | null => {
    const gross = Number.isFinite(t.gross_pnl) ? t.gross_pnl : null;
    const storedNet = Number.isFinite(t.net_pnl) ? t.net_pnl : null;
    if (gross === null) return storedNet;
    const costs = Number.isFinite(t.trading_costs) ? t.trading_costs : 0;
    return gross - (costsIncluded() ? costs : 0);
  };

  // Array equality: a new trades identity with the same exit reasons must not
  // hand the Select a fresh options array (and re-render it on every poll).
  const reasons = createMemo(
    () => Array.from(new Set(safeTrades().map((t) => tradeExitReason(t)))).sort(),
    undefined,
    { equals: (a, b) => a.length === b.length && a.every((value, i) => value === b[i]) },
  );

  const filteredTrades = createMemo(() =>
    filterTrades(safeTrades(), active(), netOf, costsIncluded() ? "costs" : "gross"),
  );

  const firstCapital = createMemo(() => {
    for (const t of filteredTrades()) {
      const c = capitalOf(t);
      if (c != null) return c;
    }
    return finiteNumberOrNull(props.capital);
  });

  const indexPointsSummary = createMemo(() => {
    if (!isIndexView()) return null;
    let points = 0;
    let ticks = 0;
    let count = 0;
    for (const t of filteredTrades()) {
      const p = movePoints(t);
      if (p == null) continue;
      points += p;
      ticks += moveTicks(t, p) ?? 0;
      count++;
    }
    return count > 0 ? { points: Number(points.toFixed(4)), ticks } : null;
  });

  const filtersActive = () => hasActiveTradeFilters(active());

  /** Human summary of the narrowing dimensions, for count/empty-state hints. */
  const activeFilterSummary = () => {
    const parts: string[] = [];
    if (sideFilter() !== "ALL") parts.push(`side ${sideFilter().toLowerCase()}`);
    if (resultFilter() !== "ALL") parts.push(resultFilter() === "WIN" ? "winners" : "losers");
    if (reasonFilter() !== "ALL") parts.push(`exit ${reasonFilter()}`);
    return parts.join(" · ");
  };

  const countTitle = () => {
    const base = `${filteredTrades().length} of ${props.trades.length} trades shown`;
    return filtersActive() ? `${base} · ${activeFilterSummary()}` : base;
  };

  const summary = createMemo(() => {
    const trades = filteredTrades();
    // One pass for P&L, wins, losses and the profit/loss split. A missing P&L
    // contributes nothing (the row itself renders "—"): never let one legacy
    // payload turn the whole summary into ₹NaN.
    let pnl = 0;
    let wins = 0;
    let losses = 0;
    let grossProfit = 0;
    let grossLossAbs = 0;
    for (const t of trades) {
      const v = netOf(t) ?? 0;
      pnl += v;
      if (v > 0) {
        wins++;
        grossProfit += v;
      } else if (v < 0) {
        losses++;
        grossLossAbs -= v;
      }
    }
    const decided = wins + losses;
    // No decided trades is not a 0% win rate: show the missing-value dash.
    const winRate = decided > 0 ? `${((wins / decided) * 100).toFixed(1)}%` : "—";
    // PF over the filtered set: null (∞) when profits but no losses, undefined (—) when neither.
    const pf: number | null | undefined =
      grossLossAbs > 0 ? grossProfit / grossLossAbs : grossProfit > 0 ? null : undefined;
    return {
      count: trades.length,
      totalPnl: pnl,
      wins,
      losses,
      decided,
      winRate,
      pf,
      expectancy: trades.length > 0 ? pnl / trades.length : null,
      avgWin: wins > 0 ? grossProfit / wins : null,
      avgLoss: losses > 0 ? -grossLossAbs / losses : null,
    };
  });

  // Column presence is chosen from any row having the field, never from one
  // row's family: a 52W trade must not hide another row's ORB/S-R low. A memo
  // keeps `columns` depending on this boolean, not on the trades identity.
  const hasLevelLow = createMemo(() => safeTrades().some((t) => levelLow(t) !== null));

  // Stable 1-based trade numbers (original order) and the exit-order cumulative
  // map share one derivation per trades identity. The numbering Map keyed by the
  // trade object avoids `indexOf` stale-closure bugs when the list identity
  // changes; the cumulative pass sorts decorated exit keys once.
  const tradeLedger = createMemo(() => {
    const trades = safeTrades();
    const numberByTrade = new Map<Trade, number>();
    for (let i = 0; i < trades.length; i++) numberByTrade.set(trades[i], i + 1);
    return { numberByTrade, cumByTrade: cumulativeByTrade(trades, netOf) };
  });
  const numberOf = (trade: Trade) => tradeLedger().numberByTrade.get(trade) ?? 1;

  const cumOf = (trade: Trade) => tradeLedger().cumByTrade.get(trade) ?? 0;

  // Row keyboard navigation (Arrow/Home/End, roving tab stop, Enter/Space
  // activation) is owned by the shared table renderer. This component only
  // expands a trade's detail: Enter/Space/click activate the row, Escape
  // collapses it again.
  //
  // Expansion is this component's own state, keyed by the stable trade number,
  // so Escape can collapse and refocus deterministically. The shared table
  // reads it through `initialState.expanded` (its only prop-level expansion
  // input - the toggle itself lives in cell context).
  const [expandedTrades, setExpandedTrades] = createSignal<ReadonlySet<number>>(new Set<number>());
  const isTradeExpanded = (trade: Trade) => expandedTrades().has(numberOf(trade));
  const toggleTradeExpanded = (trade: Trade) => {
    const n = numberOf(trade);
    setExpandedTrades((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });
  };
  const expandedState = createMemo(() => {
    const record: Record<string, boolean> = {};
    for (const n of expandedTrades()) record[String(n)] = true;
    return record;
  });

  /**
   * Escape collapses every expanded trade detail and returns focus to the row
   * it belonged to (the detail's own action may have held focus). No other
   * shortcut is handled here - the shared table owns row navigation.
   */
  const onPanelKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    const expanded = expandedTrades();
    if (expanded.size === 0) return;
    event.preventDefault();
    const focusedRow = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>(
      "tr[data-trade-number]",
    );
    const focusedNumber = focusedRow ? Number(focusedRow.getAttribute("data-trade-number")) : NaN;
    const target = Number.isFinite(focusedNumber) && expanded.has(focusedNumber)
      ? focusedNumber
      : (expanded.values().next().value as number);
    setExpandedTrades(new Set<number>());
    (event.currentTarget as HTMLElement)
      .querySelector<HTMLElement>(`tr[data-trade-number="${target}"]`)
      ?.focus();
  };

  /**
   * Closing unmounts the focused button (and this table), which would drop
   * focus to <body>. Hand it to the panel toggle that reopens the section.
   */
  const handleClose = () => {
    props.onClose();
    document.querySelector<HTMLElement>('[data-testid="panel-toggle-trades"]')?.focus();
  };

  /**
   * Clearing filters unmounts the clear control (and the empty-state action),
   * so focus is moved deliberately: the side filter's first segment, or the
   * first trade row when the table is back.
   */
  const resetFilters = (from?: Element | null) => {
    const panel = from?.closest?.('[data-testid="trade-history-panel"]') ?? null;
    setFilters(DEFAULT_TRADE_FILTERS);
    const scope: ParentNode = panel ?? document;
    const target =
      scope.querySelector<HTMLElement>('[data-testid="filter-side"] button[data-value]') ??
      scope.querySelector<HTMLElement>('tbody tr[data-row="stock"]');
    target?.focus();
  };

  const exportCsv = () => {
    const additive = firstCapital() != null || safeTrades().some(indexTrade);
    const headers = [
      "#", "Entry Time", "Exit Time", "Side", "Pattern", "Qty", "Entry Price", "Level Hi", "Level Lo", "Exit Price", "P&L", "P&L %", "Gross P&L", "Costs", "Cum. P&L", "SL Price", "TP Price", "Hold (min)", "Type",
      ...(additive ? ["Capital", "Instrument", "Lots", "Points", "Ticks", "SL Points", "TP Points"] : []),
    ];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [headers.join(",")];
    // The table's TanStack header sort owns the on-screen order; the export
    // reproduces it on demand with the shared helper instead of keeping a
    // second, always-on sorted copy of the ledger.
    const rowsInDisplayOrder = sortTradeRows(
      filteredTrades(), props.sortColumn, props.sortDirection, tradeLedger().cumByTrade, netOf,
    );
    for (const t of rowsInDisplayOrder) {
      const levelHi = levelHigh(t);
      const levelLo = levelLow(t);
      const pct = tradePnlPctFor(t, costsIncluded());
      const net = netOf(t);
      const costs = Number.isFinite(t.trading_costs) ? t.trading_costs : null;
      lines.push([
        numberOf(t), t.entry_time, t.exit_time, (t as any).side ?? "LONG",
        tradePatternLabel(t), t.quantity,
        t.entry_price, levelHi?.value ?? "", levelLo?.value ?? "", t.exit_price, net ?? "",
        pct != null ? pct.toFixed(2) : "",
        Number.isFinite(t.gross_pnl) ? t.gross_pnl : "",
        // Costs are part of the export only when they are part of the P&L;
        // otherwise the column is an explicit 0, never the stored figure.
        costsIncluded() ? costs ?? "" : 0,
        cumOf(t), t.sl_price ?? "", t.tp_price ?? "",
        // Missing hold time stays empty: a machine 0 would read as "exited instantly".
        holdMinutes(t) ?? "", tradeExitReason(t),
        ...(additive ? [
          capitalOf(t) ?? "",
          indexTrade(t) ? "index" : "equity",
          finiteNumberOrNull(t.lots) ?? "",
          indexTrade(t) ? movePoints(t) ?? "" : "",
          indexTrade(t) ? moveTicks(t) ?? "" : "",
          indexTrade(t) ? finiteNumberOrNull(t.sl_points) ?? levelPoints(t, finiteNumberOrNull(t.sl_price)) ?? "" : "",
          indexTrade(t) ? finiteNumberOrNull(t.tp_points) ?? levelPoints(t, finiteNumberOrNull(t.tp_price)) ?? "" : "",
        ] : []),
      ].map(esc).join(","));
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${props.symbol}_trades.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const columns = createMemo<TableColumnDef<Trade>[]>(() => {
    const cols: TableColumnDef<Trade>[] = [
      {
        id: "#",
        size: 30,
        header: header("#", "end", "Trade number (stable across sorting)"),
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => <NumCell value={numberOf(row.original)} tone="dimmed" />,
      },
      {
        id: "pattern",
        accessorFn: (t: Trade) => tradeSortValue(t, "pattern"),
        size: 60,
        header: header("Pattern", "start"),
        meta: { align: "left" },
        cell: ({ row }) => {
          const label = tradePatternLabel(row.original);
          return (
            <TextCell
              value={label}
              fw={500}
              title={label || undefined}
              testId={`trade-pattern-${numberOf(row.original)}`}
            />
          );
        },
      },
      {
        id: "entry_time",
        size: 136,
        header: header("Entry Time", "start"),
        accessorKey: "entry_time",
        meta: { align: "left" },
        cell: ({ row }) => {
          const when = formatDateTimeHuman(row.original.entry_time);
          return (
            <div class="flex min-w-0 items-center justify-start">
              <TextCell value={when} mono title={when} />
            </div>
          );
        },
      },
      {
        id: "exit_time",
        size: 148,
        header: header("Exit Time", "start"),
        accessorKey: "exit_time",
        meta: { align: "left" },
        cell: ({ row }) => {
          const when = formatDateTimeHuman(row.original.exit_time);
          return (
            <div class="flex min-w-0 items-center justify-start">
              <TextCell value={when} mono title={when} />
            </div>
          );
        },
      },
      {
        id: "side",
        accessorFn: (t: Trade) => tradeSortValue(t, "side"),
        size: 64,
        header: header("Side", "center"),
        meta: { align: "center" },
        cell: ({ row }) => {
          const side = canonicalSide(row.original.side);
          return (
            <Text size="xs" c={side === "LONG" ? "success" : "error"} span>
              {side}
            </Text>
          );
        },
      },
      {
        id: "quantity",
        accessorFn: (t: Trade) => tradeSortValue(t, "quantity"),
        size: 44,
        header: isIndexView()
          ? header(hasLots() ? "Lots" : "Qty", "end", hasLots() ? "Index lots (not shares)" : "Index quantity / units (not shares)")
          : header("Qty", "end", "Quantity"),
        meta: { align: "right" },
        cell: ({ row }) => {
          const t = row.original;
          if (indexTrade(t)) {
            const lots = finiteNumberOrNull(t.lots);
            return (
              <NumCell
                value={lots ?? t.quantity}
                title={
                  lots != null
                    ? `${lots} lots (${t.quantity} index units)`
                    : `${t.quantity} index units (lots unavailable)`
                }
              />
            );
          }
          return <NumCell value={t.quantity} title={`${t.quantity} shares`} />;
        },
      },
      {
        id: "entry_price",
        accessorFn: (t: Trade) => tradeSortValue(t, "entry_price"),
        size: 76,
        header: header("Entry Price", "end", isIndexView() ? "Entry price (index points)" : undefined),
        meta: { align: "right" },
        cell: ({ row }) => {
          const t = row.original;
          return indexTrade(t)
            ? <NumCell value={t.entry_price} format={formatPoints} title={`Entry: ${formatPoints(t.entry_price)} pts`} />
            : <NumCell value={t.entry_price} format={formatPrice} />;
        },
      },
      {
        id: "level_high",
        accessorFn: (t: Trade) => tradeSortValue(t, "level_high"),
        size: 76,
        header: header("Level Hi", "end", "Level high (opening range, S/R or 52-week)"),
        meta: { align: "right" },
        cell: ({ row }) => {
          const level = levelHigh(row.original);
          return (
            <NumCell
              value={level?.value ?? null}
              format={formatPrice}
              title={level ? `${level.label}: ${formatPrice(level.value)}` : undefined}
            />
          );
        },
      },
    ];

    if (hasLevelLow()) {
      cols.push({
        id: "level_low",
        accessorFn: (t: Trade) => tradeSortValue(t, "level_low"),
        size: 76,
        header: header("Level Lo", "end", "Level low (opening range or S/R)"),
        meta: { align: "right" },
        cell: ({ row }) => {
          const level = levelLow(row.original);
          return (
            <NumCell
              value={level?.value ?? null}
              format={formatPrice}
              title={level ? `${level.label}: ${formatPrice(level.value)}` : undefined}
            />
          );
        },
      });
    }

    cols.push(
      {
        id: "exit_price",
        accessorFn: (t: Trade) => tradeSortValue(t, "exit_price"),
        size: 76,
        header: header("Exit Price", "end", isIndexView() ? "Exit price (index points)" : undefined),
        meta: { align: "right" },
        cell: ({ row }) => {
          const t = row.original;
          if (!indexTrade(t)) return <NumCell value={t.exit_price} format={formatPrice} />;
          const pts = movePoints(t);
          const ticks = moveTicks(t, pts);
          return (
            <NumCell
              value={t.exit_price}
              format={formatPoints}
              title={
                pts != null
                  ? `Exit: ${formatPoints(t.exit_price)} pts · ${formatSignedPoints(pts)} pts (${formatTickCount(ticks ?? 0)})`
                  : `Exit: ${formatPoints(t.exit_price)} pts`
              }
            />
          );
        },
      },
      {
        id: "net_pnl",
        accessorFn: (t: Trade) => tradeSortValue(t, "net_pnl", netOf),
        size: 72,
        header: header(
          "P&L",
          "end",
          costsIncluded() ? "Net P&L after costs" : "Gross P&L (costs excluded)",
        ),
        meta: { align: "right" },
        cell: ({ row }) => {
          const val = netOf(row.original);
          if (val === null || !Number.isFinite(val)) {
            return (
              <div class="flex items-center justify-end">
                <NumCell value={null} tone="dimmed" />
              </div>
            );
          }
          return (
            <div class="flex items-center justify-end">
              {/* data-pnl-sign is the semantic contract tests and styling read; NumCell has no slot for it. */}
              <Text
                span
                fw={600}
                c={getPnLTextColor(val, { neutralZero: true })}
                class="font-mono tabular-nums"
                title={`${costsIncluded() ? "Net" : "Gross"} P&L: ${formatInr(val)}`}
                data-pnl-sign={val > 0 ? "pos" : val < 0 ? "neg" : "flat"}
              >
                {formatInr(val)}
              </Text>
            </div>
          );
        },
      },
      {
        id: "net_pnl_pct",
        accessorFn: (t: Trade) => tradePnlPctFor(t, costsIncluded()),
        size: 52,
        header: header("%", "end", costsIncluded() ? "Net P&L %" : "P&L % (gross basis)"),
        meta: { align: "right" },
        cell: ({ row }) => {
          const pct = tradePnlPctFor(row.original, costsIncluded());
          return (
            <NumCell
              value={pct}
              signed
              tone={pct == null ? "dimmed" : undefined}
              format={formatPct}
              title={
                costsIncluded()
                  ? "Net P&L %"
                  : Number.isFinite(row.original.gross_pnl_pct)
                    ? "Gross P&L %"
                    : "Net P&L % (cost-inclusive; no gross % in this payload)"
              }
            />
          );
        },
      },
      {
        id: "gross_pnl",
        accessorFn: (t: Trade) => tradeSortValue(t, "gross_pnl"),
        size: 76,
        header: header("Gross", "end", "Gross P&L before costs"),
        meta: { align: "right" },
        cell: ({ row }) => (
          <NumCell
            value={row.original.gross_pnl}
            signed
            format={formatInr}
            testId={`trade-gross-${numberOf(row.original)}`}
          />
        ),
      },
      {
        id: "trading_costs",
        accessorFn: (t: Trade) => tradeSortValue(t, "trading_costs"),
        size: 64,
        header: header(
          "Costs",
          "end",
          costsIncluded() ? "Trading costs" : "Trading costs (excluded from P&L)",
        ),
        meta: { align: "right" },
        cell: ({ row }) => (
          <NumCell
            // Costs excluded from the P&L read as an explicit 0, never the
            // stored figure; a missing cost with costs on stays a dash.
            value={
              costsIncluded()
                ? Number.isFinite(row.original.trading_costs)
                  ? row.original.trading_costs
                  : null
                : 0
            }
            tone="dimmed"
            format={formatPrice}
            title={costsIncluded() ? "Trading costs" : "Costs excluded from P&L"}
            testId={`trade-costs-${numberOf(row.original)}`}
          />
        ),
      },
      {
        id: "cumulative_pnl",
        size: 88,
        header: header(
          "Cum. P&L",
          "end",
          costsIncluded()
            ? "Cumulative net P&L at exit (all trades, exit order)"
            : "Cumulative gross P&L at exit (costs excluded, all trades, exit order)",
        ),
        accessorFn: (t: Trade) => cumOf(t),
        meta: { align: "right" },
        cell: ({ row }) => (
          <div class="flex items-center justify-end">
            <NumCell
              value={cumOf(row.original)}
              fw={600}
              signed
              format={formatInr}
              testId={`trade-cum-${numberOf(row.original)}`}
            />
          </div>
        ),
      },
      {
        id: "sl_price",
        accessorFn: (t: Trade) => tradeSortValue(t, "sl_price"),
        size: 68,
        header: header(isIndexView() ? "SL pts" : "SL ₹", "end", isIndexView() ? "Stop-loss in index points" : "Stop-loss price"),
        meta: { align: "right" },
        cell: ({ row }) => {
          const t = row.original;
          const val = t.sl_price;
          if (val == null) return <NumCell value={null} tone="dimmed" />;
          if (indexTrade(t)) {
            const pts = finiteNumberOrNull(t.sl_points) ?? levelPoints(t, val);
            return (
              <NumCell
                value={val}
                tone="error"
                format={formatPoints}
                title={`Stop-loss: ${formatPoints(val)} pts${pts != null ? ` (${formatSignedPoints(pts)} pts from entry)` : ""}`}
                testId={`trade-sl-${numberOf(t)}`}
              />
            );
          }
          return <NumCell value={val} tone="error" format={formatPrice} testId={`trade-sl-${numberOf(t)}`} />;
        },
      },
      {
        id: "tp_price",
        accessorFn: (t: Trade) => tradeSortValue(t, "tp_price"),
        size: 68,
        header: header(isIndexView() ? "TP pts" : "TP ₹", "end", isIndexView() ? "Target in index points" : "Target price"),
        meta: { align: "right" },
        cell: ({ row }) => {
          const t = row.original;
          const val = t.tp_price;
          if (val == null) return <NumCell value={null} tone="dimmed" />;
          if (indexTrade(t)) {
            const pts = finiteNumberOrNull(t.tp_points) ?? levelPoints(t, val);
            return (
              <NumCell
                value={val}
                tone="success"
                format={formatPoints}
                title={`Target: ${formatPoints(val)} pts${pts != null ? ` (${formatSignedPoints(pts)} pts from entry)` : ""}`}
                testId={`trade-tp-${numberOf(t)}`}
              />
            );
          }
          return <NumCell value={val} tone="success" format={formatPrice} testId={`trade-tp-${numberOf(t)}`} />;
        },
      },
      {
        id: "hold_duration_minutes",
        accessorFn: (t: Trade) => tradeSortValue(t, "hold_duration_minutes"),
        size: 52,
        header: header("Hold", "end", "Hold duration"),
        meta: { align: "right" },
        cell: ({ row }) => {
          const hold = holdMinutes(row.original);
          return (
            <NumCell
              value={hold}
              format={formatDuration}
              title={hold != null ? `${hold} minutes` : undefined}
            />
          );
        },
      },
      {
        id: "exit_reason",
        accessorFn: (t: Trade) => tradeSortValue(t, "exit_reason"),
        size: 104,
        header: header("Type", "center", "Exit type"),
        meta: { align: "center" },
        cell: ({ row }) => {
          const reason = tradeExitReason(row.original);
          return <BadgeCell label={reason} color={exitReasonTone(reason)} title={reason} />;
        },
      },
    );
    const order = new Map(TRADE_HISTORY_COLUMN_IDS.map((id, index) => [id as string, index]));
    return [...cols].sort(
      (a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    );
  });

  return (
    <Show
      when={(props.trades?.length ?? 0) > 0}
      fallback={<TradeHistoryEmpty symbol={props.symbol} onPickSymbol={props.onPickSymbol} />}
    >
      <Stack
        id="trade-history-table"
        className="trade-history-panel min-h-0 overflow-hidden p-0"
        data-testid="trade-history-panel"
        h="100%"
        style={{ "min-height": 0, gap: 0 }}
        onKeyDown={onPanelKeyDown}
      >
        {/* Zoom/selection highlight: the global 18% wash leaves NEGATIVE at
            4.03:1 and POSITIVE at 4.26:1. 8% (hover 10%) keeps every P&L ink
            >= 4.5:1; the 3px amber first-cell bar stays the state cue. */}
        <style data-testid="trade-history-contrast-css">{`
          #trade-history-table .trade-row-highlighted td {
            background-color: color-mix(in srgb, var(--color-fin-primary) 8%, var(--color-fin-surface)) !important;
          }
          #trade-history-table .trade-row-highlighted:hover td {
            background-color: color-mix(in srgb, var(--color-fin-primary) 10%, var(--color-fin-surface)) !important;
          }
        `}</style>
        <Stack
          direction="row"
          align="center"
          className="px-2 py-1 gap-1"
          data-testid="trade-history-header"
          style={SECTION_STYLE}
        >
          <Text size="xs" c="dimmed" truncate title={`${props.symbol} Trades (${props.trades.length})`} class="min-w-0" fw={600}>
            {props.symbol} Trades ({props.trades.length})
          </Text>
          <div class="flex-1" />
          <Button size="xs" variant="subtle" color="secondary" className="shrink-0" onClick={exportCsv} leftSection={<IconDownload size={12} />} data-testid="export-trades-csv" title="Export the filtered trades as CSV">
            CSV
          </Button>
          <ActionIcon variant="subtle" color="secondary" size="xs" className="shrink-0" onClick={handleClose} aria-label="Close trade history" data-testid="close-trade-history-btn" title="Close">
            <IconX size={12} />
          </ActionIcon>
        </Stack>

        <div
          class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-2 py-1"
          data-testid="trade-history-summary"
          style={SECTION_STYLE}
        >
          <Stat
            label="P&L"
            title={costsIncluded() ? "Net P&L over filtered trades" : "Gross P&L over filtered trades (costs excluded)"}
            testId="trade-summary-pnl"
            tone={summary().count === 0 ? "dimmed" : getPnLTextColor(summary().totalPnl, { neutralZero: true })}
            value={summary().count === 0 ? "—" : formatInr(summary().totalPnl)}
          />
          <Stat
            label="WR"
            title={`Win rate (filtered trades, ${props.symbol}) — wins ÷ (wins + losses); breakeven trades excluded`}
            testId="trade-summary-wr"
            value={summary().winRate}
          />
          <div class="flex items-baseline gap-1 whitespace-nowrap">
            <Text
              size="xs"
              c="dimmed"
              data-testid="trade-summary-wins"
              class="font-mono tabular-nums whitespace-nowrap"
              title="Wins / decided trades (breakeven excluded)"
            >
              Wins: {summary().wins}/{summary().decided}
            </Text>
          </div>
          <Stat
            label="PF"
            title="Profit factor over filtered trades — gross profit ÷ |gross loss| (∞ when no losses)"
            testId="trade-summary-pf"
            value={formatPf(summary().pf)}
          />
          <Stat
            label="Exp"
            title={`Expectancy over filtered trades — average ${costsIncluded() ? "net" : "gross"} P&L per trade`}
            testId="trade-summary-expectancy"
            tone={summary().expectancy == null ? "dimmed" : getPnLTextColor(summary().expectancy!)}
            value={summary().expectancy != null ? formatInr(summary().expectancy!) : "—"}
          />
          <Stat
            label="Avg W/L"
            title="Average win / average loss over filtered trades (signed)"
            testId="trade-summary-avgwl"
            value={`${summary().avgWin != null ? formatInr(summary().avgWin!) : "—"} / ${summary().avgLoss != null ? formatInr(summary().avgLoss!) : "—"}`}
          />
          <Show when={firstCapital() != null}>
            <Stat
              label="Capital"
              title="Capital per trade / run capital (₹)"
              testId="trade-summary-capital"
              value={formatInr(firstCapital()!)}
            />
          </Show>
          <Show
            when={isIndexView()}
            fallback={
              <Stat
                label="Shares"
                title="Total shares traded over filtered trades"
                testId="trade-summary-shares"
                value={String(filteredTrades().reduce((sum, t) => sum + (finiteNumberOrNull(t.quantity) ?? 0), 0))}
              />
            }
          >
            <Stat
              label="Pts"
              title={
                indexPointsSummary()
                  ? `Sum of signed entry → exit index points and ticks at ${tickSizeOf(filteredTrades()[0])} pts/tick`
                  : "Index points / ticks over filtered trades"
              }
              testId="trade-summary-points"
              value={
                indexPointsSummary()
                  ? `${formatSignedPoints(indexPointsSummary()!.points)} pts (${formatTickCount(indexPointsSummary()!.ticks)})`
                  : "—"
              }
            />
            <Show when={hasLots()}>
              <Stat
                label="Lots"
                title="Total index lots over filtered trades"
                testId="trade-summary-lots"
                value={String(filteredTrades().reduce((sum, t) => sum + (finiteNumberOrNull(t.lots) ?? 0), 0))}
              />
            </Show>
          </Show>
        </div>

        <Stack
          direction="row"
          align="center"
          data-testid="trade-history-filters"
          className="flex-wrap px-2 py-1 gap-1 gap-y-1"
          style={SECTION_STYLE}
          role="group"
          aria-label="Trade filters"
        >
          <SegmentedControl
            size="xs"
            value={sideFilter()}
            onChange={(v) => setFilters({ ...active(), side: v })}
            data={[
              { value: "ALL", label: "All" },
              { value: "LONG", label: "Long" },
              { value: "SHORT", label: "Short" },
            ]}
            aria-label="Filter trades by side"
            data-testid="filter-side"
          />
          <SegmentedControl
            size="xs"
            value={resultFilter()}
            onChange={(v) => setFilters({ ...active(), result: v })}
            data={[
              { value: "ALL", label: "All" },
              { value: "WIN", label: "Win" },
              { value: "LOSS", label: "Loss" },
            ]}
            aria-label="Filter trades by result"
            data-testid="filter-result"
          />
          {/* The reason control takes the row's spare width up to 132px (94px of
              content after xs padding + chevron gutter, enough for TRAILING_STOP
              ≈ 93px at 12px) and shrinks toward 96px. Its 110px flex-basis is
              what line breaking sees, so a longer trade count can never push the
              440px filter row onto a second line; the title keeps the exact
              value readable whenever it does truncate. */}
          <div
            class="flex min-w-0 items-center gap-1"
            style={{ flex: "1 1 110px", "min-width": "96px", "max-width": "132px" }}
            title={reasonFilter() === "ALL" ? "All exit types" : reasonFilter()}
          >
            <Select
              size="xs"
              value={reasonFilter()}
              onChange={(value) => setFilters({ ...active(), reason: value ?? "ALL" })}
              data={[{ value: "ALL", label: "All types" }, ...reasons().map((r) => ({ value: r, label: r }))]}
              aria-label="Filter trades by exit type"
              data-testid="filter-reason"
            />
          </div>
          <Text
            size="xs"
            c={filtersActive() ? "primary" : "dimmed"}
            data-testid="filter-count"
            class="font-mono tabular-nums"
            title={countTitle()}
            aria-label={`${filteredTrades().length} of ${props.trades.length} trades shown`}
            aria-live="polite"
            aria-atomic="true"
          >
            {filteredTrades().length}/{props.trades.length}
          </Text>
          <Show when={filtersActive()}>
            <ActionIcon
              variant="subtle"
              color="secondary"
              size="xs"
              onClick={(event) => resetFilters(event.target as Element | null)}
              aria-label="Clear filters"
              data-testid="filter-clear"
              title="Clear filters"
            >
              <IconFilterOff size={12} />
            </ActionIcon>
          </Show>
        </Stack>

        <Show
          when={filteredTrades().length > 0}
          fallback={
            <div
              class="flex flex-1 flex-col items-center justify-center gap-2 py-3"
              data-testid="trade-history-empty"
            >
              <Text size="xs" c="dimmed">No trades match the current filters.</Text>
              <Show when={filtersActive()}>
                <Text size="xs" c="dimmed" class="font-mono text-ui-micro">
                  {activeFilterSummary()}
                </Text>
              </Show>
              <Button
                size="xs"
                variant="subtle"
                color="secondary"
                onClick={(event) => resetFilters(event.target as Element | null)}
                leftSection={<IconFilterOff size={12} />}
                data-testid="filter-empty-clear"
              >
                Show all trades
              </Button>
            </div>
          }
        >
          {/* paper = governing dense preset for backtest tables; change requires budget re-measure */}
          <TanStackTable<Trade>
            metricsPreset="paper"
            dense
            fillContainer
            stickyHeader
            remountChangedRows
            // Windowing: the ledger can hold hundreds of trades, but only one
            // page is mounted at first paint. True `virtualize` is not passed:
            // the shared table disables it whenever sub-rows exist, and the
            // expanded trade detail below needs `renderSubComponent`.
            rowWindowSize={60}
            // The shared table has no `manualSorting` prop (and it is outside
            // this file's ownership), so there is exactly one sort owner:
            // TanStack sorts `filteredTrades()` below and the header arrows /
            // aria-sort follow the controlled `sorting` entry. The component no
            // longer pre-sorts the rows itself.
            data={filteredTrades()}
            columns={columns()}
            minTableWidth={hasLevelLow() ? TRADE_HISTORY_MIN_WIDTH_WITH_LEVEL_LO : TRADE_HISTORY_MIN_WIDTH}
            dataTestId="trade-history-table"
            ariaLabel={`${props.symbol} trades`}
            enableSorting
            enableSortingRemoval={false}
            sorting={[{ id: props.sortColumn, desc: props.sortDirection === "desc" }]}
            // The expansion state above is the single owner; the shared table
            // reads it as its initial expanded map (props are getters, so this
            // stays reactive).
            initialState={{ expanded: expandedState() }}
            onSortingChange={(next) => {
              const first = next[0];
              if (first) props.onSort(first.id);
            }}
            getRowStyle={(row) => {
              // Only a real loss gets the loss tint: a missing P&L must stay neutral.
              const loss = (netOf(row) ?? 0) < 0;
              return {
                // Kebab-case keys: Solid writes style object keys verbatim,
                // so camelCase would land as an invalid CSS property.
                "background-color": loss ? TINT_LOSS_ROW : undefined,
                // The 12% wash is 1.15:1 on SURFACE, which is a tint, not a cue.
                // The 2px NEGATIVE edge is 5.36:1 there and survives greyscale.
                "box-shadow": loss ? `inset 2px 0 0 ${palette.NEGATIVE}` : undefined,
              };
            }}
            getRowTestId={(_row, index) => `trade-history-row-${index}`}
            // Slot identity is the stable trade number, not the row index: a
            // sort or filter must not turn every row into a new key.
            getRowKey={(trade) => String(numberOf(trade))}
            getRowAttributes={(trade) => ({
              "data-trade-number": numberOf(trade),
              "aria-expanded": isTradeExpanded(trade) ? "true" : "false",
            })}
            // Expansion runs through the shared sub-row slot: the expanded
            // state is read from `initialState` above, the detail from here.
            getRowCanExpand={isTradeExpanded}
            renderSubComponent={(trade) => (
              <TradeDetail
                trade={trade}
                number={numberOf(trade)}
                net={netOf(trade)}
                cum={cumOf(trade)}
                index={indexTrade(trade)}
                capital={capitalOf(trade)}
                onZoom={() => props.onRowClick(numberOf(trade))}
              />
            )}
            // One activation for click, Enter and Space: expand/collapse.
            // The chart zoom moved to the detail's own action.
            onRowClick={toggleTradeExpanded}
          />
        </Show>
      </Stack>
    </Show>
  );
}
