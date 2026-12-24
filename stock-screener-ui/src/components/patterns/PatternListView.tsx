import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Box, CopyButton, Text } from "@/ui";
import type { SortEntry, TableColumnDef } from "@/components/common/TanStackTable";
import { TanStackTable } from "@/components/common/TanStackTable";
import { NumCell, TextCell } from "@/components/common";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { fullscreenDedupeKey } from "@/utils/patterns/fullscreenKey";
import { SymbolLink } from "@/components/common/SymbolLink";
import { useSymbolDock } from "@/components/common/symbolDockContext";
import { IconChartArea, IconChartCandle, IconCheck, IconCopy } from "@/components/common/Icons";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import { displaySymbol } from "@/config/tvSymbols";
import { hasIndexMembers } from "@/config/indexGroups";
import { MembersButton } from "./MembersButton";
import { PatternScrollRegion, useRovingRowNavigation } from "./PatternScrollRegion";
import { displayStatusForHit } from "./patternDisplayStatus";
import { StatusBadge } from "./StatusBadge";
import { formatTfLabel } from "./symbolMatrix";
import { qualityBadgeTone, qualityInfo, qualityLabel } from "./patternTone";
import { formatOneDecimal, formatRangePos, formatScore, formatSignedPct1, hitChangePct, hitLastPrice, hitMissingCandles, isBaseHit, patternAgeLabel, patternAgeTooltip } from "./patternFormat";
import {
  PATTERN_CONFIDENCE_TOOLTIP,
  formatConfidence,
  formatPatternChange,
  formatPatternPrice,
} from "./patternAnatomy";
import { DirectionGlyph, PatternTags, hasTag, rowTags } from "./rowBadges";
import { ChartDataBadge } from "./ChartDataBadge";
import { sortingFor } from "./patternListSort";
import { PatternFreshnessDot } from "./PatternFreshnessDot";

export interface PatternListViewProps {
  hits: PatternHitDTO[];
  /**
   * A reload is pending with no row painted yet: the table renders its one
   * surface-level loading row instead of an empty "No data" state. Rows that
   * are already painted are never replaced (the table only loads when empty).
   */
  loading?: boolean;
  onSelect: (hit: PatternHitDTO) => void;
  onShowMembers?: (symbol: string) => void;
  sort?: string;
  /**
   * Controlled header sort, lifted by the page so it survives the remounts a
   * timeframe switch can cause. Absent = uncontrolled, seeded from `sort`.
   */
  sorting?: SortEntry[];
  onSortingChange?: (next: SortEntry[]) => void;
  activeHit?: PatternHitDTO | null;
  /** Emits the rows in rendered (post-sort) order for prev/next navigation. */
  onOrderChange?: (hits: PatternHitDTO[]) => void;
  onSymbolOpen?: (symbol: string) => void;
  onChartPrefetch?: (symbol: string) => void;
}

{}

/**
 * Responsive tiers measured from this table's own column widths. Through the
 * Status column the wide layout sums 216+198+70+52+44+148=728px, so a 678px
 * desk panel clipped Status mid-badge. Hiding BO+DIR (`size: 0` — the table
 * treats size-0 as a non-declared spacer: no header/cell renders, but the
 * column stays in `props.columns` so its sort key keeps resolving) drops that
 * to 632px. Below 658px Symbol/Pattern/Status shrink (through-Status 530px)
 * and below 560px again (464px), so Symbol+Pattern+Score+Status fit the
 * resting frame at any container ≥480px; trailing columns stay sideways-
 * scrollable. `undefined` width (jsdom / no ResizeObserver) stays `wide`.
 * Status is 148px (not 110): measured live, the plain-English
 * "FORMED · WAITING" pill renders 133.3px wide, so 124px still overflowed
 * its cell by 3.4px. Compact tiers keep 96px and truncate with the full
 * label in the title. Tier breakpoints moved by the same delta as the
 * column so the through-Status fit slack at each breakpoint is unchanged.
 */
type PatternListLayoutTier = "wide" | "narrow" | "compact" | "micro";

const PATTERN_LIST_NARROW_WIDTH = 758;
const PATTERN_LIST_COMPACT_WIDTH = 658;
const PATTERN_LIST_MICRO_WIDTH = 560;

