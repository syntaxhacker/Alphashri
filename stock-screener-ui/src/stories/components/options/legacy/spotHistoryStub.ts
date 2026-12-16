import { onCleanup, type JSX } from "solid-js";
import { solidStory } from "@/stories/solidStory";

export interface SpotHistoryPoint {
  time: string;
  price: number;
}

/**
 * Scope a `window.fetch` stub to the spot-history endpoint only, so a story
 * mounting `LiveSpotChart` (directly or through `OptionChainPanel`) renders
 * frozen points instead of calling the API. No `/api/*` URL ever reaches the
 * network from a story: the scoped path returns the fixture and every other
 * API path answers an empty 404 envelope; non-API requests delegate to the
 * real fetch. Returns the restore function; `renderWithSpotHistory` installs
 * the stub before mount and restores it when the Solid root is disposed
 * (the F&O screener story precedent), not after a timed window.
 */
export function stubSpotHistory(history: SpotHistoryPoint[], status = 200): () => void {
  const original = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/options/spot-history/")) {
      return new Response(JSON.stringify(status === 200 ? { history } : { detail: "Spot history unavailable" }), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/api/")) {
      return new Response(JSON.stringify({ detail: "No API in stories — fetch stubbed" }), {
        status: 404,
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
  render: () => JSX.Element,
  status = 200,
): HTMLElement {
  const restore = stubSpotHistory(history, status);
  return solidStory(() => {
    onCleanup(restore);
    return render();
  });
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
