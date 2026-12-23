import { createMemo, For } from "solid-js";
import { Box } from "@/ui";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { useSymbolDock } from "@/components/common/symbolDockContext";
import { useStoreSnapshot } from "@/hooks/useStoreSubscription";
import { getChartPatternsState, isLiveUniverse, subscribeToFields } from "@/state/chartPatterns";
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

/**
 * Stable identity of a grid row: the fields the dock already uses to decide
 * which hit is open. Mutable enrichment (confidence, status, last_close, …) is
 * deliberately excluded - an updated row keeps its identity, and therefore its
 * card and chart instance, instead of being torn down and rebuilt.
 */
function hitIdentity(hit: PatternHitDTO): string {
  return `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date ?? ""}|${hit.end_date ?? ""}`;
}

/**
 * Shallow content check for a row: same field values (nested arrays by
 * reference). A refreshed payload that repeats a row can then keep the
 * previous object, so downstream memos see no change at all.
 */
function sameHit(a: PatternHitDTO, b: PatternHitDTO): boolean {
  if (a === b) return true;
  const keys = new Set<keyof PatternHitDTO>([
    ...(Object.keys(a) as Array<keyof PatternHitDTO>),
    ...(Object.keys(b) as Array<keyof PatternHitDTO>),
  ]);
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function PatternGrid(props: PatternGridProps) {
  const dock = useSymbolDock();
  // Live pseudo-universe scope, read through the store's public API (the grid
  // is the one subscriber; each card receives the boolean as a reactive prop).
  // Hits under `live` come from the backend live loop, so a fresh one is a
  // "fresh live hit" - no extra per-hit marker exists on the wire.
  const liveScope = useStoreSnapshot(
    (callback) => subscribeToFields(["universe"], callback),
    () => isLiveUniverse(getChartPatternsState().universe),
  );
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

  // `<For>` keys by reference, so a results refresh that sends a new array
  // with fresh objects for every row used to remount every card (and dispose +
  // re-init every mini chart). Key the rows by stable identity and resolve the
  // current hit reactively instead: unchanged rows keep their card, and an
  // updated row updates its card in place. Duplicate identities get an
  // occurrence suffix so keys stay unique. A row whose payload is unchanged
  // keeps its previous object, so not even its chart option is rebuilt.
  let previousByKey = new Map<string, PatternHitDTO>();
  const rows = createMemo(() => {
    const seen = new Map<string, number>();
    const keys: string[] = [];
    const byKey = new Map<string, PatternHitDTO>();
    for (const hit of props.hits) {
      const base = hitIdentity(hit);
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      const key = occurrence === 0 ? base : `${base}#${occurrence}`;
      const previous = previousByKey.get(key);
      keys.push(key);
      byKey.set(key, previous && sameHit(previous, hit) ? previous : hit);
    }
    previousByKey = byKey;
    return { keys, byKey };
  });

  // Column count follows the grid's own width, not the viewport: opening the
  // docked chart shrinks the region this grid sits in, and a viewport-based
  // count kept 4 columns there, crushing cards to initials. auto-fill keeps
  // the contract "every card >= 310px" at EVERY width instead of only between
  // fixed breakpoints: the old @2xl/@5xl/@7xl steps left a 1-column hole up to
  // 668px (one 668px card) and never added a 5th column (583px cards on a
  // 2560 monitor). `min(310px, 100%)` avoids horizontal overflow when the
  // region itself is narrower than one card.
  // items-start: a card that opens its Details panel must not stretch every
  // sibling in its grid row (grid items stretch by default).
  return (
    <Box className="min-w-0" data-testid="patterns-grid-container">
      <Box
        data-testid="patterns-grid"
        className="grid min-w-0 items-start gap-2 grid-cols-[repeat(auto-fill,minmax(min(310px,100%),1fr))]"
      >
        <For each={rows().keys}>
          {(key) => {
            // Keeps the last hit while a row is being removed, so card effects
            // never read undefined during the `<For>` teardown.
            const hit = createMemo<PatternHitDTO | undefined>(
              (previous) => rows().byKey.get(key) ?? previous,
              undefined,
            );
            return (
              // Hover intent wrapper: the card itself stays presentational, and
              // mouseenter (not mousemove) fires once per card entry. The module
              // warm is shared with the dock; the data warm joins downstream.
              <Box
                className="flex min-w-0 flex-col [&>*]:flex-1"
                data-testid={`patterns-card-intent-${hit()!.symbol}-${hit()!.pattern_id}`}
                onMouseEnter={() => {
                  dock.prefetchChartModule?.();
                  props.onChartPrefetch?.(hit()!.symbol);
                }}
              >
                <PatternCard
                  hit={hit()!}
                  live={liveScope()}
                  selected={isActive(hit()!)}
                  onClick={props.onSelect}
                  onExpand={props.onExpand}
                  onShowMembers={props.onShowMembers}
                  onSymbolOpen={props.onSymbolOpen}
                  onChartPrefetch={props.onChartPrefetch}
                />
              </Box>
            );
          }}
        </For>
      </Box>
    </Box>
  );
}
