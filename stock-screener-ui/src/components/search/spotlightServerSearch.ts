import { isAbortError } from "../../api/apiError";
import { API_ENDPOINTS } from "../../api/config";
import { jsonOrThrow } from "../../api/utils/request";
import { normalizeHomeMarket } from "../../config/homeMarket";
import { fetchWithAuth } from "../../state/auth";
import type { SpotlightItem } from "./spotlightTypes";

// Audited endpoint (backend api/symbols.py:386-392): GET /api/symbols/search
// with q (required), limit (1-50, default 10), source ("local" | "tv" |
// "auto" — prefer local, fall back to TV) and fno. SymbolAutocomplete reaches
// it via searchSymbols (src/api/symbols.ts:37) as `${SYMBOLS}/search?q=…&limit=10`
// (SymbolAutocomplete.tsx:154-157); this module mirrors that and adds
// source=auto so the palette still gets long-tail TV results when the local
// instrument cache is empty (api/symbols.py:419-424). SYMBOLS base is defined
// in src/api/config.ts:31. Response rows today are {symbol, name, isin}
// (local branch api/symbols.py:470-475, TV branch api/symbols.py:295-300; the
// TS contract is SymbolResult in src/api/symbols.ts:5-9) wrapped in
// {results, query, total, source} (api/symbols.py:483). The mapper below also
// tolerates the exchange/type/kind/logoid variants other producers may emit.
export type SpotlightServerSearchFetcher = (url: string, init?: RequestInit) => Promise<unknown>;

export interface FetchSpotlightServerSearchOptions {
  fetcher?: SpotlightServerSearchFetcher;
  limit?: number;
  signal?: AbortSignal;
  /**
   * Palette universe ("india" / "usa"). The endpoint takes no universe
   * parameter and both of its sources are India-only (local NSE_EQ rows; TV
   * defaults to the india market), so "usa" short-circuits to [] instead of
   * merging Indian rows into a USA palette. Omitting it keeps the
   * historical fetch behaviour for existing direct callers.
   */
  universe?: string;
}

export interface SpotlightServerSearchCallOptions {
  universe?: string;
}

export type SpotlightServerSearchFn = (
  query: string,
  opts?: SpotlightServerSearchCallOptions,
) => Promise<SpotlightItem[]>;

export interface CreateSpotlightServerSearchOptions {
  debounceMs?: number;
  fetcher?: SpotlightServerSearchFetcher;
}

export const SPOTLIGHT_SERVER_SEARCH_DEFAULT_LIMIT = 10;
export const SPOTLIGHT_SERVER_SEARCH_DEBOUNCE_MS = 150;

const FETCH_FAILED_MESSAGE = "Failed to fetch spotlight server search results";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function firstText(row: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = text(row[key]);
    if (value) return value;
  }
  return "";
}

function isEtfRow(row: Record<string, unknown>): boolean {
  if (row.etf === true) return true;
  for (const key of ["type", "kind"] as const) {
    const value = text(row[key]).toLowerCase();
    if (
      value.includes("etf") ||
      value.includes("exchange-traded") ||
      value.includes("exchange_traded")
    ) {
      return true;
    }
  }
  return false;
}

export interface SpotlightItemsFromServerResultsOptions {
  universe?: string;
}

/**
 * The endpoint's rows carry no exchange ({symbol, name, isin} only) and both
 * of its sources are India-only (local NSE_EQ rows; TV india market with the
 * exchange prefix stripped), so a missing exchange on an india (or default
 * home-market) search is NSE — the same id the local index builds. A usa
 * universe gets no invented exchange (it has several), and an explicit row
 * exchange always wins.
 */
function defaultExchangeForUniverse(universe: string | undefined): string {
  return normalizeHomeMarket(universe) === "india" ? "NSE" : "";
}

/**
 * Maps raw /api/symbols/search result rows to spotlight items. Junk rows and
 * rows without a usable symbol are skipped; first row per id wins. Ids follow
 * the index builder scheme (`stock:${exchange}:${symbol}`,
 * spotlightIndex.ts:82) for both stocks and ETFs.
 */
