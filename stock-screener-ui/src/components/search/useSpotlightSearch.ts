import {
  createEffect,
  createMemo,
  createSignal,
  untrack,
  type Accessor,
  type Setter,
} from "solid-js";
import { querySpotlightIndex } from "./spotlightRanking";
import type { SpotlightGroup, SpotlightIndex, SpotlightItem } from "./spotlightTypes";

export interface UseSpotlightSearchResult {
  query: Accessor<string>;
  setQuery: Setter<string>;
  groups: Accessor<SpotlightGroup[]>;
  /** Deduped flat-list length; `0` while the index is null or nothing matches. */
  resultCount: Accessor<number>;
  activeId: Accessor<string | null>;
  /** Sets the active item when `id` is in the current flat list; `null` clears. */
  setActiveId: (id: string | null) => void;
  /** Advances/retreats in the flat list with wraparound; no-op when empty. */
  move: (delta: number) => void;
  /** Sets active to the first flat item (Home); no-op when empty. */
  moveToFirst: () => void;
  /** Sets active to the last flat item (End); no-op when empty. */
  moveToLast: () => void;
  /** Flat item matching `activeId`, or `null` when none is active. */
  pick: () => SpotlightItem | null;
  /** Resets the query to `""` (active resets to the first item via the effect). */
  clear: () => void;
}

export function useSpotlightSearch(
  index: () => SpotlightIndex | null,
  opts?: { recents?: () => SpotlightItem[] },
): UseSpotlightSearchResult {
  const [query, setQuery] = createSignal("");
  const [activeId, setActiveIdRaw] = createSignal<string | null>(null);

  const groups = createMemo<SpotlightGroup[]>(() => {
    const idx = index();
    if (idx === null) return [];
    return querySpotlightIndex(idx, query(), { recents: opts?.recents?.() });
  });

  // First occurrence wins so a repeated id (e.g. a recent also listed in
  // its kind group) can never stall id-based navigation on the duplicate.
  const flatItems = createMemo<SpotlightItem[]>(() => {
    const seen = new Set<string>();
    const flat: SpotlightItem[] = [];
    for (const group of groups()) {
      for (const item of group.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        flat.push(item);
      }
    }
    return flat;
  });

  // Untracked read of `activeId`: a tracked read would re-run this effect on
  // every `move()` and, on an empty query, snap the highlight back to first.
  createEffect(() => {
    const q = query();
    const list = flatItems();
    const firstId = list[0]?.id ?? null;
    const current = untrack(activeId);
    if (firstId === null) {
      if (current !== null) setActiveIdRaw(null);
      return;
    }
    if (q.trim() === "" || current === null || !list.some((item) => item.id === current)) {
      if (current !== firstId) setActiveIdRaw(firstId);
    }
  });

  const setActiveId = (id: string | null) => {
    if (id === null) {
      setActiveIdRaw(null);
      return;
    }
    if (untrack(flatItems).some((item) => item.id === id)) setActiveIdRaw(id);
  };

  const move = (delta: number) => {
    const step = Math.trunc(delta);
    if (!Number.isFinite(step) || step === 0) return;
    const list = untrack(flatItems);
    if (list.length === 0) return;
    const current = untrack(activeId);
    const idx = list.findIndex((item) => item.id === current);
    // No valid active item: a forward step starts at the first item and a
    // backward step wraps to the last, as if starting just outside the list.
    const base = idx === -1 ? (step > 0 ? -1 : 0) : idx;
    const next = (((base + step) % list.length) + list.length) % list.length;
    setActiveIdRaw(list[next].id);
  };

  const resultCount: Accessor<number> = () => flatItems().length;

  const moveToFirst = () => {
    const first = untrack(flatItems)[0];
    if (first) setActiveIdRaw(first.id);
  };

  const moveToLast = () => {
    const last = untrack(flatItems).at(-1);
    if (last) setActiveIdRaw(last.id);
  };

  const pick = (): SpotlightItem | null => {
    const id = untrack(activeId);
    if (id === null) return null;
    return untrack(flatItems).find((item) => item.id === id) ?? null;
  };

  const clear = () => {
    setQuery("");
  };

  return {
    query,
    setQuery,
    groups,
    resultCount,
    activeId,
    setActiveId,
    move,
    moveToFirst,
    moveToLast,
    pick,
    clear,
  };
}
