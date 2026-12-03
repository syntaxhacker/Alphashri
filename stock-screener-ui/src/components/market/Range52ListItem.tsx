import { Show } from "solid-js";
import { Box, Text } from "@/ui";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import { alpha, VIZ_BG, VIZ_DOWN, VIZ_GRID, VIZ_MUTED, VIZ_TEXT, VIZ_UP } from "@/ui/palette";
import { displaySymbol } from "@/config/tvSymbols";
import { descriptorForCurrency } from "@/config/marketUniverses";
import { isFiniteNumber as finite, vizPnlColor as pnlScaleColor } from "./vis/visScale";
import {
  distanceText,
  dotOffsetPct,
  formatPct,
  hasRange,
  positionText,
  rangeWidthText,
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
        <Box className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Show
            when={hasRange(props.row)}
            fallback={
              <Text
                span
                size="xs"
                c={VIZ_MUTED}
                class="flex h-4 items-center justify-center"
                data-testid={`range52-na-${props.row.symbol}`}
              >
                n/a
              </Text>
            }
          >
            <Box
              className="relative h-4 min-w-0 rounded-fin overflow-hidden"
              style={{
                "background-color": VIZ_GRID,
                border: `1px solid ${alpha(VIZ_MUTED, 0.5)}`,
              }}
              data-testid={`range52-track-${props.row.symbol}`}
            >
              <Box
                className="absolute inset-y-0 left-0"
                style={{
                  width: `${Math.min(100, Math.max(0, dotOffsetPct(props.row) ?? 0)).toFixed(3)}%`,
                  "background-color": pnlScaleColor(props.row.change, props.extent),
                  opacity: 0.85,
                }}
                aria-hidden="true"
              />
              <Box
                className="absolute top-0 bottom-0 w-px"
                style={{
                  left: `${Math.min(100, Math.max(0, dotOffsetPct(props.row) ?? 0)).toFixed(3)}%`,
                  "background-color": VIZ_TEXT,
                  transform: "translateX(-50%)",
                }}
                data-testid={`range52-dot-${props.row.symbol}`}
                data-dot-pct={dotOffsetPct(props.row)?.toFixed(3) ?? "n/a"}
                data-dot-color={pnlScaleColor(props.row.change, props.extent)}
                aria-hidden="true"
              />
            </Box>
            <Box className="flex min-w-0 items-center justify-between gap-1">
              <Text span size="xs" c={VIZ_MUTED} class="font-mono tabular-nums" data-testid={`range52-low-${props.row.symbol}`}>
                Low {descriptorForCurrency(props.row.currency).currencySymbol}{Number(props.row.low52w).toLocaleString(descriptorForCurrency(props.row.currency).priceLocale, { maximumFractionDigits: 0 })}
              </Text>
              <Text span size="xs" c={VIZ_MUTED} class="font-mono tabular-nums" data-testid={`range52-high-${props.row.symbol}`}>
                High {descriptorForCurrency(props.row.currency).currencySymbol}{Number(props.row.high52w).toLocaleString(descriptorForCurrency(props.row.currency).priceLocale, { maximumFractionDigits: 0 })}
              </Text>
            </Box>
            <Text span size="xs" c={VIZ_MUTED} class="font-mono tabular-nums" data-testid={`range52-width-${props.row.symbol}`}>
              width {rangeWidthText(props.row)} · pos {positionText(props.row)}
            </Text>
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
