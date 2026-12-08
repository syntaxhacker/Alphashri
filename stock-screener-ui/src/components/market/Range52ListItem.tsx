import { Show } from "solid-js";
import { Box, Text } from "@/ui";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import { typeSize } from "@/ui/typography";
import { alpha, SCALE_CYAN, VIZ_BG, VIZ_GRID, VIZ_MUTED, VIZ_TEXT, WARNING } from "@/ui/palette";
import { displaySymbol } from "@/config/tvSymbols";
import { vizPnlColor as pnlScaleColor } from "./vis/visScale";
import type { Range52Row, Range52RowDisplay, Range52Side } from "./range52Metrics";

const MICRO_PX = typeSize("micro");

/**
 * One row of the range list: rail, plain selected-side distance, one touch statement.
 * Every formatted string arrives precomputed on `display` (see range52RowDisplay) —
 * mounting a row does no currency-descriptor, Intl or metric-formatter work.
 */
export function Range52ListItem(props: {
  row: Range52Row;
  display: Range52RowDisplay;
  rowKey: string;
  side: Range52Side;
  extent: number;
  onSymbolClick?: (symbol: string) => void;
  /** Reports the focused symbol so the view can restore it after a list rebuild. */
  onRowFocus?: (symbol: string) => void;
}) {
  const dotPct = () => Math.min(100, Math.max(0, props.display.dotPct ?? 0)).toFixed(3);

  return (
    <button
      type="button"
      data-testid={`range52-row-${props.row.symbol}`}
      data-row-key={props.rowKey}
      data-row-symbol={props.row.symbol}
      title={props.display.rowTitle}
      onFocus={() => props.onRowFocus?.(props.row.symbol)}
      onClick={() => props.onSymbolClick?.(props.row.symbol)}
      // Offscreen rows (below the list scrollport) skip layout/paint until
      // scrolled near; `auto` remembers each row's real height after first
      // render. Fallbacks are the measured row heights: 22px at >=640px
      // (single-line track), 68px below (taller stacked track + recency line).
      className="flex w-full min-w-0 items-center gap-2 rounded-fin border px-2 py-0.5 text-left cursor-pointer hover:brightness-110 [content-visibility:auto] [contain-intrinsic-size:auto_68px] min-[640px]:[contain-intrinsic-size:auto_22px]"
      style={{ "border-color": VIZ_GRID, "background-color": VIZ_BG }}
    >
      <Box className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        {/* Avatar is pictorial only; aria-hidden keeps its alt/initials from repeating the symbol text beside it. */}
        <span aria-hidden="true" className="flex flex-shrink-0">
          <SymbolAvatar symbol={props.row.symbol} name={props.row.name} logoid={props.row.logoid} size={16} />
        </span>
        <Text
          span
          size="xs"
          fw={600}
          c={VIZ_TEXT}
          class="w-24 flex-shrink-0 truncate"
          title={`${displaySymbol(props.row.symbol)} · ${props.row.name}`}
        >
          {displaySymbol(props.row.symbol)}
        </Text>
        <Box
          className="relative flex min-w-16 flex-1 items-center h-11 rounded-fin overflow-hidden sm:h-4 sm:min-w-20"
          style={{
            "background-color": VIZ_GRID,
            border: `1px solid ${alpha(VIZ_MUTED, 0.5)}`,
          }}
          title={props.display.trackTitle}
          data-testid={`range52-track-${props.row.symbol}`}
        >
          <Show
            when={props.display.dotPct !== null}
            fallback={
              <Text
                span
                size="xs"
                c={VIZ_MUTED}
                class="absolute inset-0 flex items-center justify-center"
                data-testid={`range52-na-${props.row.symbol}`}
              >
                n/a
              </Text>
            }
          >
            <Box
              className="absolute inset-y-0 left-0"
              style={{
                width: `${dotPct()}%`,
                "background-color": props.side === "high" ? WARNING : SCALE_CYAN[5],
                opacity: 0.55,
              }}
              aria-hidden="true"
            />
            <Box
              className="absolute top-0 bottom-0 w-px"
              style={{
                left: `${dotPct()}%`,
                "background-color": VIZ_TEXT,
                transform: "translateX(-50%)",
              }}
              data-testid={`range52-dot-${props.row.symbol}`}
              data-dot-pct={props.display.dotPct?.toFixed(3) ?? "n/a"}
              data-dot-color={pnlScaleColor(props.row.change, props.extent)}
              aria-hidden="true"
            />
            {/* Narrow tracks stack the prices (L top-left, H bottom-right) so a
                wide-range row can never overlap its own labels; ≥sm they sit on
                one baseline at the track ends. Each label carries a backing
                chip so the position marker's line breaks behind the text
                instead of striking through its glyphs, and nowrap+shrink-0
                keeps a long price from wrapping or compressing into the
                other label on a short track. */}
            <Box className="absolute inset-0 flex flex-col items-start justify-between px-1 py-0.5 pointer-events-none min-[640px]:flex-row min-[640px]:items-center min-[640px]:py-0">
              <Text span size="xs" c={VIZ_TEXT} class="flex-shrink-0 whitespace-nowrap rounded-fin px-0.5 font-mono tabular-nums" style={{ "font-size": `${MICRO_PX}px`, "line-height": 1, "background-color": alpha(VIZ_BG, 0.85) }} data-testid={`range52-low-${props.row.symbol}`}>
                {props.display.lowLabel}
              </Text>
              <Text span size="xs" c={VIZ_TEXT} class="self-end flex-shrink-0 whitespace-nowrap rounded-fin px-0.5 font-mono tabular-nums min-[640px]:self-auto" style={{ "font-size": `${MICRO_PX}px`, "line-height": 1, "background-color": alpha(VIZ_BG, 0.85) }} data-testid={`range52-high-${props.row.symbol}`}>
                {props.display.highLabel}
              </Text>
            </Box>
          </Show>
        </Box>
        {/* Neutral tone on purpose: the words ("16.7% below high") carry the
            direction, so colouring them by the day change only restated an
            unrelated number in red/green with no legend. */}
        <Text
          span
          size="xs"
          class="w-28 flex-shrink-0 whitespace-nowrap text-right font-mono tabular-nums sm:w-36"
          c={VIZ_TEXT}
          data-testid={`range52-distance-${props.row.symbol}`}
        >
          {props.display.distanceText}
        </Text>

        {/* One recency statement (selected side, delivered touch date); technical detail stays in the row tooltip. */}
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          className="basis-full min-w-0 truncate text-right whitespace-nowrap sm:basis-auto sm:w-44 sm:flex-shrink-0"
          data-testid={`range52-recency-${props.row.symbol}`}
          title={props.display.recencyText}
        >
          {props.display.recencyText}
        </Text>
      </Box>
    </button>
  );
}
