import { Show } from "solid-js";
import { Box, Text } from "@/ui";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import { typeSize } from "@/ui/typography";
import { alpha, SCALE_CYAN, VIZ_BG, VIZ_DOWN, VIZ_GRID, VIZ_MUTED, VIZ_TEXT, VIZ_UP, WARNING } from "@/ui/palette";
import { displaySymbol } from "@/config/tvSymbols";
import { descriptorForCurrency } from "@/config/marketUniverses";
import { isFiniteNumber as finite, vizPnlColor as pnlScaleColor } from "./vis/visScale";
import {
  distanceAbsPct,
  distanceText,
  dotOffsetPct,
  formatPct,
  hasRange,
  latestTouch,
  latestTouchText,
  positionText,
  rangeWidthText,
  sideDaysAgo,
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

  // Compact latest touch chip data
  const latest = latestTouch(props.row);
  const latestText = latestTouchText(props.row);
  const latestColor = latest ? (latest.side === "high" ? WARNING : SCALE_CYAN[5]) : VIZ_MUTED;
  const latestTitle = touchTooltip(props.row);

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
      <Box className="flex min-w-0 flex-1 items-center gap-2">
        <SymbolAvatar symbol={props.row.symbol} name={props.row.name} logoid={props.row.logoid} size={16} />
        <Text
          span
          size="xs"
          fw={600}
          c={VIZ_TEXT}
          class="w-16 flex-shrink-0 truncate sm:w-20"
          title={`${displaySymbol(props.row.symbol)} · ${props.row.name}`}
        >
          {displaySymbol(props.row.symbol)}
        </Text>
        <Box
          className="relative flex min-w-0 flex-1 items-center h-4 rounded-fin overflow-hidden"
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
            <Box className="absolute inset-0 flex items-center justify-between px-1 pointer-events-none">
              <Text span size="xs" c={VIZ_TEXT} class="font-mono tabular-nums" style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }} data-testid={`range52-low-${props.row.symbol}`}>
                L{descriptorForCurrency(props.row.currency).currencySymbol}{Number(props.row.low52w).toLocaleString(descriptorForCurrency(props.row.currency).priceLocale, { maximumFractionDigits: 0 })}
              </Text>
              <Text span size="xs" c={VIZ_TEXT} class="font-mono tabular-nums" style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }} data-testid={`range52-high-${props.row.symbol}`}>
                H{descriptorForCurrency(props.row.currency).currencySymbol}{Number(props.row.high52w).toLocaleString(descriptorForCurrency(props.row.currency).priceLocale, { maximumFractionDigits: 0 })}
              </Text>
            </Box>
          </Show>
        </Box>
        <Text
          span
          size="xs"
          class="w-16 flex-shrink-0 text-right font-mono tabular-nums sm:w-20"
          c={rowColor()}
        >
          {(() => {
            const value = distanceAbsPct(props.row, props.side);
            return value === null ? "n/a" : formatPct(value);
          })()}
        </Text>

        {/* Compact latest touch chip — visible at all widths */}
        <Box
          data-testid={`range52-latest-${props.row.symbol}`}
          className="flex-shrink-0 px-1.5 py-0.5 rounded-fin font-mono tabular-nums"
          style={{
            "font-size": `${typeSize("micro")}px`,
            "line-height": 1,
            "background-color": alpha(latestColor, 0.15),
            "border": `1px solid ${alpha(latestColor, 0.35)}`,
            color: latestColor,
          }}
          title={latestTitle}
        >
          {latestText}
        </Box>

        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          className="whitespace-nowrap font-mono tabular-nums flex-shrink-0"
          data-testid={`range52-touched-${props.row.symbol}`}
        >
          {(() => {
            const days = sideDaysAgo(props.row, props.side);
            return days === null ? "n/a" : `${days}d`;
          })()}
        </Text>
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          className="whitespace-nowrap font-mono tabular-nums flex-shrink-0"
          data-testid={`range52-high-set-${props.row.symbol}`}
        >
          {(() => {
            const date = props.side === "high" ? props.row.highLastTouch : props.row.lowLastTouch;
            const sideName = props.side === "high" ? "High" : "Low";
            if (!date) return `${sideName} set n/a`;
            const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date).slice(0, 10));
            if (!match) return `${sideName} set n/a`;
            const label = `${match[3]} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(match[2]) - 1]}`;
            return `${sideName} set ${label}`;
          })()}
        </Text>

        {/* Full touch line — visible at sm+ (hidden on narrow) */}
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          class="hidden flex-shrink-0 text-right font-mono tabular-nums sm:block sm:w-[28rem] truncate"
          data-testid={`range52-touch-${props.row.symbol}`}
        >
          {touchLine(props.row)}
        </Text>
      </Box>
    </button>
  );
}
