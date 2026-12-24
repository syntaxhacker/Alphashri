import { createMemo, createSignal, For, Show } from "solid-js";
import { badgeTone, componentTokenVar } from "@/ui/componentTokens";
import { Box, Text } from "@/ui";
import type { TableColumnDef } from "@/components/common/TanStackTable";
import { TanStackTable } from "@/components/common/TanStackTable";
import { NumCell } from "@/components/common";
import type { PatternMatrixHitDTO } from "@/types/chartPatterns";
import { SymbolLink } from "@/components/common/SymbolLink";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import { hasIndexMembers } from "@/config/indexGroups";
import { MembersButton } from "./MembersButton";
import { PatternScrollRegion, useRovingRowNavigation } from "./PatternScrollRegion";
import {
  formatTfLabel,
  isFresherHit,
  matrixTfOrder,
  type MatrixCell,
  type PatternMatrixRow,
} from "./symbolMatrix";
import { formatRangePos, hitKnownMissingCandles, isBaseHit, PATTERNS_EMPTY_COPY, patternFreshnessBucket } from "./patternFormat";
import { displayStatusForHit } from "./patternDisplayStatus";
import { changeTextTone, displayToneToBadgeTone } from "./patternTone";
import {
  formatConfidence,
  formatPatternChange,
  formatPatternPrice,
} from "./patternAnatomy";
import { DirectionGlyph, hasTag } from "./rowBadges";
import { ChartDataBadge } from "./ChartDataBadge";

export interface PatternSymbolMatrixProps {
  rows: PatternMatrixRow[];
  timeframes: string[];
  onSelect: (hit: PatternMatrixHitDTO) => void;
  onShowMembers?: (symbol: string) => void;
  loading?: boolean;
  emptyMessage?: string;
  activeSymbol?: string | null;
  /** Emits the rows in rendered (post-sort) order for prev/next navigation. */
  onRowsChange?: (rows: PatternMatrixRow[]) => void;
  onSymbolOpen?: (symbol: string) => void;
  onChartPrefetch?: (symbol: string) => void;
}

const MAX_CHIPS = 8;
// Sized numeric columns already carry their values at 390px; the extra width
// keeps the unsized chip column from collapsing into a mid-word clip.
const MIN_MATRIX_WIDTH = 720;
const MIN_COLUMN_WIDTH = 76;

interface PreparedChips {
  /** First page of chips, rendered while collapsed. */
  shown: PatternMatrixHitDTO[];
  /** Every chip, revealed by the `+N` control. */
  ordered: PatternMatrixHitDTO[];
  extra: number;
}

const EMPTY_CHIPS: PreparedChips = { shown: [], ordered: [], extra: 0 };

const STATUS_RANK: Record<string, number> = { confirmed: 0, forming: 1, failed: 2, marginal: 2 };
const DIRECTION_RANK: Record<string, number> = { bullish: 0, bearish: 1, neutral: 2 };

/** Same logical hit: id wins when both carry one, else the matrix identity fields. */
function sameMatrixHit(a: PatternMatrixHitDTO, b: PatternMatrixHitDTO): boolean {
  if (a.id != null && b.id != null) return a.id === b.id;
  return a.symbol === b.symbol && a.pattern_id === b.pattern_id && a.timeframe === b.timeframe;
}

function compareConviction(a: PatternMatrixHitDTO, b: PatternMatrixHitDTO): number {
  const confA = a.confidence ?? Number.NEGATIVE_INFINITY;
  const confB = b.confidence ?? Number.NEGATIVE_INFINITY;
  if (confA !== confB) return confB - confA;
  return (a.bars_ago ?? Number.POSITIVE_INFINITY) - (b.bars_ago ?? Number.POSITIVE_INFINITY);
}

function rank(map: Record<string, number>, value: unknown): number {
  return map[String(value ?? "").toLowerCase()] ?? 3;
}

