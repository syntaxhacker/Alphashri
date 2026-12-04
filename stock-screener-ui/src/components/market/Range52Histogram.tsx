import { For, Show, createMemo } from "solid-js";
import { Box, Text, ToolbarRow } from "@/ui";
import { alpha, VIZ_CATEGORICAL, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_TEXT } from "@/ui/palette";
import { formatPct, posHistogram, type Range52Row } from "./range52Metrics";

/** The 10-bin 52-week position histogram above the range list. */
export function Range52Histogram(props: { rows: Range52Row[] }) {
  const hist = createMemo(() => posHistogram(props.rows));
  const maxBin = createMemo(() => Math.max(1, ...hist().bins));
  const medianLeft = createMemo(() => formatPct(Math.min(100, Math.max(0, hist().median ?? 0)), 2));
  const barHeight = (count: number) =>
    count === 0 ? "2px" : `${((count / maxBin()) * 100).toFixed(1)}%`;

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
          {hist().total} stocks · median{" "}
          {hist().median === null ? "n/a" : `${Math.round(hist().median ?? 0)}%`}
        </Text>
      </ToolbarRow>
      <Box
        className="relative h-12 flex-shrink-0 flex items-end gap-px"
        data-testid="range52-histogram"
      >
        <For each={hist().bins}>
          {(count, index) => (
            <Box className="flex-1 h-full flex items-end">
              <Box
                className="w-full"
                data-testid={`range52-histogram-bar-${index()}`}
                data-count={count}
                style={{
                  height: barHeight(count),
                  "background-color": alpha(VIZ_CATEGORICAL[0], 0.7),
                }}
              />
            </Box>
          )}
        </For>
        <Show when={hist().median !== null}>
          <Box
            className="absolute inset-y-0 w-px"
            data-testid="range52-histogram-median"
            data-median={hist().median?.toFixed(2)}
            style={{ left: medianLeft(), "background-color": VIZ_TEXT }}
          />
        </Show>
      </Box>
      <ToolbarRow gap={8} className="h-4">
        <Text span size="xs" c={VIZ_MUTED} className="font-mono tabular-nums">
          0
        </Text>
        <Box className="flex-1 min-w-0" />
        <Text span size="xs" c={VIZ_MUTED} className="font-mono tabular-nums">
          100
        </Text>
      </ToolbarRow>
    </Box>
  );
}
