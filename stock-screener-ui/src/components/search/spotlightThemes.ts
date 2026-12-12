import { API_ENDPOINTS } from "../../api/config";
import { jsonOrThrow } from "../../api/utils/request";
import { normalizeHomeMarket } from "../../config/homeMarket";
import { fetchWithAuth } from "../../state/auth";
import type { SpotlightThemeInput } from "./spotlightTypes";

// Audited API shapes (api/sector.py):
// - GET /api/sector/themes -> { themes: ThemeSummary[] }, ThemeSummary =
//   { slug, name, category, description, member_count } (sector.py:1024-1033,
//   list_themes at 1051-1068). member_count is the curated DB total.
// - GET /api/sector/groups?classify=theme -> { groups: GroupPerformanceItem[] },
//   item = { name, change, stock_count, advances, declines, slug, ... }
//   (sector.py:736-754, theme branch at 1133-1136). stock_count only counts
//   members present in the scan frame, so /themes is the preferred source and
//   stock_count is kept only as a fallback alias.
// The themes taxonomy is India-only: list_themes/get_theme_detail take no
// market param (sector.py:1051-1090) and constituents are seeded NSE symbols;
// groups?classify=theme&market=america only intersects that same India
// membership with the US frame, so there is no US theme membership to fetch.
export interface ThemeApiItem {
  slug?: string | null;
  name: string;
  category?: string | null;
  description?: string;
  /** Curated member total from /api/sector/themes. */
  member_count?: number | null;
  /** Frame-covered count from /api/sector/groups?classify=theme. */
  stock_count?: number | null;
  /** CamelCase alias accepted for in-memory callers. */
  memberCount?: number | null;
  [key: string]: unknown;
}

export interface ThemesApiResponse {
  themes: ThemeApiItem[];
}

export type SpotlightThemesFetcher = (url: string, init?: RequestInit) => Promise<unknown>;

export interface FetchSpotlightThemesOptions {
  now?: () => number;
  ttlMs?: number;
  /**
   * Spotlight universe ("india" / "usa" and homeMarket aliases). The curated
   * themes taxonomy is India-only, so a USA universe short-circuits both theme
   * fetchers to [] / an empty Map without fetching. Omit for the historical
   * (India) behaviour.
   */
  universe?: string | null;
}

/**
 * Normalizes a universe value for the theme fetchers via homeMarket (aliases
 * usa/us/america → "usa"). Absent/blank/non-string input is null (unspecified:
 * fetchers keep their historical behaviour).
 */
export function spotlightThemesUniverse(universe: unknown): "india" | "usa" | null {
  if (typeof universe !== "string" || !universe.trim()) return null;
  return normalizeHomeMarket(universe);
}

export const SPOTLIGHT_THEMES_CACHE_TTL_MS = 5 * 60 * 1000;

const FETCH_FAILED_MESSAGE = "Failed to fetch spotlight themes";

function finiteCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function spotlightThemeInputs(
  apiThemes: readonly ThemeApiItem[] | null | undefined,
): SpotlightThemeInput[] {
  if (!Array.isArray(apiThemes)) return [];
  const seen = new Set<string>();
  const inputs: SpotlightThemeInput[] = [];
  for (const entry of apiThemes as readonly unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.name !== "string") continue;
    const name = row.name.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const memberCount =
      finiteCount(row.member_count) ??
      finiteCount(row.stock_count) ??
      finiteCount(row.memberCount);
    inputs.push({ name, memberCount });
  }
  return inputs;
}

function themeListFromPayload(payload: unknown): ThemeApiItem[] {
  if (Array.isArray(payload)) return payload as ThemeApiItem[];
  if (payload && typeof payload === "object") {
    const row = payload as Record<string, unknown>;
    if (Array.isArray(row.themes)) return row.themes as ThemeApiItem[];
    if (Array.isArray(row.groups)) return row.groups as ThemeApiItem[];
  }
  throw new Error("Unexpected themes payload shape");
}

function isResponseLike(value: unknown): value is Response {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { json?: unknown }).json === "function"
  );
}

const defaultFetcher: SpotlightThemesFetcher = (url, init) => fetchWithAuth(url, init);

let cached: { fetchedAt: number; value: SpotlightThemeInput[] } | null = null;
let inflight: Promise<SpotlightThemeInput[]> | null = null;

export function __resetSpotlightThemesCacheForTests(): void {
  cached = null;
  inflight = null;
}