function sortHits(hits: PatternMatrixHitDTO[]): PatternMatrixHitDTO[] {
  // Decorate once: the original comparator recomputed lowercased ranks on every
  // pairwise comparison, which dominated rows with many chips.
  return hits
    .map((hit, index) => ({
      hit,
      index,
      status: rank(STATUS_RANK, hit.status),
      direction: rank(DIRECTION_RANK, hit.direction),
      confidence: hit.confidence ?? 0,
    }))
    .sort(
      (a, b) =>
        a.status - b.status ||
        a.direction - b.direction ||
        b.confidence - a.confidence ||
        a.index - b.index,
    )
    .map((entry) => entry.hit);
}

/** Render/build counters for the matrix perf work. Every render/memo rebuild
 *  bumps the matching counter so tests can assert that columns/cells are not
 *  rebuilt when only callback identity changes. */
export interface MatrixRenderStats {
  matrixRenders: number;
  columnsBuilds: number;
  visibleRowsBuilds: number;
  symbolCellRenders: number;
  tfGlyphRenders: number;
  patternChipRenders: number;
  numTextRenders: number;
}

const matrixStats: MatrixRenderStats = {
  matrixRenders: 0,
  columnsBuilds: 0,
  visibleRowsBuilds: 0,
  symbolCellRenders: 0,
  tfGlyphRenders: 0,
  patternChipRenders: 0,
  numTextRenders: 0,
};

export function matrixRenderStats(): Readonly<MatrixRenderStats> {
  // Copy so callers can take before/after snapshots without aliasing the live counters.
  return { ...matrixStats };
}

export function matrixRenderStatsReset(): void {
  for (const key of Object.keys(matrixStats) as Array<keyof MatrixRenderStats>) {
    matrixStats[key] = 0;
  }
}

/** Numeric cell with the matrix render counter kept for the perf suite. */
function NumText(props: {
  value: number | null | undefined;
  format: (value: number) => string;
  tone?: "success" | "error" | "dimmed" | "default";
  testId?: string;
}) {
  matrixStats.numTextRenders += 1;
  return (
    <NumCell
      value={props.value}
      format={props.format}
      tone={props.tone}
      fw={600}
      testId={props.testId}
    />
  );
}

/**
 * Not the kit's `SymbolCell`: this identity column also carries the chart
 * icon and the index-members trigger under its own `patterns-matrix-*` test ids.
 */
function SymbolCell(props: {
  row: PatternMatrixRow;
  onShowMembers?: (symbol: string) => void;
  onSymbolOpen?: (symbol: string) => void;
  onChartPrefetch?: (symbol: string) => void;
}) {
  matrixStats.symbolCellRenders += 1;
  const row = () => props.row;
  const canShowMembers = () => Boolean(props.onShowMembers && hasIndexMembers(row().symbol));
  return (
    <Box className="min-w-0">
      <Box className="flex min-w-0 items-center gap-[2px]">
        <SymbolAvatar symbol={row().symbol} logo={symbolLogoUrl(row().symbol)} size={14} />
        <SymbolLink
          symbol={row().symbol}
          testId={`patterns-matrix-tv-${row().symbol}`}
          chartTestId={`patterns-matrix-chart-${row().symbol}`}
          showOptions={hasTag(row().best, "F&O")}
          onOpen={props.onSymbolOpen}
          onChartPrefetch={props.onChartPrefetch}
          showCopy
          size="xs"
          weight={700}
          className="shrink-0"
          textClassName="min-w-[36px]"
        />
        <Show when={canShowMembers()}>
          <MembersButton
            symbol={row().symbol}
            testId={`patterns-matrix-members-${row().symbol}`}
            onShowMembers={props.onShowMembers}
            size={14}
            iconSize={11}
          />
        </Show>
        <Show when={hitKnownMissingCandles(row().best)}>
          <ChartDataBadge
            symbol={row().symbol}
            data-testid={`patterns-matrix-no-chart-${row().symbol}`}
          />
        </Show>
      </Box>
      <Show when={row().name}>
        <Text c="dimmed" truncate title={row().name ?? undefined} className="text-ui-micro leading-[1.1]">
          {row().name}
        </Text>
      </Show>
    </Box>
  );
}

