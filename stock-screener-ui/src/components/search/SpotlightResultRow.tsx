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

// Page/action stay out of LOGO_KINDS so they always render the kind-initial
// glyph below, never the logo/avatar path, even if a symbol/logoid rides along.
// Sector/index likewise stay out: they render their mapped icons instead.
const LOGO_KINDS = new Set<SpotlightItem["kind"]>(["stock", "etf"]);
const CHIP_KINDS = new Set<SpotlightItem["kind"]>([
  "sector",
  "theme",
  "index",
  "page",
  "action",
]);

const KIND_LABELS: Record<SpotlightItem["kind"], string> = {
  stock: "Stock",
  etf: "ETF",
  sector: "Sector",
  theme: "Theme",
  index: "Index",
  page: "Page",
  action: "Action",
};

/**
 * One accessible name for every row shape, and the single format rule for
 * all of them: the visible label first, in the order it is rendered
 * (title, subtitle, kind chip, member count), then any non-visible
 * qualifiers. WCAG 2.5.3 / axe `label-content-name-mismatch` require the
 * accessible name to contain the visible text as a contiguous run, so the
 * name must start with the title and keep the rendered order uninterrupted
 * — a symbol prefix ("RELIANCE: …") or a kind inserted before the subtitle
 * both break that run, and voice-control users must be able to say the
 * visible title to activate the row. Symbol/exchange/path qualifiers are
 * appended after the visible run only when they add information: omitted
 * when they merely restate the title or are already in the subtitle (the
 * usual stock subtitle carries exchange/sector). The count is spelled out
 * even when the subtitle states it — one rule beats per-kind de-duplication.
 */
function optionLabelFor(item: SpotlightItem): string {
  const parts: string[] = [item.title];
  if (item.subtitle) parts.push(item.subtitle);
  parts.push(KIND_LABELS[item.kind]);
  if (item.memberCount != null) parts.push(`${item.memberCount} members`);

  const normalized = (value: string) => value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const subtitleLower = item.subtitle?.toLowerCase() ?? "";
  const inSubtitle = (value: string) => subtitleLower.includes(value.toLowerCase());
  // Symbol/exchange restating the title (even as "NIFTY50" vs "Nifty 50")
  // adds nothing; a page path is kept unless it is the title verbatim or
  // already the subtitle, since "/settings" still names the destination.
  const restatesTitle = (value: string) => normalized(value) === normalized(item.title);

  const symbol = item.symbol?.trim();
  if (symbol && !restatesTitle(symbol) && !inSubtitle(symbol)) parts.push(symbol);
  const exchange = item.exchange?.trim();
  if (exchange && exchange !== symbol && !restatesTitle(exchange) && !inSubtitle(exchange)) {
    parts.push(exchange);
  }
  const path = item.path?.trim();
  if (path && path.toLowerCase() !== item.title.trim().toLowerCase() && !inSubtitle(path)) {
    parts.push(path);
  }

  return parts.join(", ");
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
  const isGlyphKind = () =>
    props.item.kind === "theme" || props.item.kind === "page" || props.item.kind === "action";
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
            // Initials render via ::before content, not a DOM text node:
            // axe's visible-text pass counts aria-hidden text, so a text
            // node here would glue onto the title and break 2.5.3.
            <span
              data-testid="spotlight-row-avatar"
              data-fallback="initials"
              data-initials={initialsFor(props.item)}
              aria-hidden="true"
              class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-fin-surface-alt text-ui-micro font-semibold text-fin-text before:content-[attr(data-initials)]"
            />
          }
        >
          <img
            data-testid="spotlight-row-logo"
            src={logoSrc() ?? undefined}
            alt=""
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
          data-glyph={props.item.kind.charAt(0).toUpperCase()}
          aria-hidden="true"
          class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-fin border border-fin-border bg-fin-surface-alt text-ui-micro font-semibold text-fin-text-muted before:content-[attr(data-glyph)]"
        />
      </Show>
      {" "}
      <div class="min-w-0 flex-1">
        <div
          data-testid="spotlight-row-title"
          title={props.item.title}
          class="truncate text-ui-body font-medium text-fin-text"
        >
          {props.item.title}
        </div>
        {" "}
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
      {" "}
      <div class="flex shrink-0 items-center gap-1.5">
        <Show when={showKindChip()}>
          <span
            data-testid="spotlight-kind-chip"
            class="inline-flex items-center rounded-fin border border-fin-border bg-fin-surface-alt px-1.5 py-0.5 text-ui-micro uppercase text-fin-text-muted"
          >
            {KIND_LABELS[props.item.kind]}
          </span>
        </Show>
        {" "}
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
