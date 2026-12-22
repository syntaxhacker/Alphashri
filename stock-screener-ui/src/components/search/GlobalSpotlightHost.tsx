import { createEffect, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { useSymbolDock } from "../common/symbolDockContext";
import { acquireMarketSnapshot, releaseMarketSnapshot, type MarketSnapshotEntry } from "@/components/window/panels/marketSnapshotHub";
import { SPOTLIGHT_INDICES } from "@/config/spotlightIndices";
import type { MarketUniverse } from "@/types/marketScreener";
import { GlobalSpotlight } from "./GlobalSpotlight";
import { globalSpotlightPageActionItems, updateGlobalSpotlightIndex } from "./globalSpotlightIndex";
import { spotlightApplyPatch } from "./spotlightApply";
import { loadSpotlightCache, saveSpotlightCache } from "./spotlightCache";
import { loadRecents, pushRecent } from "./spotlightRecents";
import { fetchSpotlightThemes } from "./spotlightThemes";
import { useSpotlightHotkey } from "./useSpotlightHotkey";
import type {
  SpotlightApplyPatch,
  SpotlightIndex,
  SpotlightItem,
  SpotlightThemeInput,
} from "./spotlightTypes";

export type GlobalSpotlightUniverse = "india" | "usa";

export interface GlobalSpotlightHostProps {
  initialUniverse?: GlobalSpotlightUniverse;
}

/**
 * Market-palette opener registered by the integration lane (the Market panel
 * while it is mounted). Returning true means the market palette handled the
 * request, so the global palette must stay closed / not navigate.
 *
 * On an item call the host passes its current universe as the second
 * argument: `SpotlightItem` carries no universe of its own, so the panel
 * uses the host stamp to decline a cross-universe pick (returning false)
 * instead of applying it verbatim to its own universe. A no-arg call is the
 * ⌘K toggle and carries no universe.
 */
export type MarketSpotlightOpener = (
  item?: SpotlightItem,
  itemUniverse?: GlobalSpotlightUniverse,
) => boolean;

export const SPOTLIGHT_PENDING_PATCH_KEY = "spotlight.pendingPatch.v1";

const MARKET_KINDS: ReadonlySet<SpotlightItem["kind"]> = new Set([
  "stock",
  "etf",
  "sector",
  "theme",
  "index",
]);

// Spotlight universes collapse onto the hub's two snapshot frames.
const HUB_UNIVERSE_BY_SPOTLIGHT: Record<GlobalSpotlightUniverse, MarketUniverse> = {
  india: "all_equity",
  usa: "us",
};

const MARKET_ROUTE = "/screener/market";
const BUILD_DEBOUNCE_MS = 250;

function marketSpotlightOpener(): MarketSpotlightOpener | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as unknown as Record<string, unknown>)[
    "__alphashriMarketSpotlightOpener"
  ];
  return typeof candidate === "function" ? (candidate as MarketSpotlightOpener) : null;
}

function pendingPatchStorage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const text = entry.trim();
    if (text) out.push(text);
  }
  return out;
}

function pendingUniverse(value: unknown): GlobalSpotlightUniverse | undefined {
  return value === "india" || value === "usa" ? value : undefined;
}

/**
 * Rebuilds a typed patch from untrusted storage content; null when malformed.
 * A valid universe stamp survives the round trip; an explicit store-time
 * stamp wins over a carried one, and anything else is legacy (unstamped).
 */
function toPendingPatch(
  value: unknown,
  stampedUniverse?: GlobalSpotlightUniverse,
): SpotlightApplyPatch | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const universe = pendingUniverse(stampedUniverse) ?? pendingUniverse(record.universe);
  const stamp = universe ? { universe } : {};
  switch (record.type) {
    case "symbol": {
      const symbol = typeof record.symbol === "string" ? record.symbol.trim() : "";
      if (!symbol) return null;
      const exchange =
        typeof record.exchange === "string" && record.exchange.trim()
          ? record.exchange.trim()
          : undefined;
      return exchange
        ? { type: "symbol", symbol, exchange, ...stamp }
        : { type: "symbol", symbol, ...stamp };
    }
    case "sectors": {
      const sectors = stringList(record.sectors);
      return sectors.length ? { type: "sectors", sectors, ...stamp } : null;
    }
    case "themes": {
      const themes = stringList(record.themes);
      return themes.length ? { type: "themes", themes, ...stamp } : null;
    }
    case "index": {
      const indexId = typeof record.indexId === "string" ? record.indexId.trim() : "";
      return indexId ? { type: "index", indexId, ...stamp } : null;
    }
    default:
      return null;
  }
}

