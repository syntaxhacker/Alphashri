import { createMemo } from "solid-js";
import { IconActivity, IconChartBar } from "@/ui/icons";
import { resolveSectorIconKey, type SectorIconKey } from "./sectorIcons";

export interface SectorIconProps {
  sector?: string | null;
  iconKey?: SectorIconKey;
  size?: number;
  class?: string;
}

// heart-pulse and chart reuse the shared @/ui/icons glyphs (IconActivity /
// IconChartBar); every other key is a hand-authored 24x24 stroke glyph.
// Subpaths are joined once at module load so each icon renders ONE <path>.
type HandAuthoredKey = Exclude<SectorIconKey, "heart-pulse" | "chart">;

const joinPaths = (paths: readonly string[]): string => paths.join("");

const PATHS: Record<HandAuthoredKey, string> = {
  landmark: joinPaths([
    "M12 3L3 9h18L12 3Z",
    "M6 9v8M10 9v8M14 9v8M18 9v8",
    "M4 17h16M3 21h18",
  ]),
  wallet: joinPaths([
    "M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z",
    "M3 10h18M14 15h.01",
  ]),
  cpu: joinPaths([
    "M7 7h10v10H7V7ZM10 10h4v4h-4v-4Z",
    "M9 3v4M12 3v4M15 3v4M9 17v4M12 17v4M15 17v4M3 9h4M3 12h4M3 15h4M17 9h4M17 12h4M17 15h4",
  ]),
  fuel: joinPaths([
    "M4 21V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v17M2 21h14",
    "M7 6h4v4H7V6ZM7 14h4",
    "M14 10l5-2M19 8v5l-2 2M14 14h3",
  ]),
  "shopping-bag": joinPaths([
    "M5 8h14l-1 12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 8Z",
    "M8 11V7a4 4 0 0 1 8 0v4",
  ]),
  utensils: joinPaths(["M5 3v6a2 2 0 0 0 4 0V3M7 11v10", "M17 3v18M17 3c-3 3-3 7 0 10"]),
  truck: joinPaths([
    "M2 16V6h12v10M14 10h4l3 3v3",
    "M4 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0M16 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0M2 16h2M8 16h8M20 16h2",
  ]),
  plane: joinPaths(["M22 2L15 22l-4-9-9-4L22 2Z", "M11 13L22 2"]),
  factory: joinPaths(["M8 21V4h4v7M12 11l5 3v-3l5 3v4M8 14v7", "M3 21h18"]),
  flask: joinPaths(["M10 3h4M11 3v5L5 20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1L13 8V3", "M8.5 15h7"]),
  hammer: joinPaths(["M14 11L4 21", "M11 3l10 5-4 6-10-5L11 3Z"]),
  plug: joinPaths(["M9 3v5M15 3v5", "M6 8h12v4a6 6 0 0 1-12 0V8Z", "M12 18v3"]),
  building: joinPaths([
    "M5 21V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v17M3 21h18",
    "M8 8h.01M12 8h.01M8 12h.01M12 12h.01M8 16h.01M12 16h.01",
  ]),
  megaphone: joinPaths(["M3 10v4l14 4V6L3 10Z", "M6 13l1 7h4l-1-6", "M20 9a4 4 0 0 1 0 6"]),
  radio: joinPaths([
    "M12 10v11M8 21l4-11 4 11M5 21h14",
    "M8.5 9a5 5 0 0 1 7 0M5.5 6a9 9 0 0 1 13 0M12 10h.01",
  ]),
  leaf: joinPaths(["M4 20C4 12 10 4 20 4c0 10-6 16-14 16H4Z", "M4 20C8 14 13 9 19 5"]),
  box: joinPaths(["M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3Z", "M4 7.5L12 12l8-4.5M12 12v9"]),
  globe: joinPaths([
    "M3 12a9 9 0 1 0 18 0a9 9 0 0 0-18 0Z",
    "M3 12h18M12 3c3 2.5 3 15.5 0 18M12 3c-3 2.5-3 15.5 0 18",
  ]),
  // Folder outline (not a grid): distinct from IndexIcon's grid fallback so an
  // unknown sector never reads as "all categories".
  fallback: joinPaths([
    "M3 8a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Z",
    "M3 11h18",
  ]),
};

export function SectorIcon(props: SectorIconProps) {
  const resolvedKey = createMemo(() => props.iconKey ?? resolveSectorIconKey(props.sector));
  // Invalid sizes (0/negative/non-finite) would render width="NaN"/"-16";
  // fall back to the default instead. Positive sizes pass through as-is.
  const size = createMemo(() => {
    const s = props.size;
    return s != null && Number.isFinite(s) && s > 0 ? s : 16;
  });
  const d = createMemo(() => PATHS[resolvedKey() as HandAuthoredKey] ?? PATHS.fallback);

  // Reactive ternary (not a mount-time branch) so a reused row that changes
  // sector still swaps glyphs. Reused @/ui/icons components forward the same
  // size/class/data attributes onto their single svg.
  return (
    <>
      {resolvedKey() === "heart-pulse" ? (
        <IconActivity
          data-testid="sector-icon"
          data-icon-key={resolvedKey()}
          size={size()}
          aria-hidden="true"
          class={props.class ?? ""}
        />
      ) : resolvedKey() === "chart" ? (
        <IconChartBar
          data-testid="sector-icon"
          data-icon-key={resolvedKey()}
          size={size()}
          aria-hidden="true"
          class={props.class ?? ""}
        />
      ) : (
        <svg
          data-testid="sector-icon"
          data-icon-key={resolvedKey()}
          viewBox="0 0 24 24"
          width={size()}
          height={size()}
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          stroke-width={2}
          stroke-linecap="round"
          stroke-linejoin="round"
          class={props.class ?? ""}
        >
          <path d={d()} />
        </svg>
      )}
    </>
  );
}

export default SectorIcon;
