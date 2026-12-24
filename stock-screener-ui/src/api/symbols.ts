import { fetchWithAuth } from "../state/auth";

import { API_ENDPOINTS } from "@/api/config";
import { dedupeInFlight } from "./requestDedupe";

export interface SymbolResult {
  symbol: string; // Trading symbol (e.g., "TATASTEEL")
  name: string; // Company name (e.g., "Tata Steel Limited")
  isin?: string; // ISIN code
}

export interface SearchResponse {
  results: SymbolResult[];
  query: string;
  total: number;
}

/**
 * Search for stock symbols by query string.
 * Searches both symbol and company name.
 *
 * @param query - Search query (min 1 character)
 * @param limit - Maximum results to return (default 10)
 * @param fnoOnly - Restrict results to F&O-enabled symbols
 * @returns Array of matching symbols
 */
export async function searchSymbols(
  query: string,
  limit: number = 10,
  fnoOnly: boolean = false,
): Promise<SymbolResult[]> {
  if (!query || query.trim().length === 0) {
    return [];
  }

  try {
    const fnoParam = fnoOnly ? "&fno=true" : "";
    const url = `${API_ENDPOINTS.SYMBOLS}/search?q=${encodeURIComponent(query.trim())}&limit=${limit}${fnoParam}`;
    // Several autocompletes can fire the same query at once; only the exact
    // same URL (query + limit + fno) is joined.
    const result = await dedupeInFlight(`symbol-search\u0000${url}`, async () => {
      const response = await fetchWithAuth(url);

      if (!response.ok) {
        console.error("Symbol search failed:", response.status);
        return [];
      }

      const data: SearchResponse = await response.json();
      return data.results || [];
    });
    return result ?? [];
  } catch (error) {
    console.error("Symbol search error:", error);
    return [];
  }
}
