import { createMemo, For } from "solid-js";
import { Box } from "@/ui";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { useSymbolDock } from "@/components/common/symbolDockContext";
import { PatternCard } from "./PatternCard";

export interface PatternGridProps {
  hits: PatternHitDTO[];
  onSelect: (hit: PatternHitDTO) => void;
  onExpand?: (hit: PatternHitDTO) => void;
  onShowMembers?: (symbol: string) => void;
  activeHit?: PatternHitDTO | null;
  onSymbolOpen?: (symbol: string) => void;
  onChartPrefetch?: (symbol: string) => void;
}

export function PatternGrid(props: PatternGridProps) {
  const dock = useSymbolDock();
  const activeIdentity = createMemo(() => {
    const hit = props.activeHit ?? null;
    return hit
      ? {
          symbol: hit.symbol,
          timeframe: hit.timeframe,
          pattern_id: hit.pattern_id,
          start_date: hit.start_date,
          end_date: hit.end_date,
        }
      : null;
  });

  /**
   * Identity of the docked hit, resolved once per active change instead of
   * rebuilding a dedupe key per card (200 string allocations per render).
   * Field equality matches `fullscreenDedupeKey` without the join.
   */
  const isActive = (hit: PatternHitDTO): boolean => {
    const active = activeIdentity();
    if (!active) return false;
    return (
      active.symbol === hit.symbol &&
      active.timeframe === hit.timeframe &&
      active.pattern_id === hit.pattern_id &&
      active.start_date === hit.start_date &&
      active.end_date === hit.end_date
    );
  };

  // Column count follows the grid container's own width, not the viewport:
  // opening the docked chart shrinks the region this grid sits in, and a
  // viewport-based count kept 4 columns there, crushing cards to initials.
  // Breakpoints keep each card >= ~310px (2 cols from 672px, 3 from 1024px,
  // 4 from 1280px), the same container-query pattern as PatternFilterRail.
  return (
    <Box className="@container min-w-0" data-testid="patterns-grid-container">
      <Box
        data-testid="patterns-grid"
        className="grid min-w-0 grid-cols-1 gap-2 @2xl:grid-cols-2 @5xl:grid-cols-3 @7xl:grid-cols-4"
      >
        <For each={props.hits}>
          {(hit) => (
            // Hover intent wrapper: the card itself stays presentational, and
            // mouseenter (not mousemove) fires once per card entry. The module
            // warm is shared with the dock; the data warm joins downstream.
            <Box
              className="flex min-w-0 flex-col [&>*]:flex-1"
              data-testid={`patterns-card-intent-${hit.symbol}-${hit.pattern_id}`}
              onMouseEnter={() => {
                dock.prefetchChartModule?.();
                props.onChartPrefetch?.(hit.symbol);
              }}
            >
              <PatternCard
                hit={hit}
                selected={isActive(hit)}
                onClick={props.onSelect}
                onExpand={props.onExpand}
                onShowMembers={props.onShowMembers}
                onSymbolOpen={props.onSymbolOpen}
                onChartPrefetch={props.onChartPrefetch}
              />
            </Box>
          )}
        </For>
      </Box>
    </Box>
  );
}