function tierForWidth(width: number): PatternListLayoutTier {
  if (width >= PATTERN_LIST_NARROW_WIDTH) return "wide";
  if (width >= PATTERN_LIST_COMPACT_WIDTH) return "narrow";
  if (width >= PATTERN_LIST_MICRO_WIDTH) return "compact";
  return "micro";
}

const PATTERN_LIST_TIER_SIZES: Record<
  PatternListLayoutTier,
  { symbol: number; pattern: number; score: number; breakout: number; direction: number; status: number }
> = {
  // Pattern 198 (was 210): the 12px funds the Age column widening below and
  // the wide/narrow through-Status sums shrink with it; names truncate with
  // the full name in the title (the compact tiers already rely on that).
  wide: { symbol: 216, pattern: 198, score: 70, breakout: 52, direction: 44, status: 148 },
  narrow: { symbol: 216, pattern: 198, score: 70, breakout: 0, direction: 0, status: 148 },
  compact: { symbol: 200, pattern: 164, score: 70, breakout: 0, direction: 0, status: 96 },
  micro: { symbol: 176, pattern: 128, score: 64, breakout: 0, direction: 0, status: 96 },
};

function gapPct(value: number): string {
  return `${formatOneDecimal(value)}%`;
}

function StatusCell(props: { hit: PatternHitDTO; compact?: boolean }) {
  const display = () => displayStatusForHit(props.hit);
  const badge = (
    <StatusBadge
      status={props.hit.status}
      display={display()}
      // Compact badges can ellipsise, so the title carries the full label.
      title={props.compact ? `${display().label}: ${display().tooltip}` : display().tooltip}
    />
  );
  if (!props.compact) {
    return <Box className="flex items-center justify-center">{badge}</Box>;
  }
  // Let the pill shrink into its cell instead of spilling past it: the badge
  // is shrink-0/nowrap, so the wrapper opts the badge and its text span back
  // into min-w-0/truncate.
  return (
    <Box className="flex min-w-0 max-w-full items-center justify-center overflow-hidden [&>span]:min-w-0 [&>span]:max-w-full [&>span]:shrink [&>span>span]:min-w-0 [&>span>span]:max-w-full [&>span>span]:shrink [&>span>span]:truncate">
      {badge}
    </Box>
  );
}

const SYMBOL_MENU_ICON =
  "inline-flex h-[18px] w-[18px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border-0 bg-transparent p-0 text-fin-text-muted hover:bg-fin-surface-alt hover:text-fin-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fin-primary)]";

interface SymbolOverflowMenuProps {
  symbol: string;
  options: boolean;
  noChart: boolean;
  members: boolean;
  onShowMembers?: (symbol: string) => void;
  onSymbolOpen?: (symbol: string) => void;
  onChartPrefetch?: (symbol: string) => void;
}

/**
 * Dense-tier overflow for the identity column. The cell keeps avatar + symbol +
 * at most one tag; every secondary affordance (copy, chart, options, the
 * no-candle marker, members) moves behind this one +N disclosure instead of
 * squeezing the symbol text to zero. The controls keep their wide-tier test
 * ids, so the same contracts resolve at either tier.
 */
