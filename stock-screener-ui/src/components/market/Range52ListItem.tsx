import { Show } from "solid-js";
import { Box, Text } from "@/ui";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import { alpha, POSITIVE, SCALE_CYAN, VIZ_BG, VIZ_GRID, VIZ_MUTED, VIZ_TEXT, WARNING } from "@/ui/palette";
import { displaySymbol } from "@/config/tvSymbols";
import { hasLogo, symbolLogoUrl } from "@/config/logos";
import { vizPnlColor as pnlScaleColor } from "./vis/visScale";
import type { Range52Row, Range52RowDisplay, Range52Side } from "./range52Metrics";

/**
 * One row of the range list: rail, plain selected-side distance, one touch statement,
 * plus the fast-glance gap chip and (high side) the snapshot-session new-high badge.
 * Every formatted string arrives precomputed on `display` (see range52RowDisplay) —
 * mounting a row does no currency-descriptor, Intl or metric-formatter work.
 * In the both-ends segment the touch statement names BOTH sides' dates so the
 * ">10d on both ends" criterion decodes per row.
 */
export function Range52ListItem(props: {
  row: Range52Row;
  display: Range52RowDisplay;
  rowKey: string;
  side: Range52Side;
  extent: number;
  showBothTouches?: boolean;
  onSymbolClick?: (symbol: string) => void;
  /** Reports the focused symbol so the view can restore it after a list rebuild. */
  onRowFocus?: (symbol: string) => void;
}) {
  const dotPct = () => Math.min(100, Math.max(0, props.display.dotPct ?? 0)).toFixed(3);
  const recencyText = () =>
    props.showBothTouches ? props.display.bothTouchesText : props.display.recencyText;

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
      // (single-line track), 66px below (symbol line + full-width track +
      // recency line).
      className="flex w-full min-w-0 items-center gap-2 rounded-fin border px-2 py-0.5 text-left cursor-pointer hover:brightness-110 [content-visibility:auto] [contain-intrinsic-size:auto_66px] min-[640px]:[contain-intrinsic-size:auto_22px]"
      style={{ "border-color": VIZ_GRID, "background-color": VIZ_BG }}
    >
      <Box className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        {/* Avatar is pictorial only; aria-hidden keeps its alt/initials from repeating the symbol text beside it. */}
        <span aria-hidden="true" className="order-1 flex flex-shrink-0 sm:order-none">
          <SymbolAvatar
            size={18}
            symbol={props.row.symbol}
            name={displaySymbol(props.row.symbol)}
            logo={hasLogo(props.row.logoid) ? undefined : symbolLogoUrl(displaySymbol(props.row.symbol))}
            logoid={props.row.logoid ?? undefined}
          />
        </span>
        <Text
          span
          size="xs"
          fw={600}
          c={VIZ_TEXT}
          class="order-2 w-24 flex-shrink-0 truncate sm:order-none"
          title={`${displaySymbol(props.row.symbol)} · ${props.row.name}`}
        >
          {displaySymbol(props.row.symbol)}
        </Text>
        {/* Fast-glance gap chip: magnitude only ("0.8% to high"); the plain
            distance column below carries direction, the title the full level. */}
        <Show when={props.display.gapText !== "n/a"}>
          <span
            className="order-3 inline-flex flex-shrink-0 items-center whitespace-nowrap rounded-fin border px-1.5 py-0.5 font-mono text-xs tabular-nums sm:order-none"
            style={{
              "border-color": VIZ_GRID,
              "background-color": alpha(VIZ_MUTED, 0.12),
              color: VIZ_TEXT,
            }}
            title={props.display.gapTitle}
            data-testid={`range52-gap-${props.row.symbol}`}
          >
            {props.display.gapText}
          </span>
        </Show>
        {/* New-high badge (snapshot-session semantics, see isNewHighToday in
            range52Metrics): touched the high on the bulk as-of date, or the
            gap rounds to 0.0%. Visible text stays compact; the sr text and
            title name the actual touch date. */}
        <Show when={props.side === "high" && props.display.showNewHighBadge}>
          <span
            className="order-3 inline-flex flex-shrink-0 items-center whitespace-nowrap rounded-fin border px-1.5 py-0.5 text-xs font-semibold sm:order-none"
            style={{
              "border-color": alpha(POSITIVE, 0.45),
              "background-color": alpha(POSITIVE, 0.12),
              color: POSITIVE,
            }}
            title={props.display.newHighBadgeTitle}
            data-testid={`range52-new-high-${props.row.symbol}`}
          >
            <span aria-hidden="true">New high today</span>
            <span className="sr-only">{props.display.newHighBadgeTitle}</span>
          </span>
        </Show>
        {/* The L/H prices flank the track outside it at every width
            (order-4/6 around order-5 below sm; DOM order with sm:order-none
            at sm+): inside the bar they fused with the fill and the position
            marker at both 390px and 1600px, so no in-bar labels remain. */}
        <Show when={props.display.dotPct !== null}>
          <Text
            span
            size="xs"
            c={VIZ_TEXT}
            class="order-4 flex-shrink-0 whitespace-nowrap font-mono tabular-nums sm:order-none"
            data-testid={`range52-low-outside-${props.row.symbol}`}
          >
            {props.display.lowLabel}
          </Text>
        </Show>
        <Box
          className="relative order-5 flex h-4 min-w-0 flex-1 items-center overflow-hidden rounded-fin sm:order-none sm:h-4 sm:min-w-20 sm:flex-1 sm:basis-auto"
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
            {/* No in-bar L/H labels: they flank the track outside (above), so
                the marker line and fill never strike through their glyphs. */}
          </Show>
        </Box>
        <Show when={props.display.dotPct !== null}>
          <Text
            span
            size="xs"
            c={VIZ_TEXT}
            class="order-6 flex-shrink-0 whitespace-nowrap font-mono tabular-nums sm:order-none"
            data-testid={`range52-high-outside-${props.row.symbol}`}
          >
            {props.display.highLabel}
          </Text>
        </Show>
        {/* Neutral tone on purpose: the words ("16.7% below high") carry the
            direction, so colouring them by the day change only restated an
            unrelated number in red/green with no legend. */}
        <Text
          span
          size="xs"
          class="order-3 ml-auto w-28 flex-shrink-0 whitespace-nowrap text-right font-mono tabular-nums sm:order-none sm:ml-0 sm:w-36"
          c={VIZ_TEXT}
          data-testid={`range52-distance-${props.row.symbol}`}
        >
          {props.display.distanceText}
        </Text>

        {/* One recency statement (selected side's delivered touch date, or both
            sides in the both-ends segment); technical detail stays in the row tooltip. */}
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          className="order-7 basis-full min-w-0 truncate text-right whitespace-nowrap sm:order-none sm:basis-auto sm:w-44 sm:flex-shrink-0"
          data-testid={`range52-recency-${props.row.symbol}`}
          title={recencyText()}
        >
          {recencyText()}
        </Text>
      </Box>
    </button>
  );
}
