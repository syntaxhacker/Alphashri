import { For, Show, createMemo, createSignal } from "solid-js";
import { Box, Text, ToolbarRow } from "@/ui";
import { VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_SCALE_PNL, VIZ_TEXT } from "@/ui/palette";
import {
  formatPct,
  posBinRange,
  posHistogram,
  type Range52Row,
} from "./range52Metrics";

// Ten bins over the nine-stop P&L ramp: each bin takes the stop nearest its
// centre (5, 15, …, 95), so the two middle bins share the neutral stop.
// Low position reads red, high position reads green — the same ramp and
// direction as the row dots' vizPnlColor. Position on the 0–100 axis plus
// the detail line carry the read; colour is never the only signal.
const BIN_STOP_INDEX = [0, 1, 2, 3, 4, 4, 5, 6, 7, 8] as const;

export function range52HistogramBinColor(binIndex: number): string {
  const index = Math.max(0, Math.min(BIN_STOP_INDEX.length - 1, Math.trunc(binIndex)));
  return VIZ_SCALE_PNL[BIN_STOP_INDEX[index]!]!;
}

/**
 * The 10-bin 52-week position histogram above the range list.
 *
 * Hover/focus peeks a bin's detail line; click (or Enter/Space on the native
 * button) pins it and the parent filters the list to that bin. Empty bins
 * stay focusable so their "0 stocks" peek works, but they are aria-disabled
 * and cannot pin — there is nothing to filter to.
 */
