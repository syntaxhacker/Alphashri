import { normalizeMarketView } from "../../components/market/MarketMapView";
import {
  MarketScreenerPanel,
  type MarketScreenerPanelProps,
} from "../../components/market/MarketScreenerPanel";
import { parseMarketUniverseList } from "../../config/marketUniverses";
import type { MarketUniverse } from "../../types/marketScreener";

/**
 * The shell parses `?view=` against its own (older) vocabulary, so this route
 * re-reads the raw param: `vis` is new and the legacy `map` id must still open
 * the same view. The legacy spelling is only ever read, never written back.
 */
function urlView(): ReturnType<typeof normalizeMarketView> | undefined {
  if (typeof window === "undefined") return undefined;
  const raw = new URLSearchParams(window.location.search).get("view");
  return raw ? normalizeMarketView(raw) : undefined;
}

/** Notification deep links carry `?sector=`; read it the same raw way as `?view=`. */
function urlSector(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const raw = new URLSearchParams(window.location.search).get("sector");
  return raw?.trim() ? raw.trim() : undefined;
}

/**
 * `?universe=` is a comma-separated list, first = primary. Unknown ids are
 * dropped and an empty value falls back to the saved config/default, so a
 * hand-edited or retired id never blanks the page; a single id stays valid.
 */
function urlUniverses(): MarketUniverse[] | undefined {
  if (typeof window === "undefined") return undefined;
  const parsed = parseMarketUniverseList(
    new URLSearchParams(window.location.search).get("universe"),
  );
  return parsed.length > 0 ? parsed : undefined;
}

/** Route target for the Market tab in the Screener page (`/screener/market`). */
export function MarketScreenerPage(props: MarketScreenerPanelProps = {}) {
  // The URL is authoritative; the shell's `initialView` covers direct renders
  // and callers that pass a view without touching the address bar.
  const initialView = urlView() ?? normalizeMarketView(props.initialView);
  // Forwarded as a live getter, not a mount-time capture: the shell's
  // `?sector=` changes while this page stays mounted on in-page drills, and
  // the panel's seed effect subscribes through this getter to the new value.
  // The `in` check (not `?? urlSector()`): the shell always passes the prop,
  // including `undefined` after it clears `?sector=`, and a `??` fallback
  // would re-read the pre-navigation URL during that flush and resurrect
  // the cleared sector — the panel would never see `undefined`, its seed
  // latch would never reset, and a same-sector re-drill would stay dead.
  // Only a caller that never passed the prop gets the raw-URL fallback.
  return (
    <MarketScreenerPanel
      {...props}
      initialView={initialView}
      initialUniverses={urlUniverses() ?? props.initialUniverses}
      initialSector={"initialSector" in props ? props.initialSector : urlSector()}
    />
  );
}