export function spotlightItemsFromServerResults(
  results: unknown[],
  opts: SpotlightItemsFromServerResultsOptions = {},
): SpotlightItem[] {
  if (!Array.isArray(results)) return [];
  const defaultExchange = defaultExchangeForUniverse(opts?.universe);
  const seen = new Set<string>();
  const items: SpotlightItem[] = [];
  for (const entry of results as readonly unknown[]) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const symbol = firstText(row, ["symbol", "trading_symbol", "ticker"]);
    if (!symbol) continue;
    const name = firstText(row, ["name", "title"]);
    const exchange = firstText(row, ["exchange", "market"]) || defaultExchange;
    const sector = firstText(row, ["sector"]);
    const logoid = firstText(row, ["logoid", "logoId", "logo_id"]);
    const id = `stock:${exchange}:${symbol}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const subtitleParts = [exchange, sector].filter(Boolean);
    items.push({
      id,
      kind: isEtfRow(row) ? "etf" : "stock",
      title: name || symbol,
      ...(subtitleParts.length ? { subtitle: subtitleParts.join(" · ") } : {}),
      symbol,
      ...(exchange ? { exchange } : {}),
      ...(sector ? { sector } : {}),
      ...(logoid ? { logoid } : {}),
      keywords: [symbol, name, exchange].filter(Boolean).join(" ").toLowerCase(),
    });
  }
  return items;
}

function resultsFromPayload(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload as unknown[];
  if (payload && typeof payload === "object") {
    const row = payload as Record<string, unknown>;
    if (Array.isArray(row.results)) return row.results as unknown[];
  }
  throw new Error("Unexpected spotlight server search payload shape");
}

function isResponseLike(value: unknown): value is Response {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { json?: unknown }).json === "function"
  );
}

const defaultFetcher: SpotlightServerSearchFetcher = (url, init) => fetchWithAuth(url, init);

function validLimit(limit: unknown): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return SPOTLIGHT_SERVER_SEARCH_DEFAULT_LIMIT;
  }
  // Backend bounds limit to 1-50 (api/symbols.py:389).
  return Math.min(50, Math.max(1, Math.floor(limit)));
}

/**
 * Searches the server symbol index for the long tail the local spotlight
 * index misses. Never throws: failures resolve to [] (with a warning), so
 * the palette can treat server results as a pure overlay.
 */
export async function fetchSpotlightServerSearch(
  query: string,
  opts: FetchSpotlightServerSearchOptions = {},
): Promise<SpotlightItem[]> {
  const q = typeof query === "string" ? query.trim() : "";
  if (!q) return [];
  const options = opts ?? {};
  if (options.signal?.aborted) return [];
  if (options.universe !== undefined && normalizeHomeMarket(options.universe) === "usa") {
    return [];
  }
  const fetcher = typeof options.fetcher === "function" ? options.fetcher : defaultFetcher;
  const url =
    `${API_ENDPOINTS.SYMBOLS}/search?q=${encodeURIComponent(q)}` +
    `&limit=${validLimit(options.limit)}&source=auto`;
  try {
    const raw = await fetcher(url, options.signal ? { signal: options.signal } : undefined);
    const payload = isResponseLike(raw) ? await jsonOrThrow(raw, FETCH_FAILED_MESSAGE) : raw;
    return spotlightItemsFromServerResults(resultsFromPayload(payload), {
      universe: options.universe,
    });
  } catch (error) {
    // An abort is a superseded search, not a failure worth warning about.
    if (!isAbortError(error) && !options.signal?.aborted) {
      console.warn(
        "[spotlightServerSearch] Failed to fetch server search results; server results will be omitted",
        error,
      );
    }
    return [];
  }
}

interface PendingSearch {
  token: number;
  query: string;
  universe?: string;
  resolve: (items: SpotlightItem[]) => void;
  settled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  controller?: AbortController;
}

function validDebounceMs(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : SPOTLIGHT_SERVER_SEARCH_DEBOUNCE_MS;
}

/**
 * Trailing-debounce wrapper around fetchSpotlightServerSearch for keystroke
 * use. A call made while a previous call is still queued or in flight
 * supersedes it: the previous promise resolves [] and its request is aborted.
 */
export function createSpotlightServerSearch(
  opts: CreateSpotlightServerSearchOptions = {},
): SpotlightServerSearchFn {
  const options = opts ?? {};
  const debounceMs = validDebounceMs(options.debounceMs);
  let tokenSeq = 0;
  let scheduled: PendingSearch | null = null;
  let running: PendingSearch | null = null;

  const settle = (entry: PendingSearch, items: SpotlightItem[]): void => {
    if (entry.settled) return;
    entry.settled = true;
    entry.resolve(items);
  };

  const supersedePrevious = (): void => {
    if (scheduled) {
      clearTimeout(scheduled.timer);
      const previous = scheduled;
      scheduled = null;
      settle(previous, []);
    }
    if (running) {
      const previous = running;
      running = null;
      previous.controller?.abort();
      settle(previous, []);
    }
  };

  return (query: string, callOpts?: SpotlightServerSearchCallOptions): Promise<SpotlightItem[]> => {
    const token = ++tokenSeq;
    supersedePrevious();
    const q = typeof query === "string" ? query.trim() : "";
    if (!q) return Promise.resolve([]);
    return new Promise<SpotlightItem[]>((resolve) => {
      const entry: PendingSearch = {
        token,
        query: q,
        universe: callOpts?.universe,
        resolve,
        settled: false,
      };
      scheduled = entry;
      entry.timer = setTimeout(() => {
        if (scheduled === entry) scheduled = null;
        if (entry.settled || entry.token !== tokenSeq) {
          settle(entry, []);
          return;
        }
        running = entry;
        const controller = new AbortController();
        entry.controller = controller;
        void (async () => {
          try {
            const items = await fetchSpotlightServerSearch(entry.query, {
              fetcher: options.fetcher,
              signal: controller.signal,
              universe: entry.universe,
            });
            settle(entry, entry.token === tokenSeq ? items : []);
          } catch {
            settle(entry, []);
          } finally {
            if (running === entry) running = null;
          }
        })();
      }, debounceMs);
    });
  };
}

function normalizedSymbol(item: SpotlightItem): string | null {
  if (!item || typeof item.symbol !== "string") return null;
  const symbol = item.symbol.trim().toUpperCase();
  return symbol || null;
}

function normalizedExchange(item: SpotlightItem): string {
  return typeof item.exchange === "string" ? item.exchange.trim().toUpperCase() : "";
}

/**
 * Merges local index items with server (long-tail) items: local order first,
 * then remote extras in their own order. Duplicates by id keep the local
 * object untouched; duplicates by symbol+exchange under a different id also
 * keep the local item, but fill a missing logoid/subtitle from the remote row
 * (as a copy — inputs are never mutated).
 *
 * An empty exchange is a wildcard: same symbol with either side missing its
 * exchange also dedupes. That is safe today because the exchange-less
 * producers (the symbols endpoint rows, legacy local rows) are NSE-only, and
 * an exact-exchange match is still preferred over a wildcard one. Two
 * different real exchanges (both non-empty) never wildcard-match, so
 * same-symbol listings on different exchanges are both kept.
 */
export function mergeSpotlightItems(
  local: SpotlightItem[],
  remote: SpotlightItem[],
): SpotlightItem[] {
  const result: SpotlightItem[] = [];
  const indexById = new Map<string, number>();
  const indicesBySymbol = new Map<string, number[]>();

  const remember = (item: SpotlightItem, index: number): void => {
    if (typeof item.id === "string" && item.id && !indexById.has(item.id)) {
      indexById.set(item.id, index);
    }
    const symbol = normalizedSymbol(item);
    if (!symbol) return;
    const indices = indicesBySymbol.get(symbol);
    if (indices) indices.push(index);
    else indicesBySymbol.set(symbol, [index]);
  };

  const findExistingIndex = (item: SpotlightItem): number | undefined => {
    const symbol = normalizedSymbol(item);
    if (!symbol) return undefined;
    const candidates = indicesBySymbol.get(symbol) ?? [];
    const exchange = normalizedExchange(item);
    // Exact exchange first, so a row never wildcard-matches a different
    // listing when its real counterpart is also present.
    for (const index of candidates) {
      if (normalizedExchange(result[index]!) === exchange) return index;
    }
    for (const index of candidates) {
      if (!exchange || !normalizedExchange(result[index]!)) return index;
    }
    return undefined;
  };

  for (const item of Array.isArray(local) ? local : []) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.id === "string" && item.id && indexById.has(item.id)) continue;
    if (findExistingIndex(item) !== undefined) continue;
    remember(item, result.length);
    result.push(item);
  }

  for (const item of Array.isArray(remote) ? remote : []) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.id === "string" && item.id && indexById.has(item.id)) continue;
    const existingIndex = findExistingIndex(item);
    if (existingIndex !== undefined) {
      const existing = result[existingIndex]!;
      const fills: Partial<SpotlightItem> = {};
      if (!existing.logoid && item.logoid) fills.logoid = item.logoid;
      if (!existing.subtitle && item.subtitle) fills.subtitle = item.subtitle;
      if (Object.keys(fills).length > 0) result[existingIndex] = { ...existing, ...fills };
      if (typeof item.id === "string" && item.id) indexById.set(item.id, existingIndex);
      continue;
    }
    remember(item, result.length);
    result.push(item);
  }

  return result;
}