export function Range52Histogram(props: {
  rows: Range52Row[];
  pinnedBin?: number | null;
  onPinnedBinChange?: (bin: number | null) => void;
}) {
  const hist = createMemo(() => posHistogram(props.rows));
  const maxBin = createMemo(() => Math.max(1, ...hist().bins));
  const medianLeft = createMemo(() => formatPct(Math.min(100, Math.max(0, hist().median ?? 0)), 2));

  const [hoverBin, setHoverBin] = createSignal<number | null>(null);
  const [internalPinnedBin, setInternalPinnedBin] = createSignal<number | null>(null);
  const pinnedBin = createMemo(() =>
    props.pinnedBin !== undefined ? props.pinnedBin : internalPinnedBin(),
  );
  const displayBin = createMemo(() => hoverBin() ?? pinnedBin());

  const barHeight = (count: number) =>
    count === 0 ? "2px" : `${((count / maxBin()) * 100).toFixed(1)}%`;

  const detailText = createMemo(() => {
    const total = hist().total;
    const bin = displayBin();
    if (bin === null) {
      return hist().median === null
        ? "No stocks with a 52-week position"
        : `Median ${Math.round(hist().median ?? 0)}% · ${total} ${total === 1 ? "stock" : "stocks"}`;
    }
    const count = hist().bins[bin] ?? 0;
    const range = posBinRange(bin);
    const share = total > 0 ? Math.round((count / total) * 100) : 0;
    return `${range.low}–${range.high}% of range · ${count} of ${total} ${total === 1 ? "stock" : "stocks"} (${share}%)`;
  });

  const setPinned = (bin: number | null) => {
    setInternalPinnedBin(bin);
    props.onPinnedBinChange?.(bin);
  };

  const toggleBin = (bin: number, count: number) => {
    if (count === 0) return;
    setPinned(pinnedBin() === bin ? null : bin);
  };

  const clearPeek = (bin: number) => {
    if (hoverBin() === bin) setHoverBin(null);
  };

  return (
    <Box
      className="flex-shrink-0 flex flex-col gap-1 px-2 py-2"
      style={{
        "background-color": VIZ_PANEL,
        "border-bottom": `1px solid ${VIZ_GRID}`,
      }}
      data-testid="range52-histogram-panel"
    >
      <ToolbarRow gap={8} className="h-5">
        <Text size="xs" fw={600} c={VIZ_TEXT}>
          52-week position
        </Text>
        <Text
          size="xs"
          c={VIZ_MUTED}
          className="font-mono tabular-nums"
          data-testid="range52-histogram-count"
        >
          {hist().total} {hist().total === 1 ? "stock" : "stocks"} · median{" "}
          {hist().median === null ? "n/a" : `${Math.round(hist().median ?? 0)}%`}
        </Text>
      </ToolbarRow>
      {/* Bar heights are stock counts; label the scale's top so heights read
          as counts at a glance instead of only through hover/focus detail. */}
      <Show when={hist().total > 0}>
        <ToolbarRow gap={8} className="h-4">
          <Text
            span
            size="xs"
            c={VIZ_MUTED}
            className="font-mono tabular-nums"
            data-testid="range52-histogram-max"
          >
            {maxBin()} max per bin
          </Text>
        </ToolbarRow>
      </Show>
      <Box
        className="relative h-12 flex-shrink-0 flex items-end gap-px"
        role="group"
        aria-label="52-week position histogram"
        data-testid="range52-histogram"
      >
        <For each={hist().bins}>
          {(count, index) => {
            const bin = () => index();
            const isPinned = () => pinnedBin() === bin();
            const range = posBinRange(bin());
            const color = range52HistogramBinColor(bin());
            return (
              <button
                type="button"
                className="flex-1 h-full min-w-0 flex items-end cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text"
                data-testid={`range52-histogram-bin-${bin()}`}
                data-bin={bin()}
                data-count={count}
                data-pinned={isPinned() ? "true" : "false"}
                data-bin-color={color}
                aria-label={`${range.low} to ${range.high} percent of range, ${count} ${count === 1 ? "stock" : "stocks"}`}
                aria-pressed={isPinned()}
                aria-disabled={count === 0}
                style={{
                  "box-shadow": isPinned() ? `inset 0 0 0 2px ${VIZ_TEXT}` : "none",
                }}
                onMouseEnter={() => setHoverBin(bin())}
                onMouseLeave={() => clearPeek(bin())}
                onFocus={() => setHoverBin(bin())}
                onBlur={() => clearPeek(bin())}
                onClick={() => toggleBin(bin(), count)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && pinnedBin() !== null) {
                    event.preventDefault();
                    setPinned(null);
                  }
                }}
              >
                <Box
                  className="w-full hover:brightness-110"
                  data-testid={`range52-histogram-bar-${bin()}`}
                  data-count={count}
                  data-bin-color={color}
                  style={{
                    height: barHeight(count),
                    "background-color": color,
                  }}
                />
              </button>
            );
          }}
        </For>
        <Show when={hist().median !== null}>
          <Box
            className="absolute inset-y-0 w-px pointer-events-none"
            data-testid="range52-histogram-median"
            data-median={hist().median?.toFixed(2)}
            aria-hidden="true"
            style={{ left: medianLeft(), "background-color": VIZ_TEXT }}
          />
        </Show>
      </Box>
      <ToolbarRow gap={8} className="h-4">
        <Text span size="xs" c={VIZ_MUTED} className="font-mono tabular-nums">
          0
        </Text>
        <Box className="flex-1 min-w-0" />
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          className="font-mono tabular-nums"
          data-testid="range52-histogram-axis-mid"
        >
          50
        </Text>
        <Box className="flex-1 min-w-0" />
        <Text span size="xs" c={VIZ_MUTED} className="font-mono tabular-nums">
          100
        </Text>
      </ToolbarRow>
      <ToolbarRow gap={8} className="h-4">
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          className="min-w-0 flex-1 truncate font-mono tabular-nums"
          data-testid="range52-histogram-detail"
        >
          {detailText()}
        </Text>
        <Show when={pinnedBin() !== null}>
          <button
            type="button"
            class="text-xs whitespace-nowrap font-mono tabular-nums underline cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text"
            style={{ color: VIZ_TEXT }}
            data-testid="range52-histogram-clear"
            aria-label={`Clear ${posBinRange(pinnedBin() ?? 0).low} to ${posBinRange(pinnedBin() ?? 0).high} percent position filter`}
            onClick={() => setPinned(null)}
          >
            clear
          </button>
        </Show>
      </ToolbarRow>
    </Box>
  );
}