/**
 * Hands a market-filter patch to the Market panel via sessionStorage (the
 * panel reads it on mount with `takePendingSpotlightPatch`). A null/invalid
 * patch clears any previously stored one. `universe` stamps the patch with
 * the universe it was picked in at store time, so a later host universe
 * switch cannot retag it; without it a carried stamp survives, and without
 * either the patch stays legacy-unstamped.
 */
export function storePendingSpotlightPatch(
  patch: SpotlightApplyPatch | null,
  universe?: GlobalSpotlightUniverse,
): void {
  const storage = pendingPatchStorage();
  if (!storage) return;
  try {
    const cleaned = patch ? toPendingPatch(patch, universe) : null;
    if (!cleaned) {
      storage.removeItem(SPOTLIGHT_PENDING_PATCH_KEY);
      return;
    }
    storage.setItem(SPOTLIGHT_PENDING_PATCH_KEY, JSON.stringify(cleaned));
  } catch {
    // Storage unavailable (private mode/quota): the navigation still happens.
  }
}

/**
 * One-shot read: the stored patch is cleared even when it is malformed.
 * When the caller passes its universe, a patch stamped for a different
 * universe is dropped (all kinds alike: a cross-universe symbol query would
 * only empty the other universe's grid, so nothing is worth applying).
 * Legacy unstamped patches still read through for back-compat.
 */
export function takePendingSpotlightPatch(
  universe?: GlobalSpotlightUniverse,
): SpotlightApplyPatch | null {
  const storage = pendingPatchStorage();
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(SPOTLIGHT_PENDING_PATCH_KEY);
    storage.removeItem(SPOTLIGHT_PENDING_PATCH_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const patch = toPendingPatch(JSON.parse(raw) as unknown);
    if (!patch) return null;
    if (universe && patch.universe && patch.universe !== universe) return null;
    return patch;
  } catch {
    return null;
  }
}