function SymbolOverflowMenu(props: SymbolOverflowMenuProps) {
  const dock = useSymbolDock();
  const label = () => displaySymbol(props.symbol);
  const actionCount = () => 2 + (props.options ? 1 : 0);
  const badgeCount = () => (props.noChart ? 1 : 0) + (props.members ? 1 : 0);
  const total = () => actionCount() + badgeCount();
  const contents = () =>
    [
      "copy",
      "chart",
      ...(props.options ? ["options"] : []),
      ...(props.noChart ? ["no candles"] : []),
      ...(props.members ? ["members"] : []),
    ].join(", ");
  const openChart = () => {
    if (props.onSymbolOpen) props.onSymbolOpen(props.symbol);
    else dock.open(props.symbol);
  };
  return (
    <details
      class="relative shrink-0"
      onClick={(event) => event.stopPropagation()}
      // Enter/Space on a summary must toggle the disclosure, not also select
      // the row behind it.
      onKeyDown={(event) => event.stopPropagation()}
    >
      <summary
        data-testid={`patterns-list-symbol-more-${props.symbol}`}
        aria-label={`More for ${label()}: ${contents()}`}
        title={`More for ${label()}: ${contents()}`}
        class="inline-flex h-[18px] min-w-[18px] cursor-pointer list-none items-center justify-center rounded-[3px] border border-fin-border px-1 text-ui-micro leading-none text-fin-text-muted hover:text-fin-text [&::-webkit-details-marker]:hidden"
      >
        +{total()}
      </summary>
      <div class="absolute left-0 top-full z-20 mt-1 flex w-max max-w-[240px] flex-col gap-1 rounded-[3px] border border-fin-border bg-fin-surface p-1 shadow-lg">
        <div class="flex items-center gap-1">
          <CopyButton value={label()}>
            {({ copied, copy }) => (
              <button
                type="button"
                aria-label={`Copy ${label()}`}
                title={`Copy ${label()}`}
                data-testid={`symbol-copy-${label()}`}
                onClick={(event) => {
                  event.stopPropagation();
                  copy();
                }}
                class={SYMBOL_MENU_ICON}
              >
                <Show when={copied} fallback={<IconCopy size={12} />}>
                  <IconCheck size={12} />
                </Show>
              </button>
            )}
          </CopyButton>
          <button
            type="button"
            aria-label={`Open ${label()} chart`}
            title={`Open ${label()} chart`}
            data-testid={`patterns-list-chart-${props.symbol}`}
            onMouseEnter={() => props.onChartPrefetch?.(props.symbol)}
            onFocus={() => props.onChartPrefetch?.(props.symbol)}
            onClick={(event) => {
              event.stopPropagation();
              openChart();
            }}
            class={SYMBOL_MENU_ICON}
          >
            <IconChartCandle size={12} />
          </button>
          <Show when={props.options}>
            <button
              type="button"
              aria-label={`Open ${label()} options chain`}
              title={`Open ${label()} options chain`}
              data-testid={`symbol-options-${label()}`}
              onClick={(event) => {
                event.stopPropagation();
                dock.open(props.symbol, "options");
              }}
              class={SYMBOL_MENU_ICON}
            >
              <IconChartArea size={12} />
            </button>
          </Show>
        </div>
        <Show when={props.noChart}>
          <ChartDataBadge
            symbol={props.symbol}
            data-testid={`patterns-list-no-chart-${props.symbol}`}
          />
        </Show>
        <Show when={props.members}>
          <span class="inline-flex items-center gap-1 text-ui-micro text-fin-text-muted">
            <MembersButton
              symbol={props.symbol}
              testId={`patterns-list-members-${props.symbol}`}
              onShowMembers={props.onShowMembers}
            />
            Members
          </span>
        </Show>
      </div>
    </details>
  );
}

function QualityGlyph(props: { quality: string | null | undefined }) {
  const key = () => String(props.quality ?? "").toLowerCase();
  const info = () => qualityInfo(props.quality);
  const label = () => qualityLabel(props.quality);
  const letter = () => label().charAt(0).toUpperCase();
  const tone = () => qualityBadgeTone(props.quality);
  return (
    <Show
      when={info()}
      fallback={
        // Missing/unknown quality is not a tier — never fabricate a "U".
        // sr-only text, not aria-label: prohibited on a generic element.
        <Text
          c="dimmed"
          title="Quality not reported"
          data-testid={`patterns-quality-${key() || "unknown"}`}
          truncate
          className="block w-full min-w-0 text-center"
        >
          <span aria-hidden="true">—</span>
          <span class="sr-only">Quality not reported</span>
        </Text>
      }
    >
      <Text
        fw={700}
        c={tone()}
        title={`${info()!.label}: ${info()!.description}`}
        data-testid={`patterns-quality-${key()}`}
        truncate
        className="block w-full min-w-0 text-center"
      >
        <span aria-hidden="true">{letter()}</span>
        <span class="sr-only">{label()}</span>
      </Text>
    </Show>
  );
}

