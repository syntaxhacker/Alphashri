import { Show, createEffect, createSignal } from "solid-js";
import { hasLogo, logoUrl } from "@/config/logos";
import { IndexIcon } from "./IndexIcon";
import { SectorIcon } from "./SectorIcon";
import type { SpotlightItem } from "./spotlightTypes";

export interface SpotlightResultRowProps {
  item: SpotlightItem;
  active: boolean;
  onHover: (id: string) => void;
  onPick: (item: SpotlightItem) => void;
}

const LOGO_KINDS = new Set<SpotlightItem["kind"]>(["stock", "etf"]);
const CHIP_KINDS = new Set<SpotlightItem["kind"]>(["sector", "theme", "index"]);

const KIND_LABELS: Record<SpotlightItem["kind"], string> = {
  stock: "Stock",
  etf: "ETF",
  sector: "Sector",
  theme: "Theme",
  index: "Index",
};

/**
 * One accessible name for every row shape: without it the symbol is only
 * announced when a logo alt carries it, so avatar rows silently lose it. The
 * count is spelled out even when the subtitle already states it — one rule
 * for every kind beats per-kind de-duplication.
 */
function optionLabelFor(item: SpotlightItem): string {
  const symbolPrefix = item.symbol ? `${item.symbol}: ` : "";
  const subtitleSuffix = item.subtitle ? `, ${item.subtitle}` : "";
  const memberSuffix = item.memberCount != null ? `, ${item.memberCount} members` : "";
  return `${symbolPrefix}${item.title}${subtitleSuffix}, ${KIND_LABELS[item.kind]}${memberSuffix}`;
}

/** Symbol letters first; a symbol-less title falls back to its word initials. */
function initialsFor(item: SpotlightItem): string {
  const letters = (item.symbol ?? "").replace(/[^A-Za-z]/g, "").toUpperCase();
  if (letters.length > 0) return letters.slice(0, 2);
  const wordInitials = item.title
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join("")
    .toUpperCase();
  return wordInitials || "?";
}

export function SpotlightResultRow(props: SpotlightResultRowProps) {
  const [logoFailed, setLogoFailed] = createSignal(false);

  // A failed logo must not stick to the next item this row is reused for.
  createEffect(() => {
    void props.item.id;
    void props.item.logoid;
    void props.item.symbol;
    setLogoFailed(false);
  });

  const isLogoKind = () => LOGO_KINDS.has(props.item.kind);
  // Theme keeps the kind-initial glyph; sector/index render their mapped
  // icons instead, so they never take this path.
  const isGlyphKind = () => props.item.kind === "theme";
  const showKindChip = () => CHIP_KINDS.has(props.item.kind);
  const logoSrc = () => {
    const logoid = props.item.logoid;
    return hasLogo(logoid) ? logoUrl(logoid) : null;
  };
  const showLogo = () => isLogoKind() && logoSrc() !== null && !logoFailed();

  return (
    <div
      role="option"
      aria-selected={props.active}
      aria-label={optionLabelFor(props.item)}
      id={`spotlight-option-${props.item.id}`}
      data-testid="spotlight-row"
      data-kind={props.item.kind}
      class={`flex w-full min-w-0 cursor-pointer items-center gap-2 border-l-2 px-2 py-1.5 text-left ${
        props.active
          ? "border-fin-primary bg-fin-surface-alt"
          : "border-transparent bg-transparent hover:bg-fin-surface-alt"
      }`}
      onMouseEnter={() => props.onHover(props.item.id)}
      onClick={() => props.onPick(props.item)}
    >
      <Show when={isLogoKind()}>
        <Show
          when={showLogo()}
          fallback={
            <span
              data-testid="spotlight-row-avatar"
              data-fallback="initials"
              aria-hidden="true"
              class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-fin-surface-alt text-ui-micro font-semibold text-fin-text"
            >
              {initialsFor(props.item)}
            </span>
          }
        >
          <img
            data-testid="spotlight-row-logo"
            src={logoSrc() ?? undefined}
            alt={props.item.symbol ?? props.item.title}
            width={24}
            height={24}
            loading="lazy"
            decoding="async"
            fetchpriority="low"
            onError={() => setLogoFailed(true)}
            class="h-6 w-6 shrink-0 rounded-full bg-fin-surface-alt object-contain"
          />
        </Show>
      </Show>
      <Show when={props.item.kind === "sector"}>
        <span
          aria-hidden="true"
          class="inline-flex h-6 w-6 shrink-0 items-center justify-center text-fin-text-muted"
        >
          <SectorIcon
            sector={props.item.sector ?? props.item.title}
            size={18}
            class="shrink-0 text-fin-text-muted"
          />
        </span>
      </Show>
      <Show when={props.item.kind === "index"}>
        <span
          aria-hidden="true"
          class="inline-flex h-6 w-6 shrink-0 items-center justify-center text-fin-text-muted"
        >
          <IndexIcon
            indexId={props.item.symbol ?? props.item.id}
            title={props.item.title}
            size={18}
            class="shrink-0 text-fin-text-muted"
          />
        </span>
      </Show>
      <Show when={isGlyphKind()}>
        <span
          data-testid="spotlight-row-kind-glyph"
          data-fallback="kind-initial"
          aria-hidden="true"
          class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-fin border border-fin-border bg-fin-surface-alt text-ui-micro font-semibold text-fin-text-muted"
        >
          {props.item.kind.charAt(0).toUpperCase()}
        </span>
      </Show>

      <div class="min-w-0 flex-1">
        <div
          data-testid="spotlight-row-title"
          title={props.item.title}
          class="truncate text-ui-body font-medium text-fin-text"
        >
          {props.item.title}
        </div>
        <Show when={props.item.subtitle?.trim()}>
          <div
            data-testid="spotlight-row-subtitle"
            title={props.item.subtitle}
            class="truncate text-ui-micro text-fin-text-muted"
          >
            {props.item.subtitle}
          </div>
        </Show>
      </div>

      <div class="flex shrink-0 items-center gap-1.5">
        <Show when={showKindChip()}>
          <span
            data-testid="spotlight-kind-chip"
            class="inline-flex items-center rounded-fin border border-fin-border bg-fin-surface-alt px-1.5 py-0.5 text-ui-micro uppercase text-fin-text-muted"
          >
            {KIND_LABELS[props.item.kind]}
          </span>
        </Show>
        <Show when={props.item.memberCount != null}>
          <span
            data-testid="spotlight-member-count"
            class="shrink-0 text-ui-micro tabular-nums text-fin-text-muted"
          >
            {`${props.item.memberCount}`}
          </span>
        </Show>
      </div>
    </div>
  );
}

export default SpotlightResultRow;