function TfGlyph(props: { cell: MatrixCell | undefined }) {
  matrixStats.tfGlyphRenders += 1;
  const cell = () => props.cell;
  if (!cell()) {
    return (
      <Text c="dimmed" className="text-ui-micro leading-[1.1]">
        —
      </Text>
    );
  }
  return (
    <span
      title={
        cell()!.count > 1
          ? `${cell()!.count} patterns · latest: ${cell()!.patterns.join(", ")}`
          : `1 pattern: ${cell()!.patterns.join(", ")}`
      }
      className="inline-flex items-center justify-center gap-[1px]"
    >
      <DirectionGlyph
        direction={cell()!.direction}
        glyphClassName="text-ui-micro font-bold leading-none"
      />
      <Show when={cell()!.count > 1}>
        <span className="text-ui-micro leading-none text-fin-text-muted">
          {cell()!.count}
        </span>
      </Show>
    </span>
  );
}

function PatternChip(props: { hit: PatternMatrixHitDTO; onSelect: (hit: PatternMatrixHitDTO) => void }) {
  matrixStats.patternChipRenders += 1;
  const hit = () => props.hit;
  const status = () => displayStatusForHit(hit());
  const failed = () => patternFreshnessBucket(hit()) === "failed";
  // Badge text-on-wash pairing: the raw anchor ink on its own tint falls below
  // AA for 12px text, the tone's badge ink on its wash clears it on the row.
  // Chip wash/border follow STATUS (confirmed/forming/…); direction stays on
  // the row glyph so colour carries one meaning per element.
  const badge = () => badgeTone(displayToneToBadgeTone(status().tone));
  const label = () => `${hit().pattern_name} ${formatTfLabel(hit().timeframe)}`;
  return (
    <button
      type="button"
      aria-label={`Open ${label()} chart`}
      data-status={String(hit().status ?? "").toLowerCase() || undefined}
      onClick={(event) => {
        event.stopPropagation();
        props.onSelect(hit());
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        props.onSelect(hit());
      }}
      title={`${label()} — ${status().label}`}
      // h-6 (24px) meets the WCAG 2.5.8 target minimum; the dense row grows to
      // fit and the table's measured row height keeps spacer maths honest.
      className="inline-flex h-6 shrink-0 cursor-pointer select-none items-center whitespace-nowrap rounded-[3px] border px-1 text-ui-micro leading-none"
      style={{
        "border-color": failed()
          ? componentTokenVar("ui-badge-negative-main")
          : componentTokenVar(`ui-badge-${badge()}-main`),
        "border-style": failed() ? "dashed" : "solid",
        background: componentTokenVar(`ui-badge-${badge()}-wash`),
        color: componentTokenVar(`ui-badge-${badge()}-text`),
      }}
    >
      {label()}
    </button>
  );
}

