import type { SpotlightItem } from "./spotlightTypes";

/**
 * Per-universe MRU recents for Spotlight. Storage is user-writable and may
 * be unavailable (SSR, private mode, quota), so every read/write is guarded:
 * corrupt or malformed entries are dropped, storage failures never throw,
 * and `pushRecent` still returns the computed list when persisting fails.
 */
export type StorageLike = Pick<Storage, "getItem" | "setItem">;

export const RECENTS_MAX = 8;

export function recentsStorageKey(universe: string): string {
  return `spotlight.recents.v1.${universe}`;
}

// "recent" is a display group (see spotlightTypes), never a stored kind;
// "page"/"action" ARE stored so the global palette's Recent group can mix
// pages, actions, and symbols in one MRU list.
const STORED_KINDS: ReadonlySet<SpotlightItem["kind"]> = new Set([
  "stock",
  "etf",
  "sector",
  "theme",
  "index",
  "page",
  "action",
]);

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function resolveStorage(storage?: StorageLike): StorageLike | undefined {
  return storage ?? defaultStorage();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate an untrusted value and rebuild it from only the snapshot fields,
 * so unknown extras and wrongly-typed optionals never reach the UI.
 * Returns null for entries that cannot satisfy the `SpotlightItem` contract.
 */
function toSnapshot(value: unknown): SpotlightItem | null {
  if (!isRecord(value)) return null;
  const { id, kind, title } = value;
  if (typeof id !== "string" || id.trim().length === 0) return null;
  if (typeof title !== "string" || title.trim().length === 0) return null;
  if (typeof kind !== "string" || !STORED_KINDS.has(kind as SpotlightItem["kind"])) return null;

  const item: SpotlightItem = {
    id,
    kind: kind as SpotlightItem["kind"],
    title,
    keywords: typeof value.keywords === "string" ? value.keywords : "",
  };
  if (typeof value.subtitle === "string") item.subtitle = value.subtitle;
  if (typeof value.symbol === "string") item.symbol = value.symbol;
  if (typeof value.exchange === "string") item.exchange = value.exchange;
  if (typeof value.sector === "string") item.sector = value.sector;
  if (typeof value.logoid === "string") item.logoid = value.logoid;
  if (typeof value.path === "string") item.path = value.path;
  if (typeof value.actionId === "string") item.actionId = value.actionId;
  if (typeof value.memberCount === "number" && Number.isFinite(value.memberCount)) {
    item.memberCount = value.memberCount;
  }
  return item;
}

export function loadRecents(universe: string, storage?: StorageLike): SpotlightItem[] {
  const target = resolveStorage(storage);
  if (!target) return [];

  let raw: string | null;
  try {
    raw = target.getItem(recentsStorageKey(universe));
  } catch {
    return [];
  }
  if (!raw) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const seen = new Set<string>();
  const items: SpotlightItem[] = [];
  for (const entry of parsed) {
    const snapshot = toSnapshot(entry);
    if (!snapshot || seen.has(snapshot.id)) continue;
    seen.add(snapshot.id);
    items.push(snapshot);
    if (items.length >= RECENTS_MAX) break;
  }
  return items;
}

function persist(universe: string, items: SpotlightItem[], storage?: StorageLike): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(recentsStorageKey(universe), JSON.stringify(items));
  } catch {
    // Quota/private mode: the caller still gets the in-memory list back.
  }
}

export function pushRecent(
  item: SpotlightItem,
  universe: string,
  storage?: StorageLike,
): SpotlightItem[] {
  const existing = loadRecents(universe, storage);
  const snapshot = toSnapshot(item);
  if (!snapshot) return existing;

  const next = [snapshot, ...existing.filter((entry) => entry.id !== snapshot.id)].slice(
    0,
    RECENTS_MAX,
  );
  persist(universe, next, storage);
  return next;
}