export async function fetchSpotlightThemes(
  fetcher: SpotlightThemesFetcher = defaultFetcher,
  options: FetchSpotlightThemesOptions = {},
): Promise<SpotlightThemeInput[]> {
  // India-only taxonomy (api/sector.py:1051-1090 takes no market param and the
  // seeded constituents are NSE symbols): a USA palette must never fetch or
  // read the India cache, so an unconditional call with universe="usa" is safe.
  if (spotlightThemesUniverse(options.universe) === "usa") return [];
  const now = typeof options.now === "function" ? options.now : Date.now;
  const ttlMs =
    typeof options.ttlMs === "number" && Number.isFinite(options.ttlMs) && options.ttlMs >= 0
      ? options.ttlMs
      : SPOTLIGHT_THEMES_CACHE_TTL_MS;
  if (cached && now() - cached.fetchedAt < ttlMs) return cached.value.slice();
  if (inflight) return (await inflight).slice();

  const fetchFn = typeof fetcher === "function" ? fetcher : defaultFetcher;
  inflight = (async () => {
    try {
      const raw = await fetchFn(`${API_ENDPOINTS.SECTOR}/themes`);
      const payload = isResponseLike(raw) ? await jsonOrThrow(raw, FETCH_FAILED_MESSAGE) : raw;
      const value = spotlightThemeInputs(themeListFromPayload(payload));
      cached = { fetchedAt: now(), value };
      return value;
    } catch (error) {
      // Fail-soft for the palette: an empty result, never a thrown error, and
      // deliberately not cached so the next open retries the fetch.
      console.warn("[spotlightThemes] Failed to fetch themes; theme results will be omitted", error);
      return [];
    } finally {
      inflight = null;
    }
  })();
  return (await inflight).slice();
}

// --- Theme constituents (Spotlight membership) ---
// Audited API shapes (api/sector.py):
// - GET /api/sector/themes/{slug} -> ThemeDetailResponse =
//   { theme: ThemeSummary, constituents: string[] } (sector.py:1036-1038,
//   get_theme_detail at 1071-1090; 404 for an unknown slug). This is the only
//   endpoint returning constituent symbol lists keyed by theme.
// - GET /api/sector/groups?classify=theme -> GroupPerformanceItem =
//   { name, change, stock_count, advances, declines, slug, ... }
//   (sector.py:736-746): counts and the slug only, no member symbols.
// - GET /api/symbols/{symbol}/taxonomy (api/symbol_taxonomy.py:563-589) is a
//   per-symbol reverse lookup; there is no bulk theme -> symbols read there.
// The list endpoint (/api/sector/themes, sector.py:1051-1068) supplies the
// slug + display name per theme, so members need one detail call per theme.
export interface ThemeDetailApiResponse {
  theme?: ThemeApiItem | null;
  constituents?: readonly unknown[] | null;
  [key: string]: unknown;
}

export type FetchSpotlightThemeMembersOptions = FetchSpotlightThemesOptions;

export const SPOTLIGHT_THEME_MEMBERS_CACHE_TTL_MS = SPOTLIGHT_THEMES_CACHE_TTL_MS;

const MEMBERS_FETCH_FAILED_MESSAGE = "Failed to fetch spotlight theme members";

function themeMembersLoadError(error: unknown, context: string): Error {
  const detail =
    error instanceof Error && error.message ? error.message : String(error);
  return new Error(`${MEMBERS_FETCH_FAILED_MESSAGE} (${context}): ${detail}`, {
    cause: error,
  });
}

function isThemeMembersLoadError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.startsWith(`${MEMBERS_FETCH_FAILED_MESSAGE} (`)
  );
}

function cloneThemeMembers(
  value: Map<string, ReadonlySet<string>>,
): Map<string, ReadonlySet<string>> {
  const copy = new Map<string, ReadonlySet<string>>();
  for (const [name, symbols] of value) copy.set(name, new Set(symbols));
  return copy;
}

function constituentSymbols(raw: unknown): Set<string> {
  const symbols = new Set<string>();
  if (!Array.isArray(raw)) return symbols;
  for (const entry of raw as readonly unknown[]) {
    let symbol: unknown = entry;
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      symbol = (entry as Record<string, unknown>).symbol;
    }
    if (typeof symbol !== "string") continue;
    const normalized = symbol.trim().toUpperCase();
    if (normalized) symbols.add(normalized);
  }
  return symbols;
}

function parseThemeDetail(
  payload: unknown,
  fallbackName?: string,
): { name: string; symbols: Set<string> } | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const row = payload as Record<string, unknown>;
  let name: string | null = null;
  const theme = row.theme;
  if (
    theme &&
    typeof theme === "object" &&
    !Array.isArray(theme) &&
    typeof (theme as Record<string, unknown>).name === "string"
  ) {
    name = ((theme as Record<string, unknown>).name as string).trim() || null;
  }
  if (!name && typeof row.name === "string") name = row.name.trim() || null;
  if (!name && fallbackName) name = fallbackName.trim() || null;
  if (!name) return null;
  const raw = row.constituents ?? row.members ?? row.symbols;
  return { name, symbols: constituentSymbols(raw) };
}

