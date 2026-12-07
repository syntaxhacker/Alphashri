/**
 * Thin dock/report adapter over the single implementation in
 * `@/pages/patterns/patternsFullscreen`.
 *
 * The two hooks used to be near-copies edited in lockstep. They share one state
 * machine now; this module keeps the dock's existing imports and its
 * stored-first defaults (`detectPatterns=false` on open/preview, live detection
 * only when the stored payload has no hits or the frame is a replay as-of).
 */

import {
  usePatternFullscreen as useSharedPatternFullscreen,
  type UsePatternFullscreenArgs as SharedPatternFullscreenArgs,
} from "@/pages/patterns/patternsFullscreen";

export {
  __resetFullscreenChartCacheForTests,
  fullscreenChartCacheKey,
  fullscreenDedupeKey,
  fullscreenHitIdentity,
  istSessionDate,
} from "@/pages/patterns/patternsFullscreen";
export type {
  FullscreenChartState,
  SymbolChartPayload,
} from "@/pages/patterns/patternsFullscreen";

export type UsePatternFullscreenArgs = Omit<
  SharedPatternFullscreenArgs,
  "detectPatternsByDefault" | "storedFirst"
>;

export function usePatternFullscreen(args: UsePatternFullscreenArgs) {
  return useSharedPatternFullscreen({
    ...args,
    detectPatternsByDefault: false,
    storedFirst: true,
  });
}
