import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Box, Text } from "@/ui";
import { badgeTone, componentTokenVar } from "@/ui/componentTokens";
import { alpha, PRIMARY } from "@/ui/palette";
import type { TableColumnDef } from "@/components/common/TanStackTable";
import { TanStackTable } from "@/components/common/TanStackTable";
import { BadgeCell, NumCell, TextCell } from "@/components/common";
import { formatPercentage } from "@/utils/ui-helpers";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { fullscreenDedupeKey } from "@/utils/patterns/fullscreenKey";
import { SymbolLink } from "@/components/common/SymbolLink";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import { hasIndexMembers } from "@/config/indexGroups";
import { MembersButton } from "./MembersButton";
import { PatternScrollRegion } from "./PatternScrollRegion";
import { displayStatusForHit } from "./patternDisplayStatus";
import { directionGlyph, directionTone, formatTfLabel } from "./symbolMatrix";
import { qualityBadgeTone, qualityInfo, qualityLabel, titleCase } from "./patternTone";
import { formatChartPrice } from "./chartFormat";
import { formatOneDecimal, formatRangePos, formatScore, formatSignedPct1, hitChangePct, hitLastPrice, hitMissingCandles, isBaseHit, patternAgeLabel, patternAgeTooltip } from "./patternFormat";
import { PatternTags, hasTag, rowTags } from "./rowBadges";
import { ChartDataBadge } from "./ChartDataBadge";
import { PatternFreshnessDot } from "./PatternFreshnessDot";

export interface PatternListViewProps {
  hits: PatternHitDTO[];
  onSelect: (hit: PatternHitDTO) => void;
  onShowMembers?: (symbol: string) => void;
  sort?: string;
  activeHit?: PatternHitDTO | null;
  /** Emits the rows in rendered (post-sort) order for prev/next navigation. */
  onOrderChange?: (hits: PatternHitDTO[]) => void;
  onSymbolOpen?: (symbol: string) => void;
  onChartPrefetch?: (symbol: string) => void;
}

function sortingFor(sort?: string): { id: string; desc: boolean }[] {
  if (sort === "newest") return [{ id: "bars_ago", desc: false }];
  if (sort === "range_pos") return [{ id: "range_pos", desc: true }];
  if (sort === "breakout") return [{ id: "breakout_score", desc: true }];
  // `distance` is client-ordered by absolute distance in `sortStreamedHits`;
  // seed no header sort so the table keeps that order.
  if (sort === "distance") return [];
  return [{ id: "confidence", desc: true }];
}

