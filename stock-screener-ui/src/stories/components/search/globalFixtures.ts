import type { SpotlightIndex, SpotlightItem } from "@/components/search/spotlightTypes";
import { buildGlobalSpotlightIndex } from "@/components/search/globalSpotlightIndex";
import {
  SPOTLIGHT_FIXTURE_BUILT_AT,
  SPOTLIGHT_FIXTURE_INDICES,
  SPOTLIGHT_FIXTURE_RECENTS,
  SPOTLIGHT_FIXTURE_ROWS,
  SPOTLIGHT_FIXTURE_THEMES,
} from "./fixtures";

/**
 * Global (pages + actions + market) fixture index for the India universe,
 * built from the same synthetic rows/themes/indices as the market palette
 * stories so both surfaces prove against one frozen snapshot. The builder
 * folds in SPOTLIGHT_PAGES / SPOTLIGHT_ACTIONS itself; only the market
 * inputs are passed here.
 */
export const GLOBAL_SPOTLIGHT_FIXTURE_INDEX: SpotlightIndex = buildGlobalSpotlightIndex({
  universe: "india",
  rows: SPOTLIGHT_FIXTURE_ROWS,
  themes: SPOTLIGHT_FIXTURE_THEMES,
  indices: SPOTLIGHT_FIXTURE_INDICES,
  now: SPOTLIGHT_FIXTURE_BUILT_AT,
});

/**
 * USA counterpart built from the same mixed fixture rows (the US stocks/ETFs
 * and USA index defs inside them); the builder scopes the result to the
 * requested universe.
 */
export const GLOBAL_SPOTLIGHT_FIXTURE_INDEX_USA: SpotlightIndex = buildGlobalSpotlightIndex({
  universe: "usa",
  rows: SPOTLIGHT_FIXTURE_ROWS,
  themes: SPOTLIGHT_FIXTURE_THEMES,
  indices: SPOTLIGHT_FIXTURE_INDICES,
  now: SPOTLIGHT_FIXTURE_BUILT_AT,
});

/**
 * Recents subset for the global surface: the two most recent market recents
 * (RELIANCE, then the NIFTY index). Recents are item snapshots the caller
 * scopes per universe, so reusing the market fixtures' items keeps them
 * valid whichever index the palette renders against.
 */
export const GLOBAL_SPOTLIGHT_FIXTURE_RECENTS: SpotlightItem[] =
  SPOTLIGHT_FIXTURE_RECENTS.slice(0, 2);
