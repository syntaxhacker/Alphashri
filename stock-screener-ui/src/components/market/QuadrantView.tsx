import { Show, createSignal } from "solid-js";
import { Box, SegmentedControl, Text, ToolbarRow } from "@/ui";
import { VIZ_GRID, VIZ_TEXT } from "@/ui/palette";
import type { VisRenderProps } from "./MarketMapView";
import {
  DEFAULT_QUADRANT_PRESET,
  QUADRANT_PRESETS,
  type QuadrantPreset,
} from "./MarketMapView";
import { RsiAdxScatterView } from "./RsiAdxScatterView";
import { SwingScatterView } from "./SwingScatterView";
import { Proximity52View } from "./Proximity52View";
import { TrendAlignmentView } from "./TrendAlignmentView";
import { Range52View } from "./Range52View";
import { VisFrame } from "./vis/VisFrame";

export function QuadrantView(props: VisRenderProps) {
  const [localPreset, setLocalPreset] = createSignal<QuadrantPreset>(
    props.quadrantPreset ?? DEFAULT_QUADRANT_PRESET,
  );
  const preset = () => props.quadrantPreset ?? localPreset();
  const setPreset = (value: QuadrantPreset) => {
    setLocalPreset(value);
    props.onQuadrantPresetChange?.(value);
  };

  const selector = () => (
    <SegmentedControl
      size="xs"
      value={preset()}
      onChange={(value) => {
        if (value) setPreset(value as QuadrantPreset);
      }}
      data={QUADRANT_PRESETS.map((p) => ({ value: p.value, label: p.label }))}
      data-testid="market-quadrant-preset"
      aria-label="Quadrant preset"
    />
  );

  const selectorToolbar = () => (
    <ToolbarRow
      gap={8}
      wrap
      className="flex-shrink-0 border-b px-2 py-1"
      style={{ "border-color": VIZ_GRID }}
      data-testid="market-quadrant-toolbar"
    >
      <Text span size="xs" fw={600} c={VIZ_TEXT}>
        Quadrant
      </Text>
      {selector()}
    </ToolbarRow>
  );

  // Trend and 52W-range quadrant keep their own full layouts (no VisFrame),
  // so we place the preset selector above them rather than nesting frames.
  const selfContained = () => preset() === "trend" || preset() === "range52";

  return (
    <Show
      when={!selfContained()}
      fallback={
        <Box className="flex min-h-0 flex-1 flex-col" data-testid="market-quadrant-view">
          {selectorToolbar()}
          <Show when={preset() === "trend"}>
            <TrendAlignmentView {...props} />
          </Show>
          <Show when={preset() === "range52"}>
            <Range52View {...props} rangeMode="quadrant" />
          </Show>
        </Box>
      }
    >
      <VisFrame testId="market-quadrant-view">
        <Show when={preset() === "momentum"}>
          <RsiAdxScatterView {...props} embedded toolbarLeading={selector()} />
        </Show>
        <Show when={preset() === "swing"}>
          <SwingScatterView {...props} embedded toolbarLeading={selector()} />
        </Show>
        <Show when={preset() === "proximity52"}>
          <Proximity52View {...props} embedded toolbarLeading={selector()} />
        </Show>
      </VisFrame>
    </Show>
  );
}
