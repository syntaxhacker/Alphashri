import { createMemo } from "solid-js";
import { resolveIndexIconKey, type IndexIconKey } from "./indexIcons";

export interface IndexIconProps {
  indexId?: string | null;
  title?: string | null;
  iconKey?: IndexIconKey;
  size?: number;
  class?: string;
}

// Every key is a single merged <path>: rects/circles/polylines from the
// original multi-element art are rewritten as path subpaths with identical
// geometry, and subpaths are joined once at module load (not per render).
const joinPaths = (paths: readonly string[]): string => paths.join("");

const PATHS: Record<IndexIconKey, string> = {
  "trending-up": joinPaths(["M3 17L9 11L13 15L21 7", "M14 7h7v7"]),
  landmark: joinPaths([
    "M3 9l9-6 9 6",
    "M6 11v6M9.7 11v6M14.3 11v6M18 11v6",
    "M4 17h16M3 20h18",
  ]),
  building: joinPaths([
    "M6 3h12a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z",
    "M8.5 7h2M13.5 7h2M8.5 11h2M13.5 11h2M8.5 15h2M13.5 15h2",
  ]),
  wallet: joinPaths([
    "M5 6h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z",
    "M3 10.5h18M16.3 14.8h.01",
  ]),
  layers: joinPaths([
    "M12 3l9 5-9 5-9-5 9-5z",
    "M3 12l9 5 9-5M3 17l9 5 9-5",
  ]),
  "bar-chart": joinPaths(["M4 3v18h17M8 21v-5M12 21v-9M16 21V8"]),
  activity: joinPaths(["M3 12h4l3-7 4 14 3-7h4"]),
  globe: joinPaths([
    "M3 12a9 9 0 1 0 18 0a9 9 0 0 0-18 0",
    "M3 12h18M12 3c2.7 2.8 4 5.8 4 9s-1.3 6.2-4 9c-2.7-2.8-4-5.8-4-9s1.3-6.2 4-9z",
  ]),
  cpu: joinPaths([
    "M8 7h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z",
    "M10.5 10.5h3v3h-3v-3Z",
    "M9.5 7V3.5M14.5 7V3.5M9.5 20.5V17M14.5 20.5V17M7 9.5H3.5M7 14.5H3.5M20.5 9.5H17M20.5 14.5H17",
  ]),
  factory: joinPaths([
    "M4 20V12l4 3V12l4 3V12l4 3V7h4v13H4z",
    "M6.5 17h2M10.5 17h2M14.5 17h2",
  ]),
  // Circle-dot neutral mark: in neither the index nor sector key lists, and
  // distinct from SectorIcon's grid fallback.
  fallback: joinPaths([
    "M3 12a9 9 0 1 0 18 0a9 9 0 0 0-18 0",
    "M10.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0",
  ]),
};

// Solid's SVG JSX types lack `focusable`, so it rides in via spread.
const FOCUSABLE_FALSE: Record<string, string> = { focusable: "false" };

export function IndexIcon(props: IndexIconProps) {
  const resolvedKey = createMemo(
    () =>
      props.iconKey ??
      resolveIndexIconKey(props.indexId?.trim() ? props.indexId : props.title),
  );
  // Invalid sizes (0/negative/non-finite) would render width="NaN"/"-16";
  // fall back to the default instead. Positive sizes pass through as-is.
  const size = createMemo(() => {
    const s = props.size;
    return s != null && Number.isFinite(s) && s > 0 ? s : 16;
  });

  return (
    <svg
      data-testid="index-icon"
      data-icon-key={resolvedKey()}
      class={props.class}
      width={size()}
      height={size()}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={2}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      {...FOCUSABLE_FALSE}
    >
      <path d={PATHS[resolvedKey()]} />
    </svg>
  );
}

export default IndexIcon;