/** Cached market index with the global page/action items appended, or null. */
function mergedCachedIndex(universe: GlobalSpotlightUniverse): SpotlightIndex | null {
  let cached: SpotlightIndex | null;
  try {
    cached = loadSpotlightCache(universe);
  } catch {
    return null;
  }
  if (!cached || !Array.isArray(cached.items)) return null;
  const items: SpotlightItem[] = [];
  const seen = new Set<string>();
  for (const item of cached.items) {
    if (!item || !MARKET_KINDS.has(item.kind) || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  for (const item of globalSpotlightPageActionItems(universe)) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  return { items, builtAt: cached.builtAt, universe: cached.universe || universe };
}

function safeLoadRecents(universe: GlobalSpotlightUniverse): SpotlightItem[] {
  try {
    const loaded = loadRecents(universe);
    return Array.isArray(loaded) ? loaded : [];
  } catch {
    return [];
  }
}

function safeRelease(entry: MarketSnapshotEntry | null): void {
  try {
    releaseMarketSnapshot(entry);
  } catch {
    // A failing release must not break the universe switch or unmount.
  }
}

/** The cache persists market kinds only; page/action items are rebuilt free. */
function marketOnlyIndex(index: SpotlightIndex): SpotlightIndex {
  return {
    items: index.items.filter((item) => MARKET_KINDS.has(item.kind)),
    builtAt: index.builtAt,
    universe: index.universe,
  };
}

/**
 * Headless host for the global palette: owns the open flag, the per-universe
 * index (hub rows + themes + page/action items), recents, and every apply
 * translation. The integration lane mounts it once at the app root and pairs
 * it with the Market panel's window opener registration.
 */
export function GlobalSpotlightHost(props: GlobalSpotlightHostProps = {}) {
  const navigate = useNavigate();
  const dock = useSymbolDock();

  const [universe, setUniverse] = createSignal<GlobalSpotlightUniverse>(
    props.initialUniverse ?? "india",
  );
  const [open, setOpen] = createSignal(false);
  const initialIndex = mergedCachedIndex(props.initialUniverse ?? "india");
  const [index, setIndex] = createSignal<SpotlightIndex | null>(initialIndex);
  const [recents, setRecents] = createSignal<SpotlightItem[]>(
    safeLoadRecents(props.initialUniverse ?? "india"),
  );
  const [themes, setThemes] = createSignal<SpotlightThemeInput[]>([]);
  // What the index cache already holds for the current universe. The debounced
  // rebuild below reconciles item identity every poll frame; when nothing
  // changed, re-serializing the (up to multi-MB) cache would be pure waste.
  let persistedMarketItems: SpotlightItem[] | null = initialIndex
    ? marketOnlyIndex(initialIndex).items
    : null;

  // Shared hub entry per universe (the heatmap pattern): the revision signal
  // re-points the reactive readers below when the entry changes, and the
  // same-entry branch releases the extra ref the double-attach took.
  const [hubRevision, setHubRevision] = createSignal(0);
  let entry: MarketSnapshotEntry | null = null;
  const attachHub = () => {
    let next: MarketSnapshotEntry;
    try {
      next = acquireMarketSnapshot(HUB_UNIVERSE_BY_SPOTLIGHT[universe()], {
        deferCacheUntilEnabled: true,
      });
    } catch {
      // Hub failure keeps the previous frame out of the new universe: drop
      // the old entry so the rebuild effect sees no rows (indexing state).
      const previous = entry;
      entry = null;
      safeRelease(previous);
      setHubRevision((n) => n + 1);
      return;
    }
    if (next === entry) {
      safeRelease(next);
      return;
    }
    const previous = entry;
    entry = next;
    safeRelease(previous);
    setHubRevision((n) => n + 1);
  };
  onMount(attachHub);
  createEffect(on(universe, () => attachHub()));
  onCleanup(() => {
    safeRelease(entry);
    entry = null;
  });

  // Themes list once per universe; the fetcher short-circuits USA to [] and
  // is fail-soft, but a rejection still degrades to no theme items.
  createEffect(() => {
    const currentUniverse = universe();
    let disposed = false;
    onCleanup(() => {
      disposed = true;
    });
    try {
      void Promise.resolve(fetchSpotlightThemes(undefined, { universe: currentUniverse }))
        .then((fetched) => {
          if (!disposed) setThemes(Array.isArray(fetched) ? fetched : []);
        })
        .catch(() => {
          if (!disposed) setThemes([]);
        });
    } catch {
      if (!disposed) setThemes([]);
    }
  });

  // Recents and the cached pre-rows index are keyed by universe; a built
  // index for the incoming universe is kept (the rebuild below refreshes it).
  createEffect(() => {
    const currentUniverse = universe();
    setRecents(safeLoadRecents(currentUniverse));
    const current = untrack(index);
    if (current?.universe === currentUniverse) return;
    const cached = mergedCachedIndex(currentUniverse);
    // The cache baseline follows the universe: the next rebuild must compare
    // against what is persisted for THIS universe, not the previous one.
    persistedMarketItems = cached ? marketOnlyIndex(cached).items : null;
    setIndex(cached);
  });

  // Debounced rebuild from the hub rows for the current universe; any
  // rows/themes/universe change re-runs this effect and its cleanup drops
  // the pending build, so only the settled frame is indexed + cached.
  createEffect(() => {
    const currentUniverse = universe();
    hubRevision();
    const themeInputs = themes();
    const rows = entry?.hook.rows() ?? [];
    if (rows.length === 0) return;
    const timer = setTimeout(() => {
      if (untrack(universe) !== currentUniverse) return;
      const latestRows = entry?.hook.rows() ?? rows;
      if (latestRows.length === 0) return;
      // Reconcile against the settled index (untracked, so this timer cannot
      // re-subscribe the effect to the index it is about to replace): a poll
      // refresh reuses unchanged item objects, keeping the ranking views
      // cache warm. A null/other-universe previous index builds fresh.
      const built = updateGlobalSpotlightIndex(untrack(index), {
        universe: currentUniverse,
        rows: latestRows,
        themes: themeInputs,
        indices: SPOTLIGHT_INDICES,
      });
      setIndex(built);
      const marketOnly = marketOnlyIndex(built);
      const unchanged =
        persistedMarketItems !== null &&
        marketOnly.items.length === persistedMarketItems.length &&
        marketOnly.items.every((item, i) => item === persistedMarketItems![i]);
      // Item references are reconciled by the update above, so an unchanged
      // frame reuses every object: skip the serialize + localStorage write.
      if (unchanged) return;
      try {
        if (saveSpotlightCache(marketOnly)) persistedMarketItems = marketOnly.items;
      } catch {
        // The cache is best-effort; the built index above already landed.
      }
    }, BUILD_DEBOUNCE_MS);
    onCleanup(() => clearTimeout(timer));
  });

  const close = () => setOpen(false);

  const recordRecent = (item?: SpotlightItem | null) => {
    if (!item) return;
    const currentUniverse = universe();
    try {
      const pushed = pushRecent(item, currentUniverse);
      setRecents(Array.isArray(pushed) ? pushed : loadRecents(currentUniverse));
    } catch {
      // A failing recents store must not block the dock/navigation/close.
      try {
        setRecents(loadRecents(currentUniverse));
      } catch {
        // Keep the in-memory recents.
      }
    }
  };

  // A registered market palette owns the chord: when it handles the press
  // the global palette closes (or stays closed); a throw/decline falls
  // through to the global toggle.
  useSpotlightHotkey(() => {
    const opener = marketSpotlightOpener();
    if (opener) {
      let handled = false;
      try {
        handled = opener();
      } catch {
        // A throwing market opener must not swallow the chord; fall through.
      }
      if (handled) {
        setOpen(false);
        return;
      }
    }
    setOpen(!open());
  });

  const handleNavigate = (path: string) => {
    // The palette reports only the path; the page item (when still indexed)
    // is what the recents push needs.
    const item = untrack(index)?.items.find((candidate) => candidate.path === path);
    if (item) recordRecent(item);
    navigate(path);
    close();
  };

  const handleOpenSymbol = (item: SpotlightItem) => {
    recordRecent(item);
    if (item.symbol?.trim()) dock.open(item.symbol, "chart", item.exchange);
    close();
  };

  const handleAction = (actionId: string, item?: SpotlightItem) => {
    recordRecent(item);
    if (actionId === "switch-universe-india") setUniverse("india");
    else if (actionId === "switch-universe-usa") setUniverse("usa");
    close();
  };

  const handleMarketItem = (item: SpotlightItem) => {
    recordRecent(item);
    const opener = marketSpotlightOpener();
    if (opener) {
      let handled = false;
      try {
        // Items carry no universe; stamp the delegation with the host's
        // current universe so a mounted panel in the other universe can
        // decline instead of applying the pick verbatim.
        handled = opener(item, universe());
      } catch {
        // Fall through to the pending-patch handoff below.
      }
      if (handled) {
        close();
        return;
      }
    }
    // Stamped at store time: a host universe switch after this point must
    // not retag the patch, and a panel in the other universe drops it on
    // take. (An opener decline falls through here as before; the stamp is
    // what keeps that fall-through from applying cross-universe.)
    storePendingSpotlightPatch(spotlightApplyPatch(item), universe());
    navigate(MARKET_ROUTE);
    close();
  };

  return (
    <GlobalSpotlight
      open={open()}
      universe={universe()}
      index={index()}
      recents={recents()}
      onClose={close}
      onNavigate={handleNavigate}
      onOpenSymbol={handleOpenSymbol}
      onAction={handleAction}
      onMarketItem={handleMarketItem}
    />
  );
}
