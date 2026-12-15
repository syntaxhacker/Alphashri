import type { SpotlightIndex, SpotlightItem } from "./spotlightTypes";

export const SPOTLIGHT_CACHE_VERSION = 1;
export const SPOTLIGHT_CACHE_MAX_CHARS = 2_500_000;
export const SPOTLIGHT_CACHE_TTL_MS: Readonly<Record<string, number>> = {
  india: 24 * 60 * 60 * 1000,
  usa: 60 * 60 * 1000,
};
/** Universes without an explicit TTL get the shorter (safer) TTL. */
export const SPOTLIGHT_CACHE_DEFAULT_TTL_MS = 60 * 60 * 1000;

export interface SpotlightStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export type StorageLike = SpotlightStorageLike;
export type SpotlightCacheStorage = SpotlightStorageLike;

const VALID_KINDS = new Set<string>(["stock", "etf", "sector", "theme", "index"]);
const OPTIONAL_STRING_FIELDS = ["subtitle", "symbol", "exchange", "sector", "logoid"] as const;

function normalizeUniverse(universe: unknown): string {
  return typeof universe === "string" ? universe.trim().toLowerCase() : "";
}

function resolveStorage(
  storage?: SpotlightStorageLike | null,
): SpotlightStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveNow(now?: number): number {
  return typeof now === "number" && Number.isFinite(now) ? now : Date.now();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidSpotlightItem(value: unknown): value is SpotlightItem {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || value.id.trim().length === 0) return false;
  if (typeof value.kind !== "string" || !VALID_KINDS.has(value.kind)) return false;
  if (typeof value.title !== "string" || value.title.trim().length === 0) return false;
  if (typeof value.keywords !== "string") return false;
  for (const field of OPTIONAL_STRING_FIELDS) {
    if (value[field] !== undefined && typeof value[field] !== "string") return false;
  }
  if (
    value.memberCount !== undefined &&
    (typeof value.memberCount !== "number" || !Number.isFinite(value.memberCount))
  ) {
    return false;
  }
  return true;
}

export function spotlightCacheKey(universe: string): string {
  return `spotlight.index.v${SPOTLIGHT_CACHE_VERSION}.${normalizeUniverse(universe)}`;
}

export function saveSpotlightCache(
  index: SpotlightIndex,
  storage?: SpotlightStorageLike | null,
  now?: number,
): boolean {
  try {
    if (!index || typeof index !== "object") return false;
    const raw = index as { universe?: unknown; items?: unknown; builtAt?: unknown };
    const universe = normalizeUniverse(raw.universe);
    if (!universe || !Array.isArray(raw.items)) return false;
    const store = resolveStorage(storage);
    if (!store) return false;
    const savedAt = resolveNow(now);
    const builtAt =
      typeof raw.builtAt === "number" && Number.isFinite(raw.builtAt) ? raw.builtAt : savedAt;
    const json = JSON.stringify({
      v: SPOTLIGHT_CACHE_VERSION,
      savedAt,
      universe,
      builtAt,
      items: raw.items,
    });
    if (json.length > SPOTLIGHT_CACHE_MAX_CHARS) return false;
    store.setItem(spotlightCacheKey(universe), json);
    return true;
  } catch {
    return false;
  }
}

export function loadSpotlightCache(
  universe: string,
  storage?: SpotlightStorageLike | null,
  now?: number,
): SpotlightIndex | null {
  try {
    const normalized = normalizeUniverse(universe);
    if (!normalized) return null;
    const store = resolveStorage(storage);
    if (!store) return null;
    const raw = store.getItem(spotlightCacheKey(normalized));
    if (typeof raw !== "string" || raw.length === 0) return null;
    // Mirror the save-side cap: anything larger was never written by us.
    if (raw.length > SPOTLIGHT_CACHE_MAX_CHARS) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (parsed.v !== SPOTLIGHT_CACHE_VERSION) return null;
    if (typeof parsed.universe !== "string" || normalizeUniverse(parsed.universe) !== normalized) {
      return null;
    }
    if (typeof parsed.savedAt !== "number" || !Number.isFinite(parsed.savedAt)) return null;
    if (!Array.isArray(parsed.items)) return null;
    const ttl =
      (SPOTLIGHT_CACHE_TTL_MS as Record<string, number | undefined>)[normalized] ??
      SPOTLIGHT_CACHE_DEFAULT_TTL_MS;
    const age = resolveNow(now) - parsed.savedAt;
    // A future savedAt (clock skew) is not trustworthy; age >= TTL is expired.
    if (age < 0 || age >= ttl) return null;
    const seenIds = new Set<string>();
    const items: SpotlightItem[] = [];
    for (const item of parsed.items.filter(isValidSpotlightItem)) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      items.push(item);
    }
    if (items.length === 0) return null;
    const builtAt =
      typeof parsed.builtAt === "number" && Number.isFinite(parsed.builtAt)
        ? parsed.builtAt
        : parsed.savedAt;
    return { universe: normalized, builtAt, items };
  } catch {
    return null;
  }
}