/**
 * Responsive tiers measured from this table's own column widths. Through the
 * Status column the wide layout sums 216+210+70+52+44+148=740px, so a 678px
 * desk panel clipped Status mid-badge. Hiding BO+DIR (`size: 0` — the table
 * treats size-0 as a non-declared spacer: no header/cell renders, but the
 * column stays in `props.columns` so its sort key keeps resolving) drops that
 * to 644px. Below 658px Symbol/Pattern/Status shrink (through-Status 530px)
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
  wide: { symbol: 216, pattern: 210, score: 70, breakout: 52, direction: 44, status: 148 },
  narrow: { symbol: 216, pattern: 210, score: 70, breakout: 0, direction: 0, status: 148 },
  compact: { symbol: 200, pattern: 164, score: 70, breakout: 0, direction: 0, status: 96 },
  micro: { symbol: 176, pattern: 128, score: 64, breakout: 0, direction: 0, status: 96 },
};

function gapPct(value: number): string {
  return `${formatOneDecimal(value)}%`;
}

function StatusCell(props: { hit: PatternHitDTO; compact?: boolean }) {
  const display = () => displayStatusForHit(props.hit);
  const label = () => titleCase(display().label);
  const badge = (
    <BadgeCell
      label={label()}
      color={display().tone === "neutral" ? "default" : display().tone}
      // Compact badges can ellipsise, so the title carries the full label.
      title={props.compact ? `${label()}: ${display().tooltip}` : display().tooltip}
      testId={`patterns-status-${String(props.hit.status ?? "").toLowerCase() || "unknown"}`}
    />
  );
  if (!props.compact) return badge;
  // Let the pill shrink into its cell instead of spilling past it: BadgeCell's
  // badge is shrink-0/nowrap, so the wrapper opts the badge and its text span
  // back into min-w-0/truncate.
  return (
    <Box className="flex min-w-0 max-w-full items-center justify-center overflow-hidden [&>div]:min-w-0 [&>div]:max-w-full [&>div>span]:min-w-0 [&>div>span]:max-w-full [&>div>span]:shrink [&>div>span>span]:min-w-0 [&>div>span>span]:truncate">
      {badge}
    </Box>
  );
}

/** Compact direction glyph: ▲ bullish / ▼ bearish / ◆ otherwise (value kept in title + sr-only text). */
function DirectionGlyph(props: { direction: string | null | undefined }) {
  const raw = () => String(props.direction ?? "—").toLowerCase();
  return (
    <Text
      fw={700}
      // Badge ink, not the raw anchor: NEGATIVE on the PRIMARY@12% active-row
      // tint is 4.48:1, badge text clears it (contrast.test.ts).
      style={{ color: componentTokenVar(`ui-badge-${badgeTone(directionTone(props.direction))}-text`) }}
      title={raw()}
      truncate
      className="block w-full min-w-0 text-center"
    >
      {/* aria-label is prohibited on a generic element (axe
          aria-prohibited-attr); sr-only text carries the value instead. */}
      <span aria-hidden="true">{directionGlyph(props.direction)}</span>
      <span class="sr-only">{raw()}</span>
    </Text>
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
  // Resolved once per active change: each row used to re-join the docked hit's
  // identity three times, so a highlight move rebuilt 200×3 keys for nothing.
  const activeKey = createMemo(() => (props.activeHit ? fullscreenDedupeKey(props.activeHit) : null));

  // Measure the scroll region (not the table, whose min-width would feed back
  // into the measurement) and bucket it into a layout tier; the tier signal
  // only changes at breakpoints, so a panel drag does not rebuild columns per
  // pixel. Mirrors ScreenerTable's scrollport ResizeObserver.
  let rootEl: HTMLDivElement | undefined;
  const [layoutTier, setLayoutTier] = createSignal<PatternListLayoutTier>("wide");
  onMount(() => {
    const target =
      rootEl?.querySelector<HTMLElement>('[data-testid="patterns-list-scroll-region"]') ?? rootEl;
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
      // Smaller tiers trade that headroom so the primary columns fit.
      size: sizes.symbol,
      meta: { align: "left" },
      cell: (ctx) => {
        const hit = ctx.row.original;
        const symbol = hit.symbol;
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
              showOptions={hasTag(hit, "F&O")}
              onOpen={props.onSymbolOpen}
              onChartPrefetch={props.onChartPrefetch}
              showCopy
              size="xs"
              weight={600}
              className="flex-1"
            />
            <PatternTags
              tags={rowTags(hit)}
              symbol={symbol}
              testIdPrefix="patterns-list"
              showEtf={false}
              compact
            />
            <Show when={hitMissingCandles(hit)}>
              <ChartDataBadge symbol={symbol} data-testid={`patterns-list-no-chart-${symbol}`} />
            </Show>
            <Show when={canShowMembers}>
              <MembersButton
                symbol={symbol}
                testId={`patterns-list-members-${symbol}`}
                onShowMembers={props.onShowMembers}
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
          title="Pattern-fit confidence (geometry fit, R², volume) — not breakout conviction."
          className="cursor-help no-underline"
        >
          Score
        </abbr>
      ),
      accessorKey: "confidence",
      size: sizes.score,
      meta: { align: "right" },
      cell: (ctx) => (
        // Confidence policy: one decimal via `formatScore`, no "%" suffix.
        <NumCell value={ctx.row.original.confidence} format={formatScore} fw={600} />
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
      cell: (ctx) => <DirectionGlyph direction={ctx.row.original.direction} />,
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
      // 156 = dense padding (12) + worst realistic bucket label at 12px mono
      // ("just formed · 2 bars" / "123 bars ago" ≈ 144px). At 120 the final
      // glyph hard-clipped against Price with no ellipsis. `truncate` keeps
      // any longer label a clean ellipsis, with the date/clock in the title.
      size: 156,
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
      cell: (ctx) => <NumCell value={hitLastPrice(ctx.row.original)} format={formatChartPrice} fw={600} />,
    },
    {
      id: "chg",
      header: "Chg %",
      accessorFn: hitChangePct,
      size: 90,
      meta: { align: "right" },
      cell: (ctx) => (
        <NumCell value={hitChangePct(ctx.row.original)} signed format={formatPercentage} />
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
    <div ref={(el) => (rootEl = el)} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <PatternScrollRegion
      testId="patterns-list-scroll-region"
      cueTestId="patterns-list-scroll-cue"
      ariaLabel="Pattern list, scroll vertically for more rows and sideways for more columns"
      stickyFirstColumn
      vertical
    >
      <Show when={props.sort || "default"} keyed>
        <TanStackTable
          data={props.hits}
          columns={columns()}
          dataTestId="patterns-list"
          dense
          fillContainer
          stickyHeader
          // Sort keys match the server ordering (confidence desc / bars_ago asc /
          // range_pos desc / breakout_score desc).
          initialState={{ sorting: sortingFor(props.sort) }}
          onRowClick={props.onSelect}
          onSortedRowsChange={props.onOrderChange}
          getRowStyle={(hit) => {
            const key = activeKey();
            return key && rowKey(hit) === key
              ? {
                  "background-color": alpha(PRIMARY, 0.12),
                  "box-shadow": `inset 3px 0 0 ${PRIMARY}`,
                }
              : undefined;
          }}
          getRowAttributes={(hit) => {
            const key = activeKey();
            return { "data-active": key && rowKey(hit) === key ? "true" : undefined };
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
