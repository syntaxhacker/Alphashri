import { Show } from "solid-js";
import { Box, Text } from "@/ui";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import { typeSize } from "@/ui/typography";
import { alpha, SCALE_CYAN, VIZ_BG, VIZ_DOWN, VIZ_GRID, VIZ_MUTED, VIZ_TEXT, VIZ_UP, WARNING } from "@/ui/palette";
import { displaySymbol } from "@/config/tvSymbols";
import { descriptorForCurrency } from "@/config/marketUniverses";
import { isFiniteNumber as finite, vizPnlColor as pnlScaleColor } from "./vis/visScale";
import {
  distancePlainText,
  dotOffsetPct,
  formatPct,
  hasRange,
  positionText,
  rangeWidthText,
  selectedTouchStatement,
  touchTooltip,
  type Range52Row,
  type Range52Side,
} from "./range52Metrics";

/** One row of the range list: rail, plain selected-side distance, one touch statement. */
export function Range52ListItem(props: {
  row: Range52Row;
  rowKey: string;
  side: Range52Side;
  extent: number;
  asOf?: string | null;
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
      `${distancePlainText(props.row, props.side)} · position ${positionText(props.row)} · ${touchTooltip(props.row)}`
    );
  };

  return (
    <button
      type="button"
      data-testid={`range52-row-${props.row.symbol}`}
      data-row-key={props.rowKey}
      title={tooltip()}
      onClick={() => props.onSymbolClick?.(props.row.symbol)}
      className="flex w-full min-w-0 items-center gap-2 rounded-fin border px-2 py-0.5 text-left cursor-pointer hover:brightness-110 focus-visible:outline-none focus-visible:ring-1"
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
          className="relative flex min-w-16 flex-1 items-center h-7 rounded-fin overflow-hidden sm:h-4 sm:min-w-20"
          style={{
            "background-color": VIZ_GRID,
            border: `1px solid ${alpha(VIZ_MUTED, 0.5)}`,
          }}
          title={`Low ${descriptorForCurrency(props.row.currency).currencySymbol}${Number(props.row.low52w).toLocaleString(descriptorForCurrency(props.row.currency).priceLocale, { maximumFractionDigits: 0 })} · High ${descriptorForCurrency(props.row.currency).currencySymbol}${Number(props.row.high52w).toLocaleString(descriptorForCurrency(props.row.currency).priceLocale, { maximumFractionDigits: 0 })} · width ${rangeWidthText(props.row)} · pos ${positionText(props.row)}`}
          data-testid={`range52-track-${props.row.symbol}`}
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
              className="absolute inset-y-0 left-0"
              style={{
                width: `${Math.min(100, Math.max(0, dotOffsetPct(props.row) ?? 0)).toFixed(3)}%`,
                "background-color": props.side === "high" ? WARNING : SCALE_CYAN[5],
                opacity: 0.55,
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
            {/* Narrow tracks stack the prices (L top-left, H bottom-right) so a
                wide-range row can never overlap its own labels; ≥sm they sit on
                one baseline at the track ends. */}
            <Box className="absolute inset-0 flex flex-col items-start justify-between px-1 py-0.5 pointer-events-none min-[640px]:flex-row min-[640px]:items-center min-[640px]:py-0">
              <Text span size="xs" c={VIZ_TEXT} class="font-mono tabular-nums" style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }} data-testid={`range52-low-${props.row.symbol}`}>
                L{descriptorForCurrency(props.row.currency).currencySymbol}{Number(props.row.low52w).toLocaleString(descriptorForCurrency(props.row.currency).priceLocale, { maximumFractionDigits: 0 })}
              </Text>
              <Text span size="xs" c={VIZ_TEXT} class="self-end font-mono tabular-nums min-[640px]:self-auto" style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }} data-testid={`range52-high-${props.row.symbol}`}>
                H{descriptorForCurrency(props.row.currency).currencySymbol}{Number(props.row.high52w).toLocaleString(descriptorForCurrency(props.row.currency).priceLocale, { maximumFractionDigits: 0 })}
              </Text>
            </Box>
          </Show>
        </Box>
        <Text
          span
          size="xs"
          class="w-28 flex-shrink-0 whitespace-nowrap text-right font-mono tabular-nums sm:w-36"
          c={rowColor()}
          data-testid={`range52-distance-${props.row.symbol}`}
        >
          {distancePlainText(props.row, props.side)}
        </Text>

        {/* One recency statement (selected side, delivered touch date); technical detail stays in the row tooltip. */}
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          className="basis-full min-w-0 truncate text-right whitespace-nowrap sm:basis-auto sm:w-44 sm:flex-shrink-0"
          data-testid={`range52-recency-${props.row.symbol}`}
          title={selectedTouchStatement(props.row, props.side, props.asOf)}
        >
          {selectedTouchStatement(props.row, props.side, props.asOf)}
        </Text>
      </Box>
    </button>
  );
}