/**
 * Pure mapper for /api/sector/themes/{slug} payloads: a single detail payload
 * or an array of them. Keyed by theme display name (detail `theme.name`, or a
 * top-level `name`), first entry per name wins; symbols are trimmed,
 * uppercased and deduped, junk entries are skipped.
 */
export function spotlightThemeMembersFromApi(
  payloads: unknown,
): Map<string, ReadonlySet<string>> {
  const members = new Map<string, ReadonlySet<string>>();
  const list: readonly unknown[] = Array.isArray(payloads)
    ? (payloads as readonly unknown[])
    : [payloads];
  for (const payload of list) {
    const parsed = parseThemeDetail(payload);
    if (!parsed || members.has(parsed.name)) continue;
    members.set(parsed.name, parsed.symbols);
  }
  return members;
}

interface ThemeListEntry {
  name: string;
  slug: string | null;
}

function themeListEntries(payload: unknown): ThemeListEntry[] {
  const themes = themeListFromPayload(payload);
  const seen = new Set<string>();
  const entries: ThemeListEntry[] = [];
  for (const item of themes as readonly unknown[]) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.name !== "string") continue;
    const name = row.name.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const slug =
      typeof row.slug === "string" && row.slug.trim() ? row.slug.trim() : null;
    entries.push({ name, slug });
  }
  return entries;
}

let membersCached: {
  fetchedAt: number;
  value: Map<string, ReadonlySet<string>>;
} | null = null;
let membersInflight: Promise<Map<string, ReadonlySet<string>>> | null = null;

export function __resetSpotlightThemeMembersCacheForTests(): void {
  membersCached = null;
  membersInflight = null;
}

export async function fetchSpotlightThemeMembers(
  fetcher: SpotlightThemesFetcher = defaultFetcher,
  options: FetchSpotlightThemesOptions = {},
): Promise<Map<string, ReadonlySet<string>>> {
  // Same India-only guard as fetchSpotlightThemes: USA short-circuits to an
  // empty map without fetching, consulting the cache, or joining a fetch.
  if (spotlightThemesUniverse(options.universe) === "usa") {
    return new Map<string, ReadonlySet<string>>();
  }
  const now = typeof options.now === "function" ? options.now : Date.now;
  const ttlMs =
    typeof options.ttlMs === "number" && Number.isFinite(options.ttlMs) && options.ttlMs >= 0
      ? options.ttlMs
      : SPOTLIGHT_THEME_MEMBERS_CACHE_TTL_MS;
  if (membersCached && now() - membersCached.fetchedAt < ttlMs) {
    return cloneThemeMembers(membersCached.value);
  }
  if (membersInflight) return cloneThemeMembers(await membersInflight);

  const fetchFn = typeof fetcher === "function" ? fetcher : defaultFetcher;
  const listUrl = `${API_ENDPOINTS.SECTOR}/themes`;
  membersInflight = (async () => {
    try {
      const rawList = await fetchFn(listUrl);
      const listPayload = isResponseLike(rawList)
        ? await jsonOrThrow(rawList, MEMBERS_FETCH_FAILED_MESSAGE)
        : rawList;
      const entries = themeListEntries(listPayload);
      const settled = await Promise.all(
        entries.map(
          async (
            entry,
          ): Promise<{ name: string; symbols: Set<string> }> => {
            const detailUrl = `${API_ENDPOINTS.SECTOR}/themes/${encodeURIComponent(entry.slug ?? "")}`;
            try {
              if (!entry.slug) {
                throw new Error(
                  `Theme "${entry.name}" has no slug in the themes list; its members cannot be loaded`,
                );
              }
              const raw = await fetchFn(detailUrl);
              const payload = isResponseLike(raw)
                ? await jsonOrThrow(raw, MEMBERS_FETCH_FAILED_MESSAGE)
                : raw;
              const parsed = parseThemeDetail(payload, entry.name);
              if (!parsed) throw new Error("Unexpected theme detail payload shape");
              // Key by the list display name, matching SpotlightThemeInput.name.
              return { name: entry.name, symbols: parsed.symbols };
            } catch (error) {
              throw themeMembersLoadError(
                error,
                entry.slug
                  ? `GET ${detailUrl} for theme "${entry.name}"`
                  : `GET ${listUrl} entry for theme "${entry.name}"`,
              );
            }
          },
        ),
      );
      const value = new Map<string, ReadonlySet<string>>();
      for (const result of settled) {
        if (!value.has(result.name)) value.set(result.name, result.symbols);
      }
      membersCached = { fetchedAt: now(), value };
      return value;
    } catch (error) {
      // Failures reject (never a cached empty map) so the panel can latch
      // its error state and Retry refetches. Detail errors are already
      // wrapped with their theme/endpoint context; keep them as-is.
      throw isThemeMembersLoadError(error)
        ? error
        : themeMembersLoadError(error, `GET ${listUrl}`);
    } finally {
      membersInflight = null;
    }
  })();
  return cloneThemeMembers(await membersInflight);
}
