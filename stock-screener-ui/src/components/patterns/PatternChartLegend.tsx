import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { JSX } from "solid-js";
import { Box, Flex, Text } from "@/ui";
import { tokenVar } from "@/ui/tokens";

const LEGEND_LABEL_COLOR = `var(${tokenVar("text")})`;
const LEGEND_MUTED_COLOR = `var(${tokenVar("text-muted")})`;
const LEGEND_FOCUS_COLOR = "var(--color-fin-state-focus)";
const SWATCH_RING_COLOR = "var(--color-fin-border-control)";

type CSSProperties = JSX.CSSProperties;

export interface PatternLegendLine {
  name: string;
  color: string;
  /** Optional exact price/value shown after the label. */
  value?: string;
}

export interface PatternChartLegendProps {
  lines: PatternLegendLine[];
  levels?: PatternLegendLine[];
  markers?: PatternLegendLine[];
  hidden?: ReadonlySet<string>;
  onToggle?: (name: string) => void;
  /**
   * Maximum visible entries before the `+N` overflow chip. Container-driven:
   * `legendEntryBudget()` maps widths to 3 / 5 / 7.
   */
  maxEntries?: number;
  /**
   * Wrap entries onto multiple lines instead of folding them into `+N`.
   * Used by the compact chart, where the legend owns a full row and a
   * one-line rail would clip every price.
   */
  wrap?: boolean;
}

/** Container-driven legend density (not a viewport breakpoint). */
export function legendEntryBudget(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 7;
  if (width < 420) return 3;
  if (width < 640) return 5;
  return 7;
}

interface LegendEntry {
  name: string;
  color: string;
  value?: string;
}

const ENTRY_CLASS =
  "m-0 inline-flex shrink-0 items-center gap-1 rounded-fin border-0 bg-transparent p-[2px] font-[inherit] transition-opacity duration-[120ms]";

/** Gap between entries (`gap="xs"`), plus the swatch and the 2px padding. */
const ENTRY_GAP_PX = 4;
const ENTRY_CHROME_PX = 26;
const OVERFLOW_CHIP_PX = 24;
const LEGEND_FONT = "12px ui-sans-serif, system-ui, -apple-system, sans-serif";

let measureCtx: CanvasRenderingContext2D | null | undefined;

/**
 * Text width for the fit check. `null` means the environment cannot measure
 * (happy-dom, SSR); callers then fall back to the explicit `maxEntries` budget
 * instead of guessing and clipping a value.
 */
function textWidth(text: string): number | null {
  if (measureCtx === undefined) {
    const canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
    measureCtx = canvas?.getContext("2d") ?? null;
    if (measureCtx) measureCtx.font = LEGEND_FONT;
  }
  if (!measureCtx) return null;
  try {
    return measureCtx.measureText(text).width;
  } catch {
    return null;
  }
}

function entryWidth(entry: LegendEntry): number | null {
  const width = textWidth(`${entry.name}${entry.value ? ` ${entry.value}` : ""}`);
  return width == null ? null : width + ENTRY_CHROME_PX;
}

/**
 * How many entries fit in `available` px without truncating the next one.
 * The overflow chip eats its own slot whenever the list has to be cut.
 */
export function legendFitCount(
  entries: readonly LegendEntry[],
  available: number,
  maxEntries?: number,
): number {
  const cap =
    maxEntries == null || !Number.isFinite(maxEntries)
      ? Number.POSITIVE_INFINITY
      : Math.max(1, Math.floor(maxEntries));
  if (!Number.isFinite(available) || available <= 0) return cap;
  const widths: number[] = [];
  for (const entry of entries) {
    const width = entryWidth(entry);
    if (width == null) return cap;
    widths.push(width);
  }
  const total = widths.reduce((sum, width, index) => sum + width + (index > 0 ? ENTRY_GAP_PX : 0), 0);
  if (total <= available) return Math.min(entries.length, cap);
  const room = available - OVERFLOW_CHIP_PX;
  let used = 0;
  let count = 0;
  for (let index = 0; index < widths.length; index++) {
    const next = used + (index > 0 ? ENTRY_GAP_PX : 0) + widths[index]!;
    if (next > room) break;
    used = next;
    count += 1;
  }
  return Math.max(1, Math.min(count, cap, entries.length - 1));
}