export function PatternSymbolMatrix(props: PatternSymbolMatrixProps) {
  matrixStats.matrixRenders += 1;

  const orderedTimeframes = createMemo(() => matrixTfOrder(props.timeframes));

  // Keyed on the source row object + ordered-timeframe array, so a fresh rows
  // array holding the same row objects (a filter pass, a chip click, a selection
  // change) keeps every derived reference. TanStackTable's stable row slots then
  // see an unchanged frame and skip re-rendering those cells.
  const rowCache = new WeakMap<
    PatternMatrixRow,
    { tfs: string[]; derived: PatternMatrixRow | null }
  >();
  const chipsCache = new WeakMap<PatternMatrixHitDTO[], PatternMatrixHitDTO[]>();
  const chipsByRow = new WeakMap<PatternMatrixRow, PreparedChips>();

  const orderedChips = (hits: PatternMatrixHitDTO[]): PatternMatrixHitDTO[] => {
    const cached = chipsCache.get(hits);
    if (cached) return cached;
    const ordered = sortHits(hits);
    chipsCache.set(hits, ordered);
    return ordered;
  };

  const visibleRows = createMemo(() => {
    matrixStats.visibleRowsBuilds += 1;
    const tfs = orderedTimeframes();
    const allowed = new Set(tfs);
    const out: PatternMatrixRow[] = [];
    for (const row of props.rows) {
      let cached = rowCache.get(row);
      let derived: PatternMatrixRow | null;
      if (cached && cached.tfs === tfs) {
        derived = cached.derived;
      } else {
        // Group the surviving hits per timeframe: the glyph columns, the row's
        // best and the chip list all read from this one pass, never from the
        // backend cell map alone (that map still describes hits the active
        // filters may have removed).
        const groups = new Map<string, PatternMatrixHitDTO[]>();
        for (const hit of row.hits) {
          if (!allowed.has(hit.timeframe)) continue;
          const group = groups.get(hit.timeframe);
          if (group) group.push(hit);
          else groups.set(hit.timeframe, [hit]);
        }
        const timeframes: Record<string, MatrixCell> = {};
        const hits: PatternMatrixHitDTO[] = [];
        for (const [tf, group] of groups) {
          let latest = group[0];
          for (const hit of group) {
            if (isFresherHit(hit, latest)) latest = hit;
          }
          hits.push(latest);
          const base = row.timeframes[tf];
          // The backend cell aggregates every stored hit for the timeframe
          // while `row.hits` carries only the latest per timeframe. Keep the
          // aggregate count while the cell still describes a surviving hit;
          // once filters remove that hit, only what is left is real.
          const baseStillShown =
            base != null && (base.best_id == null || group.some((hit) => hit.id === base.best_id));
          timeframes[tf] = {
            direction: latest.direction,
            status: latest.status,
            count: baseStillShown ? Math.max(base.count, group.length) : group.length,
            confidence: latest.confidence ?? base?.confidence ?? null,
            patterns: latest.pattern_name ? [latest.pattern_name] : [],
            best_id: latest.id ?? null,
          };
        }
        if (hits.length === 0) {
          derived = null;
        } else {
          // Linear best-of preserves sort's stable first-on-tie without a second array.
          let best: PatternMatrixHitDTO | null = null;
          for (const hit of hits) {
            if (!best || compareConviction(hit, best) < 0) best = hit;
          }
          // One best policy: the row's backend best (buildMatrixRows already
          // swapped in the enriched feed twin when one exists) wins whenever
          // it is among the visible hits for the selected TFs, so the score,
          // chips, row click and the emitted dock sequence all name the same
          // hit. The recomputed best-of above stays the fallback when the
          // backend best sits outside the selected TFs or was filtered out.
          if (row.best && allowed.has(row.best.timeframe)) {
            const backendBest = hits.find((hit) => sameMatrixHit(row.best!, hit));
            if (backendBest) best = backendBest;
          }
          derived = { ...row, hits, best, hit_count: hits.length, timeframes };
          const ordered = orderedChips(hits);
          const shown = ordered.slice(0, MAX_CHIPS);
          chipsByRow.set(derived, {
            shown,
            ordered,
            extra: ordered.length - shown.length,
          });
        }
        cached = { tfs, derived };
        rowCache.set(row, cached);
      }
      if (derived) out.push(derived);
    }
    out.sort((a, b) => (a.best && b.best ? compareConviction(a.best, b.best) : a.best ? -1 : 1));
    return out;
  });

  const [rootEl, setRootEl] = createSignal<HTMLDivElement>();
  // One row in the tab order; Up/Down/Home/End move focus across the full
  // sorted set (the table keeps the focused row mounted while virtualizing).
  const roving = useRovingRowNavigation({
    container: rootEl,
    rowCount: () => visibleRows().length,
    dataKey: () => visibleRows(),
  });

  // `+N` reveals the chips the collapsed cell hides, per symbol.
  const [expandedChips, setExpandedChips] = createSignal<ReadonlySet<string>>(new Set());
  const isChipsExpanded = (symbol: string) => expandedChips().has(symbol);
  const toggleChips = (symbol: string) =>
    setExpandedChips((prev) => {
      const next = new Set(prev);
      if (next.has(symbol)) next.delete(symbol);
      else next.add(symbol);
      return next;
    });

  const onRowClick = (row: PatternMatrixRow) => {
    if (row.best) props.onSelect(row.best);
  };

  // `range_pos` is only produced by the consolidation detector (a base hit);
  // every other pattern leaves it null. A window without a single base
  // position would render the Pos % column as nothing but dashes, so it is
  // dropped entirely instead. A memo (not a plain read) keeps the columns memo
  // from rebuilding on row churn while the boolean stays unchanged.
  const hasPosValues = createMemo(() =>
    visibleRows().some(
      (row) =>
        row.best != null &&
        isBaseHit(row.best) &&
        row.best.range_pos != null &&
        Number.isFinite(row.best.range_pos),
    ),
  );

  // Cell renderers read the volatile props (selection, chip callbacks) only when
  // invoked, so this memo depends solely on the ordered timeframe list (plus
  // the Pos % presence boolean, which only notifies when it flips).
  const columns = createMemo<TableColumnDef<PatternMatrixRow>[]>(() => {
    matrixStats.columnsBuilds += 1;
    const tfColumns: TableColumnDef<PatternMatrixRow>[] = orderedTimeframes().map((tf) => ({
      id: `tf-${tf}`,
      header: formatTfLabel(tf),
      accessorFn: (row) => row.timeframes[tf]?.confidence ?? null,
      size: 40,
      meta: { align: "center" },
      cell: (ctx) => <TfGlyph cell={ctx.row.original.timeframes[tf]} />,
    }));

    return [
      {
        id: "symbol",
        header: "Symbol",
        accessorKey: "symbol",
        // 228 = dense padding (12) + avatar/copy/chart/options (~72) + the
        // 36px "No candles" marker + symbol text. At 192 a missing-candles
        // row left "IRCON" clipped to "IRC…" because the symbol link itself
        // could only shrink; long symbols such as RELIANCE still truncate
        // through min-w-0.
        size: 228,
        meta: { align: "left" },
        cell: (ctx) => (
          <SymbolCell
            row={ctx.row.original}
            onShowMembers={props.onShowMembers}
            onSymbolOpen={props.onSymbolOpen}
            onChartPrefetch={props.onChartPrefetch}
          />
        ),
      },
      {
        id: "ltp",
        header: "LTP",
        accessorKey: "ltp",
        size: 92,
        meta: { align: "right" },
        cell: (ctx) => <NumText value={ctx.row.original.ltp} format={formatPatternPrice} />,
      },
      {
        id: "chg",
        header: "Chg %",
        accessorKey: "day_change_pct",
        size: 74,
        meta: { align: "right" },
        cell: (ctx) => {
          const value = ctx.row.original.day_change_pct;
          return <NumText value={value} format={formatPatternChange} tone={changeTextTone(value)} />;
        },
      },
      ...tfColumns,
      {
        id: "score",
        header: () => (
          <abbr
            title="Pattern-fit confidence (geometry fit, R², volume) — not breakout conviction."
            className="cursor-help no-underline"
          >
            Score
          </abbr>
        ),
        accessorFn: (row) => row.best?.confidence ?? null,
        size: 66,
        meta: { align: "right" },
        cell: (ctx) => (
          <NumText value={ctx.row.original.best?.confidence} format={formatConfidence} />
        ),
      },
      // Shown only when the loaded window actually carries a base position:
      // a full column of dashes teaches nothing (see `hasPosValues`).
      ...(hasPosValues()
        ? [
            {
              id: "pos",
              header: () => (
                <abbr
                  title="Position within a consolidation base's price range: 0% at the base low, 100% at the base high. Only consolidation patterns have a base range, so every other pattern shows a dash."
                  className="cursor-help no-underline"
                >
                  Pos %
                </abbr>
              ),
              accessorFn: (row: PatternMatrixRow) => row.best?.range_pos ?? null,
              size: 64,
              meta: { align: "right" },
              cell: (ctx) => {
                const best = ctx.row.original.best;
                return (
                  <NumText
                    // accessorFn stays numeric for sorting; only the rendered
                    // cell is gated because non-base rows have no meaningful
                    // range_pos.
                    value={isBaseHit(best) ? best?.range_pos : null}
                    format={formatRangePos}
                    testId={`patterns-matrix-pos-${ctx.row.original.symbol}`}
                  />
                );
              },
            } satisfies TableColumnDef<PatternMatrixRow>,
          ]
        : []),
      {
        id: "patterns",
        header: "Patterns",
        // Sort by the chips the cell actually shows (the filtered hits), not
        // the backend hit_count, which may count hits the active filters hid.
        accessorFn: (row) => row.hits.length,
        // Left like the chip row itself: a centred header over a left-aligned
        // chip stack was the mismatch the audit flagged.
        meta: { align: "left" },
        cell: (ctx) => {
          const chips = () => chipsByRow.get(ctx.row.original) ?? EMPTY_CHIPS;
          const symbol = () => ctx.row.original.symbol;
          const expanded = () => isChipsExpanded(symbol());
          const shown = () => (expanded() ? chips().ordered : chips().shown);
          const title = () => {
            const labels = shown().map(
              (hit) => `${hit.pattern_name} ${formatTfLabel(hit.timeframe)}`,
            );
            if (!expanded() && chips().extra > 0) labels.push(`+${chips().extra} more`);
            return labels.join(", ") || undefined;
          };
          return (
            <Box className="flex items-center gap-1 overflow-hidden" title={title()}>
              <For each={shown()}>
                {(hit) => <PatternChip hit={hit} onSelect={props.onSelect} />}
              </For>
              <Show when={chips().extra > 0}>
                {/* The overflow count is an action, not a caption: it is
                    focusable and reveals the hidden chips (and collapses them). */}
                <button
                  type="button"
                  data-testid={`patterns-matrix-chips-more-${symbol()}`}
                  aria-expanded={expanded()}
                  aria-label={
                    expanded()
                      ? `Show fewer patterns for ${symbol()}`
                      : `Show ${chips().extra} more patterns for ${symbol()}`
                  }
                  title={expanded() ? "Show fewer patterns" : `Show ${chips().extra} more patterns`}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleChips(symbol());
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    event.stopPropagation();
                    toggleChips(symbol());
                  }}
                  className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-[3px] border border-fin-border px-1 text-ui-micro leading-none text-fin-text-muted hover:text-fin-text focus-visible:outline-2 focus-visible:outline-fin-primary"
                >
                  {expanded() ? "−" : `+${chips().extra}`}
                </button>
              </Show>
            </Box>
          );
        },
      },
    ];
  });

  const activeSymbol = () => props.activeSymbol ?? null;

  return (
    <div ref={setRootEl} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <PatternScrollRegion
      testId="patterns-matrix-scroll-region"
      cueTestId="patterns-matrix-scroll-cue"
      ariaLabel="Pattern matrix, scroll vertically for more rows and sideways for more columns"
      stickyFirstColumn
      vertical
      onKeyDown={roving.onKeyDown}
    >
      <TanStackTable<PatternMatrixRow>
        data={visibleRows()}
        columns={columns()}
        dataTestId="patterns-symbol-matrix"
        ariaLabel="Pattern symbol matrix"
        dense
        loading={props.loading}
        emptyMessage={props.emptyMessage ?? PATTERNS_EMPTY_COPY}
        enableSorting
        stickyHeader
        fillContainer
        // True windowing: the table's own scrollport owns vertical overflow,
        // so a large matrix mounts only the window around the viewport.
        virtualize
        focusIndex={roving.index()}
        // One derived width keeps the table inside its panel: it scrolls rather
        // than widening the docked-chart viewport at 1366px.
        minTableWidth={Math.max(MIN_MATRIX_WIDTH, columns().length * MIN_COLUMN_WIDTH)}
        rowWindowSize={80}
        onRowClick={onRowClick}
        getRowStyle={(row) =>
          activeSymbol() && row.symbol === activeSymbol()
            ? {
                // 8% keeps the dark NEGATIVE text ink at AA on the row (12%
                // measured 4.48:1); the 3px amber edge carries selection.
                background: "var(--color-fin-state-selected-subtle)",
                boxShadow: "inset 3px 0 0 var(--color-fin-primary)",
              }
            : undefined
        }
        getRowAttributes={(row, index) => {
          const active = Boolean(activeSymbol() && row.symbol === activeSymbol());
          return {
            // Announced, not only painted: aria-current names the docked row;
            // data-active stays for the visual tests.
            ...(active ? { "data-active": "true", "aria-current": "true" } : {}),
            ...roving.rowAttributes(index),
          };
        }}
        getRowTestId={(row) => `patterns-matrix-row-${row.symbol}`}
        onSortedRowsChange={props.onRowsChange}
      />
    </PatternScrollRegion>
    </div>
  );
}
