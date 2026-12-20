import { For, Show, type JSX } from "solid-js";
import type { TableColumnDef as ColumnDef } from "../common/TanStackTable";
import { Badge, Box, Text, Tooltip } from "@/ui";
import { SymbolLink } from "../common/SymbolLink";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import { hasIndianOptionsChain, isUsMarket, useSymbolDock } from "../common/symbolDockContext";
import type { MarketRow, MarketUniverse } from "../../types/marketScreener";
import {
  descriptorForCurrency,
  formatMarketCap,
  formatPrice,
  marketCapLabel,
  marketCapOf,
  marketUniverseDescriptor,
  type MarketUniverseDescriptor,
} from "../../config/marketUniverses";
import type { PatternSummaryItem } from "./usePatternSummary";
import { MARKET_INTRADAY_CHANGES, type MarketIntradayChange } from "../../config/marketIntraday";
import { MARKET_EXTRA_COLUMNS, type MarketExtraColumn } from "../../config/marketExtraColumns";
import { formatCurrencyCompact, formatNumber } from "../../utils/ui-helpers";
import { DashCell } from "../common/tableCells";
import { formatScore } from "../patterns/patternFormat";
import { useValueFlash } from "./useValueFlash";

const DASH = "–";

// A cached snapshot can carry NaN/undefined for a field TV did not return;
// `=== null` alone let those reach `toFixed` as "NaN%" or "undefined%".
const finite = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Cells derive their descriptor from the row's own currency, never the tab. */
function rowDescriptor(row: MarketRow): MarketUniverseDescriptor {
  return descriptorForCurrency(row.currency);
}