function EntryButton(props: {
  entry: LegendEntry;
  isHidden: boolean;
  interactive: boolean;
  onToggle?: (name: string) => void;
}) {
  const title = () =>
    props.interactive
      ? props.isHidden
        ? `Show ${props.entry.name}`
        : `Hide ${props.entry.name}`
      : undefined;
  // Chrome (ink, muted ink, outline) comes from the unified chart ink family;
  // the swatch keeps the entry's own pattern-palette colour as the single
  // source for "which series is this".
  const style: CSSProperties = {
    "outline-color": LEGEND_FOCUS_COLOR,
  };
  const swatch = (
    <Box
      w={8}
      h={8}
      className="rounded-full"
      data-testid={`patterns-chart-legend-swatch-${props.entry.name}`}
      style={{
        "background-color": props.entry.color,
        "border-color": SWATCH_RING_COLOR,
        "border-style": "solid",
        "border-width": "1px",
        filter: props.isHidden ? "grayscale(1)" : undefined,
      }}
    />
  );
  const label = (
    <Text
      size="xs"
      data-testid={`patterns-chart-legend-label-${props.entry.name}`}
      style={{
        color: LEGEND_LABEL_COLOR,
        ...(props.isHidden ? { "text-decoration": "line-through" } : {}),
      }}
    >
      {props.entry.name}
      {props.entry.value ? (
        <span
          data-testid={`patterns-chart-legend-value-${props.entry.name}`}
          style={{ color: LEGEND_MUTED_COLOR }}
        >
          {" "}
          {props.entry.value}
        </span>
      ) : null}
    </Text>
  );

  return (
    <Show
      when={props.interactive}
      fallback={
        <span
          data-testid={`patterns-chart-legend-item-${props.entry.name}`}
          class={`${ENTRY_CLASS} cursor-default`}
          style={style}
        >
          {swatch}
          {label}
        </span>
      }
    >
      <button
        type="button"
        onClick={() => props.onToggle?.(props.entry.name)}
        aria-pressed={!props.isHidden}
        title={title()}
        data-testid={`patterns-chart-legend-item-${props.entry.name}`}
        class={`${ENTRY_CLASS} cursor-pointer hover:bg-fin-surface-alt focus-visible:outline focus-visible:outline-1`}
        style={style}
      >
        {swatch}
        {label}
      </button>
    </Show>
  );
}

/**
 * Compact HTML legend mirroring what's drawn on the TradingView pattern chart:
 * one swatch + label per pattern name (boundary segments share a name, so they
 * collapse to a single entry). Entries are clickable to show/hide that series
 * on the chart (lightweight-charts has no built-in legend toggle).
 * Renders nothing when there are no lines.
 */
export function PatternChartLegend(props: PatternChartLegendProps) {
  let rootEl: HTMLDivElement | undefined;
  const [available, setAvailable] = createSignal(0);
  // The `+N` chip is an affordance, not a dead end: expanding renders the full
  // wrapped list (still toggleable) and the chip flips back to collapse.
  const [expanded, setExpanded] = createSignal(false);

  onMount(() => {
    const measure = () => {
      if (rootEl) setAvailable(rootEl.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined" || !rootEl) return;
    const observer = new ResizeObserver(measure);
    observer.observe(rootEl);
    onCleanup(() => observer.disconnect());
  });

  const entries = createMemo(() => {
    const seen = new Map<string, LegendEntry>();
    for (const line of [
      ...(props.lines ?? []),
      ...(props.levels ?? []),
      ...(props.markers ?? []),
    ]) {
      if (!line?.name || !line?.color) continue;
      if (!seen.has(line.name)) {
        seen.set(line.name, {
          name: line.name,
          color: line.color,
          ...(line.value ? { value: line.value } : {}),
        });
      }
    }
    return [...seen.values()];
  });

  const expandedLayout = () => Boolean(props.wrap) || expanded();
  const collapsedBudget = createMemo(() => {
    if (props.wrap) return Number.POSITIVE_INFINITY;
    return legendFitCount(entries(), available(), props.maxEntries);
  });
  const budget = createMemo(() =>
    expandedLayout() ? Number.POSITIVE_INFINITY : collapsedBudget(),
  );
  const visible = createMemo(() => entries().slice(0, budget()));
  const overflow = createMemo(() => Math.max(0, entries().length - collapsedBudget()));
  const overflowNames = createMemo(() =>
    entries()
      .slice(collapsedBudget())
      .map((entry) => entry.name)
      .join(", "),
  );

  return (
    <Show when={entries().length > 0}>
      <div
        ref={(el) => {
          rootEl = el;
        }}
        class={`min-w-0 ${expandedLayout() ? "" : "overflow-hidden"}`}
      >
        <Flex
          gap="xs"
          justify="flex-start"
          align="center"
          data-testid="patterns-chart-legend"
          className={`min-w-0 ${expandedLayout() ? "flex-wrap" : "flex-nowrap"}`}
        >
          <For each={visible()}>
            {(entry) => (
              <EntryButton
                entry={entry}
                isHidden={props.hidden?.has(entry.name) ?? false}
                interactive={Boolean(props.onToggle)}
                onToggle={props.onToggle}
              />
            )}
          </For>
          <Show when={overflow() > 0}>
            <button
              type="button"
              class="m-0 inline-flex shrink-0 cursor-pointer items-center rounded-fin px-[2px] font-mono text-ui-micro leading-none hover:bg-fin-surface-alt focus-visible:outline focus-visible:outline-1"
              style={{ color: LEGEND_MUTED_COLOR, "outline-color": LEGEND_FOCUS_COLOR }}
              data-testid="patterns-chart-legend-overflow"
              title={expanded() ? "Show fewer entries" : overflowNames()}
              aria-expanded={expanded()}
              aria-label={
                expanded()
                  ? "Show fewer legend entries"
                  : `${overflow()} more legend entries: ${overflowNames()}`
              }
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded() ? "−" : `+${overflow()}`}
            </button>
          </Show>
        </Flex>
      </div>
    </Show>
  );
}
