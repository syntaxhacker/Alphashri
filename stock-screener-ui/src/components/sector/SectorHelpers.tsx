import { For, Show, createMemo } from "solid-js";
import { Box, Stack, Text, Group, Badge, useColorScheme } from "@/ui";
import type { SectorItem } from "../../types/sector";
import { formatSectorPercentage as formatPercentage } from "./sectorUtils";
import {
  SECTOR_STRONG_GREEN,
  SECTOR_LIGHT_GREEN,
  SECTOR_NEUTRAL,
  SECTOR_LIGHT_RED,
  SECTOR_RED,
  SECTOR_STRONG_RED,
  CREAM,
  BLACK,
  TEXT_ON_ACCENT,
} from "../../config/colors";
import { withAlpha } from "../../utils/color";
import { buildTreemapData } from "./sectorUtils";

// Pure helpers live in sectorUtils.ts — re-exported here so existing
// `./SectorHelpers` importers keep working.
export { detectSectorAlerts, detectIntervalMovers, buildTreemapData } from "./sectorUtils";
export type { SectorAlert, InternalStockMover } from "./sectorUtils";

const HEAT_COLORS = {
  strongGreen: SECTOR_STRONG_GREEN,
  faintGreen: SECTOR_LIGHT_GREEN,
  neutral: SECTOR_NEUTRAL,
  faintRed: SECTOR_LIGHT_RED,
  mildRed: SECTOR_RED,
  strongRed: SECTOR_STRONG_RED,
} as const;

/**
 * One ink for every tile (the same single-ink rule as SectorHeatmapView's
 * sector mode): TEXT_ON_ACCENT clears 4.5:1 on each fill used (worst case
 * SECTOR_STRONG_RED at 4.74:1, measured with utils/contrast).
 *
 * SECTOR_GREEN is deliberately not a fill: white on it is 3.98:1, and no
 * single ink can clear AA on both it (needs a dark ink) and the dark stops
 * (need a light ink). The old mild-positive bucket used SECTOR_GREEN and
 * rendered white text on it at 3.98:1; it now reads as the light-green stop,
 * which the shared ink passes at 7.66:1. Thresholds/fills now match
 * SectorHeatmapView's sectorHeatmapFill exactly, so a sector is the same
 * colour on both surfaces.
 */
export const SECTOR_TREEMAP_INK = TEXT_ON_ACCENT;

export const SECTOR_TREEMAP_FILLS = [
  HEAT_COLORS.strongGreen,
  HEAT_COLORS.faintGreen,
  HEAT_COLORS.neutral,
  HEAT_COLORS.faintRed,
  HEAT_COLORS.mildRed,
  HEAT_COLORS.strongRed,
] as const;

export function getSectorColor(avgChange: number): string {
  if (avgChange >= 2.5) return HEAT_COLORS.strongGreen;
  if (avgChange >= 0.25) return HEAT_COLORS.faintGreen;
  if (avgChange <= -2.5) return HEAT_COLORS.strongRed;
  if (avgChange <= -1.25) return HEAT_COLORS.mildRed;
  if (avgChange <= -0.25) return HEAT_COLORS.faintRed;
  return HEAT_COLORS.neutral;
}

function getTileSpan(index: number) {
  if (index === 0) return { col: "span 2", row: "span 2", minHeight: 212 };
  if (index < 3) return { col: "span 1", row: "span 1", minHeight: 102 };
  if (index < 7) return { col: "span 1", row: "span 1", minHeight: 84 };
  return { col: "span 1", row: "span 1", minHeight: 72 };
}

function TreemapTile(props: {
  sector: ReturnType<typeof buildTreemapData>[number] & { itemStyle: { color: string } };
  index: number;
  span: { col: string; row: string; minHeight: number };
  isDark: boolean;
}) {
  const sector = () => props.sector;
  const index = () => props.index;

  return (
    <Box
      data-testid={`sector-treemap-tile-${sector().name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
      style={{
        "grid-column": props.span.col,
        "grid-row": props.span.row,
        "min-height": `${props.span.minHeight}px`,
        background: sector().itemStyle.color,
        color: SECTOR_TREEMAP_INK,
        padding: index() === 0 ? "16px" : "12px",
        display: "flex",
        "flex-direction": "column",
        "justify-content": "space-between",
        "box-shadow": props.isDark
          ? `inset 0 1px 0 ${withAlpha(CREAM, 0.04)}`
          : `inset 0 1px 0 ${withAlpha(CREAM, 0.16)}`,
      }}
    >
      <Stack gap={4}>
        <Text fw={800} size={index() === 0 ? "lg" : "sm"} lh={1.1}>
          {sector().name}
        </Text>
        <Text fw={700} size={index() === 0 ? "md" : "sm"} className="font-mono tabular-nums">
          {formatPercentage(sector().avgChange)}
        </Text>
      </Stack>
      <Group justify="space-between" align="flex-end" gap="xs" wrap="nowrap">
        <Stack gap={2}>
          <Text size="xs" className="font-mono tabular-nums">
            Stocks {sector().stockCount}
          </Text>
          <Text size="xs" className="font-mono tabular-nums">
            {sector().advances} / {sector().declines}
          </Text>
        </Stack>
        <Show when={index() < 6}>
          <Badge
            size="xs"
            variant="filled"
            color="secondary"
            style={{
              "background-color": withAlpha(BLACK, 0.28),
              color: SECTOR_TREEMAP_INK,
            }}
          >
            #{index() + 1}
          </Badge>
        </Show>
      </Group>
    </Box>
  );
}

export function SectorTreemap(props: { sectors: SectorItem[] }) {
  const { isDark } = useColorScheme();

  const treemapData = createMemo(() =>
    buildTreemapData(props.sectors).map((sector) => ({
      ...sector,
      itemStyle: { color: getSectorColor(sector.avgChange), gapWidth: 0 },
    })),
  );

  return (
    <Box
      data-testid="sector-treemap"
      style={{
        display: "grid",
        "grid-template-columns": "repeat(4, minmax(0, 1fr))",
        "grid-auto-rows": "minmax(72px, auto)",
        gap: "8px",
        height: "100%",
        "min-height": "320px",
      }}
    >
      <For each={treemapData()}>
        {(sector, index) => (
          <TreemapTile
            sector={sector}
            index={index()}
            span={getTileSpan(index())}
            isDark={isDark()}
          />
        )}
      </For>
    </Box>
  );
}