function fmtPct(value: number | null | undefined, signed = true): string {
  if (!finite(value)) return DASH;
  const sign = signed && value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

function fmtNum(value: number | null | undefined, digits = 1): string {
  if (!finite(value)) return DASH;
  return value.toFixed(digits);
}

function pctColor(value: number | null | undefined): "success" | "error" | undefined {
  if (!finite(value)) return undefined;
  return value >= 0 ? "success" : "error";
}

/**
 * Numeric text cell that flashes when its value changes. The outer Text keeps
 * the column's formatting/ink contract and test id; only the inner text node is
 * handed to Anime.js, so badges and actions stay static.
 */
function LiveText(props: {
  symbol: string;
  columnId: string;
  value: number | null | undefined;
  tone?: "success" | "error";
  fw?: number;
  testId?: string;
  children: JSX.Element;
}): JSX.Element {
  const flash = useValueFlash({
    cellKey: `${props.symbol}|${props.columnId}`,
    columnId: props.columnId,
    value: () => props.value,
  });
  return (
    <Text size="xs" fw={props.fw} c={props.tone} data-testid={props.testId}>
      <span ref={flash.ref} class="inline-block" data-flash-direction={flash.direction()}>
        {props.children}
      </span>
    </Text>
  );
}

const NAME_TEXT_CLASS = "block max-w-[110px]";
const SECTOR_TEXT_CLASS = "block max-w-[80px]";
const SYMBOL_CELL_CLASS = "flex min-w-0 items-center gap-1";
const SYMBOL_LINK_CLASS = "min-w-0 flex-[1_1_auto]";
const BADGE_WRAP_CLASS = "inline-flex flex-shrink-0";
const WEEK52_TRACK_CLASS =
  "relative mx-auto h-[6px] w-[48px] overflow-hidden rounded-[3px] bg-fin-border";
const WEEK52_FILL_CLASS = "absolute left-0 top-0 bottom-0 rounded-[3px] bg-fin-primary";

const CAP_TIER_COLOR: Record<string, "primary" | "info" | "warning" | "success" | "default"> = {
  mega: "success",
  large: "primary",
  mid: "info",
  small: "warning",
  micro: "default",
};

/** Horizontal 52-week position bar (0–100), coloured by proximity to the high. */
function Week52Bar(props: { row: MarketRow }) {
  const pos = () => props.row.pos52w;
  const clamped = () => Math.max(0, Math.min(100, pos()!));
  const title = () => {
    const low = props.row.low52w;
    const high = props.row.high52w;
    if (finite(low) && finite(high)) {
      const descriptor = rowDescriptor(props.row);
      const symbol = descriptor.currencySymbol;
      return `52W range ${symbol}${low.toLocaleString(descriptor.priceLocale)}–${symbol}${high.toLocaleString(descriptor.priceLocale)} · at ${clamped().toFixed(0)}%`;
    }
    return `52W position ${clamped().toFixed(0)}%`;
  };
  return (
    <Show when={finite(pos())} fallback={<DashCell testId={`market-dash-${props.row.symbol}-week52`} />}>
      <Tooltip label={title()}>
        <Box
          role="img"
          aria-label={title()}
          data-testid={`market-52w-${props.row.symbol}`}
          className={WEEK52_TRACK_CLASS}
        >
          <Box
            className={WEEK52_FILL_CLASS}
            style={{ width: `${clamped()}%` }}
          />
        </Box>
      </Tooltip>
    </Show>
  );
}

export interface MarketColumnHandlers {
  /**
   * Open the in-app chart. The text opens in-app; ↗ stays TradingView. The
   * row's exchange travels with the symbol so US rows reach the US chart
   * provider instead of an NSE fetch (same reason `onChartOpen` carries it).
   */
  onSymbolOpen?: (symbol: string, exchange?: string) => void;
  /**
   * Chart-icon destination override. The row's exchange travels with the symbol
   * so the host can pick a data provider. When absent, `SymbolLink` keeps its
   * default dock behaviour (single-arg `onSymbolOpen` contract stays intact).
   */
  onChartOpen?: (symbol: string, exchange: string | undefined) => void;
  /** Drop the SECTOR column when every visible row shares one sector. */
  hideSector?: boolean;
  /** Stored 1D patterns for a symbol — absent means "not looked up yet". */
  patternsFor?: (symbol: string) => PatternSummaryItem | undefined;
  /** Drives the MCAP header unit; cells still read each row's own currency. */
  universe?: MarketUniverse;
  /** Narrow tables give the whole symbol cell to the symbol, not its affordances. */
  narrow?: boolean;
}

type PatternTone = "bullish" | "bearish" | "mixed";

const PATTERN_TONE_COLOR: Record<PatternTone, "success" | "error" | "default"> = {
  bullish: "success",
  bearish: "error",
  mixed: "default",
};

const PATTERN_GLYPH: Record<PatternTone, string> = {
  bullish: "▲",
  bearish: "▼",
  mixed: "",
};

/** One tone for the row: one-sided only when every stored hit agrees. */
function patternTone(patterns: PatternSummaryItem["patterns"]): PatternTone {
  let bullish = false;
  let bearish = false;
  for (const pattern of patterns) {
    const direction = String(pattern.direction ?? "").toLowerCase();
    if (direction === "bullish") bullish = true;
    else if (direction === "bearish") bearish = true;
  }
  if (bullish && bearish) return "mixed";
  return bullish ? "bullish" : bearish ? "bearish" : "mixed";
}

function patternTooltip(patterns: PatternSummaryItem["patterns"]) {
  return (
    <Box component="span" className="flex flex-col gap-0.5">
      <For each={patterns}>
        {(pattern) => (
          <span className="block whitespace-nowrap">
            {pattern.name}
            {pattern.confidence === null ? "" : ` · ${formatScore(pattern.confidence)}`}
          </span>
        )}
      </For>
    </Box>
  );
}

/** Stored-pattern summary: count plus the tone its hits agree on. */
function PatternBadge(props: { symbol: string; item: PatternSummaryItem | undefined }) {
  const tone = () => (props.item ? patternTone(props.item.patterns) : "mixed");
  return (
    <Show when={props.item} fallback={<DashCell testId={`market-dash-${props.symbol}-patterns`} />}>
      <Tooltip label={patternTooltip(props.item!.patterns)} multiline position="top">
        <Badge
          size="xs"
          variant="light"
          color={PATTERN_TONE_COLOR[tone()]}
          data-testid={`market-patterns-${props.symbol}`}
        >
          {`${props.item!.count}${PATTERN_GLYPH[tone()]}`}
        </Badge>
      </Tooltip>
    </Show>
  );
}


/** One intraday-change column, generated from the shared field registry. */
function intradayChangeColumn(spec: MarketIntradayChange): ColumnDef<MarketRow> {
  return {
    id: spec.id,
    header: spec.header,
    size: 54,
    accessorFn: (row) => row[spec.field],
    meta: { align: "right" },
    cell: ({ row }) => {
      const value = row.original[spec.field];
      return !finite(value) ? (
        <DashCell testId={`market-dash-${row.original.symbol}-${spec.dash}`} />
      ) : (
        <LiveText
          symbol={row.original.symbol}
          columnId={spec.id}
          value={value}
          tone={pctColor(value)}
          fw={600}
          testId={`market-${spec.dash}-${row.original.symbol}`}
        >
          {fmtPct(value)}
        </LiveText>
      );
    },
  };
}

/** One optional technical/fundamental column from the shared registry. */
function extraColumn(spec: MarketExtraColumn): ColumnDef<MarketRow> {
  return {
    id: spec.id,
    header: spec.header,
    size: spec.size,
    accessorFn: (row) => row[spec.field],
    meta: { align: "right", defaultHidden: true },
    cell: ({ row }) => {
      const value = row.original[spec.field];
      if (typeof value !== "number" || !finite(value)) {
        return <DashCell testId={`market-dash-${row.original.symbol}-${spec.id}`} />;
      }
      const descriptor = rowDescriptor(row.original);
      // Snapshot fcf_yield is a ratio (fcf/mcap: 0.05 = 5%), unlike value-scan
      // fcf_yield which already ships as percent. Scale only at display so row
      // state, the sort accessor and the ratio filter wire stay unscaled.
      const text =
        spec.format === "price"
          ? `${descriptor.currencySymbol}${formatPrice(value, descriptor)}`
          : spec.format === "pct"
            ? fmtPct(spec.id === "fcfYield" ? value * 100 : value)
            : spec.format === "volume"
              ? formatNumber(value)
              : spec.format === "value"
                ? formatCurrencyCompact(value, descriptor.currency)
                : fmtNum(value, 2);
      const tone =
        (spec.format === "pct" && spec.id.startsWith("perf")) || spec.id === "gap"
          ? pctColor(value)
          : undefined;
      return (
        <LiveText
          symbol={row.original.symbol}
          columnId={spec.id}
          value={value}
          tone={tone}
          testId={`market-${spec.id}-${row.original.symbol}`}
        >
          {text}
        </LiveText>
      );
    },
  };
}

/**
 * A component so the cell can take the dock context: `SymbolLink` previews
 * only when a host passes `onPreview` (ScreenerTable parity), and the dock
 * provider owns the debounce. US rows forward their market so the provider
 * skips the NSE preview; India rows keep the single-arg shape.
 */
function MarketSymbolCell(props: { row: MarketRow; handlers: MarketColumnHandlers }) {
  const dock = useSymbolDock();
  const r = props.row;
  const handlers = props.handlers;
  return (
    <Box className={SYMBOL_CELL_CLASS}>
      <SymbolAvatar symbol={r.symbol} name={r.name} logoid={r.logoid} size={16} />
      <SymbolLink
        symbol={r.symbol}
        market={r.exchange ?? "NSE"}
        testId={`market-symbol-${r.symbol}`}
        chartTestId={`market-chart-${r.symbol}`}
        size="xs"
        weight={600}
        className={SYMBOL_LINK_CLASS}
        inAppText
        tvLink={!handlers.narrow}
        tvIcon={!handlers.narrow}
        showChart={!handlers.narrow}
        showCopy
        showOptions={!handlers.narrow && Boolean(r.fno) && !r.etf && hasIndianOptionsChain(r.exchange)}
        onTextClick={(sym) => handlers.onSymbolOpen?.(sym, r.exchange ?? undefined)}
        // Only override the chart icon when the host supplied a destination;
        // otherwise SymbolLink falls back to the app-wide dock.
        onOpen={
          handlers.onChartOpen
            ? (sym) => handlers.onChartOpen!(sym, r.exchange ?? undefined)
            : undefined
        }
        onPreview={(sym) => {
          const market = r.exchange ?? undefined;
          if (isUsMarket(market)) dock.preview(sym, market);
          else dock.preview(sym);
        }}
        onPreviewEnd={() => dock.endPreview()}
      />
      {!handlers.narrow && r.fno && !r.etf && hasIndianOptionsChain(r.exchange) ? (
        <Box className={BADGE_WRAP_CLASS}>
          <Badge size="xs" variant="light" color="info" data-testid={`market-fno-${r.symbol}`}>
            F&O
          </Badge>
        </Box>
      ) : null}
      {!handlers.narrow && r.etf ? (
        <Box className={BADGE_WRAP_CLASS}>
          <Badge
            size="xs"
            variant="light"
            color="default"
            data-testid={`market-etf-${r.symbol}`}
          >
            ETF
          </Badge>
        </Box>
      ) : null}
    </Box>
  );
}

export function buildMarketColumns(handlers: MarketColumnHandlers = {}): ColumnDef<MarketRow>[] {
  const headerDescriptor = marketUniverseDescriptor(handlers.universe);
  const columns: ColumnDef<MarketRow>[] = [
    {
      id: "symbol",
      header: "SYMBOL",
      size: 195,
      accessorFn: (r) => r.symbol,
      meta: { align: "left" },
      cell: ({ row }) => <MarketSymbolCell row={row.original} handlers={handlers} />,
    },
    {
      id: "name",
      header: "NAME",
      // Fixed floor: as the auto column this got crushed to ~21px at 1280
      // (remainder after sized columns); PATTERNS is the auto absorber now.
      size: 140,
      accessorFn: (r) => r.name,
      meta: { align: "left" },
      cell: ({ row }) => {
        const r = row.original;
        return (
          <Text
            size="xs"
            truncate
            c="dimmed"
            title={r.name}
            data-testid={`market-name-${r.symbol}`}
            className={NAME_TEXT_CLASS}
          >
            {r.name || DASH}
          </Text>
        );
      },
    },
    {
      id: "sector",
      header: "SECTOR",
      size: 64,
      accessorFn: (r) => r.sector ?? "",
      meta: { align: "left" },
      cell: ({ row }) => {
        const r = row.original;
        return r.sector ? (
          <Text size="xs" truncate title={r.sector} data-testid={`market-sector-${r.symbol}`} className={SECTOR_TEXT_CLASS}>
            {r.sector}
          </Text>
        ) : (
          <DashCell testId={`market-dash-${r.symbol}-sector`} />
        );
      },
    },
    {
      id: "close",
      header: "LTP",
      size: 64,
      accessorFn: (r) => r.close,
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        return !finite(r.close) ? (
          <DashCell testId={`market-dash-${r.symbol}-close`} />
        ) : (
          <LiveText
            symbol={r.symbol}
            columnId="close"
            value={r.close}
            fw={600}
            testId={`market-close-${r.symbol}`}
          >
            {rowDescriptor(r).currencySymbol}
            {formatPrice(r.close, rowDescriptor(r))}
          </LiveText>
        );
      },
    },
    {
      id: "day_change",
      header: "DAY %",
      size: 54,
      accessorFn: (r) => r.change,
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        return !finite(r.change) ? (
          <DashCell testId={`market-dash-${r.symbol}-change`} />
        ) : (
          <LiveText
            symbol={r.symbol}
            columnId="day_change"
            value={r.change}
            tone={pctColor(r.change)}
            fw={600}
            testId={`market-change-${r.symbol}`}
          >
            {fmtPct(r.change)}
          </LiveText>
        );
      },
    },
    ...MARKET_INTRADAY_CHANGES.map(intradayChangeColumn),
    {
      // Historical sort id. `size: 0` keeps it out of the rendered header while
      // TanStack can still resolve a saved sorter that names it.
      id: "change",
      size: 0,
      accessorFn: (r) => r.change,
    },
    {
      id: "perf_w",
      header: "1W %",
      size: 48,
      accessorFn: (r) => r.perfW,
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        return !finite(r.perfW) ? (
          <DashCell testId={`market-dash-${r.symbol}-perf-w`} />
        ) : (
          <LiveText
            symbol={r.symbol}
            columnId="perf_w"
            value={r.perfW}
            tone={pctColor(r.perfW)}
            testId={`market-perfw-${r.symbol}`}
          >
            {fmtPct(r.perfW)}
          </LiveText>
        );
      },
    },
    {
      id: "perf_1m",
      header: "1M %",
      size: 48,
      accessorFn: (r) => r.perf1m,
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        return !finite(r.perf1m) ? (
          <DashCell testId={`market-dash-${r.symbol}-perf-1m`} />
        ) : (
          <LiveText
            symbol={r.symbol}
            columnId="perf_1m"
            value={r.perf1m}
            tone={pctColor(r.perf1m)}
            testId={`market-perf1m-${r.symbol}`}
          >
            {fmtPct(r.perf1m)}
          </LiveText>
        );
      },
    },
    {
      id: "pos_52w",
      header: "52W",
      size: 56,
      accessorFn: (r) => r.pos52w,
      meta: { align: "center" },
      cell: ({ row }) => <Week52Bar row={row.original} />,
    },
    {
      id: "rsi",
      header: "RSI",
      size: 40,
      accessorFn: (r) => r.rsi,
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        return !finite(r.rsi) ? (
          <DashCell testId={`market-dash-${r.symbol}-rsi`} />
        ) : (
          <LiveText symbol={r.symbol} columnId="rsi" value={r.rsi} testId={`market-rsi-${r.symbol}`}>
            {fmtNum(r.rsi)}
          </LiveText>
        );
      },
    },
    {
      id: "adx",
      header: "ADX",
      size: 40,
      accessorFn: (r) => r.adx,
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        return !finite(r.adx) ? (
          <DashCell testId={`market-dash-${r.symbol}-adx`} />
        ) : (
          <LiveText symbol={r.symbol} columnId="adx" value={r.adx} testId={`market-adx-${r.symbol}`}>
            {fmtNum(r.adx)}
          </LiveText>
        );
      },
    },
    {
      id: "relative_volume",
      header: "RELVOL",
      size: 52,
      accessorFn: (r) => r.relativeVolume,
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        return !finite(r.relativeVolume) ? (
          <DashCell testId={`market-dash-${r.symbol}-relvol`} />
        ) : (
          <LiveText
            symbol={r.symbol}
            columnId="relative_volume"
            value={r.relativeVolume}
            testId={`market-relvol-${r.symbol}`}
          >
            {fmtNum(r.relativeVolume, 2)}x
          </LiveText>
        );
      },
    },
    {
      id: "market_cap_cr",
      header: `MCAP ${headerDescriptor.currencySymbol}${headerDescriptor.capUnit}`,
      size: 68,
      accessorFn: (r) => marketCapOf(r),
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        const descriptor = rowDescriptor(r);
        const cap = marketCapOf(r, descriptor);
        return cap === null ? (
          <DashCell testId={`market-dash-${r.symbol}-mcap`} />
        ) : (
          <Tooltip label={marketCapLabel(cap, descriptor)} position="top">
            <LiveText
              symbol={r.symbol}
              columnId="market_cap_cr"
              value={cap}
              testId={`market-mcap-${r.symbol}`}
            >
              {formatMarketCap(cap, descriptor)}
            </LiveText>
          </Tooltip>
        );
      },
    },
    {
      id: "cap_tier",
      header: "CAP",
      size: 48,
      accessorFn: (r) => r.capTier ?? "",
      meta: { align: "center" },
      cell: ({ row }) => {
        const r = row.original;
        const tier = r.capTier;
        if (!tier) return <DashCell testId={`market-dash-${r.symbol}-cap-tier`} />;
        return (
          <Badge
            size="xs"
            variant="light"
            color={CAP_TIER_COLOR[tier] ?? "default"}
            data-testid={`market-captier-${r.symbol}`}
          >
            {tier.toUpperCase()}
          </Badge>
        );
      },
    },
    ...MARKET_EXTRA_COLUMNS.map(extraColumn),
    {
      id: "patterns",
      header: "PATTERNS",
      // No size: the auto column absorbs table slack in fixed layout so the
      // table fills its container edge-to-edge at wide widths.
      // No `accessorFn` + no sorting on purpose. The value arrives per visible
      // window, so a sort would (a) rank every not-yet-loaded row as 0, and
      // (b) reorder rows under the cursor the moment the lookup lands.
      enableSorting: false,
      meta: { align: "center" },
      cell: ({ row }) => {
        const r = row.original;
        return <PatternBadge symbol={r.symbol} item={handlers.patternsFor?.(r.symbol)} />;
      },
    },
  ];
  return handlers.hideSector ? columns.filter((column) => column.id !== "sector") : columns;
}
