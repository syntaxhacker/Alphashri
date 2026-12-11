import { createMemo } from "solid-js";
import type { RotationRow } from "@/types/rotation";
import { ROTATION_PERIODS } from "./returnVisuals";
import {
  SectorPeriodMatrix,
  sectorPeriodRowsFromReturns,
} from "@/components/market/SectorPeriodMatrix";

export interface MultiPeriodHeatmapProps {
  rows: RotationRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/**
 * Rotation multi-period heatmap: thin adapter over the shared
 * SectorPeriodMatrix grid the Market surface also uses. RotationRows map
 * through `sectorPeriodRowsFromReturns` (1M-desc default sort, per-period
 * extents, clickable headers); selection, the scroll cue and the
 * `rotation-matrix-*` testids are preserved for existing callers.
 */
export function MultiPeriodHeatmap(props: MultiPeriodHeatmapProps) {
  const matrixRows = createMemo(() => sectorPeriodRowsFromReturns(props.rows));
  return (
    <SectorPeriodMatrix
      rows={matrixRows()}
      periods={ROTATION_PERIODS}
      defaultPeriod="1M"
      testIdPrefix="rotation-matrix"
      scrollerTestId="rotation-matrix-rows"
      labelTestIdPrefix="rotation-matrix-name"
      firstColumnLabel="Group"
      emptyText="No groups"
      className="h-full min-h-[260px] flex-1 overflow-hidden lg:min-h-0"
      selectedId={props.selectedId}
      onSelect={props.onSelect}
      showScrollCue
    />
  );
}
