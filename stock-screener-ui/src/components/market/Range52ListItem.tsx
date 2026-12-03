import { Show } from "solid-js";
import { Box, Text } from "@/ui";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import { alpha, VIZ_BG, VIZ_DOWN, VIZ_GRID, VIZ_MUTED, VIZ_TEXT, VIZ_UP } from "@/ui/palette";
import { displaySymbol } from "@/config/tvSymbols";
import { isFiniteNumber as finite, vizPnlColor as pnlScaleColor } from "./vis/visScale";
import {
  distanceText,
  dotOffsetPct,
  formatPct,
  hasRange,
  positionText,
  touchLine,
  touchTooltip,
  type Range52Row,
  type Range52Side,
} from "./range52Metrics";

/** One row of the range list: rail, selected-side distance, position, touches. */
export function Range52ListItem(props: {
  row: Range52Row;
  rowKey: string;
  side: Range52Side;
  extent: number;
  onSymbolClick?: (symbol: string) => void;
}) {
  const dotLeft = () =>
    `${Math.min(100, Math.max(0, dotOffsetPct(props.row) ?? 0)).toFixed(3)}%`;
  const rowColor = () => {
    const change = finite(props.row.change) ? props.row.change : 0;
    return change > 0 ? VIZ_UP : change < 0 ? VIZ_DOWN : VIZ_MUTED;
  };
  const tooltip = () => {
    const change = finite(props.row.change)
      ? `${props.row.change > 0 ? "+" : ""}${formatPct(props.row.change, 2)}`
      : "n/a";
    return (
      `${displaySymbol(props.row.symbol)} · ${props.row.name} · change ${change} · ` +
      `${distanceText(props.row, props.side)} · position ${positionText(props.row)} · ${touchTooltip(props.row)}`
    );
  };

  return (
    <button
      type="button"
      data-testid={`range52-row-${props.row.symbol}`}
      data-row-key={props.rowKey}
      title={tooltip()}
      onClick={() => props.onSymbolClick?.(props.row.symbol)}
      className="flex w-full min-w-0 flex-col gap-1 rounded-fin border px-2 py-1 text-left cursor-pointer hover:brightness-110 focus-visible:outline-none focus-visible:ring-1 sm:flex-row sm:items-center sm:gap-2"
      style={{ "border-color": VIZ_GRID, "background-color": VIZ_BG }}
    >
      <Box className="flex w-full min-w-0 items-center gap-2 sm:flex-1">
        <SymbolAvatar symbol={props.row.symbol} name={props.row.name} logoid={props.row.logoid} size={16} />
        <Text
          span
          size="xs"
          fw={600}
          c={VIZ_TEXT}
          class="w-20 flex-shrink-0 truncate sm:w-24"
          title={`${displaySymbol(props.row.symbol)} · ${props.row.name}`}
        >
          {displaySymbol(props.row.symbol)}
        </Text>
        <Box
          className="relative flex-1 min-w-0 h-4 rounded-fin overflow-hidden"
          style={{
            "background-color": VIZ_GRID,
            border: `1px solid ${alpha(VIZ_MUTED, 0.5)}`,
          }}
        >
          <Show
            when={hasRange(props.row)}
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
              className="absolute inset-y-0 left-0 w-px"
              style={{ "background-color": VIZ_MUTED }}
              aria-hidden="true"
            />
            <Box
              className="absolute inset-y-0 right-0 w-px"
              style={{ "background-color": VIZ_MUTED }}
              aria-hidden="true"
            />
            <Box
              className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full"
              data-testid={`range52-dot-${props.row.symbol}`}
              data-dot-pct={dotOffsetPct(props.row)?.toFixed(3) ?? "n/a"}
              data-dot-color={pnlScaleColor(props.row.change, props.extent)}
              style={{
                left: dotLeft(),
                "background-color": pnlScaleColor(props.row.change, props.extent),
              }}
            />
          </Show>
        </Box>
        <Text
          span
          size="xs"
          class="w-20 flex-shrink-0 text-right font-mono tabular-nums sm:w-28"
          c={rowColor()}
        >
          {distanceText(props.row, props.side)}
        </Text>
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          class="w-8 flex-shrink-0 text-right font-mono tabular-nums sm:w-12"
        >
          {positionText(props.row)}
        </Text>
      </Box>
      <Text
        span
        size="xs"
        c={VIZ_MUTED}
        class="w-full font-mono tabular-nums leading-4 sm:w-[34rem] sm:flex-shrink-0 sm:whitespace-nowrap sm:text-right"
        data-testid={`range52-touch-${props.row.symbol}`}
      >
        {touchLine(props.row)}
      </Text>
    </button>
  );
}
