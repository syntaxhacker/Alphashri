import { createMemo, createSignal, For, Show } from "solid-js";
import { Box } from "@/ui";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { useSymbolDock } from "@/components/common/symbolDockContext";
import { useStoreSnapshot } from "@/hooks/useStoreSubscription";
import { getChartPatternsState, isLiveUniverse, subscribeToFields } from "@/state/chartPatterns";
import { isFreshLiveHit, PatternCard } from "./PatternCard";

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

/**
 * Newest-first rank for the live sort: a fresh hit's displayed age (bars ago),
 * or null for everything else. Non-fresh cards sort after every fresh one and
 * keep their source order through the comparator's `order` tie-break.
 */
function liveNewestRank(hit: PatternHitDTO): number | null {
  if (!isFreshLiveHit(hit)) return null;
  return typeof hit.bars_ago === "number" && Number.isFinite(hit.bars_ago)
    ? hit.bars_ago
    : Number.MAX_SAFE_INTEGER;
}

function compareLiveNewest(
  a: { hit: PatternHitDTO; order: number },
  b: { hit: PatternHitDTO; order: number },
): number {
  const rankA = liveNewestRank(a.hit);
  const rankB = liveNewestRank(b.hit);
  if (rankA !== rankB) {
    if (rankA === null) return 1;
    if (rankB === null) return -1;
    return rankA - rankB;
  }
  return a.order - b.order;
}

/** Compact chip chrome shared by the grid's live controls (one line, no reflow). */
function liveChipClass(active: boolean): string {
  return `inline-flex h-6 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-fin border px-2 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-fin-primary ${
    active
      ? "border-fin-primary bg-fin-primary/12 font-semibold text-fin-primary"
      : "border-fin-border bg-fin-surface text-fin-text-muted hover:border-fin-primary hover:text-fin-text"
  }`;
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
  // Local view controls: "Live only" narrows to fresh live cards and "Newest
  // live first" reorders them. Both are scoped to the live pseudo-universe
  // (the controls only render there), so leaving live always shows the full
  // list again without touching the page's filters or the store.
  const [liveOnly, setLiveOnly] = createSignal(false);
  const [liveFirst, setLiveFirst] = createSignal(false);
  // Turning the live filter off restores the pre-filter scroll offset: the
  // filtered list is shorter, so the browser clamps the region while filtered.
  // The scroll region belongs to the results page, so find it from the clicked
  // control instead of taking a ref into a parent we do not own.
  let rememberedScrollTop = 0;
  const toggleLiveOnly = (event: MouseEvent) => {
    const button = event.currentTarget as HTMLElement;
    const region =
      button.closest<HTMLElement>('[data-scroll="vertical"]') ??
      button.closest<HTMLElement>('[data-testid="patterns-grid-scroll-region"]');
    if (!liveOnly()) {
      rememberedScrollTop = region?.scrollTop ?? 0;
      setLiveOnly(true);
      return;
    }
    setLiveOnly(false);
    if (region) queueMicrotask(() => { region.scrollTop = rememberedScrollTop; });
  };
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
    const entries: Array<{ key: string; hit: PatternHitDTO; order: number }> = [];
    const byKey = new Map<string, PatternHitDTO>();
    for (const hit of props.hits) {
      const base = hitIdentity(hit);
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      const key = occurrence === 0 ? base : `${base}#${occurrence}`;
      const previous = previousByKey.get(key);
      const resolved = previous && sameHit(previous, hit) ? previous : hit;
      entries.push({ key, hit: resolved, order: entries.length });
      byKey.set(key, resolved);
    }
    // Every key keeps its resolved hit even while filtered out, so turning the
    // filter off restores the exact same objects (and card state) for rows that
    // did not change meanwhile.
    previousByKey = byKey;

    const live = liveScope();
    const visible =
      liveOnly() && live ? entries.filter((entry) => isFreshLiveHit(entry.hit)) : entries;
    const ordered =
      liveFirst() && live ? [...visible].sort(compareLiveNewest) : visible;
    return { keys: ordered.map((entry) => entry.key), byKey };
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
      {/* Live controls: one compact line using the same chip recipe as the live
          status chips in ResultsView. The line exists for the whole live scope
          (not per filter state), so toggling never reflows the header. */}
      <Show when={liveScope()}>
        <Box
          data-testid="patterns-grid-controls"
          className="mb-1 flex min-w-0 flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            data-testid="patterns-grid-live-only"
            aria-pressed={liveOnly()}
            title="Show only cards with a fresh live hit"
            onClick={toggleLiveOnly}
            className={liveChipClass(liveOnly())}
          >
            Live only
          </button>
          <button
            type="button"
            data-testid="patterns-grid-live-sort"
            aria-pressed={liveFirst()}
            title="Newest live hit first; other cards keep their order"
            onClick={() => setLiveFirst((on) => !on)}
            className={liveChipClass(liveFirst())}
          >
            Newest live first
          </button>
        </Box>
      </Show>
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