export function PatternListView(props: PatternListViewProps) {
  const dock = useSymbolDock();
  // Resolved once per active change: each row used to re-join the docked hit's
  // identity three times, so a highlight move rebuilt 200×3 keys for nothing.
  const activeKey = createMemo(() => (props.activeHit ? fullscreenDedupeKey(props.activeHit) : null));

  // A filter change refetches the retained rows as fresh objects. Slots key on
  // the row object, so handing the table new instances rebuilt every mounted
  // row (all its cells) even when no field changed. Reuse the previous
  // instance while a hit is shallow-equal: same values, same identity, no
  // render. One hit's real update still arrives as a new object and renders.
  const hitKey = (hit: PatternHitDTO): string =>
    hit.id != null ? `id:${hit.id}` : fullscreenDedupeKey(hit);
  const shallowEqualHit = (a: PatternHitDTO, b: PatternHitDTO): boolean => {
    const keys = Object.keys(a) as Array<keyof PatternHitDTO>;
    if (keys.length !== Object.keys(b).length) return false;
    for (const key of keys) if (a[key] !== b[key]) return false;
    return true;
  };
  const previousHits = new Map<string, PatternHitDTO>();
  const stableHits = createMemo(() => {
    const seen = new Set<string>();
    const rows = props.hits.map((hit) => {
      const key = hitKey(hit);
      seen.add(key);
      const previous = previousHits.get(key);
      const kept =
        previous && previous !== hit && shallowEqualHit(previous, hit) ? previous : hit;
      previousHits.set(key, kept);
      return kept;
    });
    // Drop hits that left the result set; the map stays bounded by the list.
    if (previousHits.size > seen.size) {
      for (const key of previousHits.keys()) if (!seen.has(key)) previousHits.delete(key);
    }
    return rows;
  });

  // Measure the scroll region (not the table, whose min-width would feed back
  // into the measurement) and bucket it into a layout tier; the tier signal
  // only changes at breakpoints, so a panel drag does not rebuild columns per
  // pixel. Mirrors ScreenerTable's scrollport ResizeObserver.
  const [rootEl, setRootEl] = createSignal<HTMLDivElement>();
  const [layoutTier, setLayoutTier] = createSignal<PatternListLayoutTier>("wide");
  onMount(() => {
    const root = rootEl();
    const target =
      root?.querySelector<HTMLElement>('[data-testid="patterns-list-scroll-region"]') ?? root;
    if (!target) return;
    const measure = () => {
      if (target.clientWidth > 0) setLayoutTier(tierForWidth(target.clientWidth));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width;
      if (typeof width === "number" && width > 0) setLayoutTier(tierForWidth(width));
      else measure();
    });
    observer.observe(target);
    onCleanup(() => observer.disconnect());
  });

  // One row in the tab order; Up/Down/Home/End move focus across the full
  // sorted set (the table keeps the focused row mounted while virtualizing).
  const roving = useRovingRowNavigation({
    container: rootEl,
    rowCount: () => props.hits.length,
    // The table is keyed on the rail sort, so a sort change remounts it.
    tableKey: () => props.sort,
    dataKey: () => props.hits,
  });

  // Row intent: entering a row with the pointer or landing focus on it warms
  // the lazy chart module once and the row's chart data. mouseenter (not
  // mousemove/mouseover) means a pointer run across the row is free, and the
  // data prefetch joins any in-flight/cached request downstream.
  const prefetchRow = (hit: PatternHitDTO) => {
    dock.prefetchChartModule?.();
    props.onChartPrefetch?.(hit.symbol);
  };

  // A hit's identity fields are immutable, so join each row once and reuse the
  // key across the style and attribute callbacks for that instance's lifetime.
  const rowKeyCache = new WeakMap<PatternHitDTO, string>();
  const rowKey = (hit: PatternHitDTO): string => {
    let key = rowKeyCache.get(hit);
    if (key === undefined) {
      key = fullscreenDedupeKey(hit);
      rowKeyCache.set(hit, key);
    }
    return key;
  };

  const columns = createMemo<TableColumnDef<PatternHitDTO>[]>(() => {
    const tier = layoutTier();
    const sizes = PATTERN_LIST_TIER_SIZES[tier];
    const compactStatus = tier === "compact" || tier === "micro";
    return [
    {
      id: "symbol",
      header: "Symbol",
      accessorKey: "symbol",
      // 216 (wide/narrow) = dense padding (12) + avatar/copy/chart/options (~76) + row badges
      // (F&O/No-chart/members) + symbol text; at 176 the triple-badge row left
      // the symbol 0px and even a plain F&O row ellipsized past ~8 chars.
      // Compact/micro keep avatar + symbol (min 3.5ch, full label in the title)
      // + at most one tag; copy/chart/options and the trailing badges collapse
      // into one +N disclosure so the symbol can never be squeezed to zero.
      size: sizes.symbol,
      meta: { align: "left" },
      cell: (ctx) => {
        const hit = ctx.row.original;
        const symbol = hit.symbol;
        const label = () => displaySymbol(symbol);
        const dense = tier === "compact" || tier === "micro";
        const options = hasTag(hit, "F&O");
        const noChart = hitMissingCandles(hit);
        const canShowMembers = Boolean(props.onShowMembers && hasIndexMembers(symbol));
        return (
          // Not the kit's `SymbolCell`: this identity column also carries the
          // TradingView link, F&O tag and members trigger.
          <Box className="flex min-w-0 items-center gap-[2px]">
            <SymbolAvatar symbol={symbol} name={hit.name ?? undefined} logo={symbolLogoUrl(symbol)} size={18} />
            <SymbolLink
              symbol={symbol}
              testId={`patterns-list-tv-${symbol}`}
              chartTestId={`patterns-list-chart-${symbol}`}
              // The symbol text is the in-app chart destination; TradingView
              // moves to its explicit ↗ icon.
              inAppText
              tvIcon
              showChart={!dense}
              showCopy={!dense}
              showOptions={!dense && options}
              onOpen={props.onSymbolOpen}
              onChartPrefetch={props.onChartPrefetch}
              size="xs"
              weight={600}
              className="flex-1"
              // Inline so it beats SymbolLink's own min-w-0: the text keeps a
              // floor even when every sibling is present.
              style={{ "min-width": "3.5ch" }}
            >
              <span class="block min-w-0 truncate" title={label()}>
                {label()}
              </span>
            </SymbolLink>
            <PatternTags
              tags={rowTags(hit)}
              symbol={symbol}
              testIdPrefix="patterns-list"
              showEtf={false}
              compact
            />
            <Show when={!dense && noChart}>
              <ChartDataBadge symbol={symbol} data-testid={`patterns-list-no-chart-${symbol}`} />
            </Show>
            <Show when={!dense && canShowMembers}>
              <MembersButton
                symbol={symbol}
                testId={`patterns-list-members-${symbol}`}
                onShowMembers={props.onShowMembers}
              />
            </Show>
            <Show when={dense}>
              <SymbolOverflowMenu
                symbol={symbol}
                options={options}
                noChart={noChart}
                members={canShowMembers}
                onShowMembers={props.onShowMembers}
                onSymbolOpen={props.onSymbolOpen}
                onChartPrefetch={props.onChartPrefetch}
              />
            </Show>
          </Box>
        );
      },
    },
    {
      id: "pattern",
      header: "Pattern",
      accessorKey: "pattern_name",
      size: sizes.pattern,
      meta: { align: "left" },
      cell: (ctx) => (
        <Box className="flex min-w-0 items-center gap-1">
          <PatternFreshnessDot hit={ctx.row.original} testId={`patterns-list-freshness-${ctx.row.original.symbol}`} />
          <TextCell value={ctx.row.original.pattern_name} title={ctx.row.original.pattern_name ?? undefined} />
          <Text
            size="xs"
            c="dimmed"
            span
            truncate
            data-testid={`patterns-list-tf-${ctx.row.original.symbol}`}
            title={ctx.row.original.timeframe}
            className="shrink-0"
          >
            {formatTfLabel(ctx.row.original.timeframe)}
          </Text>
        </Box>
      ),
    },
    {
      id: "confidence",
      header: () => (
        <abbr
          title={PATTERN_CONFIDENCE_TOOLTIP}
          className="cursor-help no-underline"
        >
          Score
        </abbr>
      ),
      accessorKey: "confidence",
      size: sizes.score,
      meta: { align: "right" },
      cell: (ctx) => (
        // Confidence policy: one decimal + "%" via the shared anatomy helper.
        <NumCell value={ctx.row.original.confidence} format={formatConfidence} fw={600} />
      ),
    },
    {
      id: "breakout_score",
      header: () => (
        <span title="Breakout conviction from the pattern scan — distinct from fit confidence.">
          BO
        </span>
      ),
      accessorKey: "breakout_score",
      // 0 below the narrow breakpoint hides the column (see tier comment).
      size: sizes.breakout,
      meta: { align: "right" },
      cell: (ctx) => (
        <NumCell value={ctx.row.original.breakout_score} signed format={formatScore} />
      ),
    },
    {
      id: "direction",
      header: "Dir",
      accessorKey: "direction",
      size: sizes.direction,
      meta: { align: "center" },
      cell: (ctx) => (
        <DirectionGlyph
          direction={ctx.row.original.direction}
          className="block w-full min-w-0 text-center font-bold truncate"
        />
      ),
    },
    {
      id: "status",
      header: "Status",
      accessorKey: "status",
      size: sizes.status,
      meta: { align: "center" },
      cell: (ctx) => <StatusCell hit={ctx.row.original} compact={compactStatus} />,
    },
    {
      id: "quality",
      header: () => (
        <abbr title="Shape quality" className="cursor-help no-underline">
          Q
        </abbr>
      ),
      accessorKey: "quality",
      size: 44,
      meta: { align: "center" },
      cell: (ctx) => <QualityGlyph quality={ctx.row.original.quality} />,
    },
    {
      id: "gap52w",
      header: "52W gap %",
      accessorFn: (hit) => hit.to_52w_high,
      size: 90,
      meta: { align: "right" },
      cell: (ctx) => <NumCell value={ctx.row.original.to_52w_high} format={gapPct} />,
    },
    {
      id: "range_pos",
      header: () => (
        <abbr
          title="Position within the pattern's price range, 0% at the low and 100% at the high."
          className="cursor-help no-underline"
        >
          Pos %
        </abbr>
      ),
      accessorKey: "range_pos",
      size: 70,
      meta: { align: "right" },
      cell: (ctx) => {
        const hit = ctx.row.original;
        return (
          <NumCell
            // accessorKey stays numeric for header sorting; only the rendered
            // cell is gated because non-base rows have no meaningful range_pos.
            value={isBaseHit(hit) ? hit.range_pos : null}
            format={formatRangePos}
            testId={`patterns-list-pos-${hit.symbol}`}
          />
        );
      },
    },
    {
      id: "bars_ago",
      header: () => (
        <abbr
          title="Bars between the pattern's last bar and the latest scanned bar. 1D/1W show days/weeks; intraday shows bars."
          className="cursor-help no-underline"
        >
          Age
        </abbr>
      ),
      accessorKey: "bars_ago",
      // 168 = dense padding (12) + widest bucket label at 12px mono
      // ("forming · 99 bars ago" 21ch ≈152px; "formed 129 bars ago" 19ch
      // ≈137px; "failed · 129 bars" 17ch ≈123px — failed drops "ago").
      // Measured live at 156: 20ch labels rendered 145px into a 144px
      // content box and clipped to "failed · 33 bars a…". Funded by the
      // Pattern column's 210→198 shrink above, so total width is unchanged.
      // `truncate` keeps any longer label a clean ellipsis, with the
      // date/clock in the title.
      size: 168,
      meta: { align: "right" },
      cell: (ctx) => (
        <Text
          size="xs"
          span
          title={patternAgeTooltip(ctx.row.original)}
          className="block w-full min-w-0 truncate font-mono tabular-nums text-right"
        >
          {patternAgeLabel(ctx.row.original)}
        </Text>
      ),
    },
    {
      id: "price",
      header: "Price",
      accessorFn: hitLastPrice,
      // 112 covers a grouped seven-digit price ("₹10,00,000.00" ≈ 94px +
      // dense padding) that hard-clipped at 100.
      size: 112,
      meta: { align: "right" },
      cell: (ctx) => <NumCell value={hitLastPrice(ctx.row.original)} format={formatPatternPrice} fw={600} />,
    },
    {
      id: "chg",
      header: "Chg %",
      accessorFn: hitChangePct,
      size: 90,
      meta: { align: "right" },
      cell: (ctx) => (
        <NumCell value={hitChangePct(ctx.row.original)} signed format={formatPatternChange} />
      ),
    },
    {
      id: "to_trigger",
      header: "To trigger",
      // Backend-computed `pct_to_trigger`, rendered verbatim (null = no trigger).
      accessorFn: (hit) => hit.pct_to_trigger ?? null,
      size: 100,
      meta: { align: "right" },
      cell: (ctx) => {
        const raw = ctx.row.original.pct_to_trigger;
        const distance = raw != null && Number.isFinite(raw) ? raw : null;
        return (
          <NumCell
            value={distance}
            format={(v) => formatSignedPct1(v)}
            fw={600}
            tone={distance != null && distance > 0 ? "success" : "dimmed"}
          />
        );
      },
    },
    ];
  });

  return (
    <div ref={setRootEl} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <PatternScrollRegion
      testId="patterns-list-scroll-region"
      cueTestId="patterns-list-scroll-cue"
      ariaLabel="Pattern list, scroll vertically for more rows and sideways for more columns"
      stickyFirstColumn
      vertical
      onKeyDown={roving.onKeyDown}
    >
      <Show when={props.sort || "default"} keyed>
        <TanStackTable
          data={stableHits()}
          columns={columns()}
          dataTestId="patterns-list"
          ariaLabel="Pattern results, list"
          loading={props.loading}
          dense
          fillContainer
          stickyHeader
          // True windowing: the table's own scrollport is the vertical owner
          // (the region forwards arrow keys to it), so a 1000-hit result mounts
          // only the window around the viewport instead of every row.
          virtualize
          rowWindowSize={80}
          focusIndex={roving.index()}
          // Sort keys match the server ordering (confidence desc / bars_ago asc /
          // range_pos desc / breakout_score desc). Controlled when the page
          // lifts the sort (`sorting`); otherwise seeded once from `sort`.
          // Header clicks toggle desc↔asc only — never clear to no-sort —
          // for both the controlled (lifted-hook guard) and uncontrolled paths.
          enableSortingRemoval={false}
          sorting={props.sorting}
          onSortingChange={props.onSortingChange}
          initialState={{ sorting: sortingFor(props.sort) }}
          onRowClick={props.onSelect}
          onSortedRowsChange={props.onOrderChange}
          getRowStyle={(hit) => {
            const key = activeKey();
            return key && rowKey(hit) === key
              ? {
                  // 8% keeps every P&L ink at AA on the active row; the 3px
                  // amber edge carries selection without relying on the wash.
                  "background-color": "var(--color-fin-state-selected-subtle)",
                  "box-shadow": "inset 3px 0 0 var(--color-fin-primary)",
                }
              : undefined;
          }}
          getRowAttributes={(hit, index) => {
            const key = activeKey();
            const active = Boolean(key && rowKey(hit) === key);
            return {
              // Announced, not only painted: aria-current names the row whose
              // chart is docked; data-active stays for the visual tests.
              ...(active ? { "data-active": "true", "aria-current": "true" } : {}),
              ...roving.rowAttributes(index),
              // The shared row-attribute bag is typed for data/aria values,
              // but Solid's spread also installs DOM listeners. mouseenter
              // (not mousemove/mouseover) keeps a pointer run across the row
              // to one intent; focus is the keyboard equivalent.
              ...({
                onMouseEnter: () => prefetchRow(hit),
                onFocus: () => prefetchRow(hit),
              } as unknown as Record<string, string | number | undefined>),
            };
          }}
          getRowTestId={(hit) =>
            `patterns-list-row-${hit.symbol}-${hit.pattern_id}${hit.id != null ? `-${hit.id}` : ""}`
          }
        />
      </Show>
    </PatternScrollRegion>
    </div>
  );
}
