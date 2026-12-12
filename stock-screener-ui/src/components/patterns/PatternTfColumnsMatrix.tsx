import { createMemo, createSignal, For, Show } from "solid-js";
import { alpha } from "@/ui/alpha";
import { badgeTone, componentTokenVar } from "@/ui/componentTokens";
import { Box, Button, Text } from "@/ui";
import * as palette from "@/ui/palette";
import type { PatternHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import { formatTfLabel } from "./symbolMatrix";
import { directionGlyph, textToneChartColor } from "./patternTone";
import { formatNumberIN } from "@/utils/ui-helpers";
import { PatternsErrorCopy } from "./PatternsErrorCopy";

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
  onSelect: (hit: PatternHitDTO) => void;
  onRetrySection?: (timeframe: string) => void;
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

function cellHits(row: PatternMatrixRow | undefined, tf: string): PatternHitDTO[] {
  if (!row) return [];
  return (row.hits ?? []).filter((hit) => hit.timeframe === tf || !hit.timeframe);
}

/** Daily-and-above timeframes; every other rung is intraday. */
const DAILY_TIMEFRAMES = new Set(["1D", "1W", "1M", "6M", "1Y"]);

export function isDailyTimeframe(tf: string): boolean {
  return DAILY_TIMEFRAMES.has(tf.trim().toUpperCase());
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

function HitChip(props: { hit: PatternHitDTO; onSelect: (hit: PatternHitDTO) => void }) {
  const hit = () => props.hit;
  const tone = () => directionGlyph(hit().direction).tone;
  const badge = () => badgeTone(tone());
  const info = () => directionGlyph(hit().direction);
  return (
    <button
      type="button"
      aria-label={`${hit().symbol} ${formatTfLabel(hit().timeframe || props.hit.timeframe)} ${hit().pattern_name}`}
      onClick={(event) => {
        event.stopPropagation();
        props.onSelect(hit());
      }}
      title={`${hit().pattern_name} — ${String(hit().status ?? "")}`}
      className="inline-flex h-4 max-w-full cursor-pointer select-none items-center gap-1 overflow-hidden whitespace-nowrap rounded-[3px] border px-1 text-ui-micro leading-none"
      style={{
        "border-color": alpha(textToneChartColor(tone()), 0.45),
        background: componentTokenVar(`ui-badge-${badge()}-wash`),
        color: componentTokenVar(`ui-badge-${badge()}-text`),
      }}
    >
      <span class="sr-only">{info().label}</span>
      <span aria-hidden="true" className="shrink-0 font-bold leading-none">
        {info().glyph}
      </span>
      <span className="truncate">{hit().pattern_name}</span>
    </button>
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
  const dividerTimeframe = createMemo(
    () => visibleSections().find((section) => !isDailyTimeframe(section.timeframe))?.timeframe,
  );
  const [windowSize, setWindowSize] = createSignal(TF_COLUMNS_ROW_CAP);
  const visibleRows = createMemo(() => unionRows().slice(0, windowSize()));
  const remaining = createMemo(() => unionRows().length - visibleRows().length);
  const isActiveRow = (symbol: string) => !!props.activeSymbol && props.activeSymbol === symbol;

  const errorStrip = () => (
    <Show when={errorSections().length > 0}>
      <Box className="flex shrink-0 flex-col gap-1 px-1 py-1">
        <For each={errorSections()}>
          {(section) => <SectionErrorRow section={section} onRetrySection={props.onRetrySection} />}
        </For>
      </Box>
    </Show>
  );

  const toolbarRow = () => (
    <Box className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-1 py-1">
      <Text size="xs" c="dimmed" data-testid="patterns-tfcolumns-legend">
        {`${directionGlyph("bullish").glyph} Bullish · ${directionGlyph("bearish").glyph} Bearish · ${directionGlyph("neutral").glyph} Neutral · · no pattern on that timeframe`}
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

  const body = () => {
    if (allFailed()) {
      // No column can render: the per-section errors (with Retry) own the
      // surface instead of a blank matrix.
      return (
        <Box className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1" data-testid="patterns-matrix-all-errors">
          {errorStrip()}
        </Box>
      );
    }
    if (unionRows().length === 0) {
      if (anyLoading()) {
        return (
          <Box
            data-testid="patterns-matrix-all-loading"
            className="flex min-h-60 flex-col gap-2 rounded-fin border border-fin-border bg-fin-surface px-2 py-3"
          >
            <Text size="xs" c="dimmed">
              Loading patterns…
            </Text>
            <div className="min-h-0 flex-1 animate-pulse rounded-fin bg-fin-surface-alt" />
          </Box>
        );
      }
      // Restrictive-filter gate (empty feed): sections carry no rows, so the
      // existing empty copy owns the surface — never a blank matrix.
      return (
        <Text
          size="xs"
          c="dimmed"
          data-testid="patterns-matrix-all-empty"
          className="rounded-fin border border-dashed border-fin-border px-2 py-3"
        >
          No patterns match the current filters.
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
          aria-label="All timeframes pattern matrix, scroll for more rows and columns"
          tabIndex={0}
          className="min-h-0 min-w-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
        >
          <table className="min-w-full border-collapse text-ui-xs">
            <thead>
              <tr>
                <th
                  scope="col"
                  className="sticky left-0 top-0 z-20 border-b border-fin-border bg-fin-surface px-2 py-1 text-left font-semibold text-fin-text"
                >
                  Symbol
                </th>
                <For each={visibleSections()}>
                  {(section) => {
                    const isDivider = () => dividerTimeframe() === section.timeframe;
                    const label = section.label ?? formatTfLabel(section.timeframe);
                    return (
                      <th
                        scope="col"
                        data-testid={`patterns-tfcol-${section.timeframe}`}
                        data-tf-group-start={isDivider() ? "true" : undefined}
                        title={section.error ? `${label} failed` : undefined}
                        className={`sticky top-0 z-10 min-w-24 border-b ${isDivider() ? "border-l-2" : "border-l"} border-fin-border bg-fin-surface px-1 py-1 text-center font-semibold text-fin-text`}
                      >
                        {section.error ? label : `${label} · ${formatNumberIN(hitCounts().get(section.timeframe) ?? 0)}`}
                      </th>
                    );
                  }}
                </For>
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
                                  <span>
                                    <span aria-hidden="true" className="text-ui-micro text-fin-text-muted">
                                      {section.loading ? "…" : "·"}
                                    </span>
                                    <span class="sr-only">no pattern on this timeframe</span>
                                  </span>
                                }
                              >
                                <span className="flex flex-col items-center gap-1">
                                  <For each={hits().slice(0, MAX_CHIPS_PER_CELL)}>
                                    {(hit) => <HitChip hit={hit} onSelect={props.onSelect} />}
                                  </For>
                                  <Show when={hits().length > MAX_CHIPS_PER_CELL}>
                                    <span className="text-ui-micro leading-none text-fin-text-muted">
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
