import { createMemo, createSignal, For, Show } from "solid-js";
import { alpha } from "@/ui/alpha";
import { badgeTone, componentTokenVar } from "@/ui/componentTokens";
import { Box, Button, Text } from "@/ui";
import * as palette from "@/ui/palette";
import type {
  PatternDirection,
  PatternMatrixHitDTO,
  PatternMatrixRow,
  PatternStatus,
} from "@/types/chartPatterns";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import { formatTfLabel } from "./symbolMatrix";
import { displayStatusForHit } from "./patternDisplayStatus";
import { directionGlyph, textToneChartColor } from "./patternTone";
import { DirectionGlyph } from "./rowBadges";
import { formatNumberIN } from "@/utils/ui-helpers";
import { PatternsErrorCopy } from "./PatternsErrorCopy";
import { PATTERNS_EMPTY_COPY, patternFreshnessBucket } from "./patternFormat";
import { PatternFreshnessDot } from "./PatternFreshnessDot";

/** One timeframe's matrix payload (the derived section shape from usePatternsPage). */
export interface PatternTfColumnsSection {
  timeframe: string;
  label?: string;
  rows: PatternMatrixRow[];
  count?: number;
  loading?: boolean;
  error?: string | null;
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
}

/** Mounted-row window, mirroring PatternSymbolMatrix's rowWindowSize. */
export const TF_COLUMNS_ROW_CAP = 80;
const ROW_WINDOW_STEP = 80;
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
  const tone = () => directionGlyph(hit().direction).tone;
  const badge = () => badgeTone(tone());
  const isFailed = () => patternFreshnessBucket(hit()) === "failed";
  return (
    <button
      type="button"
      data-tf-chip="true"
      data-failed={isFailed() ? "true" : undefined}
      aria-label={`${hit().symbol} ${formatTfLabel(hit().timeframe || props.hit.timeframe)} ${hit().pattern_name}`}
      onClick={(event) => {
        event.stopPropagation();
        // A synthesized cell hit (no id to open) is display-only.
        if ((hit().id ?? -1) >= 0) props.onSelect(hit());
      }}
      title={`${hit().pattern_name} — ${displayStatusForHit(hit()).label}`}
      className="inline-flex h-4 max-w-full cursor-pointer select-none items-center gap-1 overflow-hidden whitespace-nowrap rounded-[3px] border px-1 text-ui-micro leading-none"
      style={{
        "border-color": isFailed() ? alpha(palette.ERROR, 0.65) : alpha(textToneChartColor(tone()), 0.45),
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
    </button>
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
  return (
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
  const displaySections = createMemo(() => [...props.sections].reverse());
  const unionRows = createMemo(() => buildTfColumnsUnion(displaySections()));
  const errorSections = createMemo(() => displaySections().filter((section) => section.error));
  const anyLoading = createMemo(() => props.sections.some((section) => section.loading));
  const allFailed = createMemo(
    () => props.sections.length > 0 && props.sections.every((section) => section.error),
  );
  // Session-only (like the Show-more row window): which empty TFs are shown
  // is a viewing preference for this mount, never persisted.
  const [showEmptyTfs, setShowEmptyTfs] = createSignal(false);
  const hitCounts = createMemo(
    () => new Map(displaySections().map((section) => [section.timeframe, sectionHitSymbolCount(section)])),
  );
  const hiddenSections = createMemo(() => displaySections().filter(isEmptyTfSection));
  const visibleSections = createMemo(() =>
    showEmptyTfs() ? displaySections() : displaySections().filter((section) => !isEmptyTfSection(section)),
  );
  // Daily/intraday divider sits on the first intraday column of the *visible*
  // sequence, so it stays correct whether or not the daily columns are hidden.
  // With no daily section at all there is no boundary to mark.
  const dividerTimeframe = createMemo(() => {
    if (!displaySections().some((section) => isDailyTimeframe(section.timeframe))) return undefined;
    return visibleSections().find((section) => !isDailyTimeframe(section.timeframe))?.timeframe;
  });
  const [windowSize, setWindowSize] = createSignal(TF_COLUMNS_ROW_CAP);
  const visibleRows = createMemo(() => unionRows().slice(0, windowSize()));
  const remaining = createMemo(() => unionRows().length - visibleRows().length);
  const isActiveRow = (symbol: string) => !!props.activeSymbol && props.activeSymbol === symbol;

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
        <span style={{ color: palette.POSITIVE }}>●</span> fresh{" "}
        <span style={{ color: palette.WARNING }}>●</span> recent{" "}
        <span style={{ color: palette.TEXT_MUTED }}>●</span> stale
      </Text>
      <Show when={hiddenSections().length > 0}>
        <Button
          size="xs"
          variant="outline"
          data-testid="patterns-tfcolumns-toggle-empty"
          aria-pressed={showEmptyTfs()}
          aria-expanded={showEmptyTfs()}
          onClick={() => setShowEmptyTfs((value) => !value)}
        >
          {showEmptyTfs() ? "Hide empty TFs" : `Show empty TFs (${formatNumberIN(hiddenSections().length)})`}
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
    const rows = Array.from(table.querySelectorAll("tbody > tr"));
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

  const body = () => {
    if (allFailed()) {
      // No column can render: the per-section errors (with Retry) own the
      // surface instead of a blank matrix.
      return (
        <Box className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1" data-testid="patterns-matrix-all-errors">
          {toolbarRow()}
          {errorStrip()}
        </Box>
      );
    }
    if (unionRows().length === 0) {
      if (anyLoading()) {
        return (
          <Box
            data-testid="patterns-matrix-all-loading"
            role="status"
            aria-busy="true"
            aria-label="Loading pattern matrix"
            className="flex min-h-60 flex-col gap-2 rounded-fin border border-fin-border bg-fin-surface px-2 py-3"
          >
            <MatrixLoadingSkeleton timeframes={displaySections().map((section) => section.timeframe)} />
          </Box>
        );
      }
      // Restrictive-filter gate (empty feed): sections carry no rows, so the
      // existing empty copy owns the surface — never a blank matrix. Under
      // restrictive filters the empty state also names the cause and offers
      // the same Clear-all recovery as List/Grid; Scan stays in the toolbar.
      if (props.restrictiveEmpty && props.onClearAllFilters) {
        const onClearAllFilters = props.onClearAllFilters;
        return (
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
              onClick={() => onClearAllFilters()}
              data-testid="patterns-matrix-all-empty-clear-all"
            >
              Clear all
            </Button>
          </Box>
        );
      }
      return (
        <Text
          size="xs"
          c="dimmed"
          data-testid="patterns-matrix-all-empty"
          className="rounded-fin border border-dashed border-fin-border px-2 py-3"
        >
          {PATTERNS_EMPTY_COPY}
        </Text>
      );
    }
    return (
      <Box className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {errorStrip()}
        {toolbarRow()}
        <div
          data-testid="patterns-tfcolumns-scroll"
          role="region"
          aria-label="All timeframes pattern matrix, scroll for more rows and columns; arrow keys move between pattern chips"
          tabIndex={0}
          onKeyDown={onChipGridKeyDown}
          className="min-h-0 min-w-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
        >
          <table className="min-w-full border-collapse text-ui-xs">
            <thead>
              <tr>
                <th
                  scope="col"
                  className="sticky left-0 top-0 z-20 min-w-32 border-b border-fin-border bg-fin-surface px-2 py-1 text-left font-semibold text-fin-text"
                >
                  Symbol
                </th>
                <For each={visibleSections()}>
                  {(section) => {
                    const isDivider = () => dividerTimeframe() === section.timeframe;
                    const label = section.label ?? formatTfLabel(section.timeframe);
                    const headerTitle = () =>
                      [
                        section.error ? `${label} failed` : null,
                        isDivider() ? "Intraday timeframes follow" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || undefined;
                    return (
                      <th
                        scope="col"
                        data-testid={`patterns-tfcol-${section.timeframe}`}
                        data-tf-group-start={isDivider() ? "true" : undefined}
                        title={headerTitle()}
                        className={`sticky top-0 z-10 min-w-24 border-b ${isDivider() ? "border-l-2" : "border-l"} border-fin-border bg-fin-surface px-1 py-1 text-center font-semibold text-fin-text`}
                      >
                        {section.error ? (
                          label
                        ) : section.loading ? (
                          // One loading statement per column, announced once
                          // here, instead of repeating it in every empty cell.
                          <>
                            <span aria-hidden="true">{`${label} · …`}</span>
                            <span class="sr-only">{`${label} loading`}</span>
                          </>
                        ) : (
                          `${label} · ${formatNumberIN(hitCounts().get(section.timeframe) ?? 0)}`
                        )}
                      </th>
                    );
                  }}
                </For>
                {/* Full-width spacer: leftover table width lands here instead
                    of stretching the TF columns (one populated TF otherwise
                    takes the whole remaining width). */}
                <th aria-hidden="true" className="w-full border-b border-fin-border" />
              </tr>
            </thead>
            <tbody>
              <For each={visibleRows()}>
                {(row) => (
                  <tr
                    data-testid={`patterns-tfcol-row-${row.symbol}`}
                    data-active={isActiveRow(row.symbol) ? "true" : undefined}
                    style={
                      isActiveRow(row.symbol)
                        ? {
                            background: alpha(palette.PRIMARY, 0.12),
                          }
                        : undefined
                    }
                  >
                    <td className="sticky left-0 z-10 border-b border-fin-border bg-fin-surface px-2 py-1 align-top">
                      <Box className="flex min-w-0 items-center gap-[2px]">
                        <SymbolAvatar symbol={row.symbol} name={row.name ?? undefined} logo={symbolLogoUrl(row.symbol)} size={14} />
                        <span className="shrink-0 font-bold text-fin-text">{row.symbol}</span>
                      </Box>
                      <Show when={row.name}>
                        <span className="block truncate text-ui-micro leading-[1.1] text-fin-text-muted" title={row.name ?? undefined}>
                          {row.name}
                        </span>
                      </Show>
                    </td>
                    <For each={visibleSections()}>
                      {(section) => {
                        const hits = () => cellHits(row.rowByTf.get(section.timeframe), section.timeframe);
                        const overflowLabel = () =>
                          hits().length > MAX_CHIPS_PER_CELL
                            ? `+${hits().length - MAX_CHIPS_PER_CELL} more: ${hits()
                                .slice(MAX_CHIPS_PER_CELL)
                                .map((hit) => hit.pattern_name)
                                .join(", ")}`
                            : undefined;
                        const isDivider = () => dividerTimeframe() === section.timeframe;
                        return (
                          <td
                            data-testid={`patterns-tfcell-${row.symbol}-${section.timeframe}`}
                            data-tf-group-start={isDivider() ? "true" : undefined}
                            className={`border-b ${isDivider() ? "border-l-2" : "border-l"} border-fin-border px-1 py-1 text-center align-top`}
                          >
                            <Show
                              when={!section.error}
                              fallback={
                                <span aria-hidden="true" className="text-ui-micro text-fin-text-muted">
                                  —
                                </span>
                              }
                            >
                              <Show
                                when={hits().length > 0}
                                fallback={
                                  section.loading ? (
                                    // Purely visual placeholder: the column
                                    // header owns the loading announcement, so
                                    // a loading column does not repeat it per
                                    // row.
                                    <span
                                      aria-hidden="true"
                                      className="text-ui-micro text-fin-text-muted"
                                    >
                                      …
                                    </span>
                                  ) : (
                                    <span>
                                      <span
                                        aria-hidden="true"
                                        className="text-ui-micro text-fin-text-muted"
                                      >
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
                      }}
                    </For>
                    {/* Mirrors the header spacer so row rules span the table. */}
                    <td aria-hidden="true" className="w-full border-b border-fin-border" />
                  </tr>
                )}
              </For>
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
              {`${visibleRows().length} of ${unionRows().length} symbols`}
            </Text>
          </Box>
        </Show>
      </Box>
    );
  };

  return <Box className="flex min-h-0 min-w-0 flex-1 flex-col">{body()}</Box>;
}
