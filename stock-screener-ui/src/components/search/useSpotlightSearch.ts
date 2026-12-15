import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
  type Setter,
} from "solid-js";
import { querySpotlightIndex } from "./spotlightRanking";
import {
  createSpotlightServerSearch,
  mergeSpotlightItems,
  SPOTLIGHT_SERVER_SEARCH_DEFAULT_LIMIT,
  type SpotlightServerSearchFn,
} from "./spotlightServerSearch";
import {
  SPOTLIGHT_GROUP_LABELS,
  SPOTLIGHT_GROUP_ORDER,
  type SpotlightGroup,
  type SpotlightIndex,
  type SpotlightItem,
  type SpotlightKind,
} from "./spotlightTypes";

/** Minimum trimmed query length that fires the debounced server search. */
export const SPOTLIGHT_SERVER_MIN_QUERY_LENGTH = 2;

export interface UseSpotlightSearchOptions {
  recents?: () => SpotlightItem[];
  /**
   * Debounced long-tail searcher. Defaults to the shipped
   * `createSpotlightServerSearch()` (150ms trailing debounce, aborting);
   * injectable so tests can substitute a controlled searcher.
   */
  serverSearch?: SpotlightServerSearchFn;
}

export interface UseSpotlightSearchResult {
  query: Accessor<string>;
  setQuery: Setter<string>;
  groups: Accessor<SpotlightGroup[]>;
  /** Deduped flat-list length; `0` while the index is null or nothing matches. */
  resultCount: Accessor<number>;
  /**
   * True only while a debounced server search for the current trimmed
   * query (≥2 chars) and universe is dispatched/in-flight and no overlay
   * for that query+universe has been published yet. Turns false on
   * resolve/reject, on clear or a sub-minimum query, and when the index
   * (universe) becomes null; a universe switch re-keys it to the new
   * universe's dispatch. Lets palettes suppress the no-matches line
   * during the flight instead of flashing a wrong empty state.
   */
  serverPending: Accessor<boolean>;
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

interface ServerOverlay {
  query: string;
  universe: string;
  items: SpotlightItem[];
}

const SERVER_TAIL_KINDS: ReadonlySet<SpotlightKind> = new Set(["stock", "etf"]);

/**
 * Appends server long-tail items after the local hits in their own kind
 * group (creating the group at its order position when the local index
 * missed entirely). Local order and object identity win: `mergeSpotlightItems`
 * dedupes by id and by symbol+exchange, only filling a missing
 * logoid/subtitle on a copy. Server-only tail items are capped at the
 * server module's result limit, across both tail kinds combined.
 */
function withServerTail(
  localGroups: SpotlightGroup[],
  remote: SpotlightItem[],
): SpotlightGroup[] {
  const tailSource = (Array.isArray(remote) ? remote : []).filter(
    (item) => item && typeof item === "object" && SERVER_TAIL_KINDS.has(item.kind),
  );
  if (tailSource.length === 0) return localGroups;

  const localFlat = localGroups.flatMap((group) => group.items);
  const merged = mergeSpotlightItems(localFlat, tailSource);
  const localIds = new Set(localFlat.map((item) => item.id));
  const mergedById = new Map<string, SpotlightItem>();
  for (const item of merged) {
    if (!mergedById.has(item.id)) mergedById.set(item.id, item);
  }

  const cap = Number.isFinite(SPOTLIGHT_SERVER_SEARCH_DEFAULT_LIMIT)
    ? SPOTLIGHT_SERVER_SEARCH_DEFAULT_LIMIT
    : 10;
  const extrasByKind = new Map<SpotlightKind, SpotlightItem[]>();
  let budget = cap;
  for (const item of merged) {
    if (localIds.has(item.id)) continue;
    if (budget <= 0) break;
    budget -= 1;
    const bucket = extrasByKind.get(item.kind);
    if (bucket) bucket.push(item);
    else extrasByKind.set(item.kind, [item]);
  }

  const withReplacements = (group: SpotlightGroup, extras: SpotlightItem[]): SpotlightGroup => {
    const items = group.items.map((item) => mergedById.get(item.id) ?? item);
    if (extras.length === 0 && items.every((item, i) => item === group.items[i])) return group;
    return { kind: group.kind, label: group.label, items: [...items, ...extras] };
  };

  const result: SpotlightGroup[] = [];
  const present = new Set<string>();
  for (const group of localGroups) {
    present.add(group.kind);
    result.push(withReplacements(group, extrasByKind.get(group.kind) ?? []));
  }
  for (const [kind, extras] of extrasByKind) {
    if (present.has(kind)) continue;
    const order = SPOTLIGHT_GROUP_ORDER.indexOf(kind);
    let insertAt = result.length;
    if (order >= 0) {
      const found = result.findIndex(
        (group) => SPOTLIGHT_GROUP_ORDER.indexOf(group.kind) > order,
      );
      if (found >= 0) insertAt = found;
    }
    result.splice(insertAt, 0, {
      kind,
      label: SPOTLIGHT_GROUP_LABELS[kind] ?? kind,
      items: extras,
    });
  }
  return result;
}

export function useSpotlightSearch(
  index: () => SpotlightIndex | null,
  opts?: UseSpotlightSearchOptions,
): UseSpotlightSearchResult {
  const [query, setQuery] = createSignal("");
  const [activeId, setActiveIdRaw] = createSignal<string | null>(null);

  const serverSearch: SpotlightServerSearchFn =
    typeof opts?.serverSearch === "function"
      ? opts.serverSearch
      : createSpotlightServerSearch();
  const [serverOverlay, setServerOverlay] = createSignal<ServerOverlay | null>(null);
  // Key of the latest dispatched (still unsettled) server search. Keyed by
  // query+universe like the overlay, so a stale flight can never keep — or
  // clear — the pending state of a newer query/universe.
  const [pendingSearch, setPendingSearch] = createSignal<{
    query: string;
    universe: string;
  } | null>(null);
  // Sequence guard: only the latest dispatch may publish its overlay. The
  // debounced searcher also supersedes/aborts its previous call, but an
  // injected searcher (or a late resolution) must never overwrite a newer
  // query/universe — the overlay is keyed by query+universe for the same
  // reason, so a stale tail cannot render under a newer query either.
  let serverSeq = 0;
  let serverDispatched = false;

  // Universe as its own memo: an index rebuild (same universe, new object)
  // must not refire the server search, only a real universe change may.
  const universe = createMemo<string | null>(() => {
    const idx = index();
    return idx === null ? null : (idx.universe ?? "");
  });

  const cancelServerSearch = (currentUniverse: string | null) => {
    serverSeq += 1;
    if (serverDispatched) {
      serverDispatched = false;
      // A blank call supersedes/aborts any queued or running debounced search.
      void serverSearch("", currentUniverse ? { universe: currentUniverse } : undefined);
    }
    if (untrack(serverOverlay) !== null) setServerOverlay(null);
    if (untrack(pendingSearch) !== null) setPendingSearch(null);
  };

  createEffect(() => {
    const q = query().trim();
    const currentUniverse = universe();
    if (currentUniverse === null || q.length < SPOTLIGHT_SERVER_MIN_QUERY_LENGTH) {
      cancelServerSearch(currentUniverse);
      return;
    }
    const seq = ++serverSeq;
    serverDispatched = true;
    setPendingSearch({ query: q, universe: currentUniverse });
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    void (async () => {
      let items: SpotlightItem[] = [];
      try {
        const resolved = await serverSearch(q, { universe: currentUniverse });
        items = Array.isArray(resolved) ? resolved : [];
      } catch {
        // Failures are silent by design: the local snapshot results remain.
        items = [];
      }
      if (cancelled || seq !== serverSeq) return;
      if (untrack(query).trim() !== q) return;
      if (untrack(universe) !== currentUniverse) return;
      setServerOverlay({ query: q, universe: currentUniverse, items });
      // Overlay first: the pending memo already reads false once the
      // overlay matches this query+universe, so clearing the dispatch key
      // afterwards can never flicker pending back on.
      const pending = untrack(pendingSearch);
      if (pending?.query === q && pending.universe === currentUniverse) {
        setPendingSearch(null);
      }
    })();
  });

  onCleanup(() => {
    cancelServerSearch(untrack(universe));
  });

  const serverPending = createMemo<boolean>(() => {
    const q = query().trim();
    const currentUniverse = universe();
    if (currentUniverse === null || q.length < SPOTLIGHT_SERVER_MIN_QUERY_LENGTH) {
      return false;
    }
    const overlay = serverOverlay();
    if (overlay && overlay.query === q && overlay.universe === currentUniverse) return false;
    const pending = pendingSearch();
    return pending !== null && pending.query === q && pending.universe === currentUniverse;
  });

  const groups = createMemo<SpotlightGroup[]>(() => {
    const idx = index();
    if (idx === null) return [];
    const q = query();
    const localGroups = querySpotlightIndex(idx, q, { recents: opts?.recents?.() });
    const overlay = serverOverlay();
    if (!overlay || overlay.items.length === 0) return localGroups;
    if (overlay.query !== q.trim() || overlay.universe !== (idx.universe ?? "")) {
      return localGroups;
    }
    return withServerTail(localGroups, overlay.items);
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
  // Appending the server tail only grows the list, so a still-valid active
  // id survives the merge untouched.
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
    serverPending,
    activeId,
    setActiveId,
    move,
    moveToFirst,
    moveToLast,
    pick,
    clear,
  };
}
