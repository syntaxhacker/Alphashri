export interface SpotHistoryPoint {
  time: string;
  price: number;
}

/**
 * Scope a `window.fetch` stub to the spot-history endpoint only, so a story
 * mounting `LiveSpotChart` (directly or through `OptionChainPanel`) renders
 * frozen points instead of calling the API. Every other URL delegates to the
 * real fetch. Returns the restore function; `renderWithSpotHistory` installs
 * the stub before mount and restores it once the mount fetch has settled.
 */
export function stubSpotHistory(history: SpotHistoryPoint[]): () => void {
  const original = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/options/spot-history/")) {
      return new Response(JSON.stringify({ history }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return original.call(window, input, init);
  }) as typeof fetch;
  return () => {
    window.fetch = original;
  };
}

export function renderWithSpotHistory(
  history: SpotHistoryPoint[],
  story: () => HTMLElement,
): HTMLElement {
  const restore = stubSpotHistory(history);
  const host = story();
  window.setTimeout(restore, 250);
  return host;
}

/** 09:15–09:45 IST drift up to the frozen fixture spot of 24,350. */
export const SPOT_UPTREND: SpotHistoryPoint[] = [
  { time: "2026-11-27T09:15:00+05:30", price: 24280 },
  { time: "2026-11-27T09:20:00+05:30", price: 24302 },
  { time: "2026-11-27T09:25:00+05:30", price: 24294 },
  { time: "2026-11-27T09:30:00+05:30", price: 24321 },
  { time: "2026-11-27T09:35:00+05:30", price: 24338 },
  { time: "2026-11-27T09:45:00+05:30", price: 24350 },
];

/** Same session window drifting down to 24,350. */
export const SPOT_DOWNTREND: SpotHistoryPoint[] = SPOT_UPTREND.map((point) => ({
  time: point.time,
  price: 24420 - (point.price - 24280),
}));
